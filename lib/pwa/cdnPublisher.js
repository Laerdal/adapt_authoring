// Publishes the PWA package of a finished export job to the CDN ("learner link") by running the external
// `cdndeploy` CLI (adapt-cdn-deploy-cli) - the same tool plugins/output/cdn uses. Nothing of the CDN plugin
// is modified or called; its command line is mirrored here but with execFile (NO shell, args array).
//
//  - deployed folder : the job's zip is re-extracted with adm-zip into a temp dir inside the job folder
//                      (the staged package folder is deleted when the export finishes, only the zip is kept),
//                      the report files (pwa-report.*, README-offline.txt) are removed, deployed, temp dir removed.
//  - CDN course id   : `<24 hex course id>-pwa` (deterministic, charset safe, 28 chars <= the 30 the CDN UI allows)
//  - target          : cdnid / groupid / version come from the course's CDN settings (config
//                      _extensions._cdnConfig._courseDeployment, the same record the "CDN Deployment" page saves);
//                      the SAS tokens/containers live in the cdndeploy CLI's own .env and are never read here.
//  - URLs            : cdndeploy prints <div class="specific"><a href=".../<version>.<ts>/index.html"> and
//                      <div class="latest"><a href=".../latest/index.html">; the PWA is served from those folders.
//                      manifest start_url/scope and the sw.js registration scope are all relative ('./'), so the
//                      worker's scope is exactly the folder it is served from (sw.js sits in that folder, so no
//                      Service-Worker-Allowed header is needed). `latest` and every version folder are separate
//                      scopes/installs. (Unverified against the real CDN: the Content-Type azcopy assigns to
//                      sw.js / manifest.webmanifest and the cache headers of the CDN on sw.js.)
const crypto = require('crypto');
const path = require('path');
const fs = require('fs-extra');
const AdmZip = require('adm-zip');
const { PwaError } = require('./pwaError');

const CDN_PLUGIN_NAME = 'adapt-output-cdn';
const ALLOWED_CDN_IDS = ['cdn-esim-dev', 'cdn-esim-prod', 'cdn-esim-cn-dev']; // what cdndeploy supports
const GROUP_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,29}$/;
const VERSION_RE = /^[0-9A-Za-z][0-9A-Za-z._-]{0,31}$/;
const COURSE_ID_RE = /^[a-f0-9]{24}$/i;
// Resolved "path" meaning: no file was located, but the server's shell can run the tool by name (as the CDN plugin does).
const VIA_SHELL = 'via-shell';
const REPORT_FILES = ['pwa-report.json', 'pwa-report.html', 'README-offline.txt'];
const DEPLOY_TIMEOUT_MS = 20 * 60 * 1000;
const BIN_CACHE_MS = 60 * 1000;

/** `<courseId>-pwa`: deterministic and unique per course (a title slug would collide for duplicated courses). */
function cdnCourseId(courseId) {
  if (!COURSE_ID_RE.test(String(courseId))) throw new PwaError('PWA_BAD_COURSE', 'Invalid course id');
  return `${String(courseId).toLowerCase()}-pwa`;
}

/** Remove anything that could carry a credential (query strings of URLs, sig=/token= pairs) from tool output. */
function redact(text) {
  return String(text || '')
    .replace(/(https?:\/\/[^\s"'<>?]*)\?[^\s"'<>]*/gi, '$1?[redacted]')
    .replace(/\b(sig|sv|se|sp|spr|srt|ss|st|token|sas[_-]?token|key|secret|password)=[^&\s"']+/gi, '$1=[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500);
}

function safeHttpUrl(value) {
  let url;
  try { url = new URL(value); } catch (e) { return null; }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) return null;
  return url.href;
}

function matchLink(stdout, cls) {
  const m = new RegExp(`<div class="${cls}">[\\s\\S]*?href="([^"]+)"`, 'i').exec(stdout);
  return m ? safeHttpUrl(m[1]) : null;
}

/** @returns {{url:string|null, versionUrl:string|null, versionFolder:string|null}} */
function parseCdnDeployOutput(stdout) {
  const text = String(stdout || '');
  const url = matchLink(text, 'latest');
  const versionUrl = matchLink(text, 'specific');
  let versionFolder = null;
  if (versionUrl) {
    const parts = new URL(versionUrl).pathname.split('/').filter(Boolean);
    const last = parts[parts.length - 1] || '';
    versionFolder = /\.[a-z0-9]+$/i.test(last) ? parts[parts.length - 2] || null : last || null; // .../<folder>/index.html
  }
  return { url, versionUrl, versionFolder };
}

function buildDeployArgs({ cdnid, groupid, courseid, version, coursepath }) {
  if (!ALLOWED_CDN_IDS.includes(cdnid)) throw new PwaError('PWA_CDN_UNAVAILABLE', 'Unsupported CDN environment');
  if (!GROUP_RE.test(groupid)) throw new PwaError('PWA_CDN_UNAVAILABLE', 'Invalid CDN project id');
  if (!/^[a-f0-9]{24}-pwa$/.test(courseid)) throw new PwaError('PWA_BAD_COURSE', 'Invalid CDN course id');
  if (!VERSION_RE.test(version)) throw new PwaError('PWA_CDN_UNAVAILABLE', 'Invalid CDN version');
  return [`--cdnid=${cdnid}`, `--groupid=${groupid}`, `--courseid=${courseid}`, `--version=${version}`, `--coursepath=${coursepath}`];
}

/** Cross-platform PATH search (execFile does not apply PATHEXT; same idea as plugins/output/cdn/utils/resolveBin). */
function isUsableFile(candidate) {
  const win = process.platform === 'win32';
  try {
    fs.accessSync(candidate, win ? fs.constants.F_OK : fs.constants.X_OK);
    return fs.statSync(candidate).isFile();
  } catch (e) { return false; }
}

/**
 * A server run by pm2/systemd/Docker often has a shorter PATH than the login shell the CDN plugin's
 * `exec('cdndeploy ...')` goes through. These are the places a global npm/azcopy install usually ends up.
 */
function extraBinDirs() {
  const dirs = [path.dirname(process.execPath)]; // global npm installs land next to node (nvm, tarball installs)
  const prefix = process.env.npm_config_prefix || process.env.NPM_CONFIG_PREFIX;
  if (process.platform === 'win32') {
    if (prefix) dirs.push(prefix);
    if (process.env.APPDATA) dirs.push(path.join(process.env.APPDATA, 'npm'));
  } else {
    if (prefix) dirs.push(path.join(prefix, 'bin'));
    dirs.push('/usr/local/bin', '/usr/bin', '/opt/homebrew/bin', '/opt/azcopy', '/usr/local/azcopy');
    if (process.env.HOME) dirs.push(path.join(process.env.HOME, '.npm-global', 'bin'), path.join(process.env.HOME, 'bin'));
  }
  return dirs;
}

/** Last resort on Linux/macOS: ask a login shell where it finds the tool (fixed argv, the name is a constant). */
async function findViaLoginShell(name) {
  if (process.platform === 'win32' || !/^[a-z0-9_-]+$/i.test(name)) return null;
  // Asynchronous on purpose: this runs while serving the CDN-status request, and a slow login profile must not
  // block the event loop. The first shell that exists answers; the result is cached by the caller.
  const shell = ['/bin/bash', '/bin/sh'].find((s) => isUsableFile(s));
  if (!shell) return null;
  return new Promise((resolve) => {
    try {
      require('child_process').execFile(shell, ['-lc', `command -v ${name}`], { timeout: 4000, encoding: 'utf8', windowsHide: true }, (error, stdout) => {
        if (error) return resolve(null);
        const found = String(stdout).split('\n').map((l) => l.trim()).filter(Boolean).pop();
        resolve(found && path.isAbsolute(found) && isUsableFile(found) ? found : null);
      });
    } catch (e) { resolve(null); }
  });
}

/** A PATH entry as a shell reads it: a leading "~" means the home directory. */
function expandPathEntry(dir) {
  const home = process.env.HOME || process.env.USERPROFILE;
  if (home && (dir === '~' || /^~[\\/]/.test(dir))) return path.join(home, dir.slice(1));
  return dir;
}

/**
 * Ask the default shell where it finds the tool, the same way plugins/output/cdn runs it (`exec('cdndeploy ...')`
 * = /bin/sh -c with this process' environment). Whatever that shell can run, the CDN plugin can run, so this is
 * the check that matches "Trigger CDN Build works on this server". Asynchronous, fixed command, constant name.
 */
async function findViaDefaultShell(name) {
  if (process.platform === 'win32' || !/^[a-z0-9_-]+$/i.test(name)) return null;
  return new Promise((resolve) => {
    try {
      require('child_process').exec(`command -v ${name}`, { timeout: 4000, encoding: 'utf8', windowsHide: true }, (error, stdout) => {
        if (error) return resolve(null);
        const found = String(stdout).split('\n').map((l) => l.trim()).filter(Boolean).pop();
        resolve(found && path.isAbsolute(found) && isUsableFile(found) ? found : null);
      });
    } catch (e) { resolve(null); }
  });
}

/**
 * Runs the tool through the default shell exactly like the CDN plugin does (exec('cdndeploy -version'),
 * exec('azcopy --version')). If that works, the plugin works, whatever PATH tricks make it so.
 */
async function probeViaShell(name) {
  if (process.platform === 'win32' || !/^[a-z0-9_-]+$/i.test(name)) return false;
  const flag = name === 'azcopy' ? '--version' : '-version';
  return new Promise((resolve) => {
    try {
      require('child_process').exec(`${name} ${flag}`, { timeout: 20000, windowsHide: true }, (error) => resolve(!error));
    } catch (e) { resolve(false); }
  });
}

async function findOnPath(name) {
  const win = process.platform === 'win32';
  const exts = win ? (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';') : [''];
  const pathDirs = (process.env.PATH || process.env.Path || '').split(path.delimiter).filter(Boolean).map(expandPathEntry);
  for (const dir of pathDirs.concat(extraBinDirs())) {
    for (const ext of exts) {
      const candidate = path.join(dir, name + ext);
      if (isUsableFile(candidate)) return candidate;
    }
  }
  const located = (await findViaDefaultShell(name)) || (await findViaLoginShell(name));
  if (located) return located;
  return (await probeViaShell(name)) ? VIA_SHELL : null;
}

/**
 * How to launch cdndeploy without a shell. On Windows the npm shim is a .cmd which Node refuses to spawn
 * without a shell, so the CLI's JS entry next to the shim is launched through node instead.
 */
/** Single-quote a value for /bin/sh (every value passed here was validated by buildDeployArgs or is a server-made path). */
function shellQuote(value) {
  return "'" + String(value).replace(/'/g, "'\\''") + "'";
}

function launchCommand(binPath) {
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(binPath)) {
    const script = path.join(path.dirname(binPath), 'node_modules', 'cdndeploy', 'bin', 'cdndeploy-cli.js');
    if (fs.existsSync(script)) return { file: process.execPath, prefix: [script] };
  }
  return { file: binPath, prefix: [] };
}

function defaultDeps() {
  const configuration = () => require('../configuration');
  return {
    getPluginConfig() {
      const plugins = configuration().getConfig('plugins') || {};
      return plugins[CDN_PLUGIN_NAME] || null;
    },
    findBin: findOnPath,
    execFile: (...args) => require('child_process').execFile(...args),
    getCourseDeployment(courseId) {
      return new Promise((resolve, reject) => {
        require('../database').getDatabase((error, db) => {
          if (error) return reject(error);
          db.retrieve('config', { _courseId: courseId }, (err, rows) => {
            if (err) return reject(err);
            const cdn = rows && rows[0] && rows[0]._extensions && rows[0]._extensions._cdnConfig;
            resolve(cdn || null);
          });
        });
      });
    },
    getJobsRoot: (courseId) => require('./jobRunner').getJobsRoot(courseId),
    getJobZip: (courseId, jobId) => require('./jobRunner').getJobZip(courseId, jobId),
    now: () => new Date(),
    logger: { log: (type, msg) => { try { require('../logger').log(type, msg); } catch (e) { /* logging is best effort */ } } }
  };
}

function createCdnPublisher(overrides) {
  const deps = Object.assign(defaultDeps(), overrides || {});
  const locks = new Map(); // courseId -> publishId
  const binCache = new Map();

  /**
   * Resolved path of a tool, or null. Asynchronous and cached (also when not found); concurrent requests share
   * one lookup because the cached value is the promise itself.
   */
  function bin(name) {
    const hit = binCache.get(name);
    if (hit && Date.now() - hit.at < BIN_CACHE_MS) return hit.promise;
    const promise = (async () => {
      // An explicit path in the CDN plugin config wins: "cdndeployPath" / "azcopyPath" in conf/config.json.
      try {
        const c = deps.getPluginConfig();
        const p = c && c[`${name}Path`];
        if (typeof p === 'string' && path.isAbsolute(p) && isUsableFile(p)) {
          // cdndeploy runs azcopy BY NAME, so only its folder can be passed on (PATH): the file must be called azcopy.
          if (name === 'azcopy' && !/^azcopy(\.exe)?$/i.test(path.basename(p))) {
            deps.logger.log('warn', `PWA CDN: ignoring azcopyPath "${p}": the file must be named "azcopy" because cdndeploy starts it by name`);
          } else {
            return p;
          }
        }
      } catch (e) { /* fall back to the search */ }
      try {
        const found = (await deps.findBin(name)) || null;
        deps.logger.log(found ? 'info' : 'warn', `PWA CDN: ${name} -> ${found || 'not found'}`);
        return found;
      } catch (e) {
        deps.logger.log('warn', `PWA CDN: looking for ${name} failed: ${e && e.message}`);
        return null;
      }
    })();
    binCache.set(name, { at: Date.now(), promise });
    return promise;
  }

  /** Environment for cdndeploy: the tools that were resolved must be reachable even when the server PATH lacks them. */
  async function deployEnv() {
    const env = Object.assign({}, process.env);
    const key = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'PATH';
    const dirs = [];
    for (const found of [await bin('azcopy'), await bin('cdndeploy'), process.execPath]) {
      if (found && path.isAbsolute(found)) dirs.push(path.dirname(found));
    }
    env[key] = Array.from(new Set(dirs)).concat(env[key] ? [env[key]] : []).join(path.delimiter);
    return env;
  }

  /** CDN target of a course from its CDN settings, or null when not configured. */
  function targetFromSettings(cdn) {
    const d = (cdn && cdn._courseDeployment) || {};
    if (!cdn || cdn._isEnabled !== true) return null;
    if (!ALLOWED_CDN_IDS.includes(d.cdnid)) return null;
    if (!GROUP_RE.test(String(d.groupid || ''))) return null;
    return { cdnid: d.cdnid, groupid: d.groupid, version: VERSION_RE.test(String(d.version || '')) ? String(d.version) : '1.0.0' };
  }

  /**
   * @returns {Promise<{available:boolean, reason?:string, environment?:string, target?:object}>}
   * `target` is internal (never sent to the client as is).
   */
  async function resolveTarget(courseId) {
    const config = deps.getPluginConfig();
    if (!config || config.isEnabled === false) {
      return { available: false, reason: 'CDN publishing is not enabled on this server.' };
    }
    const [deployBin, azcopyBin] = await Promise.all([bin('cdndeploy'), bin('azcopy')]);
    for (const [tool, found] of [['cdndeploy', deployBin], ['azcopy', azcopyBin]]) {
      if (!found) {
        deps.logger.log('warn', `PWA CDN: "${tool}" not found (user ${process.env.USER || process.env.USERNAME || '?'}, PATH=${process.env.PATH || process.env.Path || ''}, node=${process.execPath})`);
      }
    }
    if (!deployBin) return { available: false, reason: 'The cdndeploy tool was not found (searched PATH, common install folders and the server shell; install it, or set "cdndeployPath" in the CDN plugin config).' };
    if (!azcopyBin) return { available: false, reason: 'The azcopy tool was not found (searched PATH, common install folders and the server shell; install it, or set "azcopyPath" in the CDN plugin config).' };
    let target = null;
    try { target = targetFromSettings(await deps.getCourseDeployment(courseId)); } catch (e) {
      deps.logger.log('warn', 'PWA CDN: could not read the course CDN settings: ' + e.message);
      return { available: false, reason: 'The CDN settings of this course could not be read.' };
    }
    if (!target) {
      return { available: false, reason: 'CDN deployment is not set up for this course (enable it and choose a project under CDN Deployment).' };
    }
    return { available: true, environment: target.cdnid, target };
  }

  async function getStatus(courseId) {
    const { available, reason, environment } = await resolveTarget(courseId);
    return available ? { available, environment } : { available, reason };
  }

  function extractPackage(zipFile, dest) {
    const zip = new AdmZip(zipFile);
    for (const entry of zip.getEntries()) {
      const name = entry.entryName.replace(/\\/g, '/');
      if (name.startsWith('/') || /^[A-Za-z]:/.test(name) || name.split('/').includes('..')) {
        throw new PwaError('PWA_CDN_NO_PACKAGE', 'The exported package contains an unsafe path');
      }
    }
    zip.extractAllTo(dest, true);
  }

  async function runCdnDeploy(args, cwd) {
    const deployPath = await bin('cdndeploy');
    if (!deployPath) throw new PwaError('PWA_CDN_UNAVAILABLE', 'The cdndeploy tool was not found by the server process');
    const viaShell = deployPath === VIA_SHELL;
    const launch = viaShell ? { file: '/bin/sh', prefix: [] } : launchCommand(deployPath);
    const argv = viaShell ? ['-c', 'cdndeploy ' + args.map(shellQuote).join(' ')] : launch.prefix.concat(args);
    const env = await deployEnv(); // PATH includes the resolved azcopy/cdndeploy/node folders
    return new Promise((resolve, reject) => {
      deps.execFile(launch.file, argv, {
        cwd, env, timeout: DEPLOY_TIMEOUT_MS, maxBuffer: 10 * 1024 * 1024, windowsHide: true, shell: false
      }, (error, stdout, stderr) => {
        if (error) {
          const detail = redact(stderr) || redact(error.message);
          return reject(new PwaError('PWA_CDN_FAILED', `Publishing to the CDN failed${error.killed ? ' (timed out)' : ''}: ${detail}`));
        }
        resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
      });
    });
  }

  /**
   * Publish the package of a finished export job.
   * @param {{courseId:string, jobId:string, publishId?:string, progress?:(e:{step:string,message:string})=>void}} opts
   * @returns {Promise<{url:string, versionUrl:string, courseFolder:string, version:string, deployedAt:string}>}
   */
  async function publish(opts) {
    const { courseId, jobId } = opts;
    const progress = opts.progress || (() => {});
    const courseFolder = cdnCourseId(courseId); // validates the course id
    if (locks.has(courseId)) throw new PwaError('PWA_CDN_LOCKED', 'A CDN publish is already running for this course');
    const publishId = opts.publishId || crypto.randomUUID();
    locks.set(courseId, publishId);
    let workRoot = null;
    try {
      const status = await resolveTarget(courseId);
      if (!status.available) throw new PwaError('PWA_CDN_UNAVAILABLE', status.reason);
      const zipFile = deps.getJobZip(courseId, jobId);
      if (!zipFile) throw new PwaError('PWA_CDN_NO_PACKAGE', 'The exported package is no longer available. Export the course again.');

      progress({ step: 'prepare', message: 'Preparing the package for upload' });
      workRoot = path.join(deps.getJobsRoot(courseId), jobId, 'cdn-' + publishId);
      await fs.ensureDir(workRoot);
      extractPackage(zipFile, workRoot);
      await Promise.all(REPORT_FILES.map(f => fs.remove(path.join(workRoot, f)))); // internal files, not part of the app
      if (!(await fs.pathExists(path.join(workRoot, 'index.html')))) {
        throw new PwaError('PWA_CDN_NO_PACKAGE', 'The exported package is incomplete (index.html is missing)');
      }

      const { target } = status;
      const args = buildDeployArgs({ cdnid: target.cdnid, groupid: target.groupid, courseid: courseFolder, version: target.version, coursepath: workRoot });
      progress({ step: 'upload', message: `Uploading to the CDN (${target.cdnid})` });
      deps.logger.log('info', `PWA CDN publish ${courseId}: cdndeploy ${args.slice(0, 4).join(' ')}`);
      const { stdout, stderr } = await runCdnDeploy(args, workRoot);

      const links = parseCdnDeployOutput(stdout);
      if (!links.url || !links.versionUrl) {
        const hint = redact(stderr);
        throw new PwaError('PWA_CDN_FAILED', 'cdndeploy finished but did not return a link' + (hint ? `: ${hint}` : ''));
      }
      progress({ step: 'done', message: 'Published' });
      return {
        url: links.url,
        versionUrl: links.versionUrl,
        courseFolder,
        version: links.versionFolder || target.version,
        deployedAt: deps.now().toISOString()
      };
    } finally {
      locks.delete(courseId);
      if (workRoot) { try { await fs.remove(workRoot); } catch (e) { /* best effort */ } }
    }
  }

  return { getStatus, publish, locks, resolveTarget };
}

module.exports = {
  createCdnPublisher,
  cdnCourseId,
  parseCdnDeployOutput,
  buildDeployArgs,
  redact,
  ALLOWED_CDN_IDS
};

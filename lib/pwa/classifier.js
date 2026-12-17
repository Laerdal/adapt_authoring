// Classifies URLs/scripts that cannot work offline: runtime services and embed providers.
// These are REPORTED, never downloaded.
const { getExt, isDownloadableExt } = require('./urlUtils');

const hostMatches = (hostname, domains) =>
  domains.some(d => hostname === d || hostname.endsWith('.' + d));

// Host-based services (checked for every URL).
const HOST_SERVICES = [
  {
    name: 'google-analytics', category: 'analytics', impact: 'low',
    domains: ['google-analytics.com', 'analytics.google.com', 'googletagmanager.com'],
    reason: 'Google Analytics/Tag Manager needs a live network connection.',
    suggestion: 'Tracking is skipped while offline; no content impact. Optionally queue events in the service worker (later milestone).'
  },
  {
    name: 'hotjar', category: 'analytics', impact: 'low',
    domains: ['hotjar.com', 'hotjar.io'],
    reason: 'Hotjar needs a live network connection.',
    suggestion: 'Tracking is skipped while offline; no content impact.'
  },
  {
    name: 'google-optimize', category: 'analytics', impact: 'low',
    domains: ['optimize.google.com', 'googleoptimize.com'],
    reason: 'Google Optimize needs a live network connection.',
    suggestion: 'Experiments do not run offline; the default variant is shown.'
  },
  {
    name: 'scorm-cloud', category: 'scorm', impact: 'medium',
    domains: ['scorm.com', 'rusticisoftware.com'],
    reason: 'SCORM Cloud endpoint needs a live network connection.',
    suggestion: 'Completion/tracking data cannot be sent while offline.'
  }
];

// Path/host-pattern based services (only applied when the URL is not a static asset).
const PATTERN_SERVICES = [
  {
    name: 'ues-token-endpoint', category: 'auth', impact: 'high',
    test: (h, p) => /(^|[./-])ues([./-]|$)|event-?store/i.test(h + p) && /\/(oauth2?\/)?token\b/i.test(p),
    reason: 'UES token endpoint requires a live network connection to obtain a token.',
    suggestion: 'Events cannot be authorised offline; consider caching events locally and sending them on reconnect.'
  },
  {
    name: 'ues-event-store', category: 'analytics', impact: 'medium',
    test: (h, p) => /(^|[./-])ues([./-]|$)|event-?store/i.test(h + p),
    reason: 'UES event endpoint requires a live network connection.',
    suggestion: 'Events cannot be sent while offline; consider queueing and replaying them on reconnect.'
  },
  {
    name: 'ai-tutor', category: 'ai', impact: 'high',
    test: (h, p) => /tutor|openai\.|anthropic\.|\/chat\/completions|\/v1\/messages|copilot/i.test(h + p),
    reason: 'AI tutor calls a remote service and cannot work offline.',
    suggestion: 'Hide or disable the AI tutor feature in the offline package.'
  },
  {
    name: 'xapi-lrs', category: 'tracking', impact: 'high',
    test: (h, p) => /\/xapi(\/|$|\?)|\/statements(\/|$|\?)/i.test(p) ||
      /(^|\.)(learninglocker|watershedlrs|saltlrs|veracity)\b|(^|[.-])lrs([.-]|$)/i.test(h),
    reason: 'xAPI/LRS endpoint requires a live network connection.',
    suggestion: 'Learner statements cannot be sent while offline; consider queueing statements and replaying them on reconnect.'
  }
];

const EMBED_PROVIDERS = [
  { name: 'youtube', domains: ['youtube.com', 'youtube-nocookie.com', 'youtu.be'] },
  { name: 'vimeo', domains: ['vimeo.com'] },
  { name: 'brightcove', domains: ['brightcove.net', 'bcove.video', 'brightcove.com'] },
  { name: 'kaltura', domains: ['kaltura.com'] }
];

/**
 * @param {string} url normalised absolute URL
 * @returns {null|{category:string, service:string, reason:string, impact:string, suggestion:string}}
 */
function classifyUrl(url) {
  let u;
  try { u = new URL(url); } catch (e) { return null; }
  const host = u.hostname.toLowerCase();
  const p = u.pathname;

  for (const s of EMBED_PROVIDERS) {
    if (hostMatches(host, s.domains)) {
      return {
        category: 'embed', service: s.name, impact: 'high',
        reason: `${s.name} video/embed is streamed from the provider and cannot be stored offline.`,
        suggestion: 'Replace with a self-hosted MP4/WebM asset in the course for offline use.'
      };
    }
  }
  for (const s of HOST_SERVICES) {
    if (hostMatches(host, s.domains)) {
      return { category: s.category, service: s.name, reason: s.reason, impact: s.impact, suggestion: s.suggestion };
    }
  }
  // Static assets on arbitrary hosts are never "services".
  if (isDownloadableExt(getExt(url))) return null;
  for (const s of PATTERN_SERVICES) {
    if (s.test(host, p)) {
      return { category: s.category, service: s.name, reason: s.reason, impact: s.impact, suggestion: s.suggestion };
    }
  }
  return null;
}

// Non-URL runtime signals found in JavaScript source.
const SCRIPT_SIGNALS = [
  {
    name: 'scorm', category: 'scorm', impact: 'medium',
    re: /API_1484_11|LMSInitialize|LMSGetValue|\bscorm-api\b|pipwerks\.SCORM/,
    reason: 'SCORM API calls expect an LMS-provided API object.',
    suggestion: 'Completion is not reported to an LMS when the course runs as a standalone PWA.'
  }
];

/**
 * Detect-only scan of JavaScript text for runtime-service signals.
 * @returns {{service:string, category:string, reason:string, impact:string, suggestion:string}[]}
 */
function classifyScript(text) {
  const out = [];
  if (typeof text !== 'string') return out;
  for (const s of SCRIPT_SIGNALS) {
    if (s.re.test(text)) {
      out.push({ service: s.name, category: s.category, reason: s.reason, impact: s.impact, suggestion: s.suggestion });
    }
  }
  return out;
}

module.exports = { classifyUrl, classifyScript, EMBED_PROVIDERS };

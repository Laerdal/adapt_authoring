// Builds the PWA export report (also written into the zip as pwa-report.json).
const REPORT_STATUS = {
  Analyzed: 'analyzed',
  Completed: 'completed',
  CompletedWithWarnings: 'completed_with_warnings',
  Failed: 'failed'
};

// Download outcome -> how it is described in notAvailableOffline
const OUTCOME_INFO = {
  auth_required: { impact: 'medium', reason: 'The server requires authentication (401/403).', suggestion: 'Host the asset publicly or add it to the course assets.' },
  not_found: { impact: 'medium', reason: 'The resource was not found (404/410).', suggestion: 'Fix or remove the broken reference.' },
  too_large: { impact: 'low', reason: 'The resource exceeds the maximum download size.', suggestion: 'Host a smaller version of the file in the course.' },
  timeout: { impact: 'low', reason: 'The download timed out.', suggestion: 'Retry the export or host the asset closer to the authoring server.' },
  blocked_type: { impact: 'low', reason: 'The response content type is not an allowed asset type.', suggestion: 'Check that the URL points directly to the asset file.' },
  ssrf_blocked: { impact: 'high', reason: 'The address is not allowed (private/loopback/link-local or non-http URL).', suggestion: 'Only public http/https hosts can be bundled.' },
  error: { impact: 'medium', reason: 'The download failed.', suggestion: 'Retry the export.' }
};

function foundInLabel(ref) {
  return ref.location ? `${ref.foundIn} (${ref.location})` : ref.foundIn;
}

class ReportBuilder {
  constructor({ courseId, now = () => new Date() } = {}) {
    this.courseId = courseId;
    this.now = now;
    this.downloaded = [];
    this.notAvailable = new Map(); // key = url: one row per address, however many places (or categories) it was found in
    this.services = new Map(); // key service
    this.errors = [];
    this.errorMeta = new Map(); // error message -> { file, ownerId } (content item that owns the reference); internal, not in the report
    this.warnings = [];
    this.app = null; // {name, nameSource, icon:{source, mode}} - export only
    this.totals = { references: 0, downloadable: 0, rewrites: 0, filesRewritten: 0 };
  }

  addDownloaded(entry) {
    this.downloaded.push({
      url: entry.url,
      localPath: entry.localPath,
      bytes: entry.bytes || 0,
      contentType: entry.contentType || '',
      foundIn: entry.foundIn || []
    });
  }

  addNotAvailable({ url, category, reason, foundIn, impact, suggestion }) {
    const key = String(url);
    const existing = this.notAvailable.get(key);
    const list = [].concat(foundIn || []);
    if (existing) {
      list.forEach(f => { if (!existing.foundIn.includes(f)) existing.foundIn.push(f); });
      // the same address found as two kinds of reference is still one problem: keep the more serious impact
      const rank = { low: 0, medium: 1, high: 2 };
      if ((rank[impact] || 0) > (rank[existing.impact] || 0)) {
        existing.impact = impact; existing.reason = reason; existing.category = category;
        if (suggestion) existing.suggestion = suggestion;
        // the place that supplies the category and reason leads, so the shown location matches the shown problem
        existing.foundIn = list.concat(existing.foundIn.filter(f => !list.includes(f)));
      }
      return;
    }
    this.notAvailable.set(key, { url, category, reason, foundIn: list, impact: impact || 'low', suggestion: suggestion || '' });
  }

  addRuntimeService({ service, category, url, foundIn, impact, reason, suggestion }) {
    let s = this.services.get(service);
    if (!s) {
      s = { name: service, category, impact: impact || 'low', reason, suggestion, urls: [], foundIn: [] };
      this.services.set(service, s);
    }
    if (url && !s.urls.includes(url)) s.urls.push(url);
    [].concat(foundIn || []).forEach(f => { if (f && !s.foundIn.includes(f)) s.foundIn.push(f); });
  }

  /**
   * Record a runtime service that the packager switched off in the staged copy.
   * Creates the service entry when the analyzer did not see it.
   */
  markDisabledForOffline(service, detail, category) {
    let s = this.services.get(service);
    if (!s) {
      s = {
        name: service, category: category || 'tracking', impact: 'low',
        reason: 'Configured in the course.', suggestion: '', urls: [], foundIn: []
      };
      this.services.set(service, s);
    }
    s.status = 'disabled for offline';
    if (detail) s.detail = detail;
  }

  addError(message, meta) {
    this.errors.push(message);
    if (meta && meta.ownerId) this.errorMeta.set(message, { file: meta.file || '', ownerId: String(meta.ownerId) });
  }
  addWarning(message) { this.warnings.push(message); }

  /** Record the outcome of a failed download. */
  addDownloadFailure(url, outcome, detail, foundIn) {
    const info = OUTCOME_INFO[outcome] || OUTCOME_INFO.error;
    this.addNotAvailable({
      url,
      category: outcome,
      reason: detail ? `${info.reason} (${detail})` : info.reason,
      foundIn,
      impact: info.impact,
      suggestion: info.suggestion
    });
  }

  build(status) {
    const notAvailableOffline = Array.from(this.notAvailable.values());
    const runtimeServices = Array.from(this.services.values());
    const bytes = this.downloaded.reduce((n, d) => n + (d.bytes || 0), 0);
    return Object.assign({
      courseId: this.courseId,
      generatedAt: this.now().toISOString(),
      status
    }, this.app ? { app: this.app } : {}, {
      summary: {
        totalReferences: this.totals.references,
        downloadable: this.totals.downloadable,
        downloaded: this.downloaded.length,
        bytesDownloaded: bytes,
        notAvailableOffline: notAvailableOffline.length,
        runtimeServices: runtimeServices.length,
        filesRewritten: this.totals.filesRewritten,
        rewrites: this.totals.rewrites,
        errors: this.errors.length,
        warnings: this.warnings.length
      },
      downloaded: this.downloaded,
      notAvailableOffline,
      runtimeServices,
      validation: { errors: this.errors.slice(), warnings: this.warnings.slice() }
    });
  }
}

/**
 * Feed an analyzer result into a report builder: reportable refs -> notAvailableOffline /
 * runtimeServices. Refs with action 'download' are NOT recorded here (see the downloader).
 */
function addAnalysis(builder, analysis) {
  builder.totals.references = analysis.refs.length;
  builder.totals.downloadable = new Set(analysis.refs.filter(r => r.action === 'download').map(r => r.url)).size;
  const runtimeCategories = new Set(['analytics', 'scorm', 'auth', 'ai', 'tracking']);
  for (const ref of analysis.refs) {
    if (ref.action !== 'report' || !ref.report) continue;
    const r = ref.report;
    const where = foundInLabel(ref);
    const detectOnly = ref.kind === 'js';
    builder.addNotAvailable({
      url: ref.url,
      category: runtimeCategories.has(r.category) ? 'runtime-service' : r.category,
      reason: detectOnly ? `${r.reason} (detected in JavaScript; detect-only)` : r.reason,
      foundIn: where,
      impact: detectOnly ? 'low' : r.impact,
      suggestion: r.suggestion
    });
    if (r.service && (runtimeCategories.has(r.category) || r.category === 'embed')) {
      builder.addRuntimeService({
        service: r.service, category: r.category, url: ref.url, foundIn: where,
        impact: r.impact, reason: r.reason, suggestion: r.suggestion
      });
    }
  }
  for (const s of analysis.signals || []) {
    builder.addRuntimeService({
      service: s.service, category: s.category, url: s.url, foundIn: s.foundIn,
      impact: s.impact, reason: s.reason, suggestion: s.suggestion
    });
  }
  (analysis.warnings || []).forEach(w => builder.addWarning(w));
}

module.exports = { ReportBuilder, addAnalysis, REPORT_STATUS, OUTCOME_INFO, foundInLabel };

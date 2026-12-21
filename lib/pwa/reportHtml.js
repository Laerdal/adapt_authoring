// Static HTML rendering of the PWA report (pwa-report.html inside the zip) and the README text.
const fs = require('fs');
const path = require('path');

const esc = (v) => String(v === undefined || v === null ? '' : v)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

function table(headers, rows) {
  if (!rows.length) return '<p><em>None</em></p>';
  return '<table><thead><tr>' + headers.map(h => `<th>${esc(h)}</th>`).join('') + '</tr></thead><tbody>' +
    rows.map(r => '<tr>' + r.map(c => `<td>${c}</td>`).join('') + '</tr>').join('') + '</tbody></table>';
}

function renderReportHtml(report) {
  const s = report.summary || {};
  const na = (report.notAvailableOffline || []).map(n => [
    esc(n.category), `<code>${esc(n.url)}</code>`, esc(n.impact), esc(n.reason), esc(n.suggestion),
    (n.foundIn || []).slice(0, 5).map(esc).join('<br>')
  ]);
  const services = (report.runtimeServices || []).map(r => [
    esc(r.name), esc(r.category), esc(r.status || 'not available offline'), esc(r.impact), esc(r.reason || r.detail || '')
  ]);
  const v = report.validation || { errors: [], warnings: [] };
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>PWA export report</title>
<style>body{font-family:Arial,Helvetica,sans-serif;margin:2rem;color:#222}table{border-collapse:collapse;width:100%;margin-bottom:1.5rem}
th,td{border:1px solid #ccc;padding:.4rem .6rem;text-align:left;vertical-align:top;font-size:.9rem}th{background:#f2f2f2}code{word-break:break-all}</style></head>
<body><h1>PWA export report</h1>
<p>Course <code>${esc(report.courseId)}</code> &middot; ${esc(report.generatedAt)} &middot; status <strong>${esc(report.status)}</strong></p>
<h2>Summary</h2>
${table(['Metric', 'Value'], Object.keys(s).map(k => [esc(k), esc(s[k])]))}
<h2>Not available offline</h2>
${table(['Category', 'URL', 'Impact', 'Reason', 'Suggestion', 'Found in'], na)}
<h2>Runtime services</h2>
${table(['Service', 'Category', 'Status', 'Impact', 'Detail'], services)}
<h2>Errors</h2>${v.errors.length ? '<ul>' + v.errors.map(e => `<li>${esc(e)}</li>`).join('') + '</ul>' : '<p><em>None</em></p>'}
<h2>Warnings</h2>${v.warnings.length ? '<ul>' + v.warnings.map(e => `<li>${esc(e)}</li>`).join('') + '</ul>' : '<p><em>None</em></p>'}
<h2>Downloaded assets</h2>
${table(['URL', 'Local path', 'Bytes'], (report.downloaded || []).map(d => [`<code>${esc(d.url)}</code>`, esc(d.localPath), esc(d.bytes)]))}
</body></html>`;
}

function readmeText(appName) {
  const text = fs.readFileSync(path.join(__dirname, 'templates', 'README-offline.txt'), 'utf8');
  // insert below the "=====" underline of the title (the file may have CRLF line endings)
  return appName ? text.replace(/^(=+)(\r?\n)/m, (m, line, eol) => `${line}${eol}App name: ${appName}${eol}`) : text;
}

module.exports = { renderReportHtml, readmeText, esc };

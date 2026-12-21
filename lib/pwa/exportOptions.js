// Normalises the JSON body of POST /api/pwa/export/:courseid. Absent fields keep the previous behaviour.
const { sanitizeAppName, parseIconDataUrl } = require('./appIdentity');

/**
 * @param {object} [body] parsed JSON body
 * @returns {{appName: string|null, icon: object|null, acknowledgeWarnings: boolean}}
 * @throws {PwaError} PWA_BAD_APP_NAME | PWA_ICON_INVALID
 */
function parseExportBody(body) {
  const b = body && typeof body === 'object' ? body : {};
  return {
    appName: sanitizeAppName(b.appName),
    icon: parseIconDataUrl(b.iconDataUrl),
    acknowledgeWarnings: b.acknowledgeWarnings === true
  };
}

module.exports = { parseExportBody };

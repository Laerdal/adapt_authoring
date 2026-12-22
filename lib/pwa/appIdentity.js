// Validation of the optional "app identity" the user can choose for the PWA: the app name and the
// app icon (uploaded as a data URL). Pure functions, no native modules: the icon is verified by its
// magic bytes and its pixel size is read from the image header, so this also works when `sharp`
// cannot be loaded in the server process.
const { PwaError } = require('./pwaError');

const MAX_APP_NAME_LENGTH = 45;
const MAX_ICON_BYTES = 2 * 1024 * 1024; // decoded
const MIN_ICON_SIZE = 192;
const DATA_URL_RE = /^data:image\/(png|jpe?g|webp);base64,([A-Za-z0-9+/]+={0,2})$/i;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * Normalise the app name: strips HTML tags, angle brackets, control and bidi-override characters,
 * collapses whitespace. `undefined`/`null` mean "not provided" (returns null).
 * @throws {PwaError} PWA_BAD_APP_NAME when not a string, empty after sanitising or longer than 45 characters
 */
function sanitizeAppName(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new PwaError('PWA_BAD_APP_NAME', 'appName must be a string');
  const clean = value
    .replace(/<[^>]*>/g, ' ')
    .replace(/[<>]/g, '')
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const length = Array.from(clean).length;
  if (length < 1) throw new PwaError('PWA_BAD_APP_NAME', 'appName must not be empty');
  if (length > MAX_APP_NAME_LENGTH) {
    throw new PwaError('PWA_BAD_APP_NAME', `appName must be at most ${MAX_APP_NAME_LENGTH} characters (got ${length})`);
  }
  return clean;
}

function detectFormat(buf) {
  if (buf.length >= 8 && buf.slice(0, 8).equals(PNG_SIGNATURE)) return 'png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}

function pngDimensions(buf) {
  if (buf.length < 24 || buf.toString('latin1', 12, 16) !== 'IHDR') return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function jpegDimensions(buf) {
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i++; continue; }
    const marker = buf[i + 1];
    if (marker === 0xff) { i++; continue; }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
    const length = buf.readUInt16BE(i + 2);
    // SOF0..SOF15 except DHT (c4), JPG (c8), DAC (cc)
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    i += 2 + length;
  }
  return null;
}

function webpDimensions(buf) {
  const chunk = buf.toString('latin1', 12, 16);
  if (chunk === 'VP8X' && buf.length >= 30) {
    return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
  }
  if (chunk === 'VP8L' && buf.length >= 25 && buf[20] === 0x2f) {
    const bits = buf.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  if (chunk === 'VP8 ' && buf.length >= 30 && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
    return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
  }
  return null;
}

const DIMENSIONS = { png: pngDimensions, jpeg: jpegDimensions, webp: webpDimensions };

/**
 * Validate an uploaded icon data URL. The declared MIME type is only used to find the payload; the real
 * type is decided from the magic bytes.
 * @returns {null | {buffer: Buffer, format: 'png'|'jpeg'|'webp', width: number, height: number}} null when not provided
 * @throws {PwaError} PWA_ICON_INVALID
 */
function parseIconDataUrl(value) {
  if (value === undefined || value === null) return null;
  const invalid = message => new PwaError('PWA_ICON_INVALID', message);
  if (typeof value !== 'string') throw invalid('iconDataUrl must be a data URL string');
  // cheap length guard before running the regex / decoding (base64 is ~4/3 of the decoded size)
  if (value.length > Math.ceil(MAX_ICON_BYTES * 4 / 3) + 128) {
    throw invalid(`The icon is too large (maximum ${MAX_ICON_BYTES / 1048576} MB)`);
  }
  const match = DATA_URL_RE.exec(value.trim());
  if (!match) throw invalid('The icon must be a PNG, JPEG or WebP image sent as a base64 data URL');
  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length > MAX_ICON_BYTES) throw invalid(`The icon is too large (maximum ${MAX_ICON_BYTES / 1048576} MB)`);
  const format = detectFormat(buffer);
  if (!format) throw invalid('The icon is not a valid PNG, JPEG or WebP image');
  let size = null;
  try { size = DIMENSIONS[format](buffer); } catch (e) { size = null; }
  if (!size || !size.width || !size.height) throw invalid('The icon image is corrupt: its size could not be read');
  if (size.width !== size.height) {
    throw invalid(`The icon must be square (it is ${size.width}x${size.height} pixels)`);
  }
  if (size.width < MIN_ICON_SIZE) {
    throw invalid(`The icon must be at least ${MIN_ICON_SIZE}x${MIN_ICON_SIZE} pixels (it is ${size.width}x${size.height})`);
  }
  return { buffer, format, width: size.width, height: size.height };
}

module.exports = { sanitizeAppName, parseIconDataUrl, detectFormat, MAX_APP_NAME_LENGTH, MAX_ICON_BYTES, MIN_ICON_SIZE };

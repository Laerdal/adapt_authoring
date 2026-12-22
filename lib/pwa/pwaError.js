// Error type shared by the PWA modules. `code` is part of the API contract (see routes.js).
class PwaError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = 'PwaError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

module.exports = { PwaError };

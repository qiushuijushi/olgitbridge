// Keep the stock CE settings (including environment-based configuration).
const settings = require('/etc/overleaf/settings.js');

// The bundled multipart parser reports "limit" on equality.
module.exports = { ...settings, maxUploadSize: 128 * 1024 * 1024 + 1 };

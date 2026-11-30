const axios = require('axios');
const { CookieJar } = require('tough-cookie');
const { wrapper } = require('axios-cookiejar-support');
const { limits } = require('../files');

module.exports = function client() {
    return wrapper(axios.create({ jar: new CookieJar(), timeout: 20000,
        maxContentLength: limits.total, maxBodyLength: limits.file + 65536, proxy: false }));
};

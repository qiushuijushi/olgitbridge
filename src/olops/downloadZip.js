const getWithBackoff = require('./getWithBackoff');
const { limits } = require('../files');

module.exports = async function downloadZip(client, server, id) {
    const response = await getWithBackoff(client, server + '/Project/' + id + '/download/zip',
        { responseType: 'arraybuffer', maxContentLength: limits.download, timeout: 180000 });
    return response.data;
};

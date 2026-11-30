const getWithBackoff = require('./getWithBackoff');

module.exports = async function downloadZip(client, server, id) {
    const response = await getWithBackoff(client, server + '/Project/' + id + '/download/zip',
        { responseType: 'arraybuffer' });
    return response.data;
};

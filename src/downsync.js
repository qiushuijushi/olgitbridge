const olops = require('./olops');
const { readZip } = require('./files');

module.exports = async function download(client, server, id) {
    return readZip(await olops.downloadZip(client, server, id));
};

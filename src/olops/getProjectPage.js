const csrf = require('./csrf');
const getWithBackoff = require('./getWithBackoff');
module.exports = async function getProjectPage(client, server) {
    const page = await getWithBackoff(client, server + '/project/');
    client.defaults.headers.common['x-csrf-token'] = csrf(page.data);
};

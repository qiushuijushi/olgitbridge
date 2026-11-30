const csrf = require('./csrf');
module.exports = async function getProjectPage(client, server) {
    const page = await client.get(server + '/project/');
    client.defaults.headers.common['x-csrf-token'] = csrf(page.data);
};

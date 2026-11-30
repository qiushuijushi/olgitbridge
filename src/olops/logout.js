const csrf = require('./csrf');
module.exports = async function logout(client, server) {
    const page = await client.get(server + '/project');
    await client.post(server + '/logout', { _csrf: csrf(page.data) });
};

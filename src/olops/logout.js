const getProjectPage = require('./getProjectPage');
module.exports = async function logout(client, server) {
    const headers = client.defaults.headers.common;
    if (headers['x-csrf-token']) {
        try {
            await client.post(server + '/logout', { _csrf: headers['x-csrf-token'] });
            return;
        } catch (e) {
            if (e.response?.status !== 403) throw e;
        }
    }
    await getProjectPage(client, server);
    await client.post(server + '/logout', { _csrf: headers['x-csrf-token'] });
};

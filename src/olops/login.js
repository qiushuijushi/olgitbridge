const csrf = require('./csrf');
module.exports = async function login(client, server, email, password) {
    const page = await client.get(server + '/login');
    const res = await client.post(server + '/login', { _csrf: csrf(page.data), email, password });
    if (res.data?.message || !res.data?.redir || res.data.redir.startsWith('/login')) {
        throw Object.assign(new Error('Login rejected'), { status: 401 });
    }
};

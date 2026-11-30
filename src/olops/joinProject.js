const io = require('../../lib/socket.io-client/lib/io');

module.exports = async function joinProject(client, server, id) {
    const controller = new AbortController();
    const signals = [controller.signal, AbortSignal.timeout(15000)];
    if (client.defaults.signal) signals.push(client.defaults.signal);
    const signal = AbortSignal.any(signals);
    const socket = io.connect(server, {
        withCredentials: true, cookie: client.defaults.jar.getCookieStringSync(server),
        query: 'projectId=' + encodeURIComponent(id), transports: ['websocket'],
        'force new connection': true, 'auto connect': false, reconnect: false,
        handshakeRequest: async url => {
            const { data } = await client.get(url, { signal, maxRedirects: 0, maxContentLength: 4096 });
            if (typeof data !== 'string' || !/^[^:]+:\d+:\d+:[\w,-]+$/.test(data)) {
                throw new Error('Invalid realtime handshake');
            }
            signal.throwIfAborted();
            return data;
        },
    });
    let fail;
    try {
        return await new Promise((resolve, reject) => {
            fail = () => reject(new Error('Overleaf realtime connection failed'));
            signal.throwIfAborted();
            signal.addEventListener('abort', fail, { once: true });
            socket.on('joinProjectResponse', response => {
                if (!response?.project?.rootFolder?.[0]) return fail();
                client.olPermissionsLevel = response.permissionsLevel;
                resolve(response.project);
            });
            socket.on('connectionRejected', () => reject(Object.assign(new Error('Project rejected'), { status: 403 })));
            socket.on('connect_failed', fail);
            socket.on('error', fail);
            socket.socket.connect();
        });
    } finally {
        signal.removeEventListener('abort', fail);
        controller.abort();
        socket.disconnect();
    }
};

const { setTimeout: delay } = require('node:timers/promises');

module.exports = async function downloadZip(client, server, id) {
    for (let attempt = 0; ; attempt++) {
        try {
            const res = await client.get(server + '/Project/' + id + '/download/zip',
                { responseType: 'arraybuffer' });
            return res.data;
        } catch (e) {
            if (e.response?.status !== 429 || attempt === 2) throw e;
            const seconds = Number(e.response.headers['retry-after']);
            // CE 6.1.2 uses a 60-second window and can omit Retry-After.
            const wait = seconds > 0 && seconds <= 120 ? seconds : 61;
            await delay(wait * 1000, undefined, { signal: client.defaults.signal });
        }
    }
};

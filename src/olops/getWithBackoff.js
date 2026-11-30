const { setTimeout: delay } = require('node:timers/promises');

module.exports = async function getWithBackoff(client, url, options) {
    for (let attempt = 0; ; attempt++) {
        try {
            return await client.get(url, options);
        } catch (e) {
            if (e.response?.status !== 429 || attempt === 2) throw e;
            const seconds = Number(e.response.headers['retry-after']);
            // CE 6.1.2 uses a 60-second window and can omit Retry-After.
            const wait = seconds > 0 && seconds <= 120 ? seconds : 61;
            await delay(wait * 1000, undefined, { signal: client.defaults.signal });
        }
    }
};

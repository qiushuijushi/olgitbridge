// FIFO lock with cancellable waiters. Idle keys are removed after the last release.
module.exports = class KeyedLock {
    constructor() { this.keys = new Map(); }
    async run(key, signal, work) {
        signal.throwIfAborted();
        let queue = this.keys.get(key);
        if (queue) {
            await new Promise((resolve, reject) => {
                const next = () => { signal.removeEventListener('abort', abort); resolve(); };
                const abort = () => {
                    queue.splice(queue.indexOf(next), 1);
                    reject(signal.reason);
                };
                queue.push(next);
                signal.addEventListener('abort', abort, { once: true });
            });
        } else {
            queue = [];
            this.keys.set(key, queue);
        }
        try { signal.throwIfAborted(); return await work(); }
        finally {
            if (queue.length) queue.shift()();
            else this.keys.delete(key);
        }
    }
};

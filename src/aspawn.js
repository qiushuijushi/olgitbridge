const { spawn } = require('node:child_process');
const { AsyncLocalStorage } = require('node:async_hooks');
const { limits, readLimited } = require('./files');
const requests = new AsyncLocalStorage();

module.exports = async function gitProcess(args, cwd, input, options = {}) {
    const signal = requests.getStore();
    signal?.throwIfAborted();
    const group = process.platform !== 'win32' && !process.env.GIT_QUARANTINE_PATH;
    const proc = spawn('git', args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
        stdio: ['pipe', 'pipe', 'ignore'], detached: group });
    function stop() {
        if (!proc.pid || proc.exitCode !== null || proc.signalCode !== null) return;
        try {
            if (group) process.kill(-proc.pid, 'SIGKILL');
            else proc.kill('SIGKILL');
        } catch (e) { if (e.code !== 'ESRCH') throw e; }
    }
    const timer = setTimeout(stop, options.timeout || 90000);
    signal?.addEventListener('abort', stop, { once: true });
    const done = new Promise((resolve, reject) => {
        proc.once('error', reject);
        proc.once('close', (code, signal) => resolve({ code, signal }));
    });
    proc.stdin.on('error', () => {}); // Git can reject a request before consuming stdin.
    proc.stdin.end(input);
    try {
        const [output, { code, signal }] = await Promise.all([
            readLimited(proc.stdout, options.max || limits.rpc), done,
        ]);
        if (code !== 0 && !(options.allowOne && code === 1)) {
            throw new Error('Git ' + (signal ? 'terminated' : 'exited with ' + code));
        }
        return { code, output };
    } finally {
        signal?.removeEventListener('abort', stop);
        clearTimeout(timer);
        stop();
        await done.catch(() => {});
    }
};
module.exports.withSignal = (signal, work) => requests.run(signal, work);

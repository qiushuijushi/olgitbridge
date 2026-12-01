const fs = require('node:fs/promises');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');
const { promisify } = require('node:util');
const { finished } = require('node:stream/promises');
const { gunzip } = require('node:zlib');
const config = require('../config');
const olops = require('./olops');
const { limits, readLimited, utf8 } = require('./files');
const { handleGit } = require('./transaction');
const { withSignal } = require('./aspawn');
const KeyedLock = require('./semaphore');

function credentials(header) {
    const match = /^Basic ([a-z0-9+/]+={0,2})$/i.exec(header || '');
    if (match) {
        let data;
        try { data = utf8.decode(Buffer.from(match[1], 'base64')); } catch { data = ''; }
        const split = data.indexOf(':');
        if (split > 0 && split < data.length - 1) return [data.slice(0, split), data.slice(split + 1)];
    }
    throw Object.assign(new Error('Authentication required'), { status: 401 });
}

async function start(settings = config) {
    const users = new KeyedLock();
    const projects = new KeyedLock();
    const base = settings.baseDir;
    const repos = settings.reposDir || path.join(base, 'repos');
    const state = path.join(base, 'transactions');
    for (const dir of [repos, state]) await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    await fs.access(path.resolve(__dirname, '../hooks/pre-receive'), fs.constants.X_OK);
    let active = 0;
    let sequence = 0;
    async function serve(req, res) {
        const count = ++sequence;
        const abort = new AbortController();
        // A large clone or a write spanning CE rate-limit windows may take several minutes.
        // The HTTP listener also enforces a separate timeout for incoming request bodies.
        const timer = setTimeout(() => abort.abort(), 15 * 60000);
        const onClose = () => { if (!res.writableEnded) abort.abort(); };
        res.once('close', onClose);
        const onAbort = () => { if (!res.writableFinished) res.destroy(); };
        abort.signal.addEventListener('abort', onAbort, { once: true });
        active++;
        try {
            // Requests buffer a project snapshot. Include clients still draining a large pack.
            if (active > 2) throw Object.assign(new Error('Busy'), { status: 503 });
            const advertise = req.method === 'GET';
            const match = advertise
                ? /^\/([a-f0-9]{24})(?:\.git)?\/info\/refs\?service=git-(upload-pack|receive-pack)$/.exec(req.url)
                : req.method === 'POST' && /^\/([a-f0-9]{24})(?:\.git)?\/git-(upload-pack|receive-pack)$/.exec(req.url);
            if (!match) throw Object.assign(new Error('Invalid Git route'), { status: 400 });
            const [, id, service] = match;
            const [email, password] = credentials(req.headers.authorization);
            if (!advertise && req.headers['content-type'] !== 'application/x-git-' + service + '-request') {
                throw Object.assign(new Error('Invalid content type'), { status: 415 });
            }
            const signal = abort.signal;
            const output = await users.run(email.toLowerCase(), signal, async () => {
                const client = olops.client();
                client.count = count;
                client.defaults.signal = signal;
                let loggedIn = false;
                try {
                    await olops.login(client, settings.olServer, email, password);
                    loggedIn = true;
                    await olops.getProjectPage(client, settings.olServer);
                    let body;
                    if (!advertise) {
                        const encoding = req.headers['content-encoding'];
                        if (encoding && !['gzip', 'identity'].includes(encoding)) {
                            throw Object.assign(new Error('Invalid encoding'), { status: 415 });
                        }
                        body = await readLimited(req, limits.rpc);
                        if (encoding === 'gzip') body = await promisify(gunzip)(body, { maxOutputLength: limits.rpc });
                    }
                    return await projects.run(id, signal, () => withSignal(signal, () => handleGit({
                        client, server: settings.olServer, id, repos, state, service, advertise, body, signal,
                    })));
                } finally {
                    if (loggedIn) {
                        client.defaults.signal = AbortSignal.timeout(5000);
                        try { await olops.logout(client, settings.olServer); }
                        catch { console.warn(count, 'Overleaf logout failed'); }
                    }
                }
            });
            res.setHeader('Cache-Control', 'no-store');
            res.setHeader('Content-Type', 'application/x-git-' + service + (advertise ? '-advertisement' : '-result'));
            res.end(output);
            await finished(res, { cleanup: true });
        } catch (e) {
            const upstream = e.status || e.response?.status;
            const status = [400, 401, 403, 404, 409, 413, 415, 422, 429, 503].includes(upstream) ? upstream : 502;
            console.warn(count, 'Request failed', status);
            if (!res.destroyed && !res.headersSent) {
                if (status === 401) res.setHeader('WWW-Authenticate', 'Basic realm="olgitbridge"');
                res.setHeader('X-Request-Id', String(count));
                res.writeHead(status, { 'Cache-Control': 'no-store' });
                const message = status === 409 ? 'Web content differs; check the project transaction before retrying.'
                    : status === 422 ? 'Overleaf cannot accept this write. Check file names and path lengths.'
                    : status === 503 ? 'Bridge busy or a project transaction requires recovery.'
                    : http.STATUS_CODES[status];
                res.end(message + '\n');
            }
        } finally {
            clearTimeout(timer);
            res.removeListener('close', onClose);
            active--;
        }
    }
    const listener = settings.ssl.enable ? https.createServer({
        key: await fs.readFile(settings.ssl.key), cert: await fs.readFile(settings.ssl.cert),
    }, serve) : http.createServer(serve);
    listener.requestTimeout = 15 * 60000;
    await new Promise((resolve, reject) => listener.once('error', reject).listen(settings.port, resolve));
    if (settings.forward.enable) {
        const redirect = http.createServer((req, res) => {
            res.writeHead(307, { Location: settings.forward.target + req.url });
            res.end();
        }).listen(settings.forward.port);
        listener.once('close', () => redirect.close());
    }
    return listener;
}
module.exports = { start, credentials };
if (require.main === module) start().then(listener => {
    console.log('Bridge listening on', listener.address().port);
    const stop = () => listener.close();
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
})
    .catch(() => { console.error('Bridge startup failed'); process.exitCode = 1; });

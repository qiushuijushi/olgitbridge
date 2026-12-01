const fs = require('node:fs/promises');
const path = require('node:path');
const { git, filesAt, head, snapshot, master, receiveOptions } = require('./git');
const { limits, sameFiles } = require('./files');
const download = require('./downsync');
const { upsync, writableTree, validateWrites, conflict } = require('./upsync');

async function exists(file) {
    try { await fs.access(file); return true; }
    catch (e) { if (e.code === 'ENOENT') return false; throw e; }
}
async function publish(repo, pending, before, after) {
    const actual = await head(repo);
    if (actual === after) return;
    if (actual !== before) throw conflict();
    await git(repo, ['fetch', '--no-tags', '--no-write-fetch-head', path.join(pending, 'repo'), master]);
    await git(repo, ['update-ref', master, after, before]);
}
async function retire(pending) {
    // A crash during recursive cleanup must not leave a half-deleted journal
    // at the path used to decide if the next request may proceed.
    const retired = await fs.mkdtemp(pending + '.done-');
    await fs.rename(pending, path.join(retired, 'completed'));
    await fs.rm(retired, { recursive: true });
}
function checkReceiveCommands(body) {
    // Protocol v0 sends command pkt-lines, a flush, then pack data. Native Git
    // can report mixed success for multiple refs; this bridge publishes one ref.
    const header = body.subarray(0, 4).toString('ascii');
    if (header === '0000' && body.length === 4) return;
    const size = Number.parseInt(header, 16);
    if (!/^[0-9a-fA-F]{4}$/.test(header) || size < 5 || size > 65520 ||
        body.subarray(size, size + 4).toString('ascii') !== '0000') {
        throw Object.assign(new Error('Expected one Git reference command'), { status: 400 });
    }
}
async function handleGit({ client, server, id, repos, state, service, advertise, body, signal }) {
    // Authorize even on cache hits and before revealing a pending transaction.
    const web = await download(client, server, id);
    const writing = service === 'receive-pack';
    const tree = writing ? await writableTree(client, server, id) : null;
    if (writing && !advertise) checkReceiveCommands(body);
    signal.throwIfAborted();
    const repo = path.join(repos, id);
    const pending = path.join(state, id + '.pending');
    if (await exists(pending)) {
        if (!writing) throw Object.assign(new Error('Project needs write recovery'), { status: 503 });
        const { before, after } = JSON.parse(await fs.readFile(path.join(pending, 'transaction.json'), 'utf8'));
        if (await head(repo) !== after) {
            const files = await filesAt(path.join(pending, 'repo'), after);
            if (!sameFiles(web, files)) throw conflict();
            await publish(repo, pending, before, after);
        }
        await retire(pending);
    }
    if (!await exists(repo)) {
        const temp = await fs.mkdtemp(path.join(repos, '.init-'));
        try {
            await git(temp, ['init', '--bare', '--initial-branch=master']);
            await fs.rename(temp, repo);
        } finally { await fs.rm(temp, { recursive: true, force: true }); }
    }
    let before = await head(repo);
    const previous = before ? await filesAt(repo, before) : new Map();
    if (!before || !sameFiles(web, previous)) before = await snapshot(repo, before, web, previous);
    for (const file of web.values()) delete file.data;
    signal.throwIfAborted();

    const args = writing ? [...receiveOptions] : [];
    args.push('-c', 'transfer.hideRefs=refs/', '-c', 'transfer.hideRefs=!refs/heads/master',
        service, '--stateless-rpc');
    if (advertise) {
        const refs = await git(repo, [...args, '--advertise-refs', '.']);
        const line = '# service=git-' + service + '\n';
        return Buffer.concat([Buffer.from((4 + line.length).toString(16).padStart(4, '0') + line + '0000'), refs]);
    }
    if (!writing) return git(repo, [...args, '.'], body, { max: limits.download, timeout: 10 * 60000 });

    // Git produces report-status/sideband itself. Hold its entire response
    // until the web writes are confirmed and the public ref is published.
    const temp = await fs.mkdtemp(path.join(state, id + '.stage-'));
    try {
        const staged = path.join(temp, 'repo');
        await git(temp, ['clone', '--bare', '--shared', '--single-branch', '--no-tags', '-b', 'master', repo, staged]);
        const response = await git(staged, [...args, '.'], body);
        const after = await head(staged);
        if (after === before) return response; // Includes a native Git hook rejection.
        const target = await filesAt(staged, after);
        validateWrites(web, target, tree);
        if (!sameFiles(web, await download(client, server, id))) throw conflict();
        signal.throwIfAborted();
        await fs.writeFile(path.join(temp, 'transaction.json'), JSON.stringify({ before, after }) + '\n',
            { flag: 'wx', mode: 0o600, flush: true });
        await fs.rename(temp, pending);
        let attemptedWrite = false;
        try {
            await upsync(client, server, id, path.join(pending, 'repo'), web, target,
                () => { attemptedWrite = true; });
        } catch (e) {
            // A failed precondition before the first upstream mutation needs
            // no manual recovery. A request with an uncertain outcome does.
            if (!attemptedWrite) await retire(pending);
            throw e;
        }
        await publish(repo, pending, before, after);
        await retire(pending);
        return response;
    } finally {
        // After the rename only pending owns the staged objects; keep those on failure.
        await fs.rm(temp, { recursive: true, force: true });
    }
}
module.exports = { handleGit };

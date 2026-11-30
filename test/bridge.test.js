const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const run = promisify(execFile);
const { start, credentials } = require('../src/server');
const { validPath, readZip } = require('../src/files');
const olops = require('../src/olops');
const KeyedLock = require('../src/semaphore');
const { withSignal } = require('../src/aspawn');
const { git } = require('../src/git');
const { validateWrites } = require('../src/upsync');

test('CE write preflight distinguishes upload, folder and full path limits', () => {
    const file = { oid: 'blob' };
    const check = (name, tree = new Map()) =>
        validateWrites(new Map(), new Map([[name, file]]), tree);
    check('a'.repeat(150));
    check('d'.repeat(149) + '/文.tex');
    check('__proto__/constructor');
    for (const name of ['x'.repeat(151), 'd'.repeat(150) + '/x', ' leading.tex',
        'prototype', 'x*/f', '😀.tex', Array(9).fill('a'.repeat(125)).join('/')]) {
        assert.throws(() => check(name), { status: 422 });
    }
    check('d'.repeat(150) + '/x', new Map([['d'.repeat(150), { type: 'folder' }]]));
    assert.throws(() => check('folder', new Map([['folder', { type: 'folder' }]])), { status: 409 });
});

test('Basic password delimiters and project path policy', () => {
    const header = 'Basic ' + Buffer.from('owner:p:ass').toString('base64');
    assert.deepEqual(credentials(header), ['owner', 'p:ass']);
    assert.throws(() => credentials('Bearer token'));
    for (const name of ['../name', 'a/.git/config', 'sub/.gitmodules', 'C:\\name', '/name', 'a//b']) {
        assert.throws(() => validPath(name));
    }
    assert.equal(validPath('论文/__proto__/图 1.pdf'), '论文/__proto__/图 1.pdf');
});

test('cancelled queue entries do not hold or release another request’s lock', async () => {
    const lock = new KeyedLock();
    const controller = new AbortController();
    let unblock;
    const first = lock.run('p', controller.signal, () => new Promise(resolve => { unblock = resolve; }));
    const waiter = new AbortController();
    const cancelled = lock.run('p', waiter.signal, () => assert.fail());
    waiter.abort();
    await assert.rejects(cancelled);
    unblock();
    await first;
    await lock.run('p', controller.signal, () => {});
    assert.equal(lock.keys.size, 0);
});

test('read-only CE ZIP download respects Retry-After and cancellation', async () => {
    const controller = new AbortController();
    const limited = Object.assign(new Error('limited'), { response: { status: 429, headers: { 'retry-after': '0.01' } } });
    let calls = 0;
    const client = { defaults: { signal: controller.signal }, get: async () => {
        if (++calls === 1) throw limited;
        return { data: Buffer.from('ok') };
    } };
    assert.deepEqual(await olops.downloadZip(client, 'http://mock.invalid', 'p'), Buffer.from('ok'));
    assert.equal(calls, 2);
    client.get = async () => { throw limited; };
    controller.abort();
    await assert.rejects(olops.downloadZip(client, 'http://mock.invalid', 'p'), { name: 'AbortError' });
});

test('cancelled Git request and failed Git process settle', async () => {
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(withSignal(controller.signal, () => git('.', ['--version'])), { name: 'AbortError' });
    await assert.rejects(git('.', ['rev-parse', '--verify', 'refs/heads/missing-bridge-test-ref']));
});

test('session reuses its own CSRF token; stale tokens refresh once on explicit rejection', async () => {
    const tokens = [];
    let gets = 0;
    const client = {
        defaults: { headers: { common: {} } },
        get: async () => {
            if (++gets === 1) throw Object.assign(new Error('limited'), { response: { status: 429, headers: { 'retry-after': '0.01' } } });
            return { data: '<meta name="ol-csrfToken" content="fresh">' };
        },
        post: async (url, body) => {
            tokens.push(body._csrf);
            if (body._csrf === 'expired') throw Object.assign(new Error(), { response: { status: 403 } });
        },
    };
    await olops.getProjectPage(client, 'http://test.invalid');
    await olops.logout(client, 'http://test.invalid');
    assert.equal(gets, 2);
    client.defaults.headers.common['x-csrf-token'] = 'expired';
    await olops.logout(client, 'http://test.invalid');
    assert.deepEqual(tokens, ['fresh', 'expired', 'fresh']);
    assert.equal(gets, 3);
    client.post = async () => { throw new Error('Connection lost'); };
    await assert.rejects(olops.logout(client, 'http://test.invalid'), /Connection lost/);
    assert.equal(gets, 3);
});

test('real smart HTTP client against a simulated CE project', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bridge-regression-'));
    const web = path.join(dir, 'web');
    const copy = path.join(dir, 'client');
    const data = path.join(dir, 'data');
    const id = 'a'.repeat(24);
    const config = { baseDir: data, olServer: 'http://mock.invalid', port: 0,
        ssl: { enable: false }, forward: { enable: false } };
    const header = 'Basic ' + Buffer.from('owner:pass:word').toString('base64');
    const cli = async (cwd, ...args) => (await run('git', [
        '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
        '-c', 'http.extraHeader=Authorization: ' + header, ...args,
    ], { cwd, encoding: 'buffer', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, timeout: 25000 })).stdout;
    await fs.mkdir(web);
    await cli(web, 'init', '-b', 'master');
    await fs.writeFile(path.join(web, 'main.tex'), 'initial\n');
    let access = true;
    let permission = 'owner';
    let badZip = false;
    let badLogout = false;
    let failName;
    let editDuringUpload = false;
    let prewriteFailure = false;
    let failConfirmation = false;
    const names = new Map();
    function entity(name) {
        const key = createHash('sha256').update(name).digest('hex').slice(0, 24);
        names.set(key, name);
        return key;
    }
    async function folder(name) {
        const node = { _id: entity(name), name: path.basename(name), docs: [], fileRefs: [], folders: [] };
        for (const item of await fs.readdir(path.join(web, name), { withFileTypes: true })) {
            if (item.name === '.git') continue;
            const key = path.join(name, item.name);
            if (item.isDirectory()) node.folders.push(await folder(key));
            else node.docs.push({ _id: entity(key), name: item.name });
        }
        return node;
    }
    t.mock.method(olops, 'login', async (c, url, email, pass) => {
        if (!['owner', 'editor'].includes(email) || pass !== 'pass:word') throw Object.assign(new Error(), { status: 401 });
    });
    t.mock.method(olops, 'logout', async () => { if (badLogout) throw new Error('Test logout failure'); });
    t.mock.method(olops, 'getProjectPage', async () => {});
    t.mock.method(olops, 'downloadZip', async () => {
        if (!access) throw Object.assign(new Error(), { status: 403 });
        if (badZip) return Buffer.from('incomplete');
        await cli(web, 'add', '-A');
        const tree = (await cli(web, 'write-tree')).toString().trim();
        return cli(web, 'archive', '--format=zip', tree);
    });
    t.mock.method(olops, 'joinProject', async c => {
        if (prewriteFailure) {
            const journal = path.join(data, 'transactions', id + '.pending', 'transaction.json');
            if (await fs.stat(journal).catch(() => null)) throw new Error('Pre-write disconnect');
        }
        c.olPermissionsLevel = permission;
        return { rootFolder: [await folder('')] };
    });
    t.mock.method(olops, 'upload', async (c, url, project, parent, name, bytes) => {
        if (name === failName) throw new Error('Simulated CE interruption');
        await fs.writeFile(path.join(web, names.get(parent), name), bytes);
        if (failConfirmation) badZip = true;
        if (editDuringUpload) {
            editDuringUpload = false;
            await fs.writeFile(path.join(web, 'browser.tex'), 'concurrent\n');
        }
    });
    t.mock.method(olops, 'remove', async (c, url, project, type, key) => {
        const dest = path.join(web, names.get(key));
        if (type === 'folder') await fs.rmdir(dest);
        else await fs.unlink(dest);
    });
    t.mock.method(olops, 'addFolder', async (c, url, project, parent, name) => {
        await fs.mkdir(path.join(web, names.get(parent), name));
    });
    let listener = await start(config);
    const url = () => 'http://127.0.0.1:' + listener.address().port + '/' + id;
    const close = () => new Promise(resolve => listener.close(resolve));
    t.after(async () => { await close(); await fs.rm(dir, { recursive: true, force: true }); });
    const rpc = async service => (await fetch(url() + '/info/refs?service=git-' + service + '-pack',
        { headers: { Authorization: header } })).status;
    const remoteHead = async () => (await cli(path.join(data, 'repos', id), 'rev-parse', 'master')).toString();
    const commit = async message => { await cli(copy, 'add', '-A'); await cli(copy, 'commit', '-m', message); };
    await t.test('concurrent first readers initialize once; bad login does not retain the user lock', async () => {
        const auth = value => ({ headers: { Authorization: 'Basic ' + Buffer.from(value).toString('base64') } });
        const refs = url() + '/info/refs?service=git-upload-pack';
        assert.equal((await fetch(refs, auth('owner:wrong'))).status, 401);
        const results = await Promise.all(['owner:pass:word', 'editor:pass:word'].map(value => fetch(refs, auth(value))));
        assert.deepEqual(results.map(r => r.status), [200, 200]);
        assert.deepEqual(await results[0].text(), await results[1].text());
    });
    await t.test('clone, live read permission and malformed upstream ZIP', async () => {
        await cli(dir, 'clone', url() + '.git', copy);
        assert.equal(await fs.readFile(path.join(copy, 'main.tex'), 'utf8'), 'initial\n');
        const original = await remoteHead();
        access = false;
        assert.equal(await rpc('upload'), 403);
        access = true; badZip = true;
        assert.equal(await rpc('upload'), 502);
        assert.equal(await remoteHead(), original);
        badZip = false;
        badLogout = true;
        assert.equal(await rpc('upload'), 200);
        badLogout = false;
        assert.equal(await rpc('upload'), 200);
    });
    await t.test('viewer, reviewer and unknown roles cannot push; editor can', async () => {
        for (permission of ['readOnly', 'review', undefined]) {
            assert.equal(await rpc('receive'), 403);
            const r = await fetch(url() + '/git-receive-pack', { method: 'POST', headers: {
                Authorization: header, 'Content-Type': 'application/x-git-receive-pack-request' }, body: '0000' });
            assert.equal(r.status, 403);
        }
        permission = 'readAndWrite';
        await fs.mkdir(path.join(copy, 'fig'));
        await fs.writeFile(path.join(copy, 'fig', 'plot.bin'), Buffer.from([0, 1, 255]));
        await commit('add figure');
        await cli(copy, 'push', 'origin', 'master');
        assert.deepEqual(await fs.readFile(path.join(web, 'fig', 'plot.bin')), Buffer.from([0, 1, 255]));
        await fs.rm(path.join(copy, 'fig'), { recursive: true });
        await commit('remove figure');
        await cli(copy, 'push', 'origin', 'master');
        await assert.rejects(fs.stat(path.join(web, 'fig')), { code: 'ENOENT' });
    });
    await t.test('branch, tag, non-fast-forward and non-regular entries are rejected', async () => {
        const published = await remoteHead();
        for (const spec of ['HEAD:refs/heads/topic', 'HEAD:refs/tags/test', '+HEAD~1:refs/heads/master', ':master']) {
            await assert.rejects(cli(copy, 'push', 'origin', spec));
            assert.equal(await remoteHead(), published);
        }
        await fs.writeFile(path.join(copy, 'multiple.tex'), 'two refs');
        await commit('multiple ref fixture');
        await assert.rejects(cli(copy, 'push', 'origin', 'master', 'HEAD:refs/heads/topic'));
        assert.equal(await remoteHead(), published);
        await assert.rejects(fs.stat(path.join(web, 'multiple.tex')), { code: 'ENOENT' });
        await cli(copy, 'reset', '--hard', 'origin/master');
        await fs.symlink('main.tex', path.join(copy, 'link'));
        await commit('local fixture link');
        await assert.rejects(cli(copy, 'push', 'origin', 'master'));
        assert.equal(await remoteHead(), published);
        await fs.unlink(path.join(copy, 'link'));
        await commit('remove local fixture link');
        await assert.rejects(cli(copy, 'push', 'origin', 'master'));
        await cli(copy, 'reset', '--hard', 'origin/master');
        await cli(copy, 'update-index', '--add', '--cacheinfo', '160000,' + published.trim() + ',component');
        await cli(copy, 'commit', '-m', 'gitlink fixture');
        await assert.rejects(cli(copy, 'push', 'origin', 'master'));
        assert.equal(await remoteHead(), published);
        await cli(copy, 'reset', '--hard', 'origin/master');
    });
    await t.test('web pull, partial failure, restart and verified recovery', async () => {
        await fs.writeFile(path.join(web, 'web.tex'), 'web\n');
        await cli(copy, 'pull', '--ff-only');
        assert.equal(await fs.readFile(path.join(copy, 'web.tex'), 'utf8'), 'web\n');
        const published = await remoteHead();
        for (const n of ['first.tex', 'second.tex']) await fs.writeFile(path.join(copy, n), n);
        await commit('two files');
        failName = 'second.tex';
        await assert.rejects(cli(copy, 'push', 'origin', 'master'));
        assert.equal(await remoteHead(), published);
        assert.equal(await fs.readFile(path.join(web, 'first.tex'), 'utf8'), 'first.tex');
        const journal = path.join(data, 'transactions', id + '.pending', 'transaction.json');
        const journalData = JSON.parse(await fs.readFile(journal));
        assert.equal(journalData.before, published.trim());
        await close(); listener = await start(config);
        assert.equal(await rpc('upload'), 503);
        assert.equal(await rpc('receive'), 409);
        failName = undefined;
        await fs.writeFile(path.join(web, 'second.tex'), 'second.tex');
        assert.equal(await rpc('receive'), 200);
        assert.equal((await remoteHead()).trim(), journalData.after);
        await assert.rejects(fs.stat(journal), { code: 'ENOENT' });
        await cli(copy, 'remote', 'set-url', 'origin', url());
    });
    await t.test('invalid rename leaves the old web file and branch intact', async () => {
        const before = await remoteHead();
        await cli(copy, 'mv', 'main.tex', 'x'.repeat(151));
        await commit('unsupported CE rename');
        await assert.rejects(cli(copy, 'push', 'origin', 'master'));
        assert.equal(await fs.readFile(path.join(web, 'main.tex'), 'utf8'), 'initial\n');
        assert.equal(await remoteHead(), before);
        assert.equal(await rpc('upload'), 200);
        await cli(copy, 'reset', '--hard', before.trim());
    });
    await t.test('journal storage failure and pre-write disconnect leave the project usable', async t => {
        const before = await remoteHead();
        const journal = path.join(data, 'transactions', id + '.pending');
        const destination = path.join(web, 'storage.tex');
        await fs.writeFile(path.join(copy, 'storage.tex'), 'storage');
        await commit('storage failure fixture');
        const write = fs.writeFile;
        const injected = t.mock.method(fs, 'writeFile', async (filename, ...args) => {
            if (path.basename(filename) === 'transaction.json') {
                throw Object.assign(new Error('No space'), { code: 'ENOSPC' });
            }
            return write(filename, ...args);
        });
        await assert.rejects(cli(copy, 'push', 'origin', 'master'));
        injected.mock.restore();
        prewriteFailure = true;
        try { await assert.rejects(cli(copy, 'push', 'origin', 'master')); }
        finally { prewriteFailure = false; }
        assert.equal(await remoteHead(), before);
        await assert.rejects(fs.stat(journal), { code: 'ENOENT' });
        await assert.rejects(fs.stat(destination), { code: 'ENOENT' });
        await cli(copy, 'push', 'origin', 'master');
        assert.equal(await fs.readFile(destination, 'utf8'), 'storage');
    });
    await t.test('confirmation outage after final upload preserves and then publishes the exact commit', async () => {
        const before = await remoteHead();
        await fs.writeFile(path.join(copy, 'confirmation.tex'), 'confirmed');
        await commit('confirmation outage');
        failConfirmation = true;
        try { await assert.rejects(cli(copy, 'push', 'origin', 'master')); }
        finally { failConfirmation = false; badZip = false; }
        assert.equal(await remoteHead(), before);
        assert.equal(await fs.readFile(path.join(web, 'confirmation.tex'), 'utf8'), 'confirmed');
        await cli(copy, 'push', 'origin', 'master');
        assert.equal(await remoteHead(), (await cli(copy, 'rev-parse', 'HEAD')).toString());
    });
    await t.test('ordinary rename retains source when replacement upload fails', async () => {
        const before = await remoteHead();
        await cli(copy, 'mv', 'main.tex', 'renamed.tex');
        await commit('rename');
        failName = 'renamed.tex';
        try { await assert.rejects(cli(copy, 'push', 'origin', 'master')); }
        finally { failName = undefined; }
        assert.equal(await remoteHead(), before);
        assert.equal(await fs.readFile(path.join(web, 'main.tex'), 'utf8'), 'initial\n');
        await assert.rejects(fs.stat(path.join(web, 'renamed.tex')), { code: 'ENOENT' });
        await fs.rename(path.join(web, 'main.tex'), path.join(web, 'renamed.tex'));
        await cli(copy, 'push', 'origin', 'master');
    });
    await t.test('file-to-folder and folder-to-file changes free the destination first', async () => {
        const file = path.join(copy, 'renamed.tex');
        await fs.unlink(file);
        await fs.mkdir(file);
        await fs.writeFile(path.join(file, 'child.tex'), 'child');
        await commit('file to folder');
        await cli(copy, 'push', 'origin', 'master');
        assert.equal(await fs.readFile(path.join(web, 'renamed.tex/child.tex'), 'utf8'), 'child');
        await fs.unlink(path.join(file, 'child.tex'));
        await fs.rmdir(file);
        await fs.writeFile(file, 'flat');
        await commit('folder to file');
        await cli(copy, 'push', 'origin', 'master');
        assert.equal(await fs.readFile(path.join(web, 'renamed.tex'), 'utf8'), 'flat');
    });
    await t.test('concurrent web creation survives a multi-file push', async () => {
        const published = await remoteHead();
        await fs.writeFile(path.join(copy, 'one.tex'), 'one');
        await fs.writeFile(path.join(copy, 'two.tex'), 'two');
        await commit('concurrent changes');
        editDuringUpload = true;
        await assert.rejects(cli(copy, 'push', 'origin', 'master'));
        assert.equal(await fs.readFile(path.join(web, 'browser.tex'), 'utf8'), 'concurrent\n');
        assert.equal(await remoteHead(), published);
    });
});

test('invalid archive is rejected before publication', async () => {
    await assert.rejects(readZip(Buffer.from('incomplete')));
});

test('ZIP import rejects a non-regular entry in a normal Git archive', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bridge-zip-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const command = async (...args) => (await run('git', args, { cwd: dir, encoding: 'buffer' })).stdout;
    await command('init', '-b', 'master');
    await fs.writeFile(path.join(dir, 'paper.tex'), 'paper');
    await fs.symlink('paper.tex', path.join(dir, 'shortcut'));
    await command('add', '-A');
    const tree = (await command('write-tree')).toString().trim();
    await assert.rejects(readZip(await command('archive', '--format=zip', tree)), /Unsupported/);
});

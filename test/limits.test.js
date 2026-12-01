const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const exec = promisify(require('node:child_process').execFile);

// The Node test runner isolates this file from the normal-size bridge suite.
process.env.BRIDGE_MAX_FILE_MIB = '1';
process.env.BRIDGE_MAX_PROJECT_MIB = '2';
const { readZip } = require('../src/files');
const { filesAt } = require('../src/git');

test('ZIP imports and Git trees accept exact limits and reject one byte over', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bridge-limits-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const git = async (...args) => (await exec('git', args, { cwd: dir, encoding: 'buffer' })).stdout;
    const file = Buffer.alloc(1024 * 1024);
    await git('init', '-b', 'master');
    for (const name of ['a.bin', 'b.bin']) await fs.writeFile(path.join(dir, name), file);
    async function contents() {
        await git('add', '-A');
        const tree = (await git('write-tree')).toString().trim();
        return { tree, zip: await git('archive', '--format=zip', tree) };
    }
    const exact = await contents();
    assert.equal((await readZip(exact.zip)).size, 2);
    assert.equal((await filesAt(dir, exact.tree)).size, 2);
    // First exceed only the total, then only the per-file limit.
    await fs.writeFile(path.join(dir, 'c.txt'), 'x');
    async function checkRejected() {
        const { tree, zip } = await contents();
        await assert.rejects(readZip(zip), { status: 413 });
        await assert.rejects(filesAt(dir, tree), { status: 413 });
    }
    await checkRejected();
    await fs.unlink(path.join(dir, 'b.bin'));
    await fs.appendFile(path.join(dir, 'a.bin'), 'x');
    await checkRejected();
});

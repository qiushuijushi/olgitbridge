const path = require('node:path');
const run = require('./aspawn');
const { limits, validPath, utf8 } = require('./files');
const master = 'refs/heads/master';
const zero = '0'.repeat(40);
async function git(dir, args, input, options) {
    return (await run(args, dir, input, options)).output;
}
async function head(dir) {
    const r = await run(['rev-parse', '--verify', '--quiet', master], dir, null, { allowOne: true });
    return r.code === 1 ? null : r.output.toString().trim();
}
async function filesAt(dir, commit) {
    const list = await git(dir, ['ls-tree', '-rlz', '--full-tree', commit], null, { max: 4 << 20 });
    const files = new Map();
    let total = 0;
    for (const line of utf8.decode(list).split('\0')) {
        if (!line) continue;
        const match = /^(100644|100755) blob ([a-f0-9]{40}) +(\d+)\t([^\n]+)$/.exec(line);
        if (!match) throw new Error('Only ordinary Git files are supported');
        const name = validPath(match[4]);
        const size = Number(match[3]);
        total += size;
        if (files.size >= limits.entries || size > limits.file || total > limits.total) {
            throw Object.assign(new Error('Project exceeds size limit'), { status: 413 });
        }
        files.set(name, { mode: match[1], oid: match[2] });
    }
    return files;
}

// Store bytes as Git objects, without checking out upstream paths or running
// attributes/filters. Only the final compare-and-swap changes the published ref.
async function snapshot(dir, before, files, previous) {
    const root = new Map();
    for (const [name, file] of files) {
        const prior = previous.get(name);
        if (prior?.oid !== file.oid) {
            const stored = (await git(dir, ['hash-object', '-w', '--stdin'], file.data)).toString().trim();
            if (stored !== file.oid) throw new Error('Blob identity mismatch');
        }
        const parts = name.split('/');
        const leaf = parts.pop();
        let tree = root;
        for (const part of parts) {
            if (!tree.has(part)) tree.set(part, new Map());
            tree = tree.get(part);
        }
        tree.set(leaf, { mode: prior?.mode || '100644', oid: file.oid });
    }
    async function storeTree(tree) {
        const rows = [];
        for (const [name, item] of tree) {
            const spec = item instanceof Map ? '040000 tree ' + await storeTree(item)
                : item.mode + ' blob ' + item.oid;
            rows.push(spec + '\t' + name + '\0');
        }
        return (await git(dir, ['mktree', '-z'], Buffer.from(rows.join('')))).toString().trim();
    }
    const tree = await storeTree(root);
    const args = ['-c', 'user.name=Overleaf Git Bridge', '-c',
        'user.email=overleaf-git-bridge@system.changeme.invalid', 'commit-tree', tree];
    if (before) args.push('-p', before);
    const commit = (await git(dir, args, 'synced by olgitbridge\n')).toString().trim();
    await git(dir, ['update-ref', master, commit, before || zero]);
    return commit;
}
const receiveOptions = ['-c', 'core.hooksPath=' + path.resolve(__dirname, '../hooks'),
    '-c', 'receive.denyNonFastForwards=true', '-c', 'receive.denyDeletes=true',
    '-c', 'receive.fsckObjects=true', '-c', 'receive.maxInputSize=' + limits.rpc];
module.exports = { git, head, filesAt, snapshot, master, zero, receiveOptions };

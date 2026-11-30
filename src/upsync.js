const olops = require('./olops');
const download = require('./downsync');
const { sameFiles } = require('./files');
const { git } = require('./git');

function conflict() {
    return Object.assign(new Error('Web content changed; reconcile before retrying'), { status: 409 });
}
async function writableTree(client, server, id) {
    const info = await olops.joinProject(client, server, id);
    if (!['owner', 'readAndWrite'].includes(client.olPermissionsLevel)) {
        throw Object.assign(new Error('Write permission required'), { status: 403 });
    }
    return olops.buildTree(info.rootFolder[0]);
}

// Delete only paths removed by this Git diff. Every mutation uses fresh
// permissions, upstream bytes and entity IDs. CE offers no conditional write.
async function upsync(client, server, id, repo, base, target) {
    const expected = new Map(base);
    async function current() {
        const tree = await writableTree(client, server, id);
        if (!sameFiles(await download(client, server, id), expected)) throw conflict();
        return tree;
    }
    const parents = new Set();
    for (const name of base.keys()) {
        if (target.has(name)) continue;
        const tree = await current();
        const leaf = tree.get(name);
        if (!leaf || leaf.type === 'folder') throw conflict();
        await olops.remove(client, server, id, leaf.type, leaf.id);
        expected.delete(name);
        let parent = name;
        while (parent.includes('/')) {
            parent = parent.slice(0, parent.lastIndexOf('/'));
            parents.add(parent);
        }
    }
    for (const name of [...parents].sort((a, b) => b.length - a.length)) {
        if ([...target.keys()].some(file => file.startsWith(name + '/'))) continue;
        const tree = await current();
        const folder = tree.get(name);
        if (folder?.type === 'folder' && ![...tree.keys()].some(file => file.startsWith(name + '/'))) {
            await olops.remove(client, server, id, 'folder', folder.id);
        }
    }
    for (const [name, file] of target) {
        if (base.get(name)?.oid === file.oid) continue;
        const parts = name.split('/');
        const leaf = parts.pop();
        let parent = '';
        for (const part of parts) {
            const dir = parent ? parent + '/' + part : part;
            // Creating a missing folder cannot replace document bytes. The
            // upload below checks the complete snapshot immediately before writing.
            const tree = await writableTree(client, server, id);
            const existing = tree.get(dir);
            if (!existing) await olops.addFolder(client, server, id, tree.get(parent).id, part);
            else if (existing.type !== 'folder') throw conflict();
            parent = dir;
        }
        const tree = await current();
        if (tree.get(name)?.type === 'folder') throw conflict();
        const data = await git(repo, ['cat-file', 'blob', file.oid]);
        await olops.upload(client, server, id, tree.get(parent).id, leaf, data);
        expected.set(name, file);
    }
    if (!sameFiles(await download(client, server, id), target)) throw conflict();
}
module.exports = { upsync, writableTree, conflict };

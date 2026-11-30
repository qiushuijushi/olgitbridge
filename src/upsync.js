const olops = require('./olops');
const download = require('./downsync');
const { sameFiles } = require('./files');
const { git } = require('./git');

function conflict() {
    return Object.assign(new Error('Web content changed; reconcile before retrying'), { status: 409 });
}
function parentsOf(name) {
    const parents = [];
    for (let end = name.lastIndexOf('/'); end > 0; end = name.lastIndexOf('/', end - 1)) {
        parents.push(name.slice(0, end));
    }
    return parents;
}
function deletedFolders(base, target) {
    const parents = new Set();
    for (const name of base.keys()) {
        if (target.has(name)) continue;
        for (const parent of parentsOf(name)) parents.add(parent);
    }
    return parents;
}
// CE 6.1.2 SafePath, ProjectUploadController.uploadFile and
// EditorHttpController.addFolder have different limits for files and folders.
// Apply these to proposed writes only, so an older project remains readable.
function validateWrites(base, target, tree) {
    const foldersToRemove = deletedFolders(base, target);
    function invalidName() {
        throw Object.assign(new Error('Path cannot be written by Overleaf CE'), { status: 422 });
    }
    for (const [name, file] of target) {
        if (base.get(name)?.oid === file.oid) continue;
        if (name.length + 1 > 1024) invalidName();
        const parts = name.split('/');
        let prefix = '';
        for (const [i, part] of parts.entries()) {
            prefix = prefix ? prefix + '/' + part : part;
            const folder = i < parts.length - 1;
            if (folder && tree.get(prefix)?.type === 'folder') continue;
            if (part !== part.trim() || /[*\u0080-\u009f\ud800-\udfff]/.test(part)
                || part.length > (folder ? 149 : 150)) invalidName();
        }
        if (parts.length === 1 && (name === 'prototype' || Object.hasOwn(Object.prototype, name))) invalidName();
        if (tree.get(name)?.type === 'folder') {
            // An empty web-only folder has no corresponding Git deletion.
            for (const [path, entry] of tree) {
                if (entry.type === 'folder' && (path === name || path.startsWith(name + '/'))
                    && !foldersToRemove.has(path)) throw conflict();
            }
        }
    }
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
async function upsync(client, server, id, repo, base, target, beforeWrite) {
    const expected = new Map(base);
    async function current() {
        const tree = await writableTree(client, server, id);
        if (!sameFiles(await download(client, server, id), expected)) throw conflict();
        return tree;
    }
    async function upload(name, file) {
        const parts = name.split('/');
        const leaf = parts.pop();
        let parent = '';
        for (const part of parts) {
            const dir = parent ? parent + '/' + part : part;
            // Creating a missing folder cannot replace document bytes. The
            // upload below checks the complete snapshot immediately before writing.
            const tree = await writableTree(client, server, id);
            const existing = tree.get(dir);
            if (!existing) {
                const parentId = tree.get(parent)?.id;
                if (!parentId) throw conflict();
                beforeWrite();
                await olops.addFolder(client, server, id, parentId, part);
            } else if (existing.type !== 'folder') throw conflict();
            parent = dir;
        }
        const tree = await current();
        if (tree.get(name)?.type === 'folder') throw conflict();
        const parentId = tree.get(parent)?.id;
        if (!parentId) throw conflict();
        const data = await git(repo, ['cat-file', 'blob', file.oid]);
        beforeWrite();
        await olops.upload(client, server, id, parentId, leaf, data);
        expected.set(name, file);
    }
    // Most renames can upload the replacement before deleting the source.
    // File/folder conversions need the old entity removed to free the path.
    const parents = deletedFolders(base, target);
    const deferred = [];
    for (const [name, file] of target) {
        if (base.get(name)?.oid === file.oid) continue;
        if (parents.has(name) || parentsOf(name).some(parent => base.has(parent))) {
            deferred.push([name, file]);
        } else {
            await upload(name, file);
        }
    }
    for (const name of base.keys()) {
        if (target.has(name)) continue;
        const tree = await current();
        const leaf = tree.get(name);
        if (!leaf || leaf.type === 'folder') throw conflict();
        beforeWrite();
        await olops.remove(client, server, id, leaf.type, leaf.id);
        expected.delete(name);
    }
    for (const name of [...parents].sort((a, b) => b.length - a.length)) {
        if ([...target.keys()].some(file => file.startsWith(name + '/'))) continue;
        const tree = await current();
        const folder = tree.get(name);
        if (folder?.type === 'folder' && ![...tree.keys()].some(file => file.startsWith(name + '/'))) {
            beforeWrite();
            await olops.remove(client, server, id, 'folder', folder.id);
        }
    }
    for (const [name, file] of deferred) await upload(name, file);
    if (!sameFiles(await download(client, server, id), target)) throw conflict();
}
module.exports = { upsync, writableTree, validateWrites, conflict };

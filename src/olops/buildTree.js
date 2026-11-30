const { validPath } = require('../files');

module.exports = function buildTree(root) {
    const entries = new Map([['', { id: root._id, type: 'folder' }]]);
    function visit(folder, parent) {
        for (const [kind, type] of [['docs', 'doc'], ['fileRefs', 'file'], ['folders', 'folder']]) {
            for (const item of folder[kind]) {
                if (typeof item.name !== 'string' || item.name.includes('/')) throw new Error('Invalid name');
                const name = validPath(parent + item.name);
                if (entries.has(name) || !/^[0-9a-f]{24}$/.test(item._id)) throw new Error('Invalid tree');
                entries.set(name, { type, id: item._id });
                if (type === 'folder') visit(item, name + '/');
            }
        }
    }
    visit(root, '');
    return entries;
};

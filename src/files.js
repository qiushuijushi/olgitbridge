const crypto = require('node:crypto');
const { crc32 } = require('node:zlib');
const { promisify } = require('node:util');
const yauzl = require('yauzl');
const { constants: bufferConstants } = require('node:buffer');
const MiB = 1024 * 1024;
function configuredSize(name, defaultMiB) {
    const size = Number(process.env[name] ?? defaultMiB);
    if (!Number.isSafeInteger(size) || size < 1 || (size + 64) * MiB > bufferConstants.MAX_LENGTH) {
        throw new Error(name + ' must be a positive whole number of MiB within the buffer limit');
    }
    return size * MiB;
}
const file = configuredSize('BRIDGE_MAX_FILE_MIB', 128);
const total = configuredSize('BRIDGE_MAX_PROJECT_MIB', 1024);
if (file > total) throw new Error('BRIDGE_MAX_FILE_MIB exceeds BRIDGE_MAX_PROJECT_MIB');
const limits = Object.freeze({
    entries: 4096, file, total,
    // Allow a full-size file plus pack overhead without buffering a whole project on input.
    rpc: Math.max(128 * MiB, file + 32 * MiB),
    // Stored ZIPs and incompressible Git packs can exceed their files' aggregate size.
    download: total + 64 * MiB,
});
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function validPath(name) {
    const parts = name.split('/');
    if (parts.length > 64 || Buffer.byteLength(name) > 4096 || parts.some(part =>
        !part || part === '.' || part === '..' || Buffer.byteLength(part) > 255 ||
        /[\\:\x00-\x1f\x7f]/.test(part) || /[ .]$/.test(part) ||
        /^(?:\.git(?:modules)?|git~[0-9]+)$/i.test(part))) throw new Error('Unsupported project path');
    return name;
}

async function readLimited(stream, limit) {
    let length = 0;
    const chunks = [];
    for await (const chunk of stream) {
        length += chunk.length;
        if (length > limit) throw Object.assign(new Error('Size limit exceeded'), { status: 413 });
        chunks.push(chunk);
    }
    return Buffer.concat(chunks, length);
}

function blobId(data) {
    return crypto.createHash('sha1').update('blob ' + data.length + '\0').update(data).digest('hex');
}

async function readZip(buffer) {
    const zip = await promisify(yauzl.fromBuffer)(buffer, {
        lazyEntries: true, strictFileNames: true, validateEntrySizes: true,
    });
    const files = new Map();
    const directories = new Set();
    const explicit = new Set();
    let total = 0;
    try {
        if (zip.entryCount > limits.entries) throw new Error('Too many ZIP entries');
        for await (const entry of zip.eachEntry()) {
            const dir = entry.fileName.endsWith('/');
            const name = validPath(dir ? entry.fileName.slice(0, -1) : entry.fileName);
            const type = (entry.externalFileAttributes >>> 16) & 0o170000;
            if ((type && type !== (dir ? 0o040000 : 0o100000)) || explicit.has(name) ||
                files.has(name) || (!dir && directories.has(name)) || (entry.generalPurposeBitFlag & 1)) {
                throw new Error('Unsupported or conflicting ZIP entry');
            }
            explicit.add(name);
            const parents = name.split('/');
            parents.pop();
            let parent = '';
            for (const part of parents) {
                parent = parent ? parent + '/' + part : part;
                if (files.has(parent)) throw new Error('Conflicting ZIP paths');
                directories.add(parent);
            }
            if (dir) { directories.add(name); continue; }
            total += entry.uncompressedSize;
            if (total > limits.total || entry.uncompressedSize > limits.file) {
                throw Object.assign(new Error('ZIP exceeds project or file size limit'), { status: 413 });
            }
            const stream = await promisify(zip.openReadStream.bind(zip))(entry);
            const data = await readLimited(stream, entry.uncompressedSize);
            if (data.length !== entry.uncompressedSize || crc32(data) !== entry.crc32) {
                throw new Error('Invalid ZIP contents');
            }
            files.set(name, { oid: blobId(data), data });
        }
        return files;
    } finally { zip.close(); }
}

function sameFiles(a, b) {
    return a.size === b.size && [...a].every(([name, file]) => file.oid === b.get(name)?.oid);
}
module.exports = { limits, validPath, readLimited, blobId, readZip, sameFiles, utf8 };

const path = require('node:path');

module.exports = {
    olServer: process.env.OVERLEAF_URL || 'https://overleaf.ci-lab.net',
    baseDir: process.env.BRIDGE_DATA_DIR || '/var/olgitbridge/data/',
    get reposDir() { return path.join(this.baseDir, 'repos'); },
    port: Number(process.env.BRIDGE_PORT || 5000),
    ssl: { enable: false, key: '', cert: '' },
    forward: { enable: false, target: '', port: 80 },
};

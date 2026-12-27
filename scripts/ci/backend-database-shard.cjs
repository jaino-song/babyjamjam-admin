const { selectShard } = require('./backend-shard.cjs');

module.exports = paths => selectShard(paths, {mode: 'real-database', shard: process.env.SHARD});

const { selectShard } = require('./backend-shard.cjs');

module.exports = paths => selectShard(paths, {mode: 'unit', shard: process.env.SHARD});

const crypto = require('crypto');
const { Pool } = require('../apps/api/node_modules/pg');

const BUCKETS = 64;
const SHARD_PORTS = [5460, 5461, 5462];

function bucketOf(employerId) {
  return crypto.createHash('md5').update(employerId).digest().readUInt32BE(0) % BUCKETS;
}

function buildDirectory(shardCount) {
  return Array.from({ length: BUCKETS }, (_, bucket) => bucket % shardCount);
}

const directory = buildDirectory(SHARD_PORTS.length);

const url = (port) => `postgresql://openrole:openrole_dev@localhost:${port}/openrole`;
const shards = SHARD_PORTS.map((port) => new Pool({ connectionString: url(port), max: 4 }));

function shardFor(employerId) {
  return shards[directory[bucketOf(employerId)]];
}

function shardIndexFor(employerId) {
  return directory[bucketOf(employerId)];
}

const single = new Pool({ connectionString: url(5463), max: 4 });
const citus = new Pool({ connectionString: url(5470), max: 4 });

module.exports = { BUCKETS, SHARD_PORTS, bucketOf, buildDirectory, shardFor, shardIndexFor, shards, single, citus, url };

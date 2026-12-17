const crypto = require('crypto');
const { BUCKETS, bucketOf } = require('./shard-lib');

const ids = Array.from({ length: 20000 }, () => crypto.randomUUID());
const hash = (id) => crypto.createHash('md5').update(id).digest().readUInt32BE(0);

const moved = (before, after) => ids.filter((id) => before(id) !== after(id)).length / ids.length;

const modBefore = (id) => hash(id) % 3;
const modAfter = (id) => hash(id) % 4;

const dirBefore = Array.from({ length: BUCKETS }, (_, b) => b % 3);
const counts = [0, 0, 0, 0];
dirBefore.forEach((s) => counts[s]++);
const target = BUCKETS / 4;
const dirAfter = [...dirBefore];
for (let s = 0; s < 3; s++) {
  let surplus = counts[s] - target;
  for (let b = 0; b < BUCKETS && surplus > 0; b++) {
    if (dirAfter[b] === s) {
      dirAfter[b] = 3;
      surplus--;
    }
  }
}

const rangeBefore = (id) => Math.min(2, Math.floor((parseInt(id[0], 16) / 16) * 3));
const rangeAfter = (id) => Math.min(3, Math.floor((parseInt(id[0], 16) / 16) * 4));

console.log(JSON.stringify({
  keys: ids.length,
  moved_going_from_3_to_4_shards: {
    hash_mod_n: Number(moved(modBefore, modAfter).toFixed(3)),
    hash_bucket_directory: Number(moved((id) => dirBefore[bucketOf(id)], (id) => dirAfter[bucketOf(id)]).toFixed(3)),
    range_on_first_hex_digit: Number(moved(rangeBefore, rangeAfter).toFixed(3)),
  },
}, null, 2));

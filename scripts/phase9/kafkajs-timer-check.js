// Usage: PATCH=0|1 node scripts/phase9/kafkajs-timer-check.js
// Counts checkPendingRequests calls on one idle kafkajs producer, with and without skipping the timer when nothing is pending.
const root = require('path').join(__dirname, '../../services/node_modules/kafkajs');
const RQ = require(root + '/src/network/requestQueue');
let ticks = 0;
const orig = RQ.prototype.scheduleCheckPendingRequests;
if (process.env.PATCH === '1') {
  RQ.prototype.scheduleCheckPendingRequests = function () {
    if (this.pending.length === 0 && this.throttledUntil <= Date.now()) return;
    return orig.call(this);
  };
}
const origCheck = RQ.prototype.checkPendingRequests;
RQ.prototype.checkPendingRequests = function () { ticks++; return origCheck.call(this); };
const { Kafka, logLevel } = require(root);
const k = new Kafka({ clientId: 'floorpatch', brokers: ['localhost:19092','localhost:19093','localhost:19094'], logLevel: logLevel.NOTHING });
k.producer().connect().then(() => {
  setTimeout(() => { ticks = 0; const c0 = process.cpuUsage(); setTimeout(() => { const c = process.cpuUsage(c0); console.log(JSON.stringify({ patch: process.env.PATCH, checkPendingRequestsPerSecond: ticks / 30, cpuMillicores: ((c.user + c.system) / 1000 / 30).toFixed(1) })); process.exit(0); }, 30000); }, 10000);
});

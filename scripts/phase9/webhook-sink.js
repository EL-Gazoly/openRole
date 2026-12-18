// Stands in for a pager: logs each Alertmanager notification with the time it arrived.
const http = require('http');
const fs = require('fs');
const out = process.argv[2] || '/dev/null';
http
  .createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const received = Date.now();
      try {
        for (const a of JSON.parse(raw).alerts) {
          const line = { received, status: a.status, alert: a.labels.alertname, labels: a.labels, startsAt: a.startsAt, endsAt: a.endsAt };
          fs.appendFileSync(out, JSON.stringify(line) + '\n');
          console.log(new Date(received).toISOString(), a.status, a.labels.alertname, a.labels.group || a.labels.job || a.labels.service || '');
        }
      } catch (e) {
        console.error('bad payload', e.message);
      }
      res.writeHead(200).end('ok');
    });
  })
  .listen(9099, () => console.log('webhook sink on 9099'));

// A minimal service built from the real shared HTTP and DB code, for scripts/phase9/overhead-micro.js.
const path = require('path');
const dist = path.join(__dirname, '../../services/dist');
const { serveHttp } = require(path.join(dist, 'shared/http'));
const { makePool } = require(path.join(dist, 'shared/db'));

const pool = makePool('listings_db', 10);
serveHttp(Number(process.env.PORT), [
  ['GET', /^\/ping$/, async () => ({ status: 200, body: { ok: true } })],
  [
    'GET',
    /^\/db$/,
    async () => {
      await pool.query('SELECT 1');
      return { status: 200, body: { ok: true } };
    },
  ],
]);

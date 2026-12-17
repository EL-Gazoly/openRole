import http from 'http';
import { state, readiness, installShutdown } from './lifecycle';

export interface Req {
  url: URL;
  params: string[];
  body: any;
  headers: http.IncomingHttpHeaders;
}
export interface Res {
  status: number;
  body: unknown;
}
type Route = [string, RegExp, (r: Req) => Promise<Res>];

export class HttpError extends Error {
  constructor(public status: number, message: string, public extra: object = {}) {
    super(message);
  }
}

export function serveHttp(port: number, routes: Route[]): http.Server {
  const server = http.createServer(async (req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json', ...(state.draining ? { connection: 'close' } : {}) });
      res.end(JSON.stringify(body));
    };
    try {
      const url = new URL(req.url ?? '/', 'http://x');
      if (req.method === 'GET' && url.pathname === '/healthz') return send(state.kafkaCrashed ? 503 : 200, { ok: !state.kafkaCrashed, version: process.env.APP_VERSION ?? 'dev' });
      if (req.method === 'GET' && url.pathname === '/readyz') {
        const why = await readiness();
        return send(why ? 503 : 200, { ready: !why, ...(why ? { reason: why } : {}) });
      }
      const route = routes.find(([m, re]) => m === req.method && re.test(url.pathname));
      if (!route) return send(404, { error: 'not found' });
      let raw = '';
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 2_000_000) return send(413, { error: 'too large' });
      }
      const body = raw ? JSON.parse(raw) : undefined;
      const params = (url.pathname.match(route[1]) ?? []).slice(1);
      const out = await route[2]({ url, params, body, headers: req.headers });
      send(out.status, out.body);
    } catch (e) {
      if (e instanceof HttpError) return send(e.status, { error: e.message, ...e.extra });
      if (e instanceof SyntaxError) return send(400, { error: 'bad json' });
      console.error(e);
      send(500, { error: 'internal' });
    }
  });
  server.listen(port);
  installShutdown(
    () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeIdleConnections();
      }),
  );
  return server;
}

export const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

import * as grpc from '@grpc/grpc-js';
import * as loader from '@grpc/proto-loader';
import path from 'path';
import { onShutdown } from './lifecycle';
import { grpcServerDuration, grpcClientDuration, observe } from './obs';

const protoDir = path.join(__dirname, '../../contracts/proto');

export function loadService(file: string, pkg: string, name: string): grpc.ServiceClientConstructor {
  const def = loader.loadSync(path.join(protoDir, file), { keepCase: true, longs: String, defaults: true });
  const root = grpc.loadPackageDefinition(def) as any;
  return pkg.split('.').reduce((o, k) => o[k], root)[name];
}

export function serveGrpc(port: number, svc: grpc.ServiceClientConstructor, impl: grpc.UntypedServiceImplementation): Promise<grpc.Server> {
  const server = new grpc.Server();
  const timed: grpc.UntypedServiceImplementation = {};
  for (const [name, fn] of Object.entries(impl)) {
    timed[name] = (call: any, cb: any) => {
      const started = process.hrtime.bigint();
      (fn as any)(call, (err: any, res: any) => {
        observe(grpcServerDuration, { method: name, code: err ? (err.code ?? 2) : 0 }, started);
        cb(err, res);
      });
    };
  }
  server.addService(svc.service, timed);
  onShutdown(() => new Promise((r) => server.tryShutdown(() => r(null))));
  return new Promise((resolve, reject) =>
    server.bindAsync(`0.0.0.0:${port}`, grpc.ServerCredentials.createInsecure(), (err) => (err ? reject(err) : resolve(server))),
  );
}

export function grpcClient(svc: grpc.ServiceClientConstructor, addr: string): any {
  return new svc(addr, grpc.credentials.createInsecure(), {
    'grpc.service_config': JSON.stringify({ loadBalancingConfig: [{ round_robin: {} }] }),
  });
}

export function callUnary<T>(client: any, method: string, req: object, timeoutMs = 2000): Promise<T> {
  return new Promise((resolve, reject) => {
    const started = process.hrtime.bigint();
    client[method](req, { deadline: Date.now() + timeoutMs }, (err: (Error & { code?: number }) | null, res: T) => {
      observe(grpcClientDuration, { method, code: err ? (err.code ?? 2) : 0 }, started);
      err ? reject(err) : resolve(res);
    });
  });
}

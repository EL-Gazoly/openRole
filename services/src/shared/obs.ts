import client from 'prom-client';
import { context, propagation, trace, SpanKind, SpanStatusCode, Span, ROOT_CONTEXT } from '@opentelemetry/api';

const service = process.env.OTEL_SERVICE_NAME ?? 'unknown';
export const METRICS = (process.env.OBSERVABILITY ?? 'full') !== 'off';

export const registry = new client.Registry();
registry.setDefaultLabels({ service });
if (METRICS) client.collectDefaultMetrics({ register: registry });

const buckets = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30];

export const httpDuration = new client.Histogram({
  name: 'http_server_duration_seconds',
  help: 'HTTP server request duration',
  labelNames: ['route', 'status'],
  buckets,
  registers: [registry],
});
export const grpcServerDuration = new client.Histogram({
  name: 'grpc_server_duration_seconds',
  help: 'gRPC server call duration',
  labelNames: ['method', 'code'],
  buckets,
  registers: [registry],
});
export const grpcClientDuration = new client.Histogram({
  name: 'grpc_client_duration_seconds',
  help: 'gRPC client call duration',
  labelNames: ['method', 'code'],
  buckets,
  registers: [registry],
});
export const consumerMessages = new client.Counter({
  name: 'consumer_messages_total',
  help: 'Messages handled per consumer group and outcome',
  labelNames: ['group', 'outcome'],
  registers: [registry],
});
export const consumerDuration = new client.Histogram({
  name: 'consumer_handler_duration_seconds',
  help: 'Handler duration including the inbox insert and commit',
  labelNames: ['group'],
  buckets,
  registers: [registry],
});
export const errorsTotal = new client.Counter({
  name: 'errors_total',
  help: 'Errors that were caught and logged',
  labelNames: ['where'],
  registers: [registry],
});

export function observe<T>(h: client.Histogram, labels: Record<string, string | number>, startNs: bigint): void {
  if (!METRICS) return;
  h.observe(labels, Number(process.hrtime.bigint() - startNs) / 1e9);
}

export const gauge = (name: string, help: string, labelNames: string[], collect: (g: client.Gauge) => Promise<void>) =>
  new client.Gauge({ name, help, labelNames, registers: [registry], async collect() { await collect(this).catch(() => {}); } });

export const counter = (name: string, help: string, labelNames: string[] = []) => new client.Counter({ name, help, labelNames, registers: [registry] });
export const histogram = (name: string, help: string, labelNames: string[] = [], b = buckets) => new client.Histogram({ name, help, labelNames, buckets: b, registers: [registry] });

type Level = 'info' | 'warn' | 'error';
function emit(level: Level, msg: string, extra: Record<string, unknown> = {}): void {
  const sc = trace.getActiveSpan()?.spanContext();
  const line = JSON.stringify({ ts: new Date().toISOString(), service, level, msg, ...(sc ? { trace_id: sc.traceId, span_id: sc.spanId } : {}), ...extra });
  (level === 'error' ? process.stderr : process.stdout).write(line + '\n');
  if (level === 'error' && METRICS) errorsTotal.inc({ where: String(extra.where ?? 'unknown') });
}
export const log = {
  info: (msg: string, extra?: Record<string, unknown>) => emit('info', msg, extra),
  warn: (msg: string, extra?: Record<string, unknown>) => emit('warn', msg, extra),
  error: (msg: string, err?: unknown, extra: Record<string, unknown> = {}) =>
    emit('error', msg, { ...extra, error: err instanceof Error ? err.message : err ? String(err) : undefined, stack: err instanceof Error ? err.stack?.split('\n').slice(0, 4).join(' | ') : undefined }),
};

const tracer = trace.getTracer('openrole');

export function currentTraceparent(): string | null {
  const carrier: Record<string, string> = {};
  propagation.inject(context.active(), carrier);
  return carrier.traceparent ?? null;
}

export function injectHeaders(headers: Record<string, string>): Record<string, string> {
  propagation.inject(context.active(), headers);
  return headers;
}

export function contextFromTraceparent(tp: string | null | undefined) {
  return tp ? propagation.extract(ROOT_CONTEXT, { traceparent: tp }) : ROOT_CONTEXT;
}

export async function withSpan<T>(name: string, kind: SpanKind, parent: ReturnType<typeof context.active>, attrs: Record<string, string | number>, fn: (s: Span) => Promise<T>): Promise<T> {
  const span = tracer.startSpan(name, { kind, attributes: attrs }, parent);
  try {
    return await context.with(trace.setSpan(parent, span), () => fn(span));
  } catch (e) {
    span.recordException(e as Error);
    span.setStatus({ code: SpanStatusCode.ERROR, message: (e as Error).message });
    throw e;
  } finally {
    span.end();
  }
}

export const headerValue = (h: Record<string, unknown> | undefined, k: string): string | undefined => {
  const v = h?.[k];
  return v === undefined || v === null ? undefined : v.toString();
};

export const nameActiveSpan = (name: string) => trace.getActiveSpan()?.updateName(name);
export const setSpanAttr = (k: string, v: string | number) => trace.getActiveSpan()?.setAttribute(k, v);

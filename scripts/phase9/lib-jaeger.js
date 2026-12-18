// Reads traces from Jaeger v2's v3 query API (OTLP JSON).
const BASE = process.env.JAEGER || 'http://localhost:16686';

async function fetchTraces(service, fromMs, toMs, limit = 1000, attributes) {
  const q = new URLSearchParams({
    'query.service_name': service,
    'query.start_time_min': new Date(fromMs).toISOString(),
    'query.start_time_max': new Date(toMs).toISOString(),
    'query.num_traces': String(limit),
  });
  if (attributes) q.set('query.attributes', JSON.stringify(attributes));
  const res = await fetch(`${BASE}/api/v3/traces?${q}`);
  if (res.status === 404) return new Map();
  if (!res.ok) throw new Error(`jaeger ${res.status} ${await res.text()}`);
  const text = await res.text();
  const traces = new Map();
  for (const line of text.split('\n').filter(Boolean)) {
    const j = JSON.parse(line);
    for (const r of j.result?.resourceSpans ?? []) {
      const svc = r.resource.attributes.find((a) => a.key === 'service.name')?.value.stringValue;
      for (const ss of r.scopeSpans)
        for (const s of ss.spans) {
          const attrs = Object.fromEntries((s.attributes ?? []).map((a) => [a.key, a.value.stringValue ?? a.value.intValue ?? a.value.boolValue]));
          if (!traces.has(s.traceId)) traces.set(s.traceId, []);
          traces.get(s.traceId).push({ service: svc, name: s.name, kind: s.kind, spanId: s.spanId, parent: s.parentSpanId, start: Number(BigInt(s.startTimeUnixNano) / 1000000n), attrs });
        }
    }
  }
  return traces;
}
module.exports = { fetchTraces };

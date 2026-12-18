const HOST = process.env.OLLAMA_HOST ?? 'http://127.0.0.1:11434';
const EMBED_MODEL = process.env.EMBED_MODEL ?? 'nomic-embed-text';
const GEN_MODELS = (process.env.GEN_MODELS ?? 'qwen2.5:1.5b,qwen2.5:0.5b').split(',');

async function post(path, body, timeoutMs) {
  const res = await fetch(HOST + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`ollama ${path} ${res.status}`);
  return res.json();
}

// nomic-embed-text expects a task prefix; queries and documents are embedded differently
const PREFIX = { query: 'search_query: ', document: 'search_document: ' };

async function embedBatch(texts, kind = 'document', model = EMBED_MODEL, timeoutMs = 30000) {
  const prefix = model.startsWith('nomic') ? PREFIX[kind] : '';
  const out = await post('/api/embed', { model, input: texts.map((t) => prefix + t) }, timeoutMs);
  return out.embeddings;
}

async function generate(model, system, prompt, timeoutMs) {
  const out = await post('/api/generate', { model, system, prompt, stream: false, options: { temperature: 0, num_predict: 140 } }, timeoutMs);
  return out.response;
}

module.exports = { embedBatch, generate, EMBED_MODEL, GEN_MODELS };

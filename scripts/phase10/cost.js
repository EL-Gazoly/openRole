// Measured local inference time and token counts per match, priced at published API rates.
// Rates (checked 2026-12-18, third-party trackers agreeing with OpenAI's model pages): text-embedding-3-small $0.02 / 1M input tokens;
// gpt-4o-mini $0.15 / 1M input and $0.60 / 1M output tokens. Electricity is not measured.
const fs = require('fs');
const path = require('path');
const { SYSTEM, buildPrompt } = require('../../ai/src/safety');
const set = require('./eval-data/eval-set.json');
const H = 'http://127.0.0.1:11434';
const post = async (p, b) => (await fetch(H + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) })).json();
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;

async function main() {
  const resumes = set.resumes.slice(0, 20);
  const embedMs = [];
  const embedTok = [];
  for (const r of resumes) {
    const t = Date.now();
    const out = await post('/api/embed', { model: 'nomic-embed-text', input: ['search_query: ' + r.text] });
    embedMs.push(Date.now() - t);
    embedTok.push(out.prompt_eval_count);
  }
  const genMs = [];
  const genIn = [];
  const genOut = [];
  for (const r of resumes.slice(0, 10)) {
    const job = set.jobs.find((j) => j.family === r.family);
    const t = Date.now();
    const out = await post('/api/generate', { model: 'qwen2.5:1.5b', system: SYSTEM, prompt: buildPrompt(r.text, `${job.title}. ${job.text}`), stream: false, options: { temperature: 0, num_predict: 140 } });
    genMs.push(Date.now() - t);
    genIn.push(out.prompt_eval_count);
    genOut.push(out.eval_count);
  }
  const tokEmbed = mean(embedTok);
  const out = {
    generated: new Date().toISOString(),
    embedding: { model: 'nomic-embed-text', samples: embedMs.length, meanMs: +mean(embedMs).toFixed(1), meanTokens: +tokEmbed.toFixed(1), apiUsdPerMatch: +(tokEmbed * 0.02 / 1e6).toExponential(2), apiModel: 'text-embedding-3-small', localUsdPerMatch: 'not measured (electricity only)' },
    explanation: { model: 'qwen2.5:1.5b', samples: genMs.length, meanMs: +mean(genMs).toFixed(0), meanPromptTokens: +mean(genIn).toFixed(0), meanOutputTokens: +mean(genOut).toFixed(0), apiUsdPerExplanation: +((mean(genIn) * 0.15 + mean(genOut) * 0.6) / 1e6).toExponential(2), apiModel: 'gpt-4o-mini' },
    note: 'Token counts are each local model tokenizer, not the API vendor tokenizer. The API models are different, larger models, so this compares price, not quality.',
  };
  out.breakEven = `${Math.round(1 / (tokEmbed * 0.02 / 1e6)).toLocaleString()} embedding matches per USD at the API rate`;
  if (process.argv[2]) fs.writeFileSync(path.resolve(process.argv[2]), JSON.stringify(out, null, 1));
  console.log(JSON.stringify(out, null, 1));
}
main().catch((e) => { console.error(e); process.exit(1); });

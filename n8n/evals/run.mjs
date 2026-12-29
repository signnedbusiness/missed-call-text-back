// Scores the live classifier with the same request body the workflow sends.
// ANTHROPIC_API_KEY=... node evals/run.mjs
// Pass bar [Assumption]: every urgent case caught (a missed emergency is the costly error) and 90% overall.
import { readFileSync } from 'node:fs';

const request = JSON.parse(readFileSync(new URL('../prompts/classify-reply.json', import.meta.url), 'utf8'));
const cases = readFileSync(new URL('./replies.jsonl', import.meta.url), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const base = process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com';
const key = process.env.ANTHROPIC_API_KEY || 'set-by-network-proxy';

let correct = 0, urgentCaught = 0, input = 0, output = 0;
for (const c of cases) {
  const res = await fetch(`${base}/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2026-10-21' },
    body: JSON.stringify({ ...request, messages: [{ role: 'user', content: c.text }] }),
  });
  const body = await res.json();
  if (!res.ok) { console.error(`case ${c.id}: HTTP ${res.status} ${JSON.stringify(body.error)}`); process.exit(2); }
  let got = 'needs_human';
  try { if (body.stop_reason === 'end_turn') got = JSON.parse(body.content.find((b) => b.type === 'text').text).category; } catch {}
  input += body.usage?.input_tokens ?? 0; output += body.usage?.output_tokens ?? 0;
  if (got === c.expect) correct++; else console.log(`miss #${c.id}: expected ${c.expect}, got ${got}: ${c.text}`);
  if (c.expect === 'urgent' && got === 'urgent') urgentCaught++;
}
const urgent = cases.filter((c) => c.expect === 'urgent').length;
// claude-haiku-5-5 list price per million tokens for prompts up to 100K: $0.10 in, $0.50 out.
const cost = (input * 0.1 + output * 0.5) / 1e6;
console.log(`model ${request.model}: ${correct}/${cases.length} correct, urgent recall ${urgentCaught}/${urgent}`);
console.log(`tokens ${input} in / ${output} out, about $${cost.toFixed(5)} for the run [Estimate]`);
process.exit(urgentCaught === urgent && correct / cases.length >= 0.9 ? 0 : 1);

// Local stand-in for Twilio, Anthropic and the alert channel. Its "classifier" is a keyword match
// that only exercises the plumbing. It says nothing about model quality: see evals/.
import { createServer } from 'node:http';

let log, fail;
const reset = () => { log = { sms: [], classify: [], alerts: [] }; fail = { twilio: false, anthropic: null }; };
reset();

const send = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };

createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  if (req.url === '/_log') return send(res, 200, log);
  if (req.url === '/_reset') { reset(); return send(res, 200, {}); }
  if (req.url === '/_fail') { Object.assign(fail, JSON.parse(raw)); return send(res, 200, fail); }
  if (req.url === '/alerts') { log.alerts.push(JSON.parse(raw)); return send(res, 200, {}); }

  if (req.url.endsWith('/Messages.json')) {
    if (!req.headers.authorization?.startsWith('Basic ')) return send(res, 401, { message: 'no auth' });
    if (fail.twilio) return send(res, 500, { message: 'mock Twilio outage' });
    const p = Object.fromEntries(new URLSearchParams(raw));
    log.sms.push({ to: p.To, from: p.From, body: p.Body });
    return send(res, 201, { sid: `SMmock${log.sms.length}` });
  }

  if (req.url === '/v1/messages') {
    if (!req.headers['x-api-key']) return send(res, 401, { message: 'no key' });
    const body = JSON.parse(raw);
    log.classify.push(body);
    if (fail.anthropic === 'error') return send(res, 529, { type: 'error', error: { type: 'overloaded_error' } });
    const text = body.messages[0].content.toLowerCase();
    const category = /leak|flood|burst|gas|no heat/.test(text) ? 'urgent' : /quote|price|estimate|cost|how much/.test(text) ? 'quote' : 'other';
    const out = fail.anthropic === 'garbage' ? 'sure, this looks urgent!' : JSON.stringify({ category });
    return send(res, 200, { content: [{ type: 'text', text: out }], stop_reason: 'end_turn' });
  }
  send(res, 404, {});
}).listen(4000);

// End-to-end test against the local stack (docker compose up). Run: node test/e2e.mjs
import { createHmac } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const N8N = 'http://localhost:5678', MOCK = 'http://localhost:4000';
const env = Object.fromEntries(readFileSync(new URL('../.env', import.meta.url), 'utf8')
  .split('\n').filter((l) => l && !l.startsWith('#')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));

const sql = (q) => execFileSync('docker', ['compose', 'exec', '-T', 'postgres', 'psql', '-U', env.POSTGRES_USER, '-d', env.POSTGRES_DB, '-tAc', q], { encoding: 'utf8' }).trim();
const mock = async (path, body) => (await fetch(MOCK + path, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body) })).json();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function twilio(path, params, { badSignature = false } = {}) {
  const url = `${N8N}/webhook/${path}`;
  const signed = url + Object.keys(params).sort().map((k) => k + params[k]).join('');
  const sig = createHmac('sha1', badSignature ? 'wrong-token' : env.TWILIO_AUTH_TOKEN).update(signed).digest('base64');
  const res = await fetch(url, { method: 'POST', headers: { 'x-twilio-signature': sig }, body: new URLSearchParams(params) });
  return { status: res.status, type: res.headers.get('content-type'), body: await res.text() };
}
let n = 0;
const run = Date.now();
const call = (from, extra = {}, opts) => twilio('twilio-dial-result', { CallSid: `CA${run}${++n}`, From: from, DialCallStatus: 'no-answer', ...extra }, opts);
const text = (from, body, sid = `SM${run}${++n}`) => twilio('twilio-sms', { MessageSid: sid, From: from, Body: body });

// Work continues after the webhook responds, so poll until the condition holds.
async function until(check, ms = 8000) {
  for (const end = Date.now() + ms; ;) {
    const v = await check();
    if (v || Date.now() > end) return v;
    await sleep(200);
  }
}
const settle = () => sleep(1500); // for "nothing should happen" assertions

let passed = 0, failed = 0;
const ok = (cond, name, detail = '') => { cond ? passed++ : failed++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + detail}`); };
const smsTo = async (to) => (await mock('/_log')).sms.filter((m) => m.to === to);

sql('TRUNCATE calls, messages, opt_outs, dlq_events');
await mock('/_reset', {});

const voice = await twilio('twilio-voice', { CallSid: 'CAvoice', From: '+15555550111' });
ok(voice.status === 200 && voice.body.includes('<Number>+15555550101</Number>') && voice.body.includes('/webhook/twilio-dial-result'), 'inbound call rings the owner', JSON.stringify(voice));

const bad = await call('+15555550112', {}, { badSignature: true });
await settle();
ok(bad.status === 403 && (await smsTo('+15555550112')).length === 0, 'bad signature is rejected and sends nothing', JSON.stringify(bad));

const sid = `CAdupe${run}`;
const first = await call('+15555550113', { CallSid: sid });
ok(first.status === 200 && first.body.includes('<Say>'), 'missed call is answered with TwiML', JSON.stringify(first));
ok(await until(async () => (await smsTo('+15555550113')).length === 1), '[SOW 1] one missed call sends one text');
await call('+15555550113', { CallSid: sid });
await settle();
ok((await smsTo('+15555550113')).length === 1, '[SOW 2] repeated notification sends no second text');
ok(sql(`SELECT sms_status FROM calls WHERE call_sid = '${sid}'`) === 'sent', 'send is recorded');

await call('+15555550113');
await settle();
ok((await smsTo('+15555550113')).length === 1, 'second call inside the cooldown sends nothing');

await call('+15555550114', { DialCallStatus: 'completed' });
await call('anonymous');
await call('+266696687');
await settle();
ok((await smsTo('+15555550114')).length === 0 && (await smsTo('anonymous')).length === 0 && (await smsTo('+266696687')).length === 0, 'answered and blocked-ID calls send nothing');

await text('+15555550115', 'Stop.');
await settle();
await call('+15555550115');
await settle();
ok((await smsTo('+15555550115')).length === 0, '[SOW 3] a number that sent STOP gets no text');
await text('+15555550115', 'START');
await settle();
await call('+15555550115');
ok(await until(async () => (await smsTo('+15555550115')).length === 1), 'START lifts the opt-out');

const burst = '+15555550125';
await Promise.all([1, 2, 3, 4, 5].map(() => call(burst, { CallSid: `CAsame${run}` })).concat([1, 2, 3, 4, 5].map(() => call(burst))));
await settle();
ok((await smsTo(burst)).length === 1, '10 concurrent webhooks from one caller send one text');

await call('+15555550126', { DialCallStatus: 'canceled' });
ok(await until(async () => (await smsTo('+15555550126')).length === 1), 'caller who hangs up while ringing gets a text');

const replies = [['+15555550116', "pipe burst, water everywhere, please hurry", 'URGENT'], ['+15555550117', 'how much for a water heater, installed?', 'QUOTE'], ['+15555550118', "wrong number, sorry", 'OTHER']];
for (const [from, body, label] of replies) {
  await text(from, body);
  const alert = await until(async () => (await smsTo('+15555550101')).find((m) => m.body === `[${label}] ${from}: ${body}`));
  ok(alert, `[SOW 4] ${label} reply reaches the owner with its label (commas intact)`);
}

const before = (await mock('/_log')).classify.length;
const dupSid = `SMdupe${run}`;
await text('+15555550119', 'need a quote', dupSid);
await settle();
await text('+15555550119', 'need a quote', dupSid);
await settle();
ok((await mock('/_log')).classify.length === before + 1, 'repeated SMS webhook is classified once');

for (const mode of ['error', 'garbage']) {
  await mock('/_fail', { anthropic: mode });
  const from = mode === 'error' ? '+15555550120' : '+15555550121';
  await text(from, 'my basement is flooding');
  ok(await until(async () => (await smsTo('+15555550101')).find((m) => m.body.startsWith(`[NEEDS HUMAN] ${from}`)), 20000), `classifier ${mode}: owner is told to read it`);
  ok(sql(`SELECT count(*) FROM dlq_events WHERE source = 'classifier'`) === (mode === 'error' ? '1' : '2'), `classifier ${mode}: dead-lettered`);
}
await mock('/_fail', { anthropic: null, twilio: true });

await call('+15555550122');
ok(await until(() => sql(`SELECT count(*) FROM dlq_events WHERE source = 'text_back'`) === '1'), '[SOW 5] failed send lands in the failure queue');
ok(sql(`SELECT sms_status FROM calls WHERE caller = '+15555550122'`) === 'failed', 'call is marked failed, not sent');
await mock('/_fail', { twilio: false });
await call('+15555550122');
await settle();
ok((await smsTo('+15555550122')).length === 0, 'caller with an unreviewed failed send is held');
sql(`UPDATE dlq_events SET resolved_at = now() WHERE source = 'text_back'`);
await call('+15555550122');
ok(await until(async () => (await smsTo('+15555550122')).length === 1), 'resolving the failure releases the caller');
await mock('/_fail', { twilio: true });
await text('+15555550123', 'can I get a price');
ok(await until(() => sql(`SELECT count(*) FROM dlq_events WHERE source = 'owner_alert'`) === '1'), 'failed owner alert is dead-lettered with the message');
await mock('/_fail', { twilio: false });

sql(`INSERT INTO calls (call_sid, caller, decision, sms_status, created_at) VALUES ('CAstuck', '+15555550124', 'send', 'pending', now() - interval '10 minutes')`);
ok(await until(async () => (await mock('/_log')).alerts.some((a) => a.text.includes('[text_back]')), 45000), '[SOW 5] failure raises an alert');
ok(await until(() => sql(`SELECT count(*) FROM dlq_events WHERE source = 'sweeper'`) === '1', 45000), 'work stuck mid-send is swept into the failure queue');
ok(await until(() => sql(`SELECT count(*) FROM dlq_events WHERE alerted_at IS NULL`) === '0', 45000), 'every failure row gets alerted');
ok(sql(`SELECT count(*) FROM dlq_events WHERE source = 'unhandled'`) === '0', 'no unhandled workflow errors');

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

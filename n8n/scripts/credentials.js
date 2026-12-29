// Writes n8n credential files from environment variables. The output is imported and deleted by setup-n8n.sh.
const need = (k) => { const v = process.env[k]; if (!v) throw new Error(`missing env ${k}`); return v; };
const cred = (id, name, type, data) => ({ id, name, type, data });
process.stdout.write(JSON.stringify([
  cred('credPostgres0001', 'App Postgres', 'postgres', { host: 'postgres', port: 5432, database: need('POSTGRES_DB'), user: need('POSTGRES_USER'), password: need('POSTGRES_PASSWORD'), ssl: 'disable' }),
  cred('credTwilioHmac01', 'Twilio auth token (HMAC)', 'crypto', { hmacSecret: need('TWILIO_AUTH_TOKEN') }),
  cred('credTwilioBasic1', 'Twilio SID and token', 'httpBasicAuth', { user: need('TWILIO_ACCOUNT_SID'), password: need('TWILIO_AUTH_TOKEN') }),
  cred('credAnthropic001', 'Anthropic x-api-key', 'httpHeaderAuth', { name: 'x-api-key', value: need('ANTHROPIC_API_KEY') }),
]));

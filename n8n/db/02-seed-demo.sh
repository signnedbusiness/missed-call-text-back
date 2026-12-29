#!/bin/sh
# DEMO DATA. Fictional business, 555-01xx numbers, mock API endpoints.
set -eu
psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
  -v classifier="$(cat /prompts/classify-reply.json)" <<'SQL'
INSERT INTO settings (business_name, twilio_number, twilio_account_sid, owner_phone, sms_template,
  public_url, twilio_api_base, anthropic_api_base, alert_webhook_url, classifier_request)
VALUES ('Demo Plumbing Co', '+15555550100', 'ACdemo0000000000000000000000000000', '+15555550101',
  'Demo Plumbing Co: sorry we missed your call. What can we help with? Reply STOP to opt out.',
  'http://localhost:5678', 'http://mock:4000', 'http://mock:4000', 'http://mock:4000/alerts',
  :'classifier'::jsonb);
SQL

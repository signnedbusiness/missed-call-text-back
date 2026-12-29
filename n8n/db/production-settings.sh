#!/bin/sh
# Insert the one settings row for a real client. Fill in the values, then run:  sh db/production-settings.sh
set -eu
set -a; . ./.env; set +a

BUSINESS_NAME='REPLACE'
TWILIO_NUMBER='+1REPLACE'
OWNER_PHONE='+1REPLACE'
PUBLIC_URL='https://REPLACE'        # no trailing slash; must match the URL set in Twilio
ALERT_WEBHOOK_URL='https://REPLACE' # Slack or Discord incoming webhook; a channel that is not SMS
SMS_TEMPLATE="$BUSINESS_NAME: sorry we missed your call. What can we help with? Reply STOP to opt out."

case "$BUSINESS_NAME$TWILIO_NUMBER$OWNER_PHONE$PUBLIC_URL$ALERT_WEBHOOK_URL" in *REPLACE*) echo "Fill in every REPLACE first." >&2; exit 1;; esac

docker compose -f docker-compose.yml exec -T postgres psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
  -v business="$BUSINESS_NAME" -v number="$TWILIO_NUMBER" -v sid="$TWILIO_ACCOUNT_SID" -v owner="$OWNER_PHONE" \
  -v template="$SMS_TEMPLATE" -v url="$PUBLIC_URL" -v alerts="$ALERT_WEBHOOK_URL" \
  -v classifier="$(cat prompts/classify-reply.json)" <<'SQL'
INSERT INTO settings (business_name, twilio_number, twilio_account_sid, owner_phone, sms_template,
  public_url, twilio_api_base, anthropic_api_base, alert_webhook_url, classifier_request)
VALUES (:'business', :'number', :'sid', :'owner', :'template',
  :'url', 'https://api.twilio.com', 'https://api.anthropic.com', :'alerts', :'classifier'::jsonb)
ON CONFLICT (id) DO UPDATE SET (business_name, twilio_number, twilio_account_sid, owner_phone, sms_template, public_url, twilio_api_base, anthropic_api_base, alert_webhook_url, classifier_request)
  = (EXCLUDED.business_name, EXCLUDED.twilio_number, EXCLUDED.twilio_account_sid, EXCLUDED.owner_phone, EXCLUDED.sms_template, EXCLUDED.public_url, EXCLUDED.twilio_api_base, EXCLUDED.anthropic_api_base, EXCLUDED.alert_webhook_url, EXCLUDED.classifier_request);
SQL

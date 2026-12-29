# Missed-call text-back for home-services businesses

A caller the business misses gets one text within seconds. Their reply is sorted (urgent / quote / other) and sent to the owner's phone. A person answers every customer: the model only labels.

Built by Signned on self-hosted n8n, Postgres, Twilio and the Claude API. The business in the demo data is fictional.

```mermaid
flowchart TD
  A[Customer calls the business number] --> B{Twilio signature valid?}
  B -- no --> X[403]
  B -- yes --> C[Ring the owner]
  C -- answered --> Z[Done]
  C -- missed --> D{Claim in SQL: duplicate, opted out, held, cooldown?}
  D -- yes --> Z
  D -- no --> E[Send one fixed-template SMS, no retry]
  E --> F[Customer replies]
  F --> G{STOP or START?}
  G -- yes --> H[Update opt-out list]
  G -- no --> I[Claude labels the reply, schema-checked]
  I -- unusable or failed --> J[NEEDS HUMAN]
  I --> K[Text the owner: label, number, message]
  J --> K
  E -- failed --> L[(dlq_events)]
  J --> L
  K -- failed --> L
  L --> M[Alert on a non-SMS channel]
```

## Reliability decisions

| Decision | Failure it prevents |
|---|---|
| Dedupe, opt-out, hold and cooldown run in one SQL function under a per-caller lock | Twilio repeats a webhook, or two calls land at once, and the customer gets two texts |
| The text-back is never retried automatically | A timeout after Twilio accepted the message turns into a second text |
| A failed or unconfirmed send holds that caller until a person resolves it | The next call re-sends a message that may already have arrived |
| The model returns one of three labels; anything else becomes NEEDS HUMAN | Invented text reaching a customer; a bad label passing silently |
| Every failure is a row in `dlq_events`; one workflow alerts on it and retries the alert | A failure that only exists in a log nobody reads |
| Failure alerts go to Slack or Discord, not SMS | The alert failing for the same reason as the send |

## Run it locally (no Twilio or Anthropic account needed)

Needs Docker with Compose and Node 22.

```sh
cd n8n                 # from the repository root
cp .env.example .env
docker compose up -d
node test/e2e.mjs      # wipes the local tables, then checks behavior end to end
```

The mock server stands in for Twilio, Anthropic and the alert channel. Its "classifier" is a keyword match that tests the plumbing only.

## Score the real classifier

```sh
ANTHROPIC_API_KEY=... node evals/run.mjs
```

22 synthetic, hand-labeled replies, including Spanish and a prompt-injection attempt. Pass bar `[Assumption]`: every urgent case caught and 90% overall. It spends real money (a fraction of a cent `[Estimate]`).

## Go live

1. `cp .env.example .env` and set real values. Generate the passwords and `N8N_ENCRYPTION_KEY` with `openssl rand -hex 32`. Store the key somewhere off the server.
2. `docker compose -f docker-compose.yml up -d` (the `-f` leaves out the mock and demo data).
3. Create the n8n owner account right away, over an SSH tunnel. Put HTTPS in front with a tunnel or reverse proxy that exposes **only `/webhook/*`**, never the editor.
4. Fill in and run `sh db/production-settings.sh`.
5. In the [Twilio Console](https://console.twilio.com), on the business number:
   - Voice, "A call comes in": `POST https://YOUR-HOST/webhook/twilio-voice`
   - Voice **fallback URL**: a TwiML Bin containing `<Response><Dial>+1OWNERNUMBER</Dial></Response>`. **Without this, calls stop reaching the business if this server is down.**
   - Messaging, "A message comes in": `POST https://YOUR-HOST/webhook/twilio-sms`
6. Complete [A2P 10DLC registration](https://www.twilio.com/docs/messaging/compliance/a2p-10dlc) before sending to real customers.
7. Add an external uptime check on the server. If Postgres or n8n is down, nothing here can report it.
8. Run the five acceptance tests with real phones: missed call, repeated notification, STOP, labeled reply, forced failure.

## Operate

```sql
-- open failures
SELECT id, source, error, context, created_at FROM dlq_events WHERE resolved_at IS NULL ORDER BY id;
-- after checking Twilio's log and handling the customer (this also releases a held caller)
UPDATE dlq_events SET resolved_at = now() WHERE id = 1;
```

Monthly retainer report:

```sh
docker compose exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v month=2027-01-01 -v tz=America/New_York' < db/monthly-report.sql
```

The workflow JSON in this repo is the source of truth. Each `up` re-imports it and overwrites edits made in the n8n editor.

## Limits

- **Not yet tested against real Twilio or the real Claude API** unless a release note says so. The tests run against the mock.
- If the owner's voicemail answers before `ring_seconds` (default 18), Twilio reports the call as answered and no text goes out. Set voicemail to pick up later than that.
- A caller who hangs up while it is still ringing is treated as missed (`DialCallStatus` = `canceled`). Confirm this on a real number.
- A text message that is just "cancel" or "end" counts as an opt-out, as it does under Twilio's default keyword handling.
- Each reply is sorted on its own, with no conversation history. Photos (MMS) are not forwarded to the owner.
- Calls are not recorded.
- `calls` and `messages` hold caller numbers and message text with no automatic purge. n8n execution data is pruned after 14 days. Delete the tables' data when a client leaves.
- One business per deployment.

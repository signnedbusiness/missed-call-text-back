#!/bin/sh
# One-shot: import credentials and workflows, then publish. Safe to re-run.
set -eu
umask 077
node /app/scripts/credentials.js > /tmp/credentials.json
n8n import:credentials --input=/tmp/credentials.json
rm /tmp/credentials.json
n8n import:workflow --separate --input=/app/workflows
for id in wfUnhandledError wfInboundCall001 wfMissedCall0001 wfSmsReply000001 wfAlerter0000001; do
  n8n publish:workflow --id="$id"
done

# Missed-call text-back (Temporal, Python)

A caller who gets no answer receives a text right away. Their reply, or their silence, goes to the business owner. The waiting and retrying is done by a [Temporal](https://docs.temporal.io) Workflow, so a restart does not lose the follow-up.

A second build of this flow on n8n and Postgres, with Twilio signature checks and STOP handling, is in [`n8n/`](n8n/README.md). It is tested against a mock only.

**Status:** reference build. **SMS is faked** (written to the log). There is no phone provider or inbound webhook yet, and it has not been used with a real business.

## Data flow

```mermaid
flowchart LR
    A[Missed call<br/>caller number + call_sid] -->|start Workflow<br/>ID: missed-call:number:call_sid| W[MissedCallTextBackWorkflow]
    W --> S[send_missed_call_sms<br/>retries up to 5 times]
    S <--> G[(SQLite send guard<br/>keyed by call_sid)]
    W --> Q{caller_replied Signal<br/>before timeout?}
    Q -->|yes| H[handoff_to_owner<br/>with reply text]
    Q -->|no| N[handoff_to_owner<br/>call back]
```

In this build the "missed call" and the reply come from the test scripts.

## Guardrails

| Risk | What handles it |
|---|---|
| The same call event arrives twice | Workflow ID includes `call_sid`; `REJECT_DUPLICATE` is set by the starter |
| Provider is down briefly | Retry Policy with exponential backoff |
| Worker restarts, then the send runs again | `call_sid` is claimed on disk before sending |
| Worker dies mid-send | No resend; the owner handoff is flagged "call back" |
| Code change breaks running Workflows | Replay test against recorded Event History |

## Run it

Needs Python 3.10+ and the [Temporal CLI](https://docs.temporal.io/develop/run-a-development-server).

```bash
temporal server start-dev            # terminal 1

python -m venv .venv                 # terminal 2
source .venv/bin/activate            # Windows: .\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
python worker.py

python test_replay.py                # terminal 3, same venv
python test_reliability.py           # does not need worker.py
```

## What the tests show

- A reply Signal and a no-reply timeout both finish, and both histories replay.
- Two simulated provider failures, then success: three attempts, one text.
- A duplicate start is rejected while the Workflow runs and after it completes.
- A second send for the same `call_sid` is skipped using the on-disk record.
- A claim left by a crashed attempt is not resent.

## Known limits

- The guard is a local SQLite file. Workers on several machines need a shared database.
- If a real provider accepts a text and then returns an error, a retry would send it again. Use the provider's idempotency or message lookup.
- The phone number is in the Workflow ID and Event History. Hash or encrypt it before using real customer data.
- No opt-out handling or SMS registration. Both are needed before texting real people.
- The `REJECT_DUPLICATE` check only lasts as long as Temporal retains the closed Workflow.

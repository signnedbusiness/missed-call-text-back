"""Side effects live here. No real SMS provider: sending is faked and logged."""

import os
import sqlite3
from contextlib import closing
from pathlib import Path

from temporalio import activity

from shared import MissedCallInput

UNCONFIRMED = "unconfirmed"


def _connect() -> sqlite3.Connection:
    default = Path(__file__).with_name("sms_guard.db")
    db = sqlite3.connect(os.environ.get("SMS_GUARD_DB", default), timeout=5)
    db.execute("CREATE TABLE IF NOT EXISTS sends (call_sid TEXT PRIMARY KEY, message_id TEXT)")
    return db


def _deliver(call: MissedCallInput) -> str:
    """The fake provider. A real one goes here."""
    activity.logger.info(
        "FAKE SMS to %s: 'Sorry we missed your call. How can we help?' idempotency_key=%s",
        call.caller_number,
        call.call_sid,
    )
    return f"fake-sms-{call.call_sid}"


@activity.defn
def send_missed_call_sms(call: MissedCallInput) -> str:
    """Send at most once per call_sid, across retries and Worker restarts."""
    with closing(_connect()) as db:
        # Claim the call_sid on disk BEFORE sending.
        with db:
            claimed = db.execute(
                "INSERT OR IGNORE INTO sends (call_sid) VALUES (?)", (call.call_sid,)
            ).rowcount
        if not claimed:
            row = db.execute(
                "SELECT message_id FROM sends WHERE call_sid = ?", (call.call_sid,)
            ).fetchone()
            if row and row[0]:
                activity.logger.info("Duplicate send skipped, idempotency_key=%s", call.call_sid)
                return row[0]
            # An earlier attempt died mid-send. Do not risk a second text.
            activity.logger.warning("Send unconfirmed, not resending: %s", call.call_sid)
            return UNCONFIRMED

        try:
            message_id = _deliver(call)
        except Exception:
            # The provider reported failure, so release the claim for the retry.
            with db:
                db.execute("DELETE FROM sends WHERE call_sid = ?", (call.call_sid,))
            raise

        with db:
            db.execute(
                "UPDATE sends SET message_id = ? WHERE call_sid = ?", (message_id, call.call_sid)
            )
        return message_id


@activity.defn
async def handoff_to_owner(
    call: MissedCallInput, reply_text: str | None, sms_unconfirmed: bool
) -> str:
    if sms_unconfirmed:
        activity.logger.warning(
            "HANDOFF %s: text may not have been sent, call back", call.caller_number
        )
    if reply_text is None:
        activity.logger.info("HANDOFF %s: no reply before timeout, call back", call.caller_number)
        return "no_reply_timeout"

    activity.logger.info("HANDOFF %s: caller replied: %r", call.caller_number, reply_text)
    return "caller_replied"

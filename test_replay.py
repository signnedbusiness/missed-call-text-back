"""Needs `temporal server start-dev` and `python worker.py` running."""

import asyncio
import uuid
from datetime import timedelta

from temporalio.client import Client
from temporalio.common import WorkflowIDReusePolicy
from temporalio.worker import Replayer

from shared import TASK_QUEUE, MissedCallInput, SmsReplySignal
from workflows import MissedCallTextBackWorkflow


async def run_case(client: Client, name: str, reply: str | None, timeout_s: int) -> None:
    call = MissedCallInput("+15555550123", f"CA{uuid.uuid4().hex}", timeout_s)
    handle = await client.start_workflow(
        MissedCallTextBackWorkflow.run,
        call,
        id=f"missed-call:{call.caller_number}:{call.call_sid}",
        task_queue=TASK_QUEUE,
        # A redelivered webhook for the same call must not text the caller twice.
        id_reuse_policy=WorkflowIDReusePolicy.REJECT_DUPLICATE,
        execution_timeout=timedelta(minutes=30),
    )
    if reply is not None:
        await handle.signal(MissedCallTextBackWorkflow.caller_replied, SmsReplySignal(reply))

    result = await asyncio.wait_for(handle.result(), timeout=60)
    expected = "caller_replied" if reply is not None else "no_reply_timeout"
    assert result == expected, f"{name}: expected {expected}, got {result}"

    history = await handle.fetch_history()
    # Raises if the current Workflow code does not match this history.
    await Replayer(workflows=[MissedCallTextBackWorkflow]).replay_workflow(history)

    print(f"PASS {name}: id={handle.id}")
    print(f"     result={result} history_events={len(history.events)} replay=OK")


async def main() -> None:
    client = await Client.connect("localhost:7233")
    await run_case(client, "reply-signal", "My water heater is leaking", 900)
    await run_case(client, "no-reply-timeout", None, 3)
    print("ALL PASS")


if __name__ == "__main__":
    asyncio.run(main())

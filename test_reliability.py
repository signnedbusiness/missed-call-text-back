"""Duplicate, retry, and crash cases. Needs only `temporal server start-dev`.

Runs its own Worker on a private Task Queue with a temporary send database.
"""

import asyncio
import os
import tempfile
import uuid
from concurrent.futures import ThreadPoolExecutor

from temporalio.client import Client
from temporalio.common import WorkflowIDReusePolicy
from temporalio.exceptions import WorkflowAlreadyStartedError
from temporalio.testing import ActivityEnvironment
from temporalio.worker import Replayer, Worker

import activities
from shared import MissedCallInput, SmsReplySignal
from workflows import MissedCallTextBackWorkflow

delivered: list[str] = []  # one entry per text the fake provider accepted
failures_left = 0
attempts = 0
real_deliver = activities._deliver


def flaky_deliver(call: MissedCallInput) -> str:
    global attempts, failures_left
    attempts += 1
    if failures_left:
        failures_left -= 1
        raise ConnectionError("simulated provider outage")
    delivered.append(call.call_sid)
    return real_deliver(call)


def new_call() -> MissedCallInput:
    return MissedCallInput("+15555550123", f"CA{uuid.uuid4().hex}", 900)


async def main() -> None:
    global failures_left, attempts
    activities._deliver = flaky_deliver
    client = await Client.connect("localhost:7233")
    queue = f"reliability-{uuid.uuid4().hex}"

    async with Worker(
        client,
        task_queue=queue,
        workflows=[MissedCallTextBackWorkflow],
        activities=[activities.send_missed_call_sms, activities.handoff_to_owner],
        activity_executor=ThreadPoolExecutor(max_workers=4),
    ):

        async def start(call: MissedCallInput):
            return await client.start_workflow(
                MissedCallTextBackWorkflow.run,
                call,
                id=f"missed-call:{call.caller_number}:{call.call_sid}",
                task_queue=queue,
                id_reuse_policy=WorkflowIDReusePolicy.REJECT_DUPLICATE,
            )

        async def rejected(call: MissedCallInput) -> bool:
            try:
                await start(call)
            except WorkflowAlreadyStartedError:
                return True
            return False

        # 1. Provider fails twice, Temporal retries, caller gets one text.
        call, failures_left, attempts = new_call(), 2, 0
        handle = await start(call)
        assert await rejected(call), "duplicate accepted while running"
        await handle.signal(MissedCallTextBackWorkflow.caller_replied, SmsReplySignal("hi"))
        assert await asyncio.wait_for(handle.result(), 60) == "caller_replied"
        assert attempts == 3 and delivered == [call.call_sid], (attempts, delivered)
        await Replayer(workflows=[MissedCallTextBackWorkflow]).replay_workflow(
            await handle.fetch_history()
        )
        print("PASS retry: 3 attempts, 1 text, replay OK")

        # 2. Redelivered webhook after completion.
        assert await rejected(call), "duplicate accepted after completion"
        print("PASS duplicate start: rejected while running and after completion")

    # 3. A new database connection (as after a restart) still remembers the send.
    env = ActivityEnvironment()
    env.run(activities.send_missed_call_sms, call)
    assert delivered == [call.call_sid], delivered
    print("PASS duplicate send: skipped using the on-disk record")

    # 4. Process died after claiming, before recording the result.
    crashed = new_call()
    db = activities._connect()
    with db:
        db.execute("INSERT INTO sends (call_sid) VALUES (?)", (crashed.call_sid,))
    db.close()
    assert env.run(activities.send_missed_call_sms, crashed) == activities.UNCONFIRMED
    assert crashed.call_sid not in delivered
    print("PASS crash mid-send: no resend, reported unconfirmed")
    print("ALL PASS")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        os.environ["SMS_GUARD_DB"] = os.path.join(tmp, "guard.db")
        asyncio.run(main())

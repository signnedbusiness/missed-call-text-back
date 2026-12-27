"""Deterministic orchestration only: no I/O, clocks, or randomness."""

import asyncio
from datetime import timedelta

from temporalio import workflow
from temporalio.common import RetryPolicy

with workflow.unsafe.imports_passed_through():
    from activities import UNCONFIRMED, handoff_to_owner, send_missed_call_sms
    from shared import MissedCallInput, SmsReplySignal

RETRY = RetryPolicy(
    initial_interval=timedelta(seconds=1),
    backoff_coefficient=2.0,
    maximum_interval=timedelta(seconds=30),
    maximum_attempts=5,
)


@workflow.defn
class MissedCallTextBackWorkflow:
    def __init__(self) -> None:
        self._reply: str | None = None

    @workflow.signal
    def caller_replied(self, reply: SmsReplySignal) -> None:
        # The first reply wins.
        if self._reply is None:
            self._reply = reply.body

    @workflow.run
    async def run(self, call: MissedCallInput) -> str:
        sms = await workflow.execute_activity(
            send_missed_call_sms,
            call,
            start_to_close_timeout=timedelta(seconds=10),
            retry_policy=RETRY,
        )

        try:
            await workflow.wait_condition(
                lambda: self._reply is not None,
                timeout=timedelta(seconds=call.reply_timeout_seconds),
            )
        except asyncio.TimeoutError:
            pass  # No reply: hand off with None.

        return await workflow.execute_activity(
            handoff_to_owner,
            args=[call, self._reply, sms == UNCONFIRMED],
            start_to_close_timeout=timedelta(seconds=10),
            retry_policy=RETRY,
        )

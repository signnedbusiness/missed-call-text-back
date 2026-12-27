"""Types shared by the Workflow, Activities, Worker, and test."""

from dataclasses import dataclass

TASK_QUEUE = "missed-call-text-back"


@dataclass
class MissedCallInput:
    caller_number: str
    call_sid: str
    reply_timeout_seconds: int = 900


@dataclass
class SmsReplySignal:
    body: str

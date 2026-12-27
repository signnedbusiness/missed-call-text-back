import asyncio
import logging
from concurrent.futures import ThreadPoolExecutor

from temporalio.client import Client
from temporalio.worker import Worker

from activities import handoff_to_owner, send_missed_call_sms
from shared import TASK_QUEUE
from workflows import MissedCallTextBackWorkflow


async def main() -> None:
    logging.basicConfig(level=logging.INFO)
    client = await Client.connect("localhost:7233")
    worker = Worker(
        client,
        # send_missed_call_sms is a sync Activity (disk I/O), so it needs threads.
        activity_executor=ThreadPoolExecutor(max_workers=10),
        task_queue=TASK_QUEUE,
        workflows=[MissedCallTextBackWorkflow],
        activities=[send_missed_call_sms, handoff_to_owner],
    )
    logging.info("Worker polling task queue %s", TASK_QUEUE)
    await worker.run()


if __name__ == "__main__":
    asyncio.run(main())

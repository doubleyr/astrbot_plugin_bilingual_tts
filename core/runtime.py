"""Bounded background delivery, one active voice per conversation."""

from __future__ import annotations

import asyncio
import time
from collections import Counter, deque
from collections.abc import Awaitable, Callable
from contextvars import Context, copy_context
from dataclasses import dataclass

from astrbot.api import logger

from ..defaults import TTS_QUEUE_SEC
from .diagnostics import step
from .turn import reply_state

# One stalled service must not take every place before independent service queues run.
MAX_PER_SERVICE = 64
MAX_PENDING = 2 * MAX_PER_SERVICE
MAX_PENDING_PER_CHAT = 4


@dataclass(repr=False, eq=False)
class Job:
    submitted: float
    start: Callable[[float], Awaitable[object]]
    context: Context
    event: object
    service: object
    expiry: asyncio.TimerHandle | None = None


class DeliveryQueue:
    """Only the conversation that just finished needs to start its next job."""

    def __init__(self, counts):
        self.counts = counts
        self.waiting: dict[object, deque[Job]] = {}
        self.active: dict[object, asyncio.Task] = {}
        self.services = Counter()
        self.waiting_for_slot = set()
        self.closed = False
        self.idle = asyncio.Event()
        self.idle.set()

    @property
    def depth(self):
        return sum(map(len, self.waiting.values()))

    @staticmethod
    def _release(event):
        if join := reply_state(event).join:
            join.set()

    def submit(self, key, start, event, service=None):
        if self.closed:
            step(event, "queue", "cancelled", outcome="cancelled")
            return self._release(event)
        if (self.services[service] >= MAX_PER_SERVICE
                or len(self.waiting.get(key, ())) >= MAX_PENDING_PER_CHAT
                or self.depth + len(self.active) >= MAX_PENDING):
            self.counts["busy"] += 1
            step(event, "queue", "busy", outcome="busy")
            return self._release(event)
        step(event, "queue", "submitted")
        job = Job(time.monotonic(), start, copy_context(), event, service)
        self.services[service] += 1
        self.idle.clear()
        if key not in self.active:
            self._start(key, job)
            return
        self.waiting.setdefault(key, deque()).append(job)
        job.expiry = asyncio.get_running_loop().call_later(
            TTS_QUEUE_SEC, self._expire, key, job, context=Context()
        )

    def _start(self, key, job):
        task = job.context.run(asyncio.create_task, job.start(job.submitted))
        self.active[key] = task
        task.add_done_callback(lambda t: self._done(key, t, job), context=Context())

    def _finish(self, job):
        self.services[job.service] -= 1
        if not self.services[job.service]:
            del self.services[job.service]
        self._release(job.event)

    def _expire(self, key, job):
        job.expiry = None
        items = self.waiting[key]
        items.remove(job)
        if not items:
            del self.waiting[key]
        self._finish(job)
        self.counts["expired"] += 1
        step(job.event, "queue", "expired", start=job.submitted, outcome="expired")

    def _done(self, key, task, job):
        self._finish(job)
        self.active.pop(key, None)
        if not task.cancelled() and (error := task.exception()) is not None:
            logger.warning(f"[更好的TTS] 后台语音任务异常 ({type(error).__name__})")
        while items := self.waiting.get(key):
            job = items[0]
            if job.expiry is not None:
                job.expiry.cancel()
                job.expiry = None
            if time.monotonic() - job.submitted >= TTS_QUEUE_SEC:
                self._expire(key, job)
                continue
            items.popleft()
            if not items:
                del self.waiting[key]
            self._start(key, job)
            break
        if not self.active:
            self.idle.set()

    async def close(self):
        self.closed = True
        for items in self.waiting.values():
            for job in items:
                if job.expiry is not None:
                    job.expiry.cancel()
                self._finish(job)
                step(job.event, "queue", "cancelled", outcome="cancelled")
        self.waiting.clear()
        tasks = list(self.active.values())
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        self.active.clear()
        self.idle.set()

"""Per-instance bounded delivery scheduling."""
from __future__ import annotations

import asyncio
import time
from collections import OrderedDict, deque
from contextvars import Context, copy_context
from dataclasses import dataclass
from typing import Awaitable, Callable

from astrbot.api import logger

from ..defaults import TTS_QUEUE_SEC
from .diagnostics import step

MAX_PENDING = 32
MAX_PENDING_PER_CHAT = 4


@dataclass(repr=False)
class Job:
    submitted: float
    start: Callable[[float], Awaitable[None]]
    context: Context
    event: object


class DeliveryQueue:
    """Round-robin across conversations. No idle workers or unbounded per-event tasks."""

    def __init__(self, counts):
        self.counts = counts
        self.waiting = OrderedDict()
        self.active = {}
        self.closed = False
        self.timer = None
        self.idle = asyncio.Event()
        self.idle.set()

    @staticmethod
    def _release(event):
        if join := getattr(event, "_btts_join", None):
            join.set()

    def submit(self, key, start, event):
        if self.closed:
            step(event, "queue", "cancelled", outcome="cancelled")
            return self._release(event)
        self._expire()
        if self.depth + len(self.active) >= MAX_PENDING or len(self.waiting.get(key, ())) >= MAX_PENDING_PER_CHAT:
            self.counts["busy"] += 1
            step(event, "queue", "busy", outcome="busy")
            return self._release(event)
        step(event, "queue", "submitted")
        self.waiting.setdefault(key, deque()).append(Job(time.monotonic(), start, copy_context(), event))
        self.idle.clear()
        self._pump()

    @property
    def depth(self):
        return sum(map(len, self.waiting.values()))

    def _expire(self):
        cutoff = time.monotonic() - TTS_QUEUE_SEC
        for key, items in list(self.waiting.items()):
            while items and items[0].submitted <= cutoff:
                job = items.popleft()
                self._release(job.event)
                self.counts["expired"] += 1
                step(job.event, "queue", "expired", start=job.submitted, outcome="expired")
            if not items:
                del self.waiting[key]

    def _pump(self):
        if self.timer:
            self.timer.cancel()
            self.timer = None
        if self.closed:
            return
        self._expire()
        while self.waiting:
            key = next((k for k in self.waiting if k not in self.active), None)
            if key is None:
                break
            items = self.waiting.pop(key)
            job = items.popleft()
            if items:
                self.waiting[key] = items
            task = job.context.run(asyncio.create_task, job.start(job.submitted))
            self.active[key] = task
            task.add_done_callback(lambda t, k=key, e=job.event: self._done(k, t, e))
        if self.waiting:
            first = min(items[0].submitted for items in self.waiting.values())
            self.timer = asyncio.get_running_loop().call_later(
                max(0, first + TTS_QUEUE_SEC - time.monotonic()), self._pump
            )
        elif not self.active:
            self.idle.set()

    def _done(self, key, task, event):
        self._release(event)
        self.active.pop(key, None)
        if not task.cancelled() and (error := task.exception()) is not None:
            logger.warning(f"[更好的TTS] 后台语音任务异常 ({type(error).__name__})")
        self._pump()

    async def close(self):
        self.closed = True
        if self.timer:
            self.timer.cancel()
            self.timer = None
        for items in self.waiting.values():
            for job in items:
                self._release(job.event)
        self.waiting.clear()
        tasks = list(self.active.values())
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        self.active.clear()
        self.idle.set()

"""Per-instance bounded delivery scheduling and request coalescing."""
from __future__ import annotations

import asyncio
import time
from collections import OrderedDict, deque
from contextvars import Context, copy_context
from dataclasses import dataclass
from typing import Awaitable, Callable

from astrbot.api import logger

from ..defaults import TTS_CONCURRENCY_LIMIT, TTS_QUEUE_SEC

MAX_PENDING = 32
MAX_PENDING_PER_CHAT = 4


@dataclass(repr=False)
class Job:
    submitted: float
    start: Callable[[float], Awaitable[None]]
    context: Context


class DeliveryQueue:
    """Round-robin across conversations. No idle workers or unbounded per-event tasks."""

    def __init__(self, counts, trace):
        self.trace = trace
        self.counts = counts
        self.waiting = OrderedDict()
        self.active = {}
        self.closed = False
        self.durations = deque(maxlen=100)
        self.timer = None
        self.idle = asyncio.Event()
        self.idle.set()

    def submit(self, key, start, cooldown):
        if self.closed:
            return
        self._expire()
        if cooldown and (key in self.active or key in self.waiting):
            self.counts["cooldown"] += 1
            self.trace("delivery", "cooldown")
            return
        if self.depth >= MAX_PENDING or len(self.waiting.get(key, ())) >= MAX_PENDING_PER_CHAT:
            self.counts["busy"] += 1
            self.trace("delivery", "busy")
            return
        self.waiting.setdefault(key, deque()).append(Job(time.monotonic(), start, copy_context()))
        self.idle.clear()
        self._pump()

    @property
    def depth(self):
        return sum(map(len, self.waiting.values()))

    def _expire(self):
        cutoff = time.monotonic() - TTS_QUEUE_SEC
        for key, items in list(self.waiting.items()):
            while items and items[0].submitted <= cutoff:
                items.popleft()
                self.counts["expired"] += 1
                self.trace("delivery", "expired")
            if not items:
                del self.waiting[key]

    def _pump(self):
        if self.timer:
            self.timer.cancel()
            self.timer = None
        if self.closed:
            return
        self._expire()
        while len(self.active) < TTS_CONCURRENCY_LIMIT:
            key = next((k for k in self.waiting if k not in self.active), None)
            if key is None:
                break
            items = self.waiting.pop(key)
            job = items.popleft()
            if items:
                self.waiting[key] = items
            task = job.context.run(asyncio.create_task, job.start(job.submitted))
            self.active[key] = task
            task.add_done_callback(lambda t, k=key: self._done(k, t))
        if self.waiting:
            first = min(items[0].submitted for items in self.waiting.values())
            self.timer = asyncio.get_running_loop().call_later(
                max(0, first + TTS_QUEUE_SEC - time.monotonic()), self._pump
            )
        elif not self.active:
            self.idle.set()

    def _done(self, key, task):
        self.active.pop(key, None)
        if not task.cancelled() and (error := task.exception()) is not None:
            logger.warning(f"[更好的TTS] 后台语音任务异常 ({type(error).__name__})")
        self._pump()

    async def close(self):
        self.closed = True
        if self.timer:
            self.timer.cancel()
            self.timer = None
        self.waiting.clear()
        tasks = list(self.active.values())
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        self.active.clear()
        self.idle.set()


class SharedRequests:
    """Share only audio bytes. A cancelled caller never cancels another caller's audio."""

    def __init__(self):
        self.running = {}
        self.users = {}
        self.merged = 0
        self.closed = False

    async def fetch(self, key, create):
        if self.closed:
            raise RuntimeError("插件已卸载")
        task = self.running.get(key)
        if task is None:
            task = self.running[key] = asyncio.create_task(create())
            self.users[task] = 0
        else:
            self.merged += 1
        self.users[task] += 1
        try:
            return await asyncio.shield(task)
        finally:
            self.users[task] -= 1
            if not self.users[task]:
                del self.users[task]
                if self.running.get(key) is task:
                    self.running.pop(key, None)
                if not task.done():
                    task.cancel()
                    await asyncio.gather(task, return_exceptions=True)
                elif not task.cancelled():
                    task.exception()

    async def close(self):
        self.closed = True
        tasks = list(self.running.values())
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)

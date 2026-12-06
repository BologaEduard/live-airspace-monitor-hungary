"""Local live mode: poll OpenSky in the background and serve new frames and alerts.

Each poll is stored raw first (append-only SQLite, like `collect`) and then passed, as the
same row-shaped dict, to the same `process_poll` engine the replay bundles use. Live and
replay therefore share one causal code path. Credentials stay inside the server process.
"""

import json
import threading
import time
from collections import deque
from dataclasses import asdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable

from airspace_monitor.airspace import AIRPORTS
from airspace_monitor.collector import collect
from airspace_monitor.config import BoundingBox
from airspace_monitor.demo import COLUMNS, frame_from_attempt
from airspace_monitor.detector import RuleEngine
from airspace_monitor.opensky_client import CollectionAttempt
from airspace_monitor.storage import SnapshotStore

DEFAULT_MAX_FRAMES = 480  # two hours at the 15 s polling interval
DEFAULT_MAX_EVENTS = 5000


class LiveFeed:
    """Thread-safe rolling buffer of one live session, fed one stored poll at a time."""

    def __init__(
        self,
        engine: RuleEngine,
        *,
        bbox: BoundingBox,
        recording_name: str,
        model: dict | None,
        interval_seconds: float,
        max_frames: int = DEFAULT_MAX_FRAMES,
        max_events: int = DEFAULT_MAX_EVENTS,
        clock: Callable[[], float] = time.time,
    ) -> None:
        if type(max_frames) is not int or max_frames < 1:
            raise ValueError("Live frame buffer must be a positive integer.")
        self.engine = engine
        self.bbox = bbox
        self.recording_name = recording_name
        self.model = model
        self.interval_seconds = interval_seconds
        self.clock = clock
        self.lock = threading.Lock()
        self.seq = 0
        self.frames: deque[tuple[int, dict]] = deque(maxlen=max_frames)
        self.alerts: deque[tuple[int, dict]] = deque(maxlen=max_events)
        self.source_events: deque[tuple[int, dict]] = deque(maxlen=max_events)
        self.trimmed_through = 0  # highest seq whose frame left the buffer
        self.status = {
            "state": "starting",
            "stop_reason": None,
            "polls": 0,
            "failed_polls": 0,
            "last_poll": None,
            "last_success_completed_at": None,
            "next_poll_at": None,
            "wait_reason": None,
            "polls_today": 0,
            "day": None,
        }
        self.last_viewer: float | None = None

    def ingest(self, attempt: dict) -> None:
        with self.lock:
            self.seq += 1
            batch = self.engine.process_poll(attempt)
            self.alerts.extend((self.seq, event) for event in batch.alerts)
            self.source_events.extend((self.seq, event) for event in batch.source_events)
            previous = self.frames[-1][1]["time"] if self.frames else -1
            frame = frame_from_attempt(attempt, previous)
            if frame is not None:
                if len(self.frames) == self.frames.maxlen:
                    self.trimmed_through = self.frames[0][0]
                self.frames.append((self.seq, frame))
            status = self.status
            status["state"] = "running"
            status["wait_reason"] = None
            today = _utc_day(self.clock())
            status["polls_today"] = status["polls_today"] + 1 if status["day"] == today else 1
            status["day"] = today
            status["polls"] += 1
            status["failed_polls"] += attempt["outcome"] != "success"
            status["last_poll"] = {
                "outcome": attempt["outcome"],
                "http_status": attempt.get("http_status"),
                "completed_at": _epoch(attempt.get("completed_at")),
                "api_time": attempt.get("api_time"),
                "vector_count": attempt.get("vector_count"),
                "remaining_credits": attempt.get("remaining_credits"),
            }
            if attempt["outcome"] == "success":
                status["last_success_completed_at"] = status["last_poll"]["completed_at"]

    def schedule(self, delay: float) -> None:
        with self.lock:
            self.status["next_poll_at"] = round(self.clock() + delay, 1)

    def touch(self) -> None:
        """A viewer asked for data; hosted mode polls only while someone is watching."""
        with self.lock:
            self.last_viewer = self.clock()

    def polls_today(self) -> int:
        with self.lock:
            same_day = self.status["day"] == _utc_day(self.clock())
            return self.status["polls_today"] if same_day else 0

    def idle_for(self) -> float:
        with self.lock:
            return float("inf") if self.last_viewer is None else self.clock() - self.last_viewer

    def wait(self, reason: str) -> None:
        with self.lock:
            if self.status["state"] != "stopped":
                self.status.update(state="waiting", wait_reason=reason, next_poll_at=None)

    def stop(self, reason: str) -> None:
        with self.lock:
            self.status.update(state="stopped", stop_reason=reason, next_poll_at=None)

    def snapshot(self, after: int = 0) -> dict:
        """Everything newer than `after`; the whole buffer (reset) if `after` fell out of it."""
        if type(after) is not int or after < 0:
            raise ValueError("`after` must be a non-negative integer.")
        with self.lock:
            reset = after == 0 or after < self.trimmed_through or after > self.seq
            since = 0 if reset else after
            return {
                "schema_version": 1,
                "kind": "live",
                "seq": self.seq,
                "reset": reset,
                "server_time": round(self.clock(), 1),
                "status": {**self.status, "interval_seconds": self.interval_seconds},
                "source": {"recording_name": self.recording_name},
                "bbox": self.bbox.as_params(),
                "airports": [
                    {"icao": a.icao, "latitude": a.latitude, "longitude": a.longitude}
                    for a in AIRPORTS
                ],
                "model": self.model,
                "columns": list(COLUMNS),
                "frames": [frame for seq, frame in self.frames if seq > since],
                "alerts": [event for seq, event in self.alerts if seq > since],
                "source_events": [event for seq, event in self.source_events if seq > since],
            }


def _utc_day(moment: float) -> str:
    return datetime.fromtimestamp(moment, timezone.utc).date().isoformat()


def _epoch(value: object) -> int | None:
    try:
        parsed = datetime.fromisoformat(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return None
    return int(parsed.timestamp()) if parsed.tzinfo is not None else None


class _FeedingStore:
    """Stores the raw poll first, then feeds the stored row to the live engine."""

    def __init__(self, store: SnapshotStore, feed: LiveFeed) -> None:
        self.store, self.feed = store, feed

    def save(self, attempt: CollectionAttempt, *, run_id: str, bbox: BoundingBox) -> int:
        row_id = self.store.save(attempt, run_id=run_id, bbox=bbox)
        row = {
            "id": row_id,
            "run_id": run_id,
            "bbox_json": json.dumps(bbox.as_params(), sort_keys=True),
            **asdict(attempt),
        }
        self.feed.ingest(row)
        return row_id


class _Stopped(Exception):
    pass


class DemandGate:
    """Hosted mode: poll only while a viewer asked recently and today's budget is not used.

    The engine treats the resulting gap like any long source interval (over 45 s): loss
    baselines are cleared, so a pause never produces contact-loss alerts.
    """

    def __init__(self, idle_seconds: float, daily_poll_limit: int, check_seconds: float = 1):
        if not idle_seconds > 0 or type(daily_poll_limit) is not int or daily_poll_limit < 1:
            raise ValueError("Idle time and daily poll limit must be positive.")
        self.idle_seconds, self.daily_poll_limit = idle_seconds, daily_poll_limit
        self.check_seconds = check_seconds

    def blocked(self, feed: LiveFeed) -> str | None:
        if feed.polls_today() >= self.daily_poll_limit:
            return "daily_limit"
        if feed.idle_for() > self.idle_seconds:
            return "no_viewers"
        return None


class _GatedClient:
    def __init__(self, client, gate: DemandGate, feed: LiveFeed, stop: threading.Event):
        self.client, self.gate, self.feed, self.stop = client, gate, feed, stop
        self.bbox = client.bbox

    def fetch_states(self) -> CollectionAttempt:
        while (reason := self.gate.blocked(self.feed)) is not None:
            self.feed.wait(reason)
            if self.stop.wait(self.gate.check_seconds):
                raise _Stopped
        if self.stop.is_set():
            raise _Stopped
        return self.client.fetch_states()

    def close(self) -> None:
        self.client.close()


class LiveCollector:
    """Runs `collect` in a daemon thread; `stop()` ends it at the next wait."""

    def __init__(
        self,
        client,
        database: Path,
        feed: LiveFeed,
        *,
        duration_seconds: float,
        max_polls: int | None = None,
        gate: DemandGate | None = None,
    ) -> None:
        self.database, self.feed = database, feed
        self.duration_seconds, self.max_polls = duration_seconds, max_polls
        self._stop = threading.Event()
        self.client = client if gate is None else _GatedClient(client, gate, feed, self._stop)
        self.thread = threading.Thread(target=self._run, name="live-collector", daemon=True)
        self.summary = None

    def start(self) -> None:
        self.thread.start()

    def stop(self, timeout: float = 5) -> None:
        self._stop.set()
        if self.thread.is_alive():
            self.thread.join(timeout)

    def _monotonic(self) -> float:
        # Once stopped, time "runs out", so collect() leaves its loop after the current poll.
        return float("inf") if self._stop.is_set() else time.monotonic()

    def _sleep(self, delay: float) -> None:
        self.feed.schedule(delay)
        self._stop.wait(delay)

    def _run(self) -> None:
        try:
            with SnapshotStore(self.database) as store:
                self.summary = collect(
                    self.client,
                    _FeedingStore(store, self.feed),
                    interval_seconds=self.feed.interval_seconds,
                    duration_seconds=self.duration_seconds,
                    max_polls=self.max_polls,
                    monotonic=self._monotonic,
                    sleep=self._sleep,
                )
            reason = "stopped" if self._stop.is_set() else self.summary.stop_reason
        except _Stopped:
            reason = "stopped"
        except Exception:  # noqa: BLE001 - the UI must see that live mode ended
            reason = "collector_error"
        finally:
            self.client.close()
        self.feed.stop(reason)


def live_recording_path(directory: Path, now: datetime | None = None) -> Path:
    moment = now or datetime.now(timezone.utc)
    return directory / f"live-{moment.strftime('%Y%m%dT%H%M%SZ')}.sqlite3"


def live_engine(model_dir: Path) -> tuple[RuleEngine, dict | None]:
    """Hybrid engine when a trained model is available, otherwise rules only (stated)."""
    try:
        from airspace_monitor.anomaly_detector import IsolationForestScorer
        from airspace_monitor.hybrid import DEFAULT_PERSISTENCE, HybridEngine

        scorer = IsolationForestScorer.load(model_dir)
    except (ImportError, OSError, ValueError, KeyError):
        return RuleEngine(), None
    model = {
        "threshold": scorer.threshold,
        "persistence": DEFAULT_PERSISTENCE,
        "feature_order": scorer.metadata["feature_order"],
    }
    return HybridEngine(scorer, DEFAULT_PERSISTENCE), model

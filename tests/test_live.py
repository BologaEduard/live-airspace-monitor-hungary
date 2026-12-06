import json
import sqlite3
import threading
import time
from datetime import datetime, timezone

import pytest
from test_benchmark import synthetic_recording
from test_hybrid_demo import StubScorer, first_icao

from airspace_monitor.config import BoundingBox
from airspace_monitor.demo import build_bundle
from airspace_monitor.detector import RuleEngine
from airspace_monitor.hybrid import HybridEngine
from airspace_monitor.live import (
    DemandGate,
    LiveCollector,
    LiveFeed,
    live_engine,
    live_recording_path,
)
from airspace_monitor.opensky_client import CollectionAttempt


class ModelStub(StubScorer):
    threshold = 0.7
    metadata = {"feature_order": ["velocity_mps"]}


def feed_for(engine, **kwargs):
    return LiveFeed(
        engine, bbox=BoundingBox(), recording_name="live-test.sqlite3", model=None,
        interval_seconds=15, **kwargs,
    )


def as_attempt(row):
    """A scripted client result shaped like the stored row it becomes."""
    keys = ("requested_at", "completed_at", "phase", "outcome", "http_status", "raw_body",
            "api_time", "vector_count", "remaining_credits", "retry_after_seconds")
    return CollectionAttempt(**{key: row.get(key) for key in keys})


class FakeClient:
    def __init__(self, rows, *, fail=False):
        self.rows, self.fail, self.calls, self.closed = list(rows), fail, 0, False
        self.bbox = BoundingBox()

    def fetch_states(self):
        if self.fail:
            raise RuntimeError("boom")
        row = self.rows[min(self.calls, len(self.rows) - 1)]
        self.calls += 1
        return as_attempt(row)

    def close(self):
        self.closed = True


def wait_until(predicate, timeout=5):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.01)
    return False


def test_live_feed_produces_the_same_frames_and_alerts_as_the_replay_bundle():
    # Live and replay must share one causal path: same polls in, same decisions out.
    attempts = synthetic_recording(aircraft=8, polls=30)
    scorer = ModelStub(first_icao(attempts))
    feed = feed_for(HybridEngine(scorer, persistence=3))
    for attempt in attempts:
        feed.ingest(attempt)
    bundle = build_bundle(attempts, "replay.sqlite3", scorer, persistence=3)
    live = feed.snapshot()
    assert live["frames"] == bundle["frames"]
    assert live["alerts"] == bundle["alerts"]
    assert live["source_events"] == bundle["source_events"]
    assert any(event["alert_type"] == "kinematic_outlier" for event in live["alerts"])
    assert live["columns"] == bundle["columns"] and live["kind"] == "live"


def test_snapshot_returns_only_newer_items_and_resets_when_the_buffer_moved_on():
    attempts = synthetic_recording(aircraft=3, polls=6)
    feed = feed_for(RuleEngine(), max_frames=3)
    for attempt in attempts[:4]:
        feed.ingest(attempt)
    newer = feed.snapshot(after=3)
    assert newer["reset"] is False and newer["seq"] == 4
    assert [frame["time"] for frame in newer["frames"]] == [attempts[3]["api_time"]]
    assert feed.snapshot(after=4)["frames"] == []
    for attempt in attempts[4:]:
        feed.ingest(attempt)
    stale = feed.snapshot(after=1)  # its frames were trimmed: the client must start over
    assert stale["reset"] is True and len(stale["frames"]) == 3
    assert feed.snapshot(after=99)["reset"] is True  # a client from an older server session
    with pytest.raises(ValueError):
        feed.snapshot(after=-1)


def test_failed_poll_is_reported_as_a_source_problem_not_as_missing_aircraft():
    attempts = synthetic_recording(aircraft=3, polls=3)
    feed = feed_for(RuleEngine())
    feed.ingest(attempts[0])
    failed = {**attempts[1], "outcome": "http_error", "http_status": 503, "api_time": None,
              "raw_body": None}
    feed.ingest(failed)
    status = feed.snapshot()["status"]
    assert status["polls"] == 2 and status["failed_polls"] == 1
    assert status["last_poll"]["outcome"] == "http_error"
    assert status["last_poll"]["http_status"] == 503
    assert status["last_success_completed_at"] == attempts[0]["api_time"]
    assert len(feed.snapshot()["frames"]) == 1  # no frame invented for the failed poll
    assert feed.snapshot()["source_events"]  # the engine records the outage


def test_collector_stores_raw_polls_first_and_stops_at_the_poll_limit(tmp_path):
    rows = synthetic_recording(aircraft=3, polls=3)
    database = tmp_path / "live.sqlite3"
    feed = feed_for(RuleEngine())
    feed.interval_seconds = 0.01
    client = FakeClient(rows)
    collector = LiveCollector(client, database, feed, duration_seconds=30, max_polls=3)
    collector.start()
    collector.thread.join(5)
    assert not collector.thread.is_alive() and client.closed
    status = feed.snapshot()["status"]
    assert status["state"] == "stopped" and status["stop_reason"] == "max_polls_reached"
    with sqlite3.connect(database) as connection:
        stored = connection.execute("SELECT raw_body FROM collection_attempts").fetchall()
    assert [json.loads(body)["time"] for (body,) in stored] == [r["api_time"] for r in rows]
    assert len(feed.snapshot()["frames"]) == 3


def test_collector_stop_ends_the_thread_and_says_so(tmp_path):
    rows = synthetic_recording(aircraft=2, polls=200)
    feed = feed_for(RuleEngine())
    feed.interval_seconds = 0.05
    collector = LiveCollector(FakeClient(rows), tmp_path / "l.sqlite3", feed, duration_seconds=600)
    collector.start()
    assert wait_until(lambda: feed.snapshot()["status"]["polls"] >= 2)
    assert feed.snapshot()["status"]["next_poll_at"] is not None
    collector.stop()
    assert not collector.thread.is_alive()
    assert feed.snapshot()["status"]["stop_reason"] == "stopped"


def test_collector_error_is_visible_and_the_client_is_closed(tmp_path):
    feed = feed_for(RuleEngine())
    client = FakeClient([], fail=True)
    collector = LiveCollector(client, tmp_path / "e.sqlite3", feed, duration_seconds=10)
    collector.start()
    collector.thread.join(5)
    assert feed.snapshot()["status"]["stop_reason"] == "collector_error" and client.closed


def test_live_engine_falls_back_to_rules_only_without_a_model(tmp_path):
    engine, model = live_engine(tmp_path / "missing")
    assert type(engine) is RuleEngine and model is None


def test_live_recording_name_is_a_utc_timestamp(tmp_path):
    moment = datetime(2026, 12, 6, 14, 5, 9, tzinfo=timezone.utc)
    assert live_recording_path(tmp_path, moment).name == "live-20261206T140509Z.sqlite3"


def test_live_api_serves_the_feed_and_is_off_by_default(tmp_path):
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    from airspace_monitor.app import create_app

    public = tmp_path / "public"
    public.mkdir()
    (public / "index.html").write_text("<html></html>")
    with TestClient(create_app(None, public, [])) as client:
        assert client.get("/api/health").json()["live"] is False
        assert client.get("/api/live").status_code == 404
    feed = feed_for(RuleEngine())
    for attempt in synthetic_recording(aircraft=2, polls=3):
        feed.ingest(attempt)
    with TestClient(create_app(None, public, [], feed)) as client:
        assert client.get("/api/health").json()["live"] is True
        response = client.get("/api/live", params={"after": 1})
        assert response.headers["cache-control"] == "no-store"
        body = response.json()
        assert body["seq"] == 3 and len(body["frames"]) == 2 and body["reset"] is False
        assert client.get("/api/live", params={"after": -1}).status_code == 422


def test_feed_is_safe_to_read_while_polls_arrive():
    attempts = synthetic_recording(aircraft=4, polls=40)
    feed = feed_for(RuleEngine())
    errors = []

    def reader():
        try:
            for _ in range(200):
                snapshot = feed.snapshot()
                times = [frame["time"] for frame in snapshot["frames"]]
                assert times == sorted(times)
        except Exception as error:  # pragma: no cover - reported below
            errors.append(error)

    thread = threading.Thread(target=reader)
    thread.start()
    for attempt in attempts:
        feed.ingest(attempt)
    thread.join()
    assert errors == []


def test_serve_live_refuses_to_start_without_credentials(tmp_path, monkeypatch, capsys):
    pytest.importorskip("fastapi")
    import sys

    from airspace_monitor.cli import main

    monkeypatch.delenv("OPENSKY_CLIENT_ID", raising=False)
    monkeypatch.delenv("OPENSKY_CLIENT_SECRET", raising=False)
    missing = tmp_path / "missing.json"
    argv = ["airspace-monitor", "serve", "--live", "--credentials", str(missing)]
    monkeypatch.setattr(sys, "argv", argv)
    with pytest.raises(SystemExit) as stopped:
        main()
    assert stopped.value.code == 1
    assert "Cannot start live mode" in capsys.readouterr().err


def gated_collector(tmp_path, rows, gate, feed):
    feed.interval_seconds = 0.01
    client = FakeClient(rows)
    collector = LiveCollector(client, tmp_path / "h.sqlite3", feed, duration_seconds=60, gate=gate)
    return collector, client


def test_hosted_mode_polls_only_while_someone_is_watching(tmp_path):
    feed = feed_for(RuleEngine())
    gate = DemandGate(idle_seconds=0.3, daily_poll_limit=1000, check_seconds=0.01)
    rows = synthetic_recording(aircraft=2, polls=50)
    collector, client = gated_collector(tmp_path, rows, gate, feed)
    collector.start()
    assert wait_until(lambda: feed.snapshot()["status"]["state"] == "waiting")
    assert client.calls == 0 and feed.snapshot()["status"]["wait_reason"] == "no_viewers"
    feed.touch()  # a viewer asks for data
    assert wait_until(lambda: client.calls >= 2)
    assert wait_until(lambda: feed.snapshot()["status"]["wait_reason"] == "no_viewers")
    paused_at = client.calls
    time.sleep(0.1)
    assert client.calls == paused_at  # nobody watching: no credits spent
    collector.stop()
    assert feed.snapshot()["status"]["stop_reason"] == "stopped" and client.closed


def test_hosted_mode_stops_polling_at_the_daily_limit_and_resets_next_utc_day():
    now = [datetime(2026, 12, 6, 23, 59, tzinfo=timezone.utc).timestamp()]
    feed = feed_for(RuleEngine(), clock=lambda: now[0])
    gate = DemandGate(idle_seconds=600, daily_poll_limit=2)
    feed.touch()
    for attempt in synthetic_recording(aircraft=2, polls=2):
        feed.ingest(attempt)
    assert gate.blocked(feed) == "daily_limit"
    now[0] += 120  # 00:01 UTC, a new day
    feed.touch()
    assert gate.blocked(feed) is None and feed.polls_today() == 0
    now[0] += 601
    assert gate.blocked(feed) == "no_viewers"
    with pytest.raises(ValueError):
        DemandGate(idle_seconds=60, daily_poll_limit=0)


def test_cors_allows_only_the_named_site_and_live_requests_count_as_viewers(tmp_path):
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    from airspace_monitor.app import create_app

    public = tmp_path / "public"
    public.mkdir()
    (public / "index.html").write_text("<html></html>")
    feed = feed_for(RuleEngine())
    site = "https://airspace.example"
    with TestClient(create_app(None, public, [], feed, [site])) as client:
        assert feed.idle_for() == float("inf")
        allowed = client.get("/api/live", headers={"Origin": site})
        assert allowed.headers["access-control-allow-origin"] == site
        assert feed.idle_for() < 5
        other = client.get("/api/live", headers={"Origin": "https://elsewhere.example"})
        assert "access-control-allow-origin" not in other.headers
        preflight = client.options(
            "/api/live", headers={"Origin": site, "Access-Control-Request-Method": "POST"}
        )
        assert preflight.status_code == 400  # reads only

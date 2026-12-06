import gzip
import json

import pytest
from test_benchmark import cruise_scorer, poll_attempt, synthetic_recording

from airspace_monitor.demo import COLUMNS, build_bundle, load_bundle
from airspace_monitor.hybrid import HybridEngine


class StubScorer:
    """Marks every complete window of one aircraft as an outlier."""

    def __init__(self, target):
        self.target = target

    def score_many(self, records):
        return [
            {
                "is_outlier": record["icao24"] == self.target,
                "anomaly_score": 0.8,
                "threshold": 0.7,
                "feature_values": {},
                "feature_percentiles": {},
                "evidence": "Stub score 0.800 > threshold 0.700.",
                "limitations": ["Stub limitation."],
            }
            if record["ml_eligible"]
            else None
            for record in records
        ]


def outlier_events(engine, attempts):
    events = []
    for attempt in attempts:
        events += [
            e for e in engine.process_poll(attempt).alerts if e["alert_type"] == "kinematic_outlier"
        ]
    return events


def first_icao(attempts):
    return json.loads(attempts[0]["raw_body"])["states"][0][0]


def test_outlier_alert_needs_persistent_complete_windows():
    attempts = synthetic_recording(aircraft=8, polls=30)
    target = first_icao(attempts)
    engine = HybridEngine(StubScorer(target), persistence=3)
    events = outlier_events(engine, attempts)
    opened = [e for e in events if e["event"] == "opened"]
    assert len(opened) == 1 and opened[0]["icao24"] == target
    assert opened[0]["severity"] == "info"
    assert opened[0]["evidence"]["consecutive_outlier_windows"] == 3
    assert "Persisted for 3 consecutive windows" in opened[0]["physical_evidence"]
    assert list(opened[0]["limitations"]) == ["Stub limitation."]
    # Windows become complete after 180 s (12 polls); three of them are required.
    assert opened[0]["source_api_time"] >= attempts[0]["api_time"] + 12 * 15 + 2 * 15


def test_outlier_alert_abstains_outside_evaluated_domain():
    attempts = synthetic_recording(aircraft=8, polls=30)
    target = first_icao(attempts)
    low = []
    for attempt in attempts:
        payload = json.loads(attempt["raw_body"])
        for row in payload["states"]:
            if row[0] == target:
                row[7] = 3000.0  # below the evaluated 4,000 m domain
        low.append({**attempt, "raw_body": json.dumps(payload)})
    assert outlier_events(HybridEngine(StubScorer(target), persistence=3), low) == []


def test_source_outage_closes_outlier_alert_and_resets_persistence():
    attempts = synthetic_recording(aircraft=8, polls=30)
    target = first_icao(attempts)
    engine = HybridEngine(StubScorer(target), persistence=3)
    outlier_events(engine, attempts[:20])
    failed = {**attempts[20], "outcome": "network_error", "api_time": None}
    closed = [e for e in engine.process_poll(failed).alerts if e["event"] == "closed"]
    assert closed and closed[0]["close_reason"] == "provider_poll_failed"
    assert engine.streaks == {}


def test_hybrid_engine_rejects_invalid_persistence():
    with pytest.raises(ValueError):
        HybridEngine(StubScorer("x"), persistence=0)


def test_bundle_keeps_frames_causal_and_missing_values_null():
    attempts = synthetic_recording(aircraft=6, polls=20)
    payload = json.loads(attempts[5]["raw_body"])
    payload["states"][0][11] = None  # missing vertical rate
    attempts[5] = {**attempts[5], "raw_body": json.dumps(payload)}
    attempts.append({**attempts[-1], "id": 999})  # repeated API time must not become a frame
    bundle = build_bundle(attempts, "synthetic.sqlite3", cruise_scorer())
    times = [frame["time"] for frame in bundle["frames"]]
    assert times == sorted(set(times)) and len(times) == 20
    assert bundle["columns"] == list(COLUMNS)
    vertical = COLUMNS.index("vertical_rate")
    assert bundle["frames"][5]["aircraft"][0][vertical] is None
    assert bundle["kind"] == "recorded_replay"
    assert bundle["model"]["persistence"] == 8


def write_bundle(path, bundle):
    path.write_bytes(gzip.compress(json.dumps(bundle).encode("utf-8")))


def test_load_bundle_accepts_known_kinds_only(tmp_path):
    bundle = build_bundle(synthetic_recording(aircraft=4, polls=5), "s.sqlite3", cruise_scorer())
    path = tmp_path / "ok.json.gz"
    write_bundle(path, bundle)
    summary, data = load_bundle(path)
    assert summary["kind"] == "recorded_replay" and data == path.read_bytes()
    write_bundle(path, {**bundle, "kind": "unknown"})
    with pytest.raises(ValueError):
        load_bundle(path)


@pytest.fixture
def replay_client(tmp_path):
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    from airspace_monitor.app import create_app

    public = tmp_path / "public"
    public.mkdir()
    (public / "index.html").write_text("<html></html>")
    bundle = build_bundle(synthetic_recording(aircraft=4, polls=5), "s.sqlite3", cruise_scorer())
    recorded, scenario = tmp_path / "b.json.gz", tmp_path / "a-scenario.json.gz"
    write_bundle(recorded, bundle)
    write_bundle(scenario, {**bundle, "kind": "synthetic_scenario", "injected": []})
    with TestClient(create_app(None, public, [scenario, recorded])) as client:
        yield client


def test_replay_api_lists_real_recording_first_and_serves_gzip(replay_client):
    listing = replay_client.get("/api/replays").json()
    assert [item["kind"] for item in listing] == ["recorded_replay", "synthetic_scenario"]
    assert listing[1]["url"] == "/api/replay/1"
    response = replay_client.get("/api/replay/0")
    assert response.status_code == 200
    assert response.headers["content-encoding"] == "gzip"
    assert response.json()["kind"] == "recorded_replay"
    assert replay_client.get("/api/replay/2").status_code == 404
    assert replay_client.get("/api/replay/-1").status_code == 404
    assert replay_client.get("/api/replay/credentials.json").status_code == 422


def test_replay_api_without_bundles_is_empty(tmp_path):
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    from airspace_monitor.app import create_app

    public = tmp_path / "public"
    public.mkdir()
    (public / "index.html").write_text("<html></html>")
    with TestClient(create_app(None, public)) as client:
        assert client.get("/api/replays").json() == []
        assert client.get("/api/replay/0").status_code == 404


def test_poll_attempt_helper_is_shared():
    assert poll_attempt(1_800_000_000, [])["outcome"] == "success"


def test_static_site_copies_bundles_real_first_with_manifest(tmp_path):
    from airspace_monitor.bundles import build_static_site

    site = tmp_path / "dist"
    site.mkdir()
    (site / "index.html").write_text("<html></html>")
    bundle = build_bundle(synthetic_recording(aircraft=4, polls=5), "s.sqlite3", cruise_scorer())
    recorded, scenario = tmp_path / "b.json.gz", tmp_path / "a-scenario.json.gz"
    write_bundle(recorded, bundle)
    write_bundle(scenario, {**bundle, "kind": "synthetic_scenario", "injected": []})
    (site / "replays").mkdir()
    (site / "replays" / "stale.json.gz").write_bytes(b"old")
    manifest = build_static_site([scenario, recorded], site)
    assert [item["kind"] for item in manifest] == ["recorded_replay", "synthetic_scenario"]
    assert manifest[0]["url"] == "/replays/b.json.gz"
    assert json.loads((site / "replays" / "index.json").read_text()) == manifest
    assert (site / "replays" / "b.json.gz").read_bytes() == recorded.read_bytes()
    assert not (site / "replays" / "stale.json.gz").exists()


def test_static_site_refuses_missing_build_invalid_or_no_bundles(tmp_path):
    from airspace_monitor.bundles import build_static_site

    site = tmp_path / "dist"
    site.mkdir()
    with pytest.raises(FileNotFoundError):
        build_static_site([], site)
    (site / "index.html").write_text("<html></html>")
    with pytest.raises(ValueError):
        build_static_site([], site)
    bad = tmp_path / "bad.json.gz"
    write_bundle(bad, {"schema_version": 1, "kind": "unknown"})
    with pytest.raises(ValueError):
        build_static_site([bad], site)

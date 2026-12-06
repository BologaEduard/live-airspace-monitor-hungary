"""Export a full recording as a compact replay bundle with causal hybrid alerts.

The bundle is a deliberately selected, derived demo dataset: airborne positions as
recorded (missing values stay null), rule and Isolation Forest alert lifecycle events
computed poll by poll, and source-health events. Credentials are never involved.
"""

import gzip
import json
from datetime import datetime
from pathlib import Path
from typing import Iterable

from airspace_monitor.airspace import AIRPORTS
from airspace_monitor.anomaly_detector import IsolationForestScorer
from airspace_monitor.benchmark import (
    TRANSITION_ALTITUDE_M,
    BenchmarkConfig,
    Episode,
    collect_segments,
    eligible_anchors,
    inject,
    load_attempts,
    prepare,
    recording_scope,
)
from airspace_monitor.config import BoundingBox
from airspace_monitor.hybrid import DEFAULT_PERSISTENCE, HybridEngine
from airspace_monitor.preprocess import timestamp
from airspace_monitor.preview import aircraft_record

COLUMNS = (
    "icao24",
    "callsign",
    "registration_country",
    "longitude",
    "latitude",
    "baro_altitude",
    "velocity",
    "true_track",
    "vertical_rate",
    "geo_altitude",
    "squawk",
    "time_position",
    "last_contact",
)
MAX_BUNDLE_BYTES = 50_000_000
BUNDLE_KINDS = ("recorded_replay", "synthetic_scenario")


def frame_from_attempt(attempt: dict, previous_time: int) -> dict | None:
    if attempt.get("outcome") != "success":
        return None
    try:
        payload = json.loads(attempt["raw_body"])
        api_time, states = payload["time"], payload["states"] or []
        completed = int(datetime.fromisoformat(attempt["completed_at"]).timestamp())
    except (ValueError, TypeError, KeyError):
        return None
    if not timestamp(api_time) or api_time <= previous_time or not isinstance(states, list):
        return None
    aircraft = [plane for row in states if (plane := aircraft_record(row, api_time))]
    return {
        "time": api_time,
        "completed_at": completed,
        "attempt_id": attempt["id"],
        "raw_count": len(states),
        "ground_count": sum(isinstance(r, list) and len(r) > 8 and r[8] is True for r in states),
        "aircraft": [[plane[name] for name in COLUMNS] for plane in aircraft],
    }


def build_bundle(
    attempts: Iterable[dict],
    recording_name: str,
    scorer: IsolationForestScorer,
    persistence: int = DEFAULT_PERSISTENCE,
) -> dict:
    engine = HybridEngine(scorer, persistence)
    frames, alerts, source_events = [], [], []
    polls = failed = 0
    bbox = None
    for attempt in attempts:
        polls += 1
        failed += attempt["outcome"] != "success"
        batch = engine.process_poll(attempt)
        alerts.extend(batch.alerts)
        source_events.extend(batch.source_events)
        frame = frame_from_attempt(attempt, frames[-1]["time"] if frames else -1)
        if frame is not None:
            frames.append(frame)
            bbox = bbox or BoundingBox(**json.loads(attempt["bbox_json"])).as_params()
    if not frames:
        raise ValueError("Recording has no usable frames for a replay bundle.")
    report = engine.report()
    return {
        "schema_version": 1,
        "kind": "recorded_replay",
        "source": {
            "recording_name": recording_name,
            "polls_total": polls,
            "failed_polls": failed,
            "frames": len(frames),
            "first_api_time": frames[0]["time"],
            "last_api_time": frames[-1]["time"],
        },
        "bbox": bbox,
        "airports": [{"icao": a.icao, "latitude": a.latitude, "longitude": a.longitude}
                     for a in AIRPORTS],
        "model": {
            "threshold": scorer.threshold,
            "persistence": persistence,
            "feature_order": scorer.metadata["feature_order"],
        },
        "alert_counts": {
            "events": report["alert_event_counts"],
            "opened_by_type": report["opened_alert_counts_by_type"],
        },
        "columns": list(COLUMNS),
        "frames": frames,
        "alerts": alerts,
        "source_events": source_events,
    }


# Fixed, documented scenario: one slow holding (below the rule window's turn budget),
# one rapid descent and one mid-air contact loss, on held-out test aircraft.
SCENARIO = (
    ("holding_pattern", 40 * 60, {"speed_mps": 120.0, "turn_rate_deg_s": 1.7, "direction": 1}),
    ("unusual_descent", 85 * 60, {"target_rate_mps": -25.0, "vertical_accel_mps2": 1.0}),
    ("signal_loss", 130 * 60, {}),
)


def scenario_episodes(attempts: list[dict], scorer: IsolationForestScorer) -> list[Episode]:
    """Pick, for each scenario item, the test segment anchor closest to its target time."""
    fractions = tuple(scorer.metadata["config"]["split_fractions"])
    config = BenchmarkConfig()
    bbox = recording_scope(attempts)
    segments = collect_segments(attempts, ("test",), fractions)
    start = min(points[0].api_time for points in segments.values())
    episodes, used = [], set()
    for label, offset, params in SCENARIO:
        best = None
        for segment_id in sorted(set(segments) - used):
            for anchor in eligible_anchors(segments[segment_id], bbox, config):
                distance = abs(anchor.api_time - start - offset)
                if best is None or distance < best[0]:
                    best = (distance, segment_id, anchor)
        if best is None:
            raise ValueError("No eligible test segment for the synthetic scenario.")
        _, segment_id, anchor = best
        used.add(segment_id)
        points = segments[segment_id]
        values = dict(params)
        if label == "holding_pattern":
            values["speed_mps"] = min(anchor.velocity, values["speed_mps"])
            values["leg_seconds"] = 60 if anchor.baro_altitude < TRANSITION_ALTITUDE_M else 90
        if label == "unusual_descent":
            values["level_altitude_m"] = max(1500.0, anchor.baro_altitude - 4000)
        episodes.append(
            Episode(0, "test", segment_id, anchor.run_id, anchor.icao24, label, anchor,
                    points[-1].api_time, points[-1].time_position, values)
        )
    return episodes


def scenario_attempts(attempts: list[dict], episodes: list[Episode]) -> list[dict]:
    by_icao: dict[str, list[Episode]] = {}
    for episode in episodes:
        prepare(episode)
        by_icao.setdefault(episode.icao24, []).append(episode)
    return [inject(attempt, by_icao) for attempt in attempts]


def export_demo(
    database: Path,
    model_dir: Path,
    output: Path,
    persistence: int = DEFAULT_PERSISTENCE,
    *,
    scenario: bool = False,
) -> dict:
    scorer = IsolationForestScorer.load(model_dir)
    attempts = load_attempts(database)
    injected = []
    if scenario:
        episodes = scenario_episodes(attempts, scorer)
        attempts = scenario_attempts(attempts, episodes)
        injected = [
            {
                "label": e.label,
                "icao24": e.icao24,
                "start_api_time": e.anchor.api_time,
                "params": e.params,
            }
            for e in episodes
        ]
    bundle = build_bundle(attempts, database.name, scorer, persistence)
    if scenario:
        bundle["kind"] = "synthetic_scenario"
        bundle["injected"] = injected
    data = gzip.compress(
        json.dumps(bundle, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode(
            "utf-8"
        ),
        mtime=0,
    )
    if len(data) > MAX_BUNDLE_BYTES:
        raise ValueError("Replay bundle is too large for the demo.")
    output.parent.mkdir(parents=True, exist_ok=True)
    temporary = output.with_suffix(output.suffix + ".tmp")
    temporary.write_bytes(data)
    temporary.replace(output)
    return {
        "output": str(output),
        "bytes": len(data),
        "kind": bundle["kind"],
        "source": bundle["source"],
        "alert_counts": bundle["alert_counts"],
        "injected": injected,
    }


def load_bundle(path: Path) -> tuple[dict, bytes]:
    """Summary plus validated gzip bytes, served as-is with Content-Encoding: gzip."""
    data = path.read_bytes()
    if len(data) > MAX_BUNDLE_BYTES:
        raise ValueError("Replay bundle is too large.")
    bundle = json.loads(gzip.decompress(data))
    if bundle.get("schema_version") != 1 or bundle.get("kind") not in BUNDLE_KINDS:
        raise ValueError("Unsupported replay bundle.")
    summary = {
        "kind": bundle["kind"],
        "first_api_time": bundle["source"]["first_api_time"],
        "last_api_time": bundle["source"]["last_api_time"],
    }
    return summary, data

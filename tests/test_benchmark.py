import copy
import json
import math
import random
from datetime import datetime, timezone

import pytest

from airspace_monitor.airspace import project_position
from airspace_monitor.anomaly_detector import ModelConfig, split_for, train_isolation_forest
from airspace_monitor.benchmark import (
    ALTITUDE_STEP_M,
    BenchmarkConfig,
    Episode,
    artifact_check,
    attribute,
    choose_persistence,
    descent_series,
    holding_series,
    if_label,
    inject,
    modified_row,
    run_benchmark,
    step_metrics,
)
from airspace_monitor.config import BoundingBox
from airspace_monitor.features import ML_FEATURE_ORDER, heading_delta_degrees
from airspace_monitor.geo import haversine_distance_m
from airspace_monitor.preprocess import Observation

T0 = 1_800_000_000


def observation(**fields):
    values = {
        "run_id": "run1",
        "source_attempt_id": 1,
        "api_time": T0,
        "icao24": "abc123",
        "time_position": T0,
        "last_contact": T0,
        "longitude": 19.0,
        "latitude": 46.5,
        "baro_altitude": 10_000.0,
        "velocity": 230.0,
        "true_track": 90.0,
        "vertical_rate": 0.0,
        "geo_altitude": 10_050.0,
        "callsign": "TEST1",
        "origin_country": "Hungary",
        "squawk": "1234",
    }
    values.update(fields)
    return Observation(**values)


HOLD = {"speed_mps": 120.0, "turn_rate_deg_s": 3.0, "leg_seconds": 60, "direction": 1}
DESCENT = {"target_rate_mps": -25.0, "vertical_accel_mps2": 1.0, "level_altitude_m": 6000.0}


def test_holding_series_is_continuous_and_physically_limited():
    series = holding_series(observation(), HOLD, 600)
    first = series[0]
    assert (first["lat"], first["lon"], first["alt"]) == (46.5, 19.0, 10_000.0)
    for a, b in zip(series, series[1:]):
        assert abs(heading_delta_degrees(a["trk"], b["trk"])) <= 3.0 + 1e-9
        assert abs(b["v"] - a["v"]) <= 0.5 + 1e-9
        step = haversine_distance_m(a["lat"], a["lon"], b["lat"], b["lon"])
        assert step == pytest.approx((a["v"] + b["v"]) / 2, rel=0.02)
    late = series[300:]
    turned = sum(abs(heading_delta_degrees(a["trk"], b["trk"])) for a, b in zip(late, late[1:]))
    assert turned >= 360  # racetrack orbits keep turning
    centre = late[0]
    radius = max(
        haversine_distance_m(centre["lat"], centre["lon"], p["lat"], p["lon"]) for p in late
    )
    assert radius < 12_000


def test_descent_series_ramps_and_levels_off_without_overshoot():
    series = descent_series(observation(), DESCENT, 600)
    rates = [p["vz"] for p in series]
    assert min(rates) == pytest.approx(-25.0)
    for a, b in zip(series, series[1:]):
        assert abs(b["vz"] - a["vz"]) <= 1.0 + 1e-9
    assert min(p["alt"] for p in series) >= 6000.0
    assert series[-1]["alt"] == pytest.approx(6000.0, abs=1)
    assert abs(series[-1]["vz"]) < 0.5


def episode(label, params=None, **fields):
    anchor = observation(**fields)
    result = Episode(
        seed=0,
        split="test",
        segment_id="run1:abc123:0001",
        run_id="run1",
        icao24="abc123",
        label=label,
        anchor=anchor,
        end_api_time=T0 + 900,
        end_time_position=T0 + 900,
        params=params or {},
    )
    if label == "holding_pattern":
        result.series = holding_series(anchor, params, 1000)
    elif label == "unusual_descent":
        result.series = descent_series(anchor, params, 1000)
    return result


def row(at, **fields):
    values = ["abc123", "TEST1", "Hungary", at, at, 19.0, 46.5, 10_000.0, False, 230.0, 90.0,
              0.0, None, 10_050.0, "1234", False, 0]
    names = {"longitude": 5, "latitude": 6, "baro_altitude": 7, "geo_altitude": 13}
    for name, value in fields.items():
        values[names[name]] = value
    return values


def test_rows_at_or_before_anchor_are_never_modified():
    original = row(T0)
    assert modified_row(original, episode("unusual_descent", DESCENT)) is original
    assert modified_row(row(T0 + 60), episode("signal_loss")) is None


def test_descent_injection_keeps_horizontal_track_and_missing_values():
    ep = episode("unusual_descent", DESCENT)
    new = modified_row(row(T0 + 120), ep)
    assert new[5:7] == [19.0, 46.5] and new[9:11] == [230.0, 90.0]
    assert new[7] < 10_000.0
    assert new[7] / ALTITUDE_STEP_M == pytest.approx(round(new[7] / ALTITUDE_STEP_M), abs=1e-3)
    assert new[13] == pytest.approx(new[7] + 50, abs=0.01)  # geometric offset preserved
    missing = row(T0 + 120, baro_altitude=None)
    assert modified_row(missing, ep) is missing


def poll_attempt(at, rows):
    completed = datetime.fromtimestamp(at, timezone.utc).isoformat()
    return {
        "id": at - T0 + 1,
        "run_id": "run1",
        "bbox_json": json.dumps(BoundingBox().as_params()),
        "requested_at": completed,
        "completed_at": completed,
        "phase": "states",
        "outcome": "success",
        "http_status": 200,
        "api_time": at,
        "raw_body": json.dumps({"time": at, "states": rows}),
    }


def test_injection_copies_attempt_and_preserves_raw_input():
    other = ["def456", *row(T0 + 60)[1:]]
    attempt = poll_attempt(T0 + 60, [row(T0 + 60), other])
    before = copy.deepcopy(attempt)
    result = inject(attempt, {"abc123": [episode("signal_loss")]})
    assert attempt == before
    states = json.loads(result["raw_body"])["states"]
    assert [r[0] for r in states] == ["def456"]
    normal = inject(attempt, {"abc123": [episode("normal")]})
    assert normal is attempt
    late = poll_attempt(T0 + 2000, [row(T0 + 2000)])
    outside = inject(late, {"abc123": [episode("signal_loss")]})
    assert len(json.loads(outside["raw_body"])["states"]) == 1


def score(outlier, **percentiles):
    base = dict.fromkeys(ML_FEATURE_ORDER, 50.0)
    base.update(percentiles)
    return {"is_outlier": outlier, "feature_percentiles": base}


def test_if_attribution_is_by_most_extreme_input():
    assert attribute(score(True, abs_turn_rate_deg_s=100)) == "holding_pattern"
    assert attribute(score(True, tortuosity=99)) == "holding_pattern"
    assert attribute(score(True, vertical_rate_mps=0)) == "unusual_descent"
    assert attribute(score(True, vertical_rate_mps=100)) == "other"
    assert attribute(score(True, velocity_mps=0)) == "other"


def test_if_persistence_requires_consecutive_outliers_and_abstention_breaks_run():
    hit = score(True, tortuosity=100)
    assert if_label([hit, score(False), hit], 2) == "normal"
    assert if_label([hit, None, hit], 2) == "normal"
    assert if_label([score(False), hit, hit], 2) == "holding_pattern"
    assert if_label([hit], 1) == "holding_pattern"


def outcome(label, rules, by_k):
    return {"label": label, "rules": rules, "isolation_forest": by_k}


def test_persistence_selection_uses_validation_and_prefers_fewer_alarms_on_ties():
    validation = [
        outcome("holding_pattern", "normal", {1: "holding_pattern", 4: "holding_pattern"}),
        outcome("normal", "normal", {1: "holding_pattern", 4: "normal"}),
    ]
    chosen, scores = choose_persistence(validation, (1, 4))
    assert chosen == 4 and scores[4] > scores[1]
    tie = [outcome("normal", "normal", {1: "normal", 4: "normal"})]
    assert choose_persistence(tie, (1, 4))[0] == 4


def test_step_metrics_detect_teleport_artifact():
    smooth = [(T0 + 15 * i, 46.5, 19.0 + 0.045 * i, 10_000.0, 230.0, 90.0, 0.0) for i in range(5)]
    jump = smooth[:3] + [(T0 + 45, 46.5, 21.0, 10_000.0, 230.0, 90.0, 0.0)]
    assert max(step_metrics(smooth)["speed_residual_mps"]) < 10
    assert max(step_metrics(jump)["speed_residual_mps"]) > 1000


# ------------------------------------------------------------ end-to-end on a synthetic recording


def aircraft_ids(count):
    """ICAO24s spread over validation and test (train aircraft are irrelevant here)."""
    ids, index = [], 0
    while len(ids) < count:
        icao24 = f"{0x400000 + index:06x}"
        if split_for(icao24) != "train":
            ids.append(icao24)
        index += 1
    return ids


def synthetic_recording(aircraft=24, polls=80):
    rng = random.Random(3)
    tracks = []
    for i, icao24 in enumerate(aircraft_ids(aircraft)):
        latitude = 46.25 + 0.15 * (i % 2) if i % 4 < 2 else 47.95 + 0.15 * (i % 2)
        tracks.append((icao24, latitude, 17.0 + rng.uniform(0, 0.5), rng.uniform(220, 240)))
    attempts = []
    for k in range(polls):
        at = T0 + 15 * k
        rows = []
        for icao24, latitude, longitude, speed in tracks:
            lat, lon = project_position(latitude, longitude, 90.0, speed * 15 * k)
            rows.append([icao24, "TEST", "Hungary", at, at, round(lon, 4), round(lat, 4),
                         10_668.0, False, speed, 90.0, 0.0, None, 10_700.0, "1234", False, 0])
        attempts.append(poll_attempt(at, rows))
    return attempts


def cruise_scorer():
    rng = random.Random(5)
    records = []
    for index in range(300):
        icao24 = f"{index:06x}"
        for _ in range(10):
            vector = [rng.gauss(230, 10), rng.gauss(0, 1.5), abs(rng.gauss(0.01, 0.01)),
                      1 + abs(rng.gauss(0.001, 0.001)), rng.gauss(10_500, 500)]
            records.append({"icao24": icao24, "ml_eligible": True, "ml_vector": vector})
    return train_isolation_forest(records, ModelConfig(n_estimators=50))


@pytest.fixture(scope="module")
def benchmark_run():
    config = BenchmarkConfig(seeds=2, anomaly_fraction=0.2, persistence_candidates=(2, 4))
    attempts = synthetic_recording()
    return run_benchmark(attempts, cruise_scorer(), config), attempts


def test_benchmark_separates_splits_and_reports_test_once(benchmark_run):
    (report, outcomes), _ = benchmark_run
    assert {o["split"] for o in outcomes} == {"validation", "test"}
    for split in ("validation", "test"):
        labels = report["episodes_by_split_and_label"][split]
        assert set(labels) == {"normal", "holding_pattern", "unusual_descent", "signal_loss"}
    test_ids = {o["icao24"] for o in outcomes if o["split"] == "test"}
    assert all(split_for(icao24) == "test" for icao24 in test_ids)
    assert report["persistence_selection"]["chosen"] in (2, 4)
    assert set(report["test"]["results"]) == {"rules", "isolation_forest", "hybrid"}


def test_benchmark_detects_injected_signal_loss_and_spares_straight_cruise(benchmark_run):
    (_, outcomes), _ = benchmark_run
    losses = [o for o in outcomes if o["label"] == "signal_loss"]
    assert losses and all(o["rules"] == "signal_loss" for o in losses)
    normals = [o for o in outcomes if o["label"] == "normal"]
    assert normals and all(o["rules"] == "normal" for o in normals)


def test_injected_manoeuvres_stay_within_physical_limits(benchmark_run):
    (report, _), _ = benchmark_run
    checks = report["artifact_check"]
    assert set(checks["consistency_residuals"]) == {"speed_residual_mps", "climb_residual_mps"}
    assert all(item["passed"] for item in checks["manoeuvre_limits"].values())


def test_artifact_check_compares_residuals_with_noisy_real_tracks():
    real = [(T0 + 15 * i, 46.5, 19.0 + 0.045 * i + (0.002 if i % 2 else 0), 10_000.0,
             230.0, 90.0, 0.0) for i in range(40)]
    smooth = [(T0 + 15 * i, 46.5, 19.0 + 0.045 * i, 10_000.0, 230.0, 90.0, 0.0)
              for i in range(40)]
    teleport = smooth[:20] + [(t + 0, lat, lon + 1.0, *rest) for t, lat, lon, *rest in smooth[20:]]
    for track, expected in ((smooth, True), (teleport, False)):
        outcomes = [
            {"label": "normal", "track": real},
            {"label": "holding_pattern", "track": track},
        ]
        result = artifact_check(outcomes)["consistency_residuals"]["speed_residual_mps"]
        assert result["passed"] is expected


def test_benchmark_is_reproducible_and_leaves_source_polls_unchanged(benchmark_run):
    (report, outcomes), attempts = benchmark_run
    pristine = synthetic_recording()
    assert attempts == pristine
    config = BenchmarkConfig(seeds=2, anomaly_fraction=0.2, persistence_candidates=(2, 4))
    again, outcomes_again = run_benchmark(pristine, cruise_scorer(), config)
    assert outcomes_again == outcomes
    assert again["test"] == report["test"]
    assert math.isfinite(report["test"]["results"]["hybrid"]["macro_f1"])


def test_persistence_is_selected_from_validation_outcomes_only(benchmark_run):
    (report, outcomes), _ = benchmark_run
    validation = [o for o in outcomes if o["split"] == "validation"]
    chosen, scores = choose_persistence(validation, (2, 4))
    selection = report["persistence_selection"]
    assert selection["chosen"] == chosen
    assert selection["validation_macro_f1"] == {str(k): v for k, v in scores.items()}

"""Synthetic anomaly benchmark on held-out recorded tracks.

Episodes are reference points on validation/test aircraft (never the IF train split).
Each replay injects holding orbits, rapid descents or mid-air signal dropouts into a
few aircraft of the real recording, then runs the unchanged causal RuleEngine and the
Isolation Forest over every poll. Remaining episodes stay unmodified ("normal").
The IF persistence is chosen on validation episodes; test episodes are reported once.
"""

import copy
import json
import random
from collections import defaultdict
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Iterable

import numpy as np

from airspace_monitor.airspace import project_position, spatial_context
from airspace_monitor.anomaly_detector import IsolationForestScorer, split_for
from airspace_monitor.config import BoundingBox
from airspace_monitor.detector import RuleEngine
from airspace_monitor.evaluate import CLASSES, classification_report, markdown_table, mcnemar_exact
from airspace_monitor.exports import atomic_text, write_json_line, write_report
from airspace_monitor.features import heading_delta_degrees
from airspace_monitor.geo import haversine_distance_m
from airspace_monitor.hybrid import (
    DOMAIN_MIN_AIRPORT_DISTANCE_M,
    DOMAIN_MIN_ALTITUDE_M,
    DOMAIN_MIN_BOUNDARY_DISTANCE_M,
)
from airspace_monitor.preprocess import Observation, TelemetryAudit
from airspace_monitor.recordings import RecordingReader
from airspace_monitor.trajectories import TrajectoryBuilder

ANOMALIES = ("holding_pattern", "unusual_descent", "signal_loss")
RULE_LABELS = {name: name for name in ANOMALIES}
FEET = 0.3048
ALTITUDE_STEP_M = 25 * FEET  # OpenSky barometric altitude resolution
VERTICAL_STEP_MPS = 64 * FEET / 60  # ADS-B vertical-rate resolution
TRANSITION_ALTITUDE_M = 14_000 * FEET  # FL140: holding legs become 1.5 minutes


@dataclass(frozen=True)
class BenchmarkConfig:
    seeds: int = 30
    horizon_seconds: int = 480
    warmup_seconds: int = 300
    anomaly_fraction: float = 0.05
    min_altitude_m: float = DOMAIN_MIN_ALTITUDE_M
    min_boundary_distance_m: float = DOMAIN_MIN_BOUNDARY_DISTANCE_M
    min_airport_distance_m: float = DOMAIN_MIN_AIRPORT_DISTANCE_M
    persistence_candidates: tuple[int, ...] = (1, 2, 3, 4, 6, 8)

    def __post_init__(self) -> None:
        if type(self.seeds) is not int or self.seeds < 1:
            raise ValueError("At least one seed is required.")
        if not 0 < self.anomaly_fraction <= 0.3:
            raise ValueError("anomaly_fraction must be in (0, 0.3].")
        if self.horizon_seconds < 60 or self.warmup_seconds < 60:
            raise ValueError("Horizon and warm-up must be at least 60 seconds.")
        if not self.persistence_candidates or min(self.persistence_candidates) < 1:
            raise ValueError("Persistence candidates must be positive.")


@dataclass
class Episode:
    seed: int
    split: str
    segment_id: str
    run_id: str
    icao24: str
    label: str
    anchor: Observation
    end_api_time: int
    end_time_position: int
    params: dict = field(default_factory=dict)
    series: list | None = None

    def in_span(self, api_time: int, horizon: int) -> bool:
        return self.anchor.api_time < api_time <= self.anchor.api_time + horizon

    def modifies(self, run_id: str, api_time: int) -> bool:
        return (
            self.label != "normal"
            and run_id == self.run_id
            and self.anchor.api_time < api_time <= self.end_api_time
        )


# ---------------------------------------------------------------- episode selection


def load_attempts(database: Path) -> list[dict]:
    with RecordingReader(database) as reader:
        return list(reader.attempts())


def parse_states(attempt: dict) -> tuple[int, list] | None:
    if attempt.get("outcome") != "success":
        return None
    try:
        payload = json.loads(attempt["raw_body"])
        return payload["time"], payload["states"] or []
    except (ValueError, TypeError, KeyError):
        return None


def recording_scope(attempts: list[dict]) -> BoundingBox:
    for attempt in attempts:
        if attempt.get("outcome") == "success":
            return BoundingBox(**json.loads(attempt["bbox_json"]))
    raise ValueError("Recording has no successful poll.")


def collect_segments(
    attempts: Iterable[dict], splits: tuple[str, ...], fractions: tuple[float, float, float]
) -> dict[str, list[Observation]]:
    """Accepted observations of evaluation-split aircraft, grouped by causal segment."""
    audit, builder = TelemetryAudit(), TrajectoryBuilder()
    segments: dict[str, list[Observation]] = defaultdict(list)
    for attempt in attempts:
        parsed = parse_states(attempt)
        if parsed is None:
            continue
        api_time, states = parsed
        for row in states:
            obs = audit.process(
                row, api_time=api_time, run_id=attempt["run_id"], source_attempt_id=attempt["id"]
            ).observation
            if obs is None:
                continue
            tagged = builder.add(obs)
            if tagged is not None and split_for(obs.icao24, fractions) in splits:
                segments[tagged["segment_id"]].append(obs)
    return dict(segments)


def eligible_anchors(
    points: list[Observation], bbox: BoundingBox, config: BenchmarkConfig
) -> list[Observation]:
    """Mid-air reference points well inside the scope, away from configured airports."""
    start, end = points[0].time_position, points[-1].time_position
    result = []
    for obs in points:
        if obs.time_position - start < config.warmup_seconds:
            continue
        if end - obs.time_position < config.horizon_seconds or not obs.analysis_eligible:
            continue
        if obs.baro_altitude < config.min_altitude_m:
            continue
        context = spatial_context(obs.latitude, obs.longitude, bbox)
        if context["observation_boundary_distance_m"] < config.min_boundary_distance_m:
            continue
        if context["airport_distance_m"] < config.min_airport_distance_m:
            continue
        result.append(obs)
    return result


def sample_params(label: str, anchor: Observation, rng: random.Random) -> dict:
    """Physically plausible variation, fixed before any evaluation."""
    if label == "holding_pattern":
        return {
            "speed_mps": min(anchor.velocity, rng.uniform(105, 135)),
            "turn_rate_deg_s": rng.uniform(1.5, 3.0),
            "leg_seconds": 60 if anchor.baro_altitude < TRANSITION_ALTITUDE_M else 90,
            "direction": rng.choice((1, -1)),
        }
    if label == "unusual_descent":
        return {
            "target_rate_mps": rng.uniform(-35, -12),
            "vertical_accel_mps2": rng.uniform(0.5, 2.0),
            "level_altitude_m": max(1500.0, anchor.baro_altitude - rng.uniform(2500, 6000)),
        }
    return {}


def select_episodes(
    segments: dict[str, list[Observation]],
    bbox: BoundingBox,
    config: BenchmarkConfig,
    seed: int,
    fractions: tuple[float, float, float],
) -> list[Episode]:
    rng = random.Random(f"airspace-benchmark:{seed}")
    episodes = []
    for split in ("validation", "test"):
        candidates = []
        for segment_id in sorted(segments):
            points = segments[segment_id]
            if split_for(points[0].icao24, fractions) != split:
                continue
            anchors = eligible_anchors(points, bbox, config)
            if anchors:
                candidates.append((segment_id, points, anchors))
        rng.shuffle(candidates)
        per_type = max(1, round(config.anomaly_fraction * len(candidates)))
        for index, (segment_id, points, anchors) in enumerate(candidates):
            label = ANOMALIES[index // per_type] if index < 3 * per_type else "normal"
            anchor = rng.choice(anchors)
            episodes.append(
                Episode(
                    seed=seed,
                    split=split,
                    segment_id=segment_id,
                    run_id=anchor.run_id,
                    icao24=anchor.icao24,
                    label=label,
                    anchor=anchor,
                    end_api_time=points[-1].api_time,
                    end_time_position=points[-1].time_position,
                    params=sample_params(label, anchor, rng),
                )
            )
    return episodes


# ---------------------------------------------------------------- synthetic kinematics


def approach(value: float, target: float, max_step: float) -> float:
    return value + max(-max_step, min(max_step, target - value))


def holding_series(anchor: Observation, params: dict, seconds: int) -> list[dict]:
    """1 s integration of a racetrack: 180° turns and straight legs, smooth roll and speed."""
    lat, lon, alt = anchor.latitude, anchor.longitude, anchor.baro_altitude
    speed, track, vz = anchor.velocity, anchor.true_track, anchor.vertical_rate
    rate, turned, leg_left, turning = 0.0, 0.0, 0.0, True
    target_rate = params["direction"] * params["turn_rate_deg_s"]
    series = [{"lat": lat, "lon": lon, "alt": alt, "v": speed, "trk": track, "vz": vz}]
    for _ in range(seconds):
        if turning and turned >= 180:
            turning, leg_left, turned = False, params["leg_seconds"], 0.0
        elif not turning and leg_left <= 0:
            turning = True
        rate = approach(rate, target_rate if turning else 0.0, 1.0)  # roll in/out ~3 s
        new_speed = approach(speed, params["speed_mps"], 0.5)  # ~1 kt/s
        new_vz = approach(vz, 0.0, 0.5)
        lat, lon = project_position(lat, lon, track + rate / 2, (speed + new_speed) / 2)
        alt += (vz + new_vz) / 2
        track = (track + rate) % 360
        speed, vz = new_speed, new_vz
        turned += abs(rate) if turning else 0.0
        leg_left -= 0 if turning else 1
        series.append({"lat": lat, "lon": lon, "alt": alt, "v": speed, "trk": track, "vz": vz})
    return series


def descent_series(anchor: Observation, params: dict, seconds: int) -> list[dict]:
    """Vertical profile only: ramp to the target rate, then level off smoothly."""
    alt, vz = anchor.baro_altitude, anchor.vertical_rate
    accel, level = params["vertical_accel_mps2"], params["level_altitude_m"]
    series = [{"alt": alt, "vz": vz}]
    for _ in range(seconds):
        stopping = vz * vz / (2 * 0.5)
        target = 0.0 if alt - level <= stopping else params["target_rate_mps"]
        new_vz = approach(vz, target, accel if target < vz else 0.5)
        alt = max(level, alt + (vz + new_vz) / 2)
        vz = new_vz
        series.append({"alt": alt, "vz": vz})
    return series


def quantize(value: float, step: float) -> float:
    return round(round(value / step) * step, 2)


def prepare(episode: Episode) -> None:
    seconds = episode.end_time_position - episode.anchor.time_position + 60
    if episode.label == "holding_pattern":
        episode.series = holding_series(episode.anchor, episode.params, seconds)
    elif episode.label == "unusual_descent":
        episode.series = descent_series(episode.anchor, episode.params, seconds)


def modified_row(row: list, episode: Episode) -> list | None:
    """Return the injected version of one state vector; None removes it (signal loss)."""
    if episode.label == "signal_loss":
        return None
    time_position = row[3]
    if not isinstance(time_position, int) or time_position <= episode.anchor.time_position:
        return row
    if row[7] is None:  # missing altitude stays missing
        return row
    offset = time_position - episode.anchor.time_position
    state = episode.series[min(offset, len(episode.series) - 1)]
    row = list(row)
    old_altitude = row[7]
    row[7] = quantize(state["alt"], ALTITUDE_STEP_M)
    row[11] = quantize(state["vz"], VERTICAL_STEP_MPS)
    if row[13] is not None:
        row[13] = round(row[13] + row[7] - old_altitude, 2)
    if episode.label == "holding_pattern":
        row[5], row[6] = round(state["lon"], 4), round(state["lat"], 4)
        row[9], row[10] = round(state["v"], 2), round(state["trk"], 2)
    return row


def inject(attempt: dict, episodes: dict[str, list[Episode]]) -> dict:
    parsed = parse_states(attempt)
    if parsed is None:
        return attempt
    api_time, states = parsed
    changed, rows = False, []
    for row in states:
        icao24 = row[0].lower() if isinstance(row, list) and row and isinstance(row[0], str) else ""
        episode = next(
            (e for e in episodes.get(icao24, ()) if e.modifies(attempt["run_id"], api_time)), None
        )
        if episode is None:
            rows.append(row)
            continue
        changed = True
        new = modified_row(row, episode)
        if new is not None:
            rows.append(new)
    if not changed:
        return attempt
    result = copy.copy(attempt)
    payload = json.loads(attempt["raw_body"])
    payload["states"] = rows
    result["raw_body"] = json.dumps(payload)
    return result


# ---------------------------------------------------------------- replay and decisions


def attribute(score: dict) -> str:
    """Type an IF outlier by its most extreme input (defined a priori, not fitted)."""
    percentiles = score["feature_percentiles"]
    extreme = max(percentiles, key=lambda name: abs(percentiles[name] - 50))
    if extreme in {"abs_turn_rate_deg_s", "tortuosity"}:
        return "holding_pattern"
    if extreme == "vertical_rate_mps" and percentiles[extreme] < 50:
        return "unusual_descent"
    return "other"


def if_label(scores: list[dict | None], persistence: int) -> str:
    """First run of `persistence` consecutive outlier windows; abstentions break a run."""
    streak = 0
    for score in scores:
        streak = streak + 1 if score is not None and score["is_outlier"] else 0
        if streak >= persistence:
            return attribute(score)
    return "normal"


def track_point(row: list, api_time: int) -> tuple | None:
    values = (row[3], row[6], row[5], row[7], row[9], row[10], row[11])
    if any(value is None for value in values) or api_time - row[3] > 30 or row[8] is not False:
        return None
    return values


def run_replay(
    attempts: list[dict],
    episodes: list[Episode],
    scorer: IsolationForestScorer,
    config: BenchmarkConfig,
) -> list[dict]:
    engine = RuleEngine()
    by_icao: dict[str, list[Episode]] = defaultdict(list)
    for episode in episodes:
        prepare(episode)
        by_icao[episode.icao24].append(episode)
    rule_hits: dict[int, dict] = {}
    windows: dict[int, list[dict]] = defaultdict(list)
    tracks: dict[int, list[tuple]] = defaultdict(list)
    index = {id(e): i for i, e in enumerate(episodes)}
    horizon = config.horizon_seconds

    def matching(icao24: str, run_id: str, api_time: int, lead: int = 0):
        for episode in by_icao.get(icao24, ()):
            if episode.run_id == run_id and episode.in_span(api_time + lead, horizon + lead):
                yield index[id(episode)]

    for attempt in attempts:
        modified = inject(attempt, by_icao)
        parsed = parse_states(modified)
        if parsed is not None:
            api_time, states = parsed
            for row in states:
                if isinstance(row, list) and len(row) >= 17 and isinstance(row[0], str):
                    point = track_point(row, api_time)
                    for i in matching(row[0].lower(), attempt["run_id"], api_time, lead=120):
                        if point is not None:
                            tracks[i].append(point)
        batch = engine.process_poll(modified)
        for event in batch.alerts:
            if event["event"] != "opened":
                continue
            for i in matching(event["icao24"], event["run_id"], event["source_api_time"]):
                rule_hits.setdefault(i, event)
        for record in engine.poll_features:
            for i in matching(record["icao24"], record["run_id"], record["as_of_api_time"]):
                windows[i].append(record)

    flat = [(i, record) for i in sorted(windows) for record in windows[i]]
    scored = scorer.score_many([record for _, record in flat])
    scores: dict[int, list[dict | None]] = defaultdict(list)
    for (i, _), score in zip(flat, scored):
        scores[i].append(score)

    outcomes = []
    for i, episode in enumerate(episodes):
        hit = rule_hits.get(i)
        rules = RULE_LABELS.get(hit["alert_type"], "other") if hit else "normal"
        by_k = {k: if_label(scores[i], k) for k in config.persistence_candidates}
        outcomes.append(
            {
                "seed": episode.seed,
                "split": episode.split,
                "segment_id": episode.segment_id,
                "icao24": episode.icao24,
                "label": episode.label,
                "anchor_api_time": episode.anchor.api_time,
                "anchor_altitude_m": episode.anchor.baro_altitude,
                "params": episode.params,
                "rules": rules,
                "rule_alert_time": hit["source_api_time"] if hit else None,
                "isolation_forest": by_k,
                "scored_windows": sum(s is not None for s in scores[i]),
                "max_anomaly_score": max(
                    (s["anomaly_score"] for s in scores[i] if s is not None), default=None
                ),
                "track": tracks[i],
            }
        )
    return outcomes


def hybrid(outcome: dict, persistence: int) -> str:
    """Rules first (typed, crisp evidence); otherwise the persistent IF outlier."""
    if outcome["rules"] != "normal":
        return outcome["rules"]
    return outcome["isolation_forest"][persistence]


# ---------------------------------------------------------------- artifact check


def step_metrics(track: list[tuple]) -> dict[str, list[float]]:
    """Per-sample physical consistency between consecutive positions and reported state."""
    metrics = defaultdict(list)
    points = []
    for point in sorted(set(track)):
        if not points or point[0] > points[-1][0]:
            points.append(point)
    for a, b in zip(points, points[1:]):
        dt = b[0] - a[0]
        if dt > 45:
            continue
        distance = haversine_distance_m(a[1], a[2], b[1], b[2])
        metrics["speed_residual_mps"].append(abs(distance / dt - (a[4] + b[4]) / 2))
        turn = heading_delta_degrees(a[5], b[5])
        if turn is not None:
            metrics["turn_rate_deg_s"].append(abs(turn) / dt)
        metrics["speed_change_mps2"].append(abs(b[4] - a[4]) / dt)
        # One ADS-B vertical-rate step is reporting resolution, not acceleration.
        vertical_change = max(0.0, abs(b[6] - a[6]) - VERTICAL_STEP_MPS)
        metrics["vertical_accel_mps2"].append(vertical_change / dt)
        metrics["climb_residual_mps"].append(abs((b[3] - a[3]) / dt - (a[6] + b[6]) / 2))
    return metrics


# Consistency residuals must look like real data; manoeuvre sizes must stay physical.
RESIDUALS = ("speed_residual_mps", "climb_residual_mps")
PHYSICAL_LIMITS = {
    "turn_rate_deg_s": 3.0,  # standard-rate turn
    "speed_change_mps2": 1.0,
    "vertical_accel_mps2": 2.0,  # about 0.2 g
}


def artifact_check(outcomes: list[dict]) -> dict:
    """No step artifacts: injected residuals within real p99.9, manoeuvres within limits."""
    real, injected = defaultdict(list), defaultdict(list)
    for outcome in outcomes:
        if outcome["label"] in {"normal", "holding_pattern", "unusual_descent"}:
            target = real if outcome["label"] == "normal" else injected
            for name, values in step_metrics(outcome["track"]).items():
                target[name].extend(values)
    report = {"consistency_residuals": {}, "manoeuvre_limits": {}}
    for name in RESIDUALS:
        if not real[name] or not injected[name]:
            continue
        real_p999 = float(np.percentile(real[name], 99.9))
        injected_p99 = float(np.percentile(injected[name], 99))
        report["consistency_residuals"][name] = {
            "real_p99_9": real_p999,
            "injected_p99": injected_p99,
            "injected_steps": len(injected[name]),
            "passed": injected_p99 <= real_p999,
        }
    for name, limit in PHYSICAL_LIMITS.items():
        if not injected[name]:
            continue
        maximum = float(max(injected[name]))
        report["manoeuvre_limits"][name] = {
            "limit": limit,
            "injected_max": maximum,
            "real_p99_9": float(np.percentile(real[name], 99.9)) if real[name] else None,
            "passed": maximum <= limit + 1e-6,
        }
    return report


# ---------------------------------------------------------------- end-to-end benchmark


def summarise(outcomes: list[dict], persistence: int) -> dict:
    truth = [o["label"] for o in outcomes]
    results = {
        "rules": classification_report(truth, [o["rules"] for o in outcomes]),
        "isolation_forest": classification_report(
            truth, [o["isolation_forest"][persistence] for o in outcomes]
        ),
        "hybrid": classification_report(truth, [hybrid(o, persistence) for o in outcomes]),
    }
    mcnemar = mcnemar_exact(
        [o["rules"] == o["label"] for o in outcomes],
        [hybrid(o, persistence) == o["label"] for o in outcomes],
    )
    return {"results": results, "mcnemar_rules_vs_hybrid": mcnemar}


def choose_persistence(validation: list[dict], candidates: tuple[int, ...]) -> tuple[int, dict]:
    """Maximise validation hybrid macro-F1; ties prefer more persistence (fewer alarms)."""
    truth = [o["label"] for o in validation]
    scores = {
        k: classification_report(truth, [hybrid(o, k) for o in validation])["macro_f1"]
        for k in candidates
    }
    best = max(candidates, key=lambda k: (scores[k], k))
    return best, scores


def run_benchmark(
    attempts: list[dict],
    scorer: IsolationForestScorer,
    config: BenchmarkConfig | None = None,
) -> tuple[dict, list[dict]]:
    config = config or BenchmarkConfig()
    fractions = tuple(scorer.metadata["config"]["split_fractions"])
    bbox = recording_scope(attempts)
    segments = collect_segments(attempts, ("validation", "test"), fractions)
    outcomes = []
    for seed in range(config.seeds):
        episodes = select_episodes(segments, bbox, config, seed, fractions)
        outcomes.extend(run_replay(attempts, episodes, scorer, config))
    validation = [o for o in outcomes if o["split"] == "validation"]
    test = [o for o in outcomes if o["split"] == "test"]
    if not validation or not test:
        raise ValueError("Benchmark needs eligible validation and test episodes.")
    persistence, validation_scores = choose_persistence(validation, config.persistence_candidates)
    counts = defaultdict(lambda: defaultdict(int))
    for outcome in outcomes:
        counts[outcome["split"]][outcome["label"]] += 1
    report = {
        "schema_version": 1,
        "config": asdict(config),
        "model": {
            "threshold": scorer.threshold,
            "feature_order": scorer.metadata["feature_order"],
            "split_fractions": list(fractions),
        },
        "episodes_by_split_and_label": {s: dict(c) for s, c in counts.items()},
        "source_segments": {
            split: len({o["segment_id"] for o in outcomes if o["split"] == split})
            for split in ("validation", "test")
        },
        "persistence_selection": {
            "chosen": persistence,
            "validation_macro_f1": {str(k): v for k, v in validation_scores.items()},
        },
        "validation": summarise(validation, persistence),
        "test": summarise(test, persistence),
        "artifact_check": artifact_check(outcomes),
        "limitations": [
            "Synthetic anomalies follow a chosen parameter distribution; real anomalies differ.",
            "Unmodified episodes are unlabelled real traffic assumed normal.",
            "Seeds reuse the same source tracks; episodes are not independent, so confidence "
            "intervals are optimistic.",
            "Prevalence is fixed by design and differs from operational prevalence.",
        ],
    }
    return report, outcomes


def benchmark_recording(
    database: Path,
    model_dir: Path,
    output_dir: Path,
    config: BenchmarkConfig | None = None,
) -> dict:
    scorer = IsolationForestScorer.load(model_dir)
    report, outcomes = run_benchmark(load_attempts(database), scorer, config)
    report["source_database"] = str(database.resolve())
    paths = {
        "report": output_dir / "benchmark.json",
        "episodes": output_dir / "benchmark-episodes.jsonl",
        "markdown": output_dir / "benchmark.md",
    }
    with atomic_text(paths["episodes"]) as stream:
        for outcome in outcomes:
            write_json_line(stream, {k: v for k, v in outcome.items() if k != "track"})
    test = report["test"]
    checks = report["artifact_check"]
    artifact_lines = [
        f"- {name}: injected p99 {item['injected_p99']:.3g} ≤ real p99.9 "
        f"{item['real_p99_9']:.3g} → {'pass' if item['passed'] else 'FAIL'}"
        for name, item in checks["consistency_residuals"].items()
    ] + [
        f"- {name}: injected max {item['injected_max']:.3g} ≤ limit {item['limit']:g} "
        f"→ {'pass' if item['passed'] else 'FAIL'}"
        for name, item in checks["manoeuvre_limits"].items()
    ]
    markdown = (
        "# Synthetic benchmark (test split)\n\n"
        + markdown_table(test["results"], test["mcnemar_rules_vs_hybrid"])
        + f"\nIF persistence chosen on validation: {report['persistence_selection']['chosen']} "
        "consecutive outlier windows.\n\n## Artifact check\n\n"
        + "\n".join(artifact_lines)
        + "\n"
    )
    with atomic_text(paths["markdown"]) as stream:
        stream.write(markdown)
    report["outputs"] = {name: str(path) for name, path in paths.items()}
    write_report(paths["report"], report)
    return report


__all__ = ["CLASSES", "BenchmarkConfig", "benchmark_recording", "run_benchmark"]

import json
import math
import random
import sys

import pytest

from airspace_monitor.anomaly_detector import (
    IsolationForestScorer,
    ModelConfig,
    split_for,
    train_isolation_forest,
    train_model_file,
)
from airspace_monitor.cli import main

FAST = ModelConfig(n_estimators=50, random_state=7)


def record(icao24, vector, *, eligible=True):
    return {
        "icao24": icao24,
        "run_id": "run",
        "as_of_api_time": 1_800_000_000,
        "ml_eligible": eligible,
        "ml_vector": vector if eligible else None,
    }


def cruise_records(aircraft=120, windows=12, seed=1):
    """Plausible straight cruise/climb windows; no anomaly is labelled or implied."""
    rng = random.Random(seed)
    records = []
    for index in range(aircraft):
        icao24 = f"{index:06x}"
        for _ in range(windows):
            vector = [
                rng.gauss(230, 15),  # velocity m/s
                rng.gauss(0, 2),  # vertical rate m/s
                abs(rng.gauss(0.05, 0.03)),  # absolute turn rate deg/s
                1 + abs(rng.gauss(0.003, 0.002)),  # tortuosity
                rng.gauss(10_500, 800),  # barometric altitude m
            ]
            records.append(record(icao24, vector))
    return records


HOLDING_LIKE = [110.0, -1.0, 3.0, 25.0, 3_000.0]


def test_split_is_deterministic_and_keeps_aircraft_together():
    assert split_for("471f6d") == split_for("471f6d")
    assert split_for("471F6D") == split_for("471f6d")
    names = [split_for(f"{index:06x}") for index in range(3000)]
    shares = {name: names.count(name) / len(names) for name in ("train", "validation", "test")}
    assert shares["train"] == pytest.approx(0.6, abs=0.04)
    assert shares["validation"] == pytest.approx(0.2, abs=0.04)
    assert shares["test"] == pytest.approx(0.2, abs=0.04)


def test_invalid_split_fractions_are_rejected():
    with pytest.raises(ValueError):
        ModelConfig(split_fractions=(0.5, 0.2, 0.2))
    with pytest.raises(ValueError):
        ModelConfig(validation_quantile=1.0)


def test_training_uses_only_train_aircraft_and_never_reads_test_windows():
    records = cruise_records()
    scorer = train_isolation_forest(records, FAST)
    report = scorer.metadata["training"]
    train_ids = {r["icao24"] for r in records if split_for(r["icao24"]) == "train"}
    assert report["windows_by_split"]["train"] == sum(
        split_for(r["icao24"]) == "train" for r in records
    )
    assert report["aircraft_by_split"]["train"] == len(train_ids)
    assert report["test_windows_scored"] == 0


def test_test_split_values_do_not_change_model_or_threshold():
    records = cruise_records()
    poisoned = [
        record(r["icao24"], HOLDING_LIKE) if split_for(r["icao24"]) == "test" else r
        for r in records
    ]
    first = train_isolation_forest(records, FAST)
    second = train_isolation_forest(poisoned, FAST)
    assert first.threshold == second.threshold
    probe = record("abcdef", HOLDING_LIKE)
    assert first.score(probe)["anomaly_score"] == second.score(probe)["anomaly_score"]


def test_ineligible_and_malformed_windows_are_skipped_not_imputed():
    records = cruise_records()
    records += [
        record("aaaaaa", None, eligible=False),
        record("bbbbbb", [230.0, None, 0.1, 1.0, 10_000.0]),
        record("cccccc", [230.0, math.inf, 0.1, 1.0, 10_000.0]),
        record("dddddd", [230.0, 0.0]),
        {**record("eeeeee", [230.0, 0.0, 0.1, 1.0, 10_000.0]), "ml_vector": "bad"},
    ]
    scorer = train_isolation_forest(records, FAST)
    skipped = scorer.metadata["training"]["skipped_windows"]
    assert skipped["not_ml_eligible"] == 1
    assert skipped["invalid_vector"] == 4


def test_scorer_abstains_without_complete_vector():
    scorer = train_isolation_forest(cruise_records(), FAST)
    assert scorer.score(record("aaaaaa", None, eligible=False)) is None
    assert scorer.score(record("aaaaaa", [230.0, None, 0.1, 1.0, 10_000.0])) is None
    assert scorer.score(record("aaaaaa", [230.0, math.nan, 0.1, 1.0, 10_000.0])) is None


def test_outlier_scores_higher_with_measurable_evidence():
    scorer = train_isolation_forest(cruise_records(), FAST)
    normal = scorer.score(record("aaaaaa", [230.0, 0.0, 0.05, 1.003, 10_500.0]))
    outlier = scorer.score(record("aaaaaa", HOLDING_LIKE))
    assert 0 < normal["anomaly_score"] < outlier["anomaly_score"] <= 1
    assert outlier["is_outlier"] is True
    assert normal["is_outlier"] is False
    assert outlier["threshold"] == scorer.threshold
    percentiles = outlier["feature_percentiles"]
    assert list(percentiles) == scorer.metadata["feature_order"]
    assert percentiles["abs_turn_rate_deg_s"] == 100
    assert percentiles["baro_altitude_m"] == 0
    assert "abs_turn_rate_deg_s" in outlier["evidence"]
    assert "threshold" in outlier["evidence"]
    assert outlier["limitations"]


def test_threshold_matches_requested_validation_quantile():
    records = cruise_records(aircraft=200)
    scorer = train_isolation_forest(records, FAST)
    validation = [r for r in records if split_for(r["icao24"]) == "validation"]
    flagged = sum(scorer.score(r)["is_outlier"] for r in validation)
    assert flagged / len(validation) == pytest.approx(0.01, abs=0.01)


def test_training_is_reproducible_with_fixed_seed():
    records = cruise_records()
    probe = record("abcdef", HOLDING_LIKE)
    first = train_isolation_forest(records, FAST).score(probe)
    second = train_isolation_forest(records, FAST).score(probe)
    assert first == second


def test_training_requires_train_and_validation_windows():
    records = [r for r in cruise_records() if split_for(r["icao24"]) == "test"]
    with pytest.raises(ValueError):
        train_isolation_forest(records, FAST)


def test_save_and_load_round_trip(tmp_path):
    scorer = train_isolation_forest(cruise_records(), FAST)
    paths = scorer.save(tmp_path)
    loaded = IsolationForestScorer.load(tmp_path)
    probe = record("abcdef", HOLDING_LIKE)
    assert loaded.score(probe) == scorer.score(probe)
    metadata = json.loads(paths["metadata"].read_text(encoding="utf-8"))
    assert metadata["threshold"] == scorer.threshold
    assert metadata["config"]["random_state"] == 7


def write_features(path, records):
    path.write_text("".join(json.dumps(r) + "\n" for r in records), encoding="utf-8")


def test_train_model_file_writes_artifacts(tmp_path):
    features = tmp_path / "session.features.jsonl"
    write_features(features, cruise_records())
    report = train_model_file(features, tmp_path / "models", FAST)
    assert (tmp_path / "models" / "isolation_forest.joblib").is_file()
    assert report["source_features"] == str(features.resolve())
    assert report["training"]["windows_by_split"]["train"] > 0


def test_malformed_feature_file_fails_without_artifacts(tmp_path):
    features = tmp_path / "session.features.jsonl"
    features.write_text('{"icao24": "aaaaaa"\n', encoding="utf-8")
    with pytest.raises(ValueError):
        train_model_file(features, tmp_path / "models", FAST)
    assert not (tmp_path / "models" / "isolation_forest.joblib").exists()


def test_train_cli(monkeypatch, tmp_path, capsys):
    features = tmp_path / "session.features.jsonl"
    write_features(features, cruise_records())
    out = tmp_path / "models"
    argv = ["airspace-monitor", "train", "--features", str(features), "--output-dir", str(out)]
    monkeypatch.setattr(sys, "argv", [*argv, "--n-estimators", "50"])
    main()
    summary = json.loads(capsys.readouterr().out)
    assert summary["threshold"] > 0
    assert summary["windows_by_split"]["train"] > 0
    assert (out / "isolation_forest.json").is_file()


def test_train_cli_reports_bad_input(monkeypatch, tmp_path):
    missing = tmp_path / "missing.features.jsonl"
    monkeypatch.setattr(sys, "argv", ["airspace-monitor", "train", "--features", str(missing)])
    with pytest.raises(SystemExit) as error:
        main()
    assert error.value.code == 1

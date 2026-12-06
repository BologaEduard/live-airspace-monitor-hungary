"""Unsupervised Isolation Forest scorer for causal kinematic feature windows.

Aircraft (ICAO24) are split deterministically into train/validation/test groups, so
overlapping windows of one aircraft never leak across splits. The model is fitted on
train windows; the alert threshold is a quantile of validation scores. Test windows
are reserved for the separate benchmark and are never scored here.
"""

import hashlib
import json
import os
import tempfile
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Iterable

import joblib
import numpy as np
import sklearn
from sklearn.ensemble import IsolationForest

from airspace_monitor.exports import write_report
from airspace_monitor.features import ML_FEATURE_ORDER
from airspace_monitor.preprocess import finite_number

SPLITS = ("train", "validation", "test")
MODEL_FILE = "isolation_forest.joblib"
METADATA_FILE = "isolation_forest.json"
PERCENTILE_LEVELS = list(range(101))
LIMITATIONS = (
    "Unsupervised outlier score: unusual relative to recorded traffic, not a verified anomaly.",
    "Training windows are unlabelled; rare abnormal flights may be part of the reference.",
    "Threshold is a validation-score quantile, not a calibrated probability.",
)


@dataclass(frozen=True)
class ModelConfig:
    n_estimators: int = 200
    max_samples: int = 256
    random_state: int = 0
    validation_quantile: float = 0.99
    split_fractions: tuple[float, float, float] = (0.6, 0.2, 0.2)

    def __post_init__(self) -> None:
        if type(self.n_estimators) is not int or self.n_estimators < 1:
            raise ValueError("n_estimators must be a positive integer.")
        if type(self.max_samples) is not int or self.max_samples < 2:
            raise ValueError("max_samples must be an integer of at least 2.")
        if not 0 < self.validation_quantile < 1:
            raise ValueError("validation_quantile must be between 0 and 1.")
        fractions = self.split_fractions
        if len(fractions) != 3 or any(not 0 < f < 1 for f in fractions):
            raise ValueError("Three split fractions between 0 and 1 are required.")
        if abs(sum(fractions) - 1) > 1e-9:
            raise ValueError("Split fractions must sum to 1.")


def split_for(icao24: str, fractions: tuple[float, float, float] = (0.6, 0.2, 0.2)) -> str:
    """Stable split from a hash of the aircraft address, independent of data order."""
    digest = hashlib.sha256(icao24.strip().lower().encode("ascii")).digest()
    position = int.from_bytes(digest[:8], "big") / 2**64
    if position < fractions[0]:
        return "train"
    return "validation" if position < fractions[0] + fractions[1] else "test"


def valid_vector(record: dict) -> list[float] | None:
    vector = record.get("ml_vector")
    if not isinstance(vector, list) or len(vector) != len(ML_FEATURE_ORDER):
        return None
    if not all(finite_number(value) for value in vector):
        return None
    return [float(value) for value in vector]


class IsolationForestScorer:
    def __init__(self, model: IsolationForest, metadata: dict) -> None:
        self.model = model
        self.metadata = metadata
        self.threshold = metadata["threshold"]
        self.quantiles = np.asarray(metadata["training_quantiles"], dtype=float)

    def anomaly_scores(self, vectors: np.ndarray) -> np.ndarray:
        # score_samples is the negated paper score; this restores s in (0, 1].
        return -self.model.score_samples(vectors)

    def score(self, record: dict) -> dict | None:
        """Score one window, or abstain (None) when its five inputs are not complete."""
        return self.score_many([record])[0]

    def score_many(self, records: list[dict]) -> list[dict | None]:
        """Batch scoring with one model call; each result depends only on its own window."""
        vectors = [
            valid_vector(record) if record.get("ml_eligible") is True else None
            for record in records
        ]
        complete = [vector for vector in vectors if vector is not None]
        scores = iter(self.anomaly_scores(np.asarray(complete)) if complete else ())
        return [
            None if vector is None else self._result(vector, float(next(scores)))
            for vector in vectors
        ]

    def _result(self, vector: list[float], score: float) -> dict:
        percentiles = {
            name: round(float(np.interp(value, self.quantiles[:, i], PERCENTILE_LEVELS)), 1)
            for i, (name, value) in enumerate(zip(ML_FEATURE_ORDER, vector))
        }
        is_outlier = score > self.threshold
        extreme = sorted(percentiles, key=lambda name: -abs(percentiles[name] - 50))[:2]
        values = dict(zip(ML_FEATURE_ORDER, vector))
        details = ", ".join(
            f"{name} {values[name]:.4g} (training p{percentiles[name]:g})" for name in extreme
        )
        relation = ">" if is_outlier else "<="
        evidence = (
            f"Isolation Forest score {score:.3f} {relation} threshold {self.threshold:.3f} "
            f"(validation q{self.metadata['config']['validation_quantile']:g}); "
            f"most unusual inputs: {details}."
        )
        return {
            "anomaly_score": score,
            "threshold": self.threshold,
            "is_outlier": is_outlier,
            "feature_values": values,
            "feature_percentiles": percentiles,
            "evidence": evidence,
            "limitations": list(LIMITATIONS),
        }

    def save(self, output_dir: Path) -> dict[str, Path]:
        output_dir.mkdir(parents=True, exist_ok=True)
        model_path = output_dir / MODEL_FILE
        metadata_path = output_dir / METADATA_FILE
        handle, temporary = tempfile.mkstemp(dir=output_dir, prefix=".model-", suffix=".tmp")
        os.close(handle)
        try:
            joblib.dump(self.model, temporary)
            os.replace(temporary, model_path)
        finally:
            Path(temporary).unlink(missing_ok=True)
        write_report(metadata_path, self.metadata)
        return {"model": model_path, "metadata": metadata_path}

    @classmethod
    def load(cls, model_dir: Path) -> "IsolationForestScorer":
        """Load a locally trained artifact. joblib uses pickle: load only trusted files."""
        metadata = json.loads((model_dir / METADATA_FILE).read_text(encoding="utf-8"))
        if metadata.get("feature_order") != list(ML_FEATURE_ORDER):
            raise ValueError("Model feature order does not match this code version.")
        return cls(joblib.load(model_dir / MODEL_FILE), metadata)


def train_isolation_forest(
    records: Iterable[dict], config: ModelConfig | None = None
) -> IsolationForestScorer:
    config = config or ModelConfig()
    vectors: dict[str, list[list[float]]] = {"train": [], "validation": []}
    windows = dict.fromkeys(SPLITS, 0)
    aircraft: dict[str, set[str]] = {name: set() for name in SPLITS}
    skipped = {"not_ml_eligible": 0, "invalid_vector": 0}
    for record in records:
        if record.get("ml_eligible") is not True:
            skipped["not_ml_eligible"] += 1
            continue
        vector = valid_vector(record)
        if vector is None:
            skipped["invalid_vector"] += 1
            continue
        split = split_for(record["icao24"], config.split_fractions)
        aircraft[split].add(record["icao24"])
        windows[split] += 1
        # Test windows are only counted; their values stay untouched for the benchmark.
        if split != "test":
            vectors[split].append(vector)
    train = np.asarray(vectors["train"], dtype=float)
    validation = np.asarray(vectors["validation"], dtype=float)
    if len(train) < 2 or len(validation) < 1:
        raise ValueError("Training needs at least two train and one validation window.")
    model = IsolationForest(
        n_estimators=config.n_estimators,
        max_samples=min(config.max_samples, len(train)),
        random_state=config.random_state,
    ).fit(train)
    validation_scores = -model.score_samples(validation)
    threshold = float(np.quantile(validation_scores, config.validation_quantile))
    metadata = {
        "schema_version": 1,
        "model": "sklearn.ensemble.IsolationForest",
        "feature_order": list(ML_FEATURE_ORDER),
        "config": asdict(config),
        "threshold": threshold,
        "training_quantiles": np.percentile(train, PERCENTILE_LEVELS, axis=0).tolist(),
        "training": {
            "windows_by_split": windows,
            "aircraft_by_split": {name: len(aircraft[name]) for name in SPLITS},
            "skipped_windows": skipped,
            "validation_flag_rate": float(np.mean(validation_scores > threshold)),
            "test_windows_scored": 0,
        },
        "versions": {"scikit-learn": sklearn.__version__, "numpy": np.__version__},
        "limitations": list(LIMITATIONS),
    }
    return IsolationForestScorer(model, metadata)


def read_feature_records(path: Path) -> Iterable[dict]:
    with path.open(encoding="utf-8") as source:
        for line_number, line in enumerate(source, 1):
            if not line.strip():
                continue
            try:
                record = json.loads(line)
            except json.JSONDecodeError as error:
                raise ValueError(f"Malformed feature record on line {line_number}.") from error
            if not isinstance(record, dict) or not isinstance(record.get("icao24"), str):
                raise ValueError(f"Feature record on line {line_number} has no ICAO24.")
            yield record


def train_model_file(
    features_path: Path, output_dir: Path, config: ModelConfig | None = None
) -> dict:
    scorer = train_isolation_forest(read_feature_records(features_path), config)
    scorer.metadata["source_features"] = str(features_path.resolve())
    paths = scorer.save(output_dir)
    return {**scorer.metadata, "outputs": {name: str(path) for name, path in paths.items()}}

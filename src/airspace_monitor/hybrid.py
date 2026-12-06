"""Hybrid detector: deterministic rules plus a persistent Isolation Forest outlier alert.

The same engine serves replay exports and (later) live polling: it consumes one poll at
a time and only the feature windows produced by that poll, so no decision uses later data.
"""

from airspace_monitor.airspace import spatial_context
from airspace_monitor.anomaly_detector import IsolationForestScorer
from airspace_monitor.config import BoundingBox
from airspace_monitor.detector import RuleEngine
from airspace_monitor.preprocess import Observation
from airspace_monitor.rules import AlertCandidate

# Chosen on validation episodes by the synthetic benchmark (see README).
DEFAULT_PERSISTENCE = 8
# The IF is only evaluated (and therefore only alerts) inside this operating domain:
# mid-air, away from the configured airports and the observation boundary.
DOMAIN_MIN_ALTITUDE_M = 4000.0
DOMAIN_MIN_BOUNDARY_DISTANCE_M = 30_000.0
DOMAIN_MIN_AIRPORT_DISTANCE_M = 25_000.0


def in_evaluated_domain(obs: Observation, bbox: BoundingBox) -> bool:
    if obs.baro_altitude is None or obs.baro_altitude < DOMAIN_MIN_ALTITUDE_M:
        return False
    context = spatial_context(obs.latitude, obs.longitude, bbox)
    return (
        context["observation_boundary_distance_m"] >= DOMAIN_MIN_BOUNDARY_DISTANCE_M
        and context["airport_distance_m"] >= DOMAIN_MIN_AIRPORT_DISTANCE_M
    )


class HybridEngine(RuleEngine):
    def __init__(
        self,
        scorer: IsolationForestScorer,
        persistence: int = DEFAULT_PERSISTENCE,
        **kwargs,
    ) -> None:
        super().__init__(**kwargs)
        if type(persistence) is not int or persistence < 1:
            raise ValueError("Persistence must be a positive integer.")
        self.scorer = scorer
        self.persistence = persistence
        self.streaks: dict[tuple[str, str], int] = {}
        self.latest: dict[tuple[str, str], AlertCandidate] = {}

    def _reset(self, clock: int | None, reason: str) -> list[dict]:
        self.streaks.clear()
        self.latest.clear()
        return super()._reset(clock, reason)

    def extra_candidates(
        self, api_time: int, source_attempt_id: int, fresh_airborne: set[str]
    ) -> list[AlertCandidate]:
        updated = set()
        records = self.poll_features
        for record, score in zip(records, self.scorer.score_many(records)):
            key = (record["run_id"], record["icao24"])
            updated.add(key)
            obs = self.observations.get(record["icao24"])
            if obs is None or not in_evaluated_domain(obs, self.bbox):
                score = None  # outside the evaluated domain: abstain
            # An abstention (incomplete window) breaks the run; it is never an outlier.
            if score is None or not score["is_outlier"]:
                self.streaks[key] = 0
                self.latest.pop(key, None)
                continue
            self.streaks[key] = self.streaks.get(key, 0) + 1
            if self.streaks[key] >= self.persistence:
                self.latest[key] = self._candidate(record, score, source_attempt_id)
        for key in list(self.streaks):
            if key[1] not in fresh_airborne:
                self.streaks.pop(key)
                self.latest.pop(key, None)
        # Aircraft without a new window this poll keep their last established alert.
        return [
            candidate
            for key, candidate in self.latest.items()
            if key in updated or key[1] in fresh_airborne
        ]

    def _candidate(self, record: dict, score: dict, attempt_id: int) -> AlertCandidate:
        evidence = {
            "anomaly_score": score["anomaly_score"],
            "threshold": score["threshold"],
            "consecutive_outlier_windows": self.streaks[(record["run_id"], record["icao24"])],
            "persistence_required": self.persistence,
            "feature_values": score["feature_values"],
            "feature_percentiles": score["feature_percentiles"],
            "window_end_position_time": record["window_end_position_time"],
        }
        return AlertCandidate(
            "kinematic_outlier",
            "info",
            record["run_id"],
            record["icao24"],
            attempt_id,
            record["as_of_api_time"],
            evidence,
            f"{score['evidence']} Persisted for {self.persistence} consecutive windows.",
            tuple(score["limitations"]),
        )

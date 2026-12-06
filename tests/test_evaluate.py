import random

import pytest
from sklearn.metrics import cohen_kappa_score, f1_score

from airspace_monitor.evaluate import (
    CLASSES,
    classification_report,
    cohen_kappa,
    markdown_table,
    mcnemar_exact,
    wilson_interval,
)


def test_wilson_interval_known_values():
    low, high = wilson_interval(8, 10)
    assert low == pytest.approx(0.4902, abs=1e-4)
    assert high == pytest.approx(0.9433, abs=1e-4)
    assert wilson_interval(0, 0) == [0.0, 1.0]
    low, high = wilson_interval(0, 20)
    assert low == 0.0 and 0 < high < 0.2


def test_mcnemar_exact_known_value_and_symmetry():
    baseline = [True] * 10 + [False] * 2 + [True] * 30
    candidate = [False] * 10 + [True] * 2 + [True] * 30
    result = mcnemar_exact(baseline, candidate)
    assert result["baseline_only_correct"] == 10
    assert result["candidate_only_correct"] == 2
    assert result["p_value"] == pytest.approx(158 / 4096)
    assert mcnemar_exact(candidate, baseline)["p_value"] == result["p_value"]
    assert mcnemar_exact([True, False], [True, False])["p_value"] == 1.0
    with pytest.raises(ValueError):
        mcnemar_exact([True], [True, False])


def random_labels(seed, n=300):
    rng = random.Random(seed)
    labels = list(CLASSES) + ["other"]
    truth = [rng.choice(CLASSES) for _ in range(n)]
    predicted = [t if rng.random() < 0.6 else rng.choice(labels) for t in truth]
    return truth, predicted


@pytest.mark.parametrize("seed", range(5))
def test_macro_f1_and_kappa_match_scikit_learn(seed):
    truth, predicted = random_labels(seed)
    report = classification_report(truth, predicted)
    expected_f1 = f1_score(truth, predicted, labels=list(CLASSES), average="macro")
    assert report["macro_f1"] == pytest.approx(expected_f1)
    assert cohen_kappa(truth, predicted) == pytest.approx(cohen_kappa_score(truth, predicted))


def test_majority_floor_exposes_accuracy_trap():
    truth = ["normal"] * 95 + ["signal_loss"] * 5
    all_normal = ["normal"] * 100
    report = classification_report(truth, all_normal)
    assert report["accuracy"] == report["majority_floor_accuracy"] == 0.95
    assert report["cohen_kappa"] == 0.0
    assert report["per_class"]["signal_loss"]["recall"] == 0.0
    assert report["macro_f1"] < 0.5


def test_unknown_prediction_counts_as_wrong_and_appears_in_confusion():
    report = classification_report(["holding_pattern"], ["other"])
    assert report["accuracy"] == 0
    assert report["confusion"]["holding_pattern"]["other"] == 1


def test_invalid_inputs_rejected():
    with pytest.raises(ValueError):
        classification_report([], [])
    with pytest.raises(ValueError):
        classification_report(["normal"], [])


def test_markdown_table_contains_floor_and_mcnemar():
    truth, predicted = random_labels(1)
    results = {"rules": classification_report(truth, predicted)}
    text = markdown_table(results, mcnemar_exact([True], [False]))
    assert "majority-class floor" in text
    assert "McNemar" in text
    assert "signal_loss" in text

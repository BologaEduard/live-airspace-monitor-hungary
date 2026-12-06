"""Imbalance-aware evaluation metrics, implemented in plain Python for transparency."""

import math
from collections import Counter
from typing import Sequence

CLASSES = ("normal", "holding_pattern", "unusual_descent", "signal_loss")


def wilson_interval(successes: int, total: int, z: float = 1.959963984540054) -> list[float]:
    """95% Wilson score interval; better than the normal approximation for small n."""
    if total == 0:
        return [0.0, 1.0]
    p = successes / total
    denominator = 1 + z * z / total
    centre = (p + z * z / (2 * total)) / denominator
    margin = z * math.sqrt(p * (1 - p) / total + z * z / (4 * total * total)) / denominator
    return [max(0.0, centre - margin), min(1.0, centre + margin)]


def mcnemar_exact(baseline_correct: Sequence[bool], candidate_correct: Sequence[bool]) -> dict:
    """Exact two-sided McNemar test on paired correctness (binomial on discordant pairs)."""
    if len(baseline_correct) != len(candidate_correct):
        raise ValueError("Paired results must have the same length.")
    b = sum(base and not cand for base, cand in zip(baseline_correct, candidate_correct))
    c = sum(cand and not base for base, cand in zip(baseline_correct, candidate_correct))
    n = b + c
    tail = sum(math.comb(n, i) for i in range(min(b, c) + 1)) / 2**n if n else 1.0
    return {
        "baseline_only_correct": b,
        "candidate_only_correct": c,
        "p_value": min(1.0, 2 * tail),
    }


def cohen_kappa(truth: Sequence[str], predicted: Sequence[str]) -> float:
    n = len(truth)
    observed = sum(t == p for t, p in zip(truth, predicted)) / n
    truth_counts, predicted_counts = Counter(truth), Counter(predicted)
    labels = set(truth_counts) | set(predicted_counts)
    expected = sum(truth_counts[k] * predicted_counts[k] for k in labels) / (n * n)
    return 1.0 if expected == 1 else (observed - expected) / (1 - expected)


def classification_report(
    truth: Sequence[str], predicted: Sequence[str], classes: Sequence[str] = CLASSES
) -> dict:
    """Accuracy vs majority floor, macro-F1, kappa, per-class recall with Wilson CIs."""
    if len(truth) != len(predicted) or not truth:
        raise ValueError("Truth and predictions must be non-empty and of equal length.")
    n = len(truth)
    majority_class, majority_count = Counter(truth).most_common(1)[0]
    per_class = {}
    f1_values = []
    for label in classes:
        tp = sum(t == label and p == label for t, p in zip(truth, predicted))
        support = sum(t == label for t in truth)
        predicted_count = sum(p == label for p in predicted)
        precision = tp / predicted_count if predicted_count else 0.0
        recall = tp / support if support else 0.0
        f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
        f1_values.append(f1)
        per_class[label] = {
            "support": support,
            "recall": recall,
            "recall_ci95": wilson_interval(tp, support),
            "precision": precision,
            "f1": f1,
        }
    labels = list(classes) + sorted(set(predicted) - set(classes))
    confusion = {t: {p: 0 for p in labels} for t in classes}
    for t, p in zip(truth, predicted):
        confusion[t][p] += 1
    correct = sum(t == p for t, p in zip(truth, predicted))
    return {
        "episodes": n,
        "majority_class": majority_class,
        "majority_floor_accuracy": majority_count / n,
        "accuracy": correct / n,
        "accuracy_ci95": wilson_interval(correct, n),
        "macro_f1": sum(f1_values) / len(f1_values),
        "cohen_kappa": cohen_kappa(truth, predicted),
        "per_class": per_class,
        "confusion": confusion,
    }


def markdown_table(results: dict[str, dict], mcnemar: dict) -> str:
    """Compact report: one row per detector, then per-class recall."""
    first = next(iter(results.values()))
    lines = [
        f"Episodes: {first['episodes']}; majority class `{first['majority_class']}`, "
        f"majority-class floor accuracy **{first['majority_floor_accuracy']:.3f}**.",
        "",
        "| Detector | Accuracy | Macro-F1 | Cohen's κ |",
        "| --- | --- | --- | --- |",
    ]
    for name, report in results.items():
        low, high = report["accuracy_ci95"]
        lines.append(
            f"| {name} | {report['accuracy']:.3f} ({low:.3f}–{high:.3f}) | "
            f"{report['macro_f1']:.3f} | {report['cohen_kappa']:.3f} |"
        )
    lines += ["", "| Recall (95% Wilson CI) | " + " | ".join(results) + " |"]
    lines.append("| --- |" + " --- |" * len(results))
    for label in CLASSES:
        support = first["per_class"][label]["support"]
        cells = []
        for report in results.values():
            item = report["per_class"][label]
            low, high = item["recall_ci95"]
            cells.append(f"{item['recall']:.3f} ({low:.2f}–{high:.2f})")
        lines.append(f"| {label} (n={support}) | " + " | ".join(cells) + " |")
    lines += [
        "",
        f"McNemar exact test, rules vs hybrid: rules-only correct "
        f"{mcnemar['baseline_only_correct']}, hybrid-only correct "
        f"{mcnemar['candidate_only_correct']}, p = {mcnemar['p_value']:.4g}.",
    ]
    return "\n".join(lines) + "\n"

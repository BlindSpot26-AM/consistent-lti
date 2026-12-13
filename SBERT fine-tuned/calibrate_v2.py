"""Fit and evaluate a probability mapping for v2 essay-to-history scores."""

import json

import numpy as np
import torch
from scipy.special import expit, logit
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import brier_score_loss, log_loss, roc_auc_score

from evaluate import MAX_SEQUENCE_LENGTH, METRICS, load_model, save_report
from train_v2 import ARCHIVE, V2, EssayCorpus, HistoryVerification

FIT_PRIOR = 0.5


def balanced_weights(labels):
    counts = np.bincount(labels, minlength=2)
    if np.any(counts == 0):
        raise ValueError("Calibration requires known same-author and different-author cases.")
    return labels.size / (2 * counts[labels])


def probability_metrics(labels, probabilities, weights):
    return {
        "brier_score": brier_score_loss(labels, probabilities, sample_weight=weights),
        "log_loss": log_loss(labels, probabilities, sample_weight=weights),
    }


def reliability_bins(labels, probabilities, weights):
    bins = np.minimum((probabilities * 5).astype(int), 4)
    report = []
    for index in range(5):
        mask = bins == index
        if np.any(mask):
            report.append({
                "range": [index / 5, (index + 1) / 5],
                "comparisons": int(mask.sum()),
                "same_author_comparisons": int(labels[mask].sum()),
                "weighted_mean_probability": float(np.average(probabilities[mask], weights=weights[mask])),
                "weighted_same_author_rate": float(np.average(labels[mask], weights=weights[mask])),
            })
    return report


def main():
    device = "mps" if torch.backends.mps.is_available() else "cpu"
    if device == "cpu":
        torch.set_num_threads(4)
    corpus = EssayCorpus(ARCHIVE)
    model = load_model(V2, device)
    model.max_seq_length = MAX_SEQUENCE_LENGTH

    validation = HistoryVerification(*corpus.read("validation"))
    validation_scores = validation.scores(model)
    validation_labels = validation.verification.labels.astype(int)
    fit = LogisticRegression(alpha=0.1, solver="lbfgs", max_iter=500)
    fit.fit(validation_scores[:, None], validation_labels, sample_weight=balanced_weights(validation_labels))
    slope, intercept = float(fit.coef_[0, 0]), float(fit.intercept_[0])
    if not np.isfinite([slope, intercept]).all() or slope <= 0:
        raise RuntimeError("Expected an increasing probability mapping for cosine similarity.")
    print(f"Fitted on {int(validation_labels.sum())} same-author validation comparisons on {device}.", flush=True)

    test = HistoryVerification(*corpus.read("test"))
    test_scores = test.scores(model)
    test_labels = test.verification.labels.astype(int)
    test_weights = balanced_weights(test_labels)
    probabilities = expit(intercept + slope * test_scores)
    report = {
        "method": "Logistic calibration fitted on student-disjoint validation scores with equal total weight per class.",
        "evaluation_same_author_prior": FIT_PRIOR,
        "validation": {
            "same_author_comparisons": int(validation_labels.sum()),
            "different_author_comparisons": int((1 - validation_labels).sum()),
        },
        "held_out_test": {
            "same_author_comparisons": int(test_labels.sum()),
            "different_author_comparisons": int((1 - test_labels).sum()),
            "clipped_cosine_as_probability": probability_metrics(test_labels, test_scores.clip(0, 1), test_weights),
            "rescaled_cosine_as_probability": probability_metrics(test_labels, (test_scores + 1) / 2, test_weights),
            "calibrated_probability": probability_metrics(test_labels, probabilities, test_weights),
            "roc_auc_before": roc_auc_score(test_labels, test_scores),
            "roc_auc_after": roc_auc_score(test_labels, probabilities),
            "calibrated_reliability_bins": reliability_bins(test_labels, probabilities, test_weights),
        },
        "example_at_cosine_0_50": {
            f"assumed_same_author_prior_{prior}": float(expit(intercept + slope * 0.5 + logit(prior) - logit(FIT_PRIOR)))
            for prior in (0.5, 0.9)
        },
    }
    save_report(V2 / "probability_calibration.json", {
        "method": "logistic",
        "slope": slope,
        "intercept": intercept,
        "fit_same_author_prior": FIT_PRIOR,
    })
    save_report(METRICS / "v2_probability_calibration.json", report)
    print(json.dumps(report, indent=2, allow_nan=False), flush=True)


if __name__ == "__main__":
    main()

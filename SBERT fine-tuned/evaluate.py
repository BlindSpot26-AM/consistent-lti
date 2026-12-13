"""Evaluate local checkpoints without logging samples or pair-level scores."""

import argparse
import csv
import json
from pathlib import Path

import numpy as np
import torch
from sentence_transformers import SentenceTransformer
from sklearn.metrics import roc_auc_score, roc_curve

ROOT = Path(__file__).resolve().parent
BASE = ROOT / "models" / "style-embedding-base"
FINE_TUNED = ROOT / "models" / "academic-style-v1"
DATA = ROOT / "data"
METRICS = ROOT / "metrics"
MAX_SEQUENCE_LENGTH = 256


def mps_device():
    if not torch.backends.mps.is_available():
        raise RuntimeError("PyTorch MPS is unavailable.")
    return "mps"


def load_model(path, device):
    return SentenceTransformer(str(path), device=device, local_files_only=True, trust_remote_code=False)


def read_pairs(split):
    with (DATA / f"{split}.csv").open(newline="", encoding="utf-8") as handle:
        return list(csv.DictReader(handle))


def save_report(path, report):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(report, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    temporary.replace(path)


class VerificationSet:
    def __init__(self, split):
        chunks = {}
        left_ids, right_ids, labels = [], [], []
        for row in read_pairs(split):
            left_id, right_id = row["anchor_chunk_id"], row["positive_chunk_id"]
            chunks[left_id] = row["anchor"]
            chunks[right_id] = row["positive"]
            left_ids.append(left_id)
            right_ids.append(right_id)
            labels.append(int(row["label"]))
        indexes = {chunk_id: index for index, chunk_id in enumerate(chunks)}
        self.texts = list(chunks.values())
        self.left = [indexes[chunk_id] for chunk_id in left_ids]
        self.right = [indexes[chunk_id] for chunk_id in right_ids]
        self.labels = np.asarray(labels)

    def scores(self, model):
        model.max_seq_length = MAX_SEQUENCE_LENGTH
        embeddings = model.encode(
            self.texts, batch_size=8, normalize_embeddings=True, show_progress_bar=False,
        )
        return (embeddings[self.left] * embeddings[self.right]).sum(axis=1).clip(-1, 1)

    def metrics(self, scores, threshold=None):
        fpr, tpr, thresholds = roc_curve(self.labels, scores, drop_intermediate=False)
        fnr = 1 - tpr
        # Interpolate EER at the crossing. Use a finite, observed cutoff for decisions.
        crossing = np.flatnonzero(fpr >= fnr)[0]
        gap_before = fnr[crossing - 1] - fpr[crossing - 1]
        gap_after = fpr[crossing] - fnr[crossing]
        fraction = gap_before / (gap_before + gap_after)
        eer = fpr[crossing - 1] + fraction * (fpr[crossing] - fpr[crossing - 1])
        report = {
            "pairs": int(self.labels.size),
            "roc_auc": float(roc_auc_score(self.labels, scores)),
            "eer": float(eer),
        }
        if threshold is None:
            operating_point = int(np.argmin(np.abs(fpr[1:] - fnr[1:]))) + 1
            report["threshold"] = float(thresholds[operating_point])
        else:
            # Preserve cutoffs between adjacent float32 scores.
            scores = scores.astype(np.float64, copy=False)
            report.update({
                "validation_threshold": threshold,
                "false_positive_rate_at_validation_threshold": float(
                    np.mean(scores[self.labels == 0] >= threshold)
                ),
                "false_negative_rate_at_validation_threshold": float(
                    np.mean(scores[self.labels == 1] < threshold)
                ),
            })
        return report

    def evaluate(self, model, threshold=None):
        return self.metrics(self.scores(model), threshold)

    def calibrate(self, scores, max_fpr):
        fpr, tpr, thresholds = roc_curve(self.labels, scores, drop_intermediate=False)
        feasible = np.flatnonzero((fpr <= max_fpr) & np.isfinite(thresholds))
        if feasible.size:
            index = feasible[-1]
            threshold = float(thresholds[index])
            if index + 1 < thresholds.size:
                # Place the cutoff between the nearest accepted and rejected scores.
                threshold = (threshold + float(thresholds[index + 1])) / 2
        elif float(thresholds[1]) < 1:
            index = 0
            threshold = (1 + float(thresholds[1])) / 2
        else:
            raise ValueError("No cosine cutoff meets the requested false-positive cap.")
        report = self.metrics(scores)
        report.update({
            "eer_threshold": report["threshold"],
            "threshold": threshold,
            "max_validation_false_positive_rate": max_fpr,
            "validation_false_positive_rate": float(fpr[index]),
            "validation_false_negative_rate": float(1 - tpr[index]),
        })
        return report


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("split", choices=["validation", "test", "calibrate"])
    parser.add_argument("--max-validation-fpr", type=float, help="Validation false-positive cap (0 to 1).")
    args = parser.parse_args()
    if args.split == "calibrate":
        if args.max_validation_fpr is None or not 0 <= args.max_validation_fpr <= 1:
            parser.error("calibrate requires --max-validation-fpr between 0 and 1.")
    elif args.max_validation_fpr is not None:
        parser.error("--max-validation-fpr is only used with calibrate.")

    device = mps_device()
    if args.split == "validation":
        validation = VerificationSet("validation")
        report = validation.evaluate(load_model(BASE, device))
        path = METRICS / "baseline.json"
    elif args.split == "calibrate":
        path = FINE_TUNED / "calibration.json"
        previous = json.loads(path.read_text(encoding="utf-8"))
        validation = VerificationSet("validation")
        scores = validation.scores(load_model(FINE_TUNED, device))
        report = validation.calibrate(scores, args.max_validation_fpr)
        report["best_checkpoint"] = previous["best_checkpoint"]
    else:
        test = VerificationSet("test")
        report = {}
        for name, model_dir, calibration_file in (
            ("baseline", BASE, METRICS / "baseline.json"),
            ("fine_tuned", FINE_TUNED, FINE_TUNED / "calibration.json"),
        ):
            threshold = json.loads(calibration_file.read_text(encoding="utf-8"))["threshold"]
            model = load_model(model_dir, device)
            report[name] = test.evaluate(model, threshold)
            del model
            torch.mps.empty_cache()
        path = METRICS / "final_report.json"
    save_report(path, report)
    print(json.dumps(report, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()

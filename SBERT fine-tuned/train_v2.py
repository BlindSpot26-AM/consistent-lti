"""Fine-tune the last encoder block on pooled essays using the archived split."""

import argparse
import csv
import json
import math
import random
from collections import defaultdict
from pathlib import Path

import numpy as np
import torch
from sentence_transformers.util import batch_to_device
from sklearn.feature_extraction.text import TfidfVectorizer
from torch.nn import functional as F

from evaluate import FINE_TUNED, MAX_SEQUENCE_LENGTH, METRICS, ROOT, VerificationSet, load_model, save_report

ARCHIVE = ROOT / "ies-writing-archive-data"
V2 = ROOT / "models" / "academic-style-v2"
SEED = 42
BATCH_AUTHORS = 6
TRAIN_CHUNKS_PER_ESSAY = 2
HISTORY_LIMIT = 20


class EssayCorpus:
    def __init__(self, archive):
        self.archive = archive
        with (archive / "student_splits.csv").open(newline="", encoding="utf-8") as handle:
            self.student_splits = {}
            for row in csv.DictReader(handle):
                student = row["student_id"]
                if student in self.student_splits:
                    raise ValueError("The split manifest repeats a student.")
                self.student_splits[student] = row["split"]

    def read(self, split):
        chunks = defaultdict(dict)
        essay_authors = {}
        chunk_essays = {}
        with (self.archive / f"{split}.csv").open(newline="", encoding="utf-8") as handle:
            for row in csv.DictReader(handle):
                for side in ("anchor", "positive"):
                    essay = row[f"{side}_essay_id"]
                    student = row[f"{side}_student_id"]
                    chunk_id = row[f"{side}_chunk_id"]
                    if self.student_splits.get(student) != split:
                        raise ValueError("An essay author does not match the split manifest.")
                    if essay_authors.setdefault(essay, student) != student:
                        raise ValueError("An essay has conflicting author labels.")
                    if chunk_essays.setdefault(chunk_id, essay) != essay:
                        raise ValueError("A chunk appears under different essay IDs.")
                    if chunks[essay].setdefault(chunk_id, row[side]) != row[side]:
                        raise ValueError("A chunk has inconsistent content in the archive.")
        by_author = defaultdict(list)
        essays = {}
        for essay in sorted(chunks):
            order = sorted(chunks[essay], key=lambda chunk: int(chunk.rsplit(":", 1)[1]))
            essays[essay] = tuple(chunks[essay][chunk] for chunk in order)
            by_author[essay_authors[essay]].append(essay)
        if any(len(history) < 2 for history in by_author.values()):
            raise ValueError("Pooled comparisons require at least two essays per writer.")
        return essays, dict(by_author)


class TrainingSampler:
    def __init__(self, essays, by_author, seed):
        self.essays = essays
        self.by_author = by_author
        self.rng = random.Random(seed)
        self.authors = sorted(by_author)
        essay_ids = list(essays)
        author_by_essay = {essay: author for author, history in by_author.items() for essay in history}
        vectorizer = TfidfVectorizer(
            stop_words="english", ngram_range=(1, 2), min_df=2, max_features=20_000,
            sublinear_tf=True,
        )
        topics = vectorizer.fit_transform(" ".join(essays[essay]) for essay in essay_ids)
        similarity = (topics @ topics.T).toarray()
        self.hard_negatives = {}
        for index, essay in enumerate(essay_ids):
            nearest = np.argsort(-similarity[index], kind="stable")
            self.hard_negatives[essay] = [
                essay_ids[other] for other in nearest
                if author_by_essay[essay_ids[other]] != author_by_essay[essay]
            ][:16]

    def sample(self):
        anchors, positives, negatives = [], [], []
        selected_authors = self.rng.sample(self.authors, BATCH_AUTHORS)
        for index, author in enumerate(selected_authors):
            anchor, positive = self.rng.sample(self.by_author[author], 2)
            if index % 2 == 0:
                negative = self.rng.choice(self.hard_negatives[anchor])
            else:
                other_author = self.rng.choice([other for other in self.authors if other != author])
                negative = self.rng.choice(self.by_author[other_author])
            anchors.append(anchor)
            positives.append(positive)
            negatives.append(negative)
        return [
            self.rng.sample(self.essays[essay], min(len(self.essays[essay]), TRAIN_CHUNKS_PER_ESSAY))
            for essay in anchors + positives + negatives
        ]


def pooled_training_loss(model, essays, device):
    lengths = [len(chunks) for chunks in essays]
    features = model.preprocess([chunk for chunks in essays for chunk in chunks])
    features = batch_to_device(features, device)
    with torch.autocast(device_type="mps", dtype=torch.bfloat16, enabled=device == "mps"):
        chunk_vectors = model(features)["sentence_embedding"]
    chunk_vectors = F.normalize(chunk_vectors.float(), dim=1)
    pooled = F.normalize(torch.stack([group.mean(0) for group in chunk_vectors.split(lengths)]), dim=1)
    anchor, positive, negative = pooled.chunk(3)
    matching = anchor @ positive.T
    hard = (anchor * negative).sum(1, keepdim=True)
    targets = torch.arange(anchor.size(0), device=device)
    forward = F.cross_entropy(torch.cat((matching, hard), dim=1) / 0.07, targets)
    reverse = F.cross_entropy(matching.T / 0.07, targets)
    return (forward + reverse) / 2


class HistoryVerification:
    def __init__(self, essays, by_author):
        self.texts = [chunk for chunks in essays.values() for chunk in chunks]
        self.chunk_counts = [len(chunks) for chunks in essays.values()]
        self.indexes = {essay: index for index, essay in enumerate(essays)}
        self.cases = []
        for author, essays_for_author in by_author.items():
            for query in essays_for_author:
                for claimed_author, references in by_author.items():
                    history = [self.indexes[essay] for essay in references if essay != query]
                    self.cases.append((self.indexes[query], history, author == claimed_author))
        self.verification = VerificationSet.__new__(VerificationSet)
        self.verification.labels = np.asarray([same_author for _, _, same_author in self.cases])

    def scores(self, model):
        chunks = model.encode(self.texts, batch_size=16, normalize_embeddings=True, show_progress_bar=False)
        grouped = np.split(chunks, np.cumsum(self.chunk_counts)[:-1])
        pooled = np.stack([group.mean(0) for group in grouped])
        norms = np.linalg.norm(pooled, axis=1, keepdims=True)
        if np.any(norms == 0) or not np.isfinite(norms).all():
            raise ValueError("Invalid pooled essay embeddings.")
        pooled /= norms
        similarities = (pooled @ pooled.T).clip(-1, 1)
        return np.asarray([
            np.mean(np.sort(similarities[query, history])[-HISTORY_LIMIT:], dtype=np.float64)
            for query, history, _ in self.cases
        ])

    def cutoff(self, scores, flag_budget):
        genuine_scores = np.sort(scores[self.verification.labels])
        return float(genuine_scores[flag_budget])

    def report(self, scores, cutoff):
        labels = self.verification.labels
        flags = int(np.sum(scores[labels] < cutoff))
        passes = int(np.sum(scores[~labels] >= cutoff))
        metrics = self.verification.metrics(scores)
        return {
            "roc_auc": metrics["roc_auc"],
            "eer": metrics["eer"],
            "cutoff": cutoff,
            "genuine_essays": int(labels.sum()),
            "different_author_comparisons": int((~labels).sum()),
            "genuine_flag_count": flags,
            "genuine_flag_rate": flags / int(labels.sum()),
            "different_author_pass_count": passes,
            "different_author_pass_rate": passes / int((~labels).sum()),
        }


def describe_split(essays, by_author):
    return {"authors": len(by_author), "essays": len(essays), "chunks": sum(map(len, essays.values()))}


def train(archive, output, report_path, steps, evaluate_every, device):
    if output.exists() or report_path.exists():
        raise FileExistsError("Choose unused output and report paths for a new experiment.")
    if device == "mps" and not torch.backends.mps.is_available():
        raise RuntimeError("MPS is unavailable. Use --device cpu or run with access to the Mac GPU.")
    if device == "cpu":
        torch.set_num_threads(4)
    torch.manual_seed(SEED)
    corpus = EssayCorpus(archive)
    train_essays, train_authors = corpus.read("train")
    valid_essays, valid_authors = corpus.read("validation")
    print(json.dumps({
        "device": device,
        "train": describe_split(train_essays, train_authors),
        "validation": describe_split(valid_essays, valid_authors),
    }), flush=True)

    sampler = TrainingSampler(train_essays, train_authors, SEED)
    validation = HistoryVerification(valid_essays, valid_authors)
    model = load_model(FINE_TUNED, device)
    model.max_seq_length = MAX_SEQUENCE_LENGTH
    model.requires_grad_(False)
    block = model[0].auto_model.encoder.layer[-1]
    block.requires_grad_(True)
    optimizer = torch.optim.AdamW(block.parameters(), lr=1e-5, weight_decay=0.01)

    v1_cutoff = float(json.loads((FINE_TUNED / "calibration.json").read_text(encoding="utf-8"))["threshold"])
    v1_valid_scores = validation.scores(model)
    v1_validation = validation.report(v1_valid_scores, v1_cutoff)
    flag_budget = v1_validation["genuine_flag_count"]
    v1_matched_cutoff = validation.cutoff(v1_valid_scores, flag_budget)
    print(f"Validation budget: {flag_budget}/{v1_validation['genuine_essays']} genuine essays flagged.", flush=True)

    best_key = None
    best_state = None
    trials = []
    recent_losses = []
    for step in range(1, steps + 1):
        block.train()
        optimizer.zero_grad(set_to_none=True)
        loss = pooled_training_loss(model, sampler.sample(), device)
        loss.backward()
        norm = torch.nn.utils.clip_grad_norm_(block.parameters(), 1.0)
        value = loss.detach().item()
        if not math.isfinite(value) or not math.isfinite(norm.item()):
            raise RuntimeError(f"Non-finite training loss or gradient at step {step}.")
        optimizer.step()
        recent_losses.append(value)
        if step % 10 == 0:
            print(f"step {step}/{steps} loss {np.mean(recent_losses[-10:]):.4f}", flush=True)
        if step % evaluate_every == 0 or step == steps:
            scores = validation.scores(model)
            cutoff = validation.cutoff(scores, flag_budget)
            trial = {"step": step, **validation.report(scores, cutoff)}
            trials.append(trial)
            key = (trial["different_author_pass_count"], -trial["roc_auc"])
            if best_key is None or key < best_key:
                best_key = key
                best_state = {name: value.detach().cpu().clone() for name, value in block.state_dict().items()}
                best_trial = trial
            print(json.dumps(trial), flush=True)

    # Select the checkpoint and cutoff before encoding any test essays.
    test_essays, test_authors = corpus.read("test")
    test = HistoryVerification(test_essays, test_authors)
    v1_model = load_model(FINE_TUNED, device)
    v1_model.max_seq_length = MAX_SEQUENCE_LENGTH
    v1_scores = test.scores(v1_model)
    del v1_model
    block.load_state_dict(best_state)
    v2_scores = test.scores(model)
    test_report = {
        "v1_current": test.report(v1_scores, v1_cutoff),
        "v1_matched_validation_budget": test.report(v1_scores, v1_matched_cutoff),
        "v2": test.report(v2_scores, best_trial["cutoff"]),
    }

    model.save_pretrained(str(output), safe_serialization=True, create_model_card=False)
    save_report(output / "calibration.json", {
        "threshold": best_trial["cutoff"],
        "score": "Mean cosine to up to 20 highest-scoring history essays; pool normalized chunks per essay.",
        "selected_step": best_trial["step"],
        "validation_genuine_flag_budget": flag_budget,
    })
    save_report(report_path, {
        "configuration": {
            "seed": SEED, "device": device, "steps": steps, "learning_rate": 1e-5,
            "trainable_parameters": sum(p.numel() for p in block.parameters()),
            "train_chunks_per_essay": TRAIN_CHUNKS_PER_ESSAY,
            "history_limit": HISTORY_LIMIT,
            "negative_sampling": "Half topic-near different-author essays, half sampled at random.",
        },
        "splits": {
            "train": describe_split(train_essays, train_authors),
            "validation": describe_split(valid_essays, valid_authors),
            "test": describe_split(test_essays, test_authors),
        },
        "validation": {
            "genuine_flag_budget": flag_budget,
            "v1_current": v1_validation,
            "v1_matched_budget": validation.report(v1_valid_scores, v1_matched_cutoff),
            "v2_selected": best_trial,
            "v2_trials": trials,
        },
        "held_out_test": test_report,
    })
    print(json.dumps(test_report, indent=2), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, default=ARCHIVE)
    parser.add_argument("--output", type=Path, default=V2)
    parser.add_argument("--report", type=Path, default=METRICS / "v2_training_report.json")
    parser.add_argument("--steps", type=int, default=140)
    parser.add_argument("--evaluate-every", type=int, default=35)
    parser.add_argument("--device", choices=("mps", "cpu"), default="mps")
    args = parser.parse_args()
    if args.steps < 1 or args.evaluate_every < 1:
        parser.error("--steps and --evaluate-every must be positive.")
    train(args.archive, args.output, args.report, args.steps, args.evaluate_every, args.device)

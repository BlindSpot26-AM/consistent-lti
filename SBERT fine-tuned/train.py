"""Fine-tune the local style encoder with student-disjoint in-batch negatives."""

import argparse
import heapq
import math
import random
from collections import defaultdict
from pathlib import Path

import torch
from datasets import Dataset
from sentence_transformers import SentenceTransformerTrainer, SentenceTransformerTrainingArguments
from sentence_transformers.base.sampler import DefaultBatchSampler
from sentence_transformers.sentence_transformer.evaluation import SentenceEvaluator
from sentence_transformers.sentence_transformer.losses import MultipleNegativesRankingLoss
from sentence_transformers.sentence_transformer.data_collator import SentenceTransformerDataCollator
from transformers import TrainerCallback

from evaluate import (
    BASE, FINE_TUNED, MAX_SEQUENCE_LENGTH, METRICS, ROOT, VerificationSet, load_model,
    mps_device, read_pairs, save_report,
)

SEED = 42
RUNS = ROOT / "runs"
BATCH_SIZE = 8
ACCUMULATION_STEPS = 4


class AuthorBatchSampler(DefaultBatchSampler):
    """Draw one pair per author, so every in-batch negative has a different author."""

    def __init__(self, dataset, **kwargs):
        super().__init__(dataset, **kwargs)
        self.by_author = defaultdict(list)
        for index, author in enumerate(dataset["student_id"]):
            self.by_author[author].append(index)
        self.batch_count = len(self._batches(0))

    def _batches(self, epoch):
        rng = random.Random(self.seed + epoch)
        heap = []
        for indices in self.by_author.values():
            remaining = indices.copy()
            rng.shuffle(remaining)
            heapq.heappush(heap, (-len(remaining), rng.random(), remaining))
        batches = []
        # Take the most plentiful authors first so all but the final partial
        # batch can be used even when author frequencies differ greatly.
        while len(heap) >= self.batch_size:
            selected = [heapq.heappop(heap)[2] for _ in range(self.batch_size)]
            batch = [remaining.pop() for remaining in selected]
            rng.shuffle(batch)
            batches.append(batch)
            for remaining in selected:
                if remaining:
                    heapq.heappush(heap, (-len(remaining), rng.random(), remaining))
        rng.shuffle(batches)
        complete_steps = len(batches) // ACCUMULATION_STEPS
        return batches[: complete_steps * ACCUMULATION_STEPS]

    def __iter__(self):
        return iter(self._batches(self.epoch))

    def __len__(self):
        return self.batch_count


class PairCollator(SentenceTransformerDataCollator):
    def __call__(self, features):
        return super().__call__([
            {"anchor": entry["anchor"], "positive": entry["positive"]} for entry in features
        ])


class PrivateTrainer(SentenceTransformerTrainer):
    def add_model_card_callback(self, default_args_dict):
        # The default callback copies dataset examples into checkpoint READMEs.
        self.model.model_card_data.generate_widget_examples = False


class ValidationEvaluator(SentenceEvaluator):
    def __init__(self, write_metrics):
        super().__init__()
        self.write_metrics = write_metrics
        self.primary_metric = "validation_roc_auc"
        self.verification = VerificationSet("validation")

    def __call__(self, model, output_path=None, epoch=-1, steps=-1):
        report = self.verification.evaluate(model)
        if self.write_metrics:
            save_report(METRICS / f"validation-step-{steps}.json", report)
        return {f"validation_{key}": value for key, value in report.items()}


class NumericalCheck(TrainerCallback):
    def __init__(self):
        self.max_driver_bytes = 0

    def on_log(self, args, state, control, logs=None, **kwargs):
        for name in ("loss", "grad_norm", "train_loss"):
            if name in (logs or {}) and not math.isfinite(logs[name]):
                raise RuntimeError(f"Non-finite {name} at optimizer step {state.global_step}.")

    def on_step_end(self, args, state, control, **kwargs):
        self.max_driver_bytes = max(self.max_driver_bytes, torch.mps.driver_allocated_memory())


def train(precision, smoke, resume):
    device = mps_device()
    model = load_model(BASE, device)
    model.max_seq_length = MAX_SEQUENCE_LENGTH
    rows = read_pairs("train")
    if smoke:
        rows = random.Random(SEED).sample(rows, 128)
    dataset = Dataset.from_dict({
        "anchor": [row["anchor"] for row in rows],
        "positive": [row["positive"] for row in rows],
        "student_id": [row["anchor_student_id"] for row in rows],
    })
    output_dir = RUNS / (f"smoke-{precision}" if smoke else "training")
    if not smoke and not resume and list(output_dir.glob("checkpoint-*")):
        raise RuntimeError("A previous checkpoint exists. Pass --resume with its path.")
    arguments = SentenceTransformerTrainingArguments(
        output_dir=str(output_dir),
        num_train_epochs=3,
        max_steps=15 if smoke else -1,
        per_device_train_batch_size=BATCH_SIZE,
        gradient_accumulation_steps=ACCUMULATION_STEPS,
        gradient_checkpointing=True,
        gradient_checkpointing_kwargs={"use_reentrant": False},
        dataloader_num_workers=0,
        dataloader_pin_memory=False,
        dataloader_drop_last=True,
        batch_sampler=AuthorBatchSampler,
        learning_rate=2e-5,
        warmup_ratio=0.1,
        fp16=precision == "fp16",
        bf16=precision == "bf16",
        logging_steps=1 if smoke else 25,
        logging_nan_inf_filter=False,
        eval_strategy="steps" if smoke else "epoch",
        eval_steps=15,
        save_strategy="steps" if smoke else "epoch",
        save_steps=15,
        save_total_limit=1 if smoke else 2,
        load_best_model_at_end=True,
        metric_for_best_model="validation_roc_auc",
        greater_is_better=True,
        save_safetensors=True,
        report_to="none",
        push_to_hub=False,
        seed=SEED,
    )
    check = NumericalCheck()
    evaluator = ValidationEvaluator(write_metrics=not smoke)
    trainer = PrivateTrainer(
        model=model,
        args=arguments,
        train_dataset=dataset,
        data_collator=PairCollator(preprocess_fn=model.preprocess),
        evaluator=evaluator,
        loss=MultipleNegativesRankingLoss(model),
        callbacks=[check],
    )
    if trainer.args.device.type != device:
        raise RuntimeError("Trainer selected a device other than MPS.")
    trainer.train(resume_from_checkpoint=resume)
    if smoke:
        checkpoint = output_dir / "checkpoint-15"
        if trainer.state.global_step != 15 or not (checkpoint / "trainer_state.json").is_file():
            raise RuntimeError("Smoke test did not complete 15 optimizer steps and save a checkpoint.")
        del trainer, model
        torch.mps.empty_cache()
        reloaded = load_model(checkpoint, device)
        vector = reloaded.encode("A synthetic sentence verifies that this checkpoint reloads.")
        if len(vector) != 768 or not all(math.isfinite(value) for value in vector):
            raise RuntimeError("Smoke checkpoint returned an invalid embedding.")
        report = {
            "precision": precision,
            "optimizer_steps": 15,
            "sample_pairs": len(rows),
            "max_mps_driver_bytes_after_step": check.max_driver_bytes,
            "checkpoint_reloaded": True,
        }
        save_report(METRICS / f"smoke-{precision}.json", report)
        print(report)
    else:
        report = evaluator.verification.evaluate(model)
        report["best_checkpoint"] = Path(trainer.state.best_model_checkpoint).name
        trainer.save_model(str(FINE_TUNED))
        save_report(FINE_TUNED / "calibration.json", report)
        print(report)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--smoke", action="store_true")
    parser.add_argument("--precision", choices=["fp16", "bf16", "fp32"], required=True)
    parser.add_argument("--resume", metavar="CHECKPOINT")
    args = parser.parse_args()
    if args.smoke and args.resume:
        parser.error("--resume is available for full training.")
    train(args.precision, args.smoke, args.resume)

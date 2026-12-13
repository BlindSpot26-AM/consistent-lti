# Academic writing style fine-tuning

Fine-tune `AnnaWegmann/Style-Embedding` on this Mac using Sentence Transformers and Apple Silicon MPS. The final model must return 768-dimensional style embeddings and live at `models/academic-style-v1/`.

## Overnight run

From this directory, with the Mac plugged in and the lid open, run:

```bash
caffeinate -is ./run_overnight.sh
```

The launcher uses the local Python 3.12 environment, runs offline, and writes progress to `runs/overnight.log`. It uses BF16, which passed the 15-step smoke test on this Mac. FP16 produced a non-finite gradient in preflight. Use the same precision to resume from a completed training checkpoint. For example, `RESUME_CHECKPOINT=runs/training/checkpoint-468 caffeinate -is ./run_overnight.sh` if that path exists. The exact checkpoint paths are in the run log or under `runs/training/`.

## Dataset and privacy

`prepare_data.py` rebuilds the CSVs from the local ETS study corpus. `data/train.csv`, `data/validation.csv`, and `data/test.csv` have two text columns, a binary label, and student, essay, and chunk IDs. `data/student_splits.csv` records the deterministic 80/10/10 split, and `data/summary.json` contains aggregate counts only.

Essays below 80 words are excluded. Longer essays are divided into balanced, non-overlapping 180–220 word chunks where possible. Short eligible essays remain whole. Exact duplicate chunks are removed across the corpus. Every positive pair spans distinct essays by one student. Writers with a single usable essay remain in the split manifest and are ineligible for cross-essay pairs. Negative pairs in validation and test use different students and approximately match the positive partner's length. The source has essay IDs and no prompt IDs. The corpus README identifies its license as CC BY-NC-SA 4.0.

Never print, log, manually inspect, or copy student text into working notes, tracebacks, model cards, or other intermediate artifacts. Dataset diagnostics may show file names, schemas, row counts, unique student counts, and aggregate lengths. Keep all data, training, metrics, and checkpoints local. Use `report_to="none"`, no Hub pushes, and no model-card dataset examples.

## Training and evaluation

1. Evaluate the unmodified base weights on validation at the same 256-token input limit as the fine-tuned model. Save cosine ROC-AUC, EER, and the validation cutoff to `metrics/baseline.json`.
2. Run a 15-optimizer-step smoke test on 128 training pairs and reload the resulting MPS checkpoint. Save the result in `metrics/smoke-<precision>.json`.
3. Train for three epochs with MultipleNegativesRankingLoss, learning rate 2e-5, warmup ratio 0.1, batch size 8, gradient accumulation 4, gradient checkpointing, and zero data-loader workers. Each microbatch includes at most one pair per author. Select the checkpoint with the highest validation ROC-AUC and write its validation cutoff to `models/academic-style-v1/calibration.json`.
4. Run the synthetic inference checks, then evaluate both checkpoints on the student-disjoint test set. Save ROC-AUC, EER, and error rates at the respective validation cutoffs to `metrics/final_report.json`.

`inference.py` exposes `get_style_embedding(text)`, `compare_texts(text_a, text_b)`, and `get_verification_threshold()`. Pass text segments similar in length to the training data. The encoder truncates to 256 tokens, and calibration is at the segment level.

## Local environment

The `hf` CLI is at `.venv/bin/hf`. The base snapshot is at `models/style-embedding-base/`, pinned to revision `d7d0f5ca829316a8f5695e49dfce80b86db5e76c`. If the environment needs rebuilding, run `uv venv --python 3.12` and `uv pip sync --python .venv/bin/python requirements.lock`.

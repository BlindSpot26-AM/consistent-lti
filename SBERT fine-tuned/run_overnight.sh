#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"

export HF_HUB_OFFLINE=1 HF_DATASETS_OFFLINE=1 HF_HUB_DISABLE_TELEMETRY=1
export WANDB_MODE=disabled TOKENIZERS_PARALLELISM=false PYTHONUNBUFFERED=1

python=.venv/bin/python
precision=${PRECISION:-bf16}
case "$precision" in
    fp16|bf16|fp32) ;;
    *) echo "Set PRECISION to fp16, bf16, or fp32." >&2; exit 2 ;;
esac

mkdir -p runs

run_training() {
    printf '\nOvernight run started at %s\n' "$(date)"
    if [[ ! -f metrics/baseline.json ]]; then
        "$python" evaluate.py validation
    fi
    if [[ ! -f "metrics/smoke-$precision.json" ]]; then
        "$python" train.py --smoke --precision "$precision"
    fi
    local train_args=(--precision "$precision")
    if [[ -n "${RESUME_CHECKPOINT:-}" ]]; then
        train_args+=(--resume "$RESUME_CHECKPOINT")
    fi
    if [[ ! -f models/academic-style-v1/calibration.json ]]; then
        "$python" train.py "${train_args[@]}"
    fi
    "$python" inference.py
    "$python" evaluate.py test
    printf 'Overnight run completed at %s\n' "$(date)"
}

run_training 2>&1 | tee -a runs/overnight.log

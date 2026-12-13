"""Score pooled essays and writing histories with the saved v2 model."""

import json
from functools import lru_cache
from pathlib import Path

import numpy as np
from scipy.special import expit, logit
from sentence_transformers import SentenceTransformer

from prepare_data import chunk_words

MODEL_PATH = Path(__file__).resolve().parent / "models" / "academic-style-v2"
HISTORY_LIMIT = 20


@lru_cache(maxsize=1)
def _model():
    return SentenceTransformer(str(MODEL_PATH), local_files_only=True, trust_remote_code=False)


def _essay_embeddings(essays):
    segments = [[" ".join(words) for words in chunk_words(essay.split())] for essay in essays]
    if any(not chunks for chunks in segments):
        raise ValueError("Each essay must contain at least 80 words.")
    vectors = _model().encode(
        [chunk for chunks in segments for chunk in chunks],
        batch_size=16,
        normalize_embeddings=True,
        show_progress_bar=False,
    )
    boundaries = np.cumsum([len(chunks) for chunks in segments])[:-1]
    pooled = np.stack([group.mean(axis=0) for group in np.split(vectors, boundaries)])
    norms = np.linalg.norm(pooled, axis=1, keepdims=True)
    if np.any(norms == 0) or not np.isfinite(norms).all():
        raise ValueError("Invalid pooled essay embeddings.")
    return pooled / norms


def get_essay_embedding(essay: str) -> list[float]:
    """Return a normalized 768-dimensional embedding from the essay's chunks."""
    return _essay_embeddings([essay])[0].tolist()


def compare_to_history(essay: str, history: list[str]) -> float:
    """Average the top 20 cosine similarities to prior essays. Exclude the query from history."""
    if not history:
        raise ValueError("Provide at least one previous essay.")
    vectors = _essay_embeddings([essay, *history])
    similarities = (vectors[1:] @ vectors[0]).clip(-1, 1)
    return float(np.sort(similarities)[-HISTORY_LIMIT:].mean(dtype=np.float64))


def get_verification_threshold() -> float:
    """Return the validation cutoff for the pooled essay-to-history score."""
    calibration = json.loads((MODEL_PATH / "calibration.json").read_text(encoding="utf-8"))
    return float(calibration["threshold"])


def author_match_probability(essay: str, history: list[str], *, same_author_prior: float) -> float:
    """Estimate same-author probability given a prior and comparable writing histories."""
    if not 0 < same_author_prior < 1:
        raise ValueError("The same-author prior must be between zero and one, exclusive.")
    calibration = json.loads((MODEL_PATH / "probability_calibration.json").read_text(encoding="utf-8"))
    score = compare_to_history(essay, history)
    prior_offset = logit(same_author_prior) - logit(calibration["fit_same_author_prior"])
    return float(expit(calibration["intercept"] + calibration["slope"] * score + prior_offset))

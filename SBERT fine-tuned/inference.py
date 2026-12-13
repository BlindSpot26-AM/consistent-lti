"""Local writing-style embeddings and cosine similarity for text segments."""

import json
import math
from functools import lru_cache
from pathlib import Path

from sentence_transformers import SentenceTransformer

MODEL_PATH = Path(__file__).resolve().parent / "models" / "academic-style-v1"


@lru_cache(maxsize=1)
def _model():
    return SentenceTransformer(str(MODEL_PATH), local_files_only=True, trust_remote_code=False)


def _embeddings(texts):
    if any(not isinstance(text, str) or not text.strip() for text in texts):
        raise ValueError("Provide a non-empty string for each text.")
    return _model().encode(texts, normalize_embeddings=True, show_progress_bar=False)


def get_style_embedding(text: str) -> list[float]:
    """Return a normalized 768-dimensional embedding for a text segment."""
    return _embeddings([text])[0].tolist()


def compare_texts(text_a: str, text_b: str) -> float:
    """Return cosine similarity. Use get_verification_threshold for the validation cutoff."""
    left, right = _embeddings([text_a, text_b])
    return max(-1.0, min(1.0, float(left @ right)))


def get_verification_threshold() -> float:
    """Return the cosine cutoff calibrated on the student-disjoint validation split."""
    report = json.loads((MODEL_PATH / "calibration.json").read_text(encoding="utf-8"))
    return float(report["threshold"])


def verify():
    text = "This is a synthetic test sentence."
    other = "A second synthetic sentence tests the comparison interface."
    vector = get_style_embedding(text)
    assert len(vector) == 768 and all(math.isfinite(value) for value in vector)
    assert math.isclose(sum(value * value for value in vector), 1.0, abs_tol=1e-5)
    assert math.isclose(compare_texts(text, text), 1.0, abs_tol=1e-5)
    assert -1 <= compare_texts(text, other) <= 1
    assert -1 <= get_verification_threshold() <= 1
    print("Inference checks passed.")


if __name__ == "__main__":
    verify()

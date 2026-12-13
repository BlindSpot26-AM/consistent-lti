import sys
import json
import re
from datetime import datetime, timezone

from sentence_transformers import SentenceTransformer
import torch
model = SentenceTransformer("./SBERT fine-tuned")

def score_sentence(sentence: str) -> float:
    """
    Replace this placeholder logic with your fine-tuned sBERT inference.
    Must return a float between 0.0 (Human) and 1.0 (AI).
    """
    # Example placeholder heuristic until you plug in your classifier head:
    ai_markers = ["furthermore", "in conclusion", "transformative", "rapidly transformed", "delve"]
    lower = sentence.lower()
    if any(marker in lower for marker in ai_markers):
        return 0.86
    return 0.18

def analyze_text(text: str):
    # Split text into sentences while preserving exact character positions
    segments = []
    sentence_scores = []

    for idx, match in enumerate(re.finditer(r"[^.!?\n]+[.!?]?", text)):
        raw_sentence = match.group(0)
        trimmed = raw_sentence.strip()
        if len(trimmed) < 10:
            continue

        start_idx = match.start() + raw_sentence.find(trimmed)
        end_idx = start_idx + len(trimmed)
        score = float(score_sentence(trimmed))
        sentence_scores.append(score)

        # Flag sentences above 0.50 confidence for UI highlighting
        if score >= 0.50:
            segments.append({
                "id": f"seg-{idx}",
                "startIndex": start_idx,
                "endIndex": end_idx,
                "text": trimmed,
                "score": round(score, 2),
                "reason": "High semantic similarity to synthetic writing patterns"
            })

    overall = (sum(sentence_scores) / len(sentence_scores) * 100) if sentence_scores else 0.0

    if overall >= 70:
        label = "Likely AI"
    elif overall >= 40:
        label = "Mixed"
    else:
        label = "Human"

    return {
        "overallScore": round(overall, 1),
        "label": label,
        "segments": segments,
        "scannedAt": datetime.now(timezone.utc).isoformat()
    }

if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(json.dumps({"error": "No input text provided"}))
        sys.exit(1)

    input_text = sys.argv[1]
    result = analyze_text(input_text)
    print(json.dumps(result))

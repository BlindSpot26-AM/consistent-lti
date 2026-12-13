"""Build deterministic, student-disjoint CSVs without logging essay contents."""

import csv
import hashlib
import json
import random
from collections import Counter, defaultdict
from itertools import combinations
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SOURCE = ROOT / "ies-writing-achievement-study-data"
DATA = ROOT / "data"
SEED = 42
PAIR_LIMIT = 35_000
PAIR_COLUMNS = (
    "anchor", "positive", "label", "anchor_student_id", "positive_student_id",
    "anchor_essay_id", "positive_essay_id", "anchor_chunk_id", "positive_chunk_id",
)


def chunk_words(words):
    size = len(words)
    if size <= 220:
        return [words] if size >= 80 else []

    # Use all words when they fit balanced 180–220 word chunks. Otherwise keep
    # the maximum number of full chunks and omit the short trailing fragment.
    count = (size + 219) // 220
    if size < 180 * count:
        count -= 1
        size = 220 * count
    return [
        words[size * index // count : size * (index + 1) // count]
        for index in range(count)
    ]


def load_chunks():
    files = {path.stem: path for path in (SOURCE / "writing-samples").glob("*.txt")}
    with (SOURCE / "writing_features.csv").open(encoding="utf-8-sig", newline="") as handle:
        metadata = [(row["essay_id_num"], row["Student_ID"]) for row in csv.DictReader(handle)]
    if len(files) != len(metadata) or files.keys() != {essay for essay, _ in metadata}:
        raise ValueError("Writing sample filenames and essay metadata do not match.")

    candidates = []
    short_essays = 0
    for essay, student in sorted(metadata):
        if student != essay.rsplit("_", 1)[0]:
            raise ValueError("Essay metadata has a mismatched author.")
        words = files[essay].read_text(encoding="utf-8-sig").split()
        segments = chunk_words(words)
        if not segments:
            short_essays += 1
        for index, segment in enumerate(segments):
            content = " ".join(segment)
            digest = hashlib.sha256(content.casefold().encode("utf8")).digest()
            candidates.append((digest, student, essay, index, content, len(segment)))

    # Drop every instance of chunks repeated across essays (including across students).
    counts = Counter(item[0] for item in candidates)
    chunks = defaultdict(list)
    for digest, student, essay, index, content, length in candidates:
        if counts[digest] == 1:
            chunks[student].append((content, student, essay, f"{essay}:{index}", length))
    excluded_duplicates = sum(count for count in counts.values() if count > 1)
    return chunks, len(files), short_essays, excluded_duplicates


def pair_key(left, right):
    return tuple(sorted((left[3], right[3])))


def negative_pairs(positives, eligible, rng):
    by_length = defaultdict(list)
    for chunk in eligible:
        by_length[chunk[4] // 20].append(chunk)
    used = set()
    for anchor, positive in positives:
        target_bucket = positive[4] // 20
        for bucket in sorted(by_length, key=lambda value: abs(value - target_bucket)):
            candidates = [
                chunk for chunk in by_length[bucket]
                if chunk[1] != anchor[1] and pair_key(anchor, chunk) not in used
            ]
            if candidates:
                negative = rng.choice(candidates)
                used.add(pair_key(anchor, negative))
                yield anchor, negative, 0
                break
        else:
            raise ValueError("Could not build a balanced verification set.")


def write_csv(name, columns, rows):
    temporary = DATA / f".{name}.tmp"
    with temporary.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(columns)
        writer.writerows(rows)
    temporary.replace(DATA / name)


def prepare():
    chunks, source_count, short_essays, duplicate_chunks = load_chunks()
    rng = random.Random(SEED)
    students = sorted(chunks)
    rng.shuffle(students)
    train_end = round(0.8 * len(students))
    validation_end = round(0.9 * len(students))
    splits = {
        "train": students[:train_end],
        "validation": students[train_end:validation_end],
        "test": students[validation_end:],
    }
    assert sum(map(len, splits.values())) == len(set().union(*map(set, splits.values())))
    DATA.mkdir(exist_ok=True)
    summary = {
        "seed": SEED,
        "source_essays": source_count,
        "excluded_short_essays": short_essays,
        "excluded_duplicate_chunks": duplicate_chunks,
        "splits": {},
    }

    for split, authors in splits.items():
        eligible_authors = [
            student for student in authors if len({chunk[2] for chunk in chunks[student]}) >= 2
        ]
        positives = [
            (left, right)
            for student in eligible_authors
            for left, right in combinations(chunks[student], 2)
            if left[2] != right[2]
        ]
        rng.shuffle(positives)
        if split == "train":
            positives = positives[:PAIR_LIMIT]
        if not positives:
            raise ValueError(f"{split} has no across-essay positive pairs.")
        pairs = [(left, right, 1) for left, right in positives]
        if split != "train":
            eligible = [chunk for student in eligible_authors for chunk in chunks[student]]
            pairs.extend(negative_pairs(positives, eligible, rng))
            rng.shuffle(pairs)
        write_csv(
            f"{split}.csv",
            PAIR_COLUMNS,
            (
                (left[0], right[0], label, left[1], right[1], left[2], right[2], left[3], right[3])
                for left, right, label in pairs
            ),
        )
        lengths = [chunk[4] for student in authors for chunk in chunks[student]]
        summary["splits"][split] = {
            "students": len(authors),
            "students_with_across_essay_pairs": len({left[1] for left, _ in positives}),
            "chunks": len(lengths),
            "chunk_word_count_min": min(lengths),
            "chunk_word_count_median": sorted(lengths)[len(lengths) // 2],
            "chunk_word_count_max": max(lengths),
            "positive_pairs": len(positives),
            "negative_pairs": len(pairs) - len(positives),
        }
    write_csv(
        "student_splits.csv", ("student_id", "split"),
        ((student, split) for split, authors in splits.items() for student in authors),
    )
    (DATA / "summary.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    prepare()

#!/usr/bin/env python3
"""Build English inflected-form index, exam wordlists and word selection from ECDICT.

Source: ECDICT (https://github.com/skywind3000/ECDICT), MIT license, cached at
.cache/ecdict.csv (66,009,548 bytes). No network or API is used here.

Outputs:
  public/forms/en/{a..z}.json.gz + manifest.json + ATTRIBUTION.md
  public/wordlists/{gaokao,cet4,cet6,kaoyan}.json.gz + manifest.json + ATTRIBUTION.md
  docs/english-word-selection.json
  docs/english-forms-report.json
  docs/english-exam-report.json
"""
from __future__ import annotations

import csv
import gzip
import hashlib
import json
import re
import time
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / ".cache"
ECDICT = CACHE / "ecdict.csv"
PUBLIC_FORMS = ROOT / "public/forms/en"
PUBLIC_LISTS = ROOT / "public/wordlists"
DOCS = ROOT / "docs"
VERSION = "ecdict-en-2026-12-28-v1"
FORMS_VERSION = "ecdict-en-forms-2026-12-28-v1"
SEED = "20261228"
VALID_WORD = re.compile(r"^[a-z]+$")
EXAM_TAGS = {
    "gaokao": ("gk", "高考英语"),
    "cet4": ("cet4", "大学英语四级"),
    "cet6": ("cet6", "大学英语六级"),
    "kaoyan": ("ky", "考研英语"),
}
FEATURE = {
    "p": "past",
    "d": "past.participle",
    "i": "pres.part",
    "3": "3sg",
    "s": "s-form",
    "r": "comparative",
    "t": "superlative",
}


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(4 * 1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def initial(word: str) -> str:
    c = word[:1]
    return c if "a" <= c <= "z" else "_"


def nfc_lower(value: str) -> str:
    import unicodedata
    return unicodedata.normalize("NFC", value).strip().lower()


def parse_exchange(value: str) -> dict[str, list[str]]:
    result: dict[str, list[str]] = defaultdict(list)
    for part in (value or "").split("/"):
        if ":" not in part:
            continue
        key, val = part.split(":", 1)
        result[key].append(val.strip())
    return result


def load_ecdict() -> tuple[list[dict[str, Any]], dict[str, dict[str, Any]]]:
    rows: list[dict[str, Any]] = []
    merged: dict[str, dict[str, Any]] = {}
    with ECDICT.open("r", encoding="utf-8", newline="") as handle:
        for raw in csv.DictReader(handle):
            word = nfc_lower(raw.get("word", ""))
            if not VALID_WORD.fullmatch(word):
                continue
            row = {
                "word": word,
                "phonetic": (raw.get("phonetic") or "").strip(),
                "definition": (raw.get("translation") or "").strip(),
                "tags": set((raw.get("tag") or "").split()),
                "frq": int(raw.get("frq") or 0) if (raw.get("frq") or "0").isdigit() else 0,
                "bnc": int(raw.get("bnc") or 0) if (raw.get("bnc") or "0").isdigit() else 0,
                "exchange": (raw.get("exchange") or "").strip(),
            }
            existing = merged.get(word)
            if existing is None:
                merged[word] = row
            else:
                existing["tags"] |= row["tags"]
                if not existing["definition"] and row["definition"]:
                    existing["definition"] = row["definition"]
                if not existing["phonetic"] and row["phonetic"]:
                    existing["phonetic"] = row["phonetic"]
                existing["exchange"] = "/".join(x for x in (existing["exchange"], row["exchange"]) if x)
                for key in ("frq", "bnc"):
                    if (not existing[key] or (row[key] and row[key] < existing[key])):
                        existing[key] = row[key]
    rows = list(merged.values())
    return rows, merged


def select_words(rows: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], dict[str, list[str]]]:
    # Common list: ECDICT frq rank (COCA/English frequency ordering), alpha-only
    # content words with a Chinese translation and a rank.
    common = sorted(
        (row for row in rows if row["frq"] > 0 and row["definition"]),
        key=lambda row: (row["frq"], row["word"]),
    )[:10000]
    common_words = {row["word"] for row in common}
    tag_words: dict[str, list[str]] = {}
    exam_union: set[str] = set()
    for list_id, (tag, _label) in EXAM_TAGS.items():
        words = sorted((row["word"] for row in rows if tag in row["tags"] and row["definition"]))
        tag_words[list_id] = words
        exam_union.update(words)
    target_words = common_words | exam_union

    def rank(row: dict[str, Any]) -> int:
        if row["frq"] > 0:
            return row["frq"]
        if row["bnc"] > 0:
            return 100000 + row["bnc"]
        return 10_000_000 + int(hashlib.sha256(row["word"].encode()).hexdigest()[:8], 16)

    words = sorted(
        (row for row in rows if row["word"] in target_words),
        key=lambda row: (rank(row), row["word"]),
    )
    result = []
    for index, row in enumerate(words, 1):
        result.append({
            "word": row["word"], "rank": index, "frq": row["frq"], "bnc": row["bnc"],
            "tags": sorted(row["tags"]), "commonTop10000": row["word"] in common_words,
            "inExamUnion": row["word"] in exam_union,
        })
    return result, tag_words


def build_forms(rows: list[dict[str, Any]], target_words: set[str]) -> tuple[dict[str, dict[str, set[str]]], dict[str, Any]]:
    # surface -> lemma -> feature set
    forms: dict[str, dict[str, set[str]]] = defaultdict(lambda: defaultdict(set))
    unresolved_direct = 0

    def add(surface: str, lemma: str, features: list[str]) -> None:
        if surface == lemma and not features:
            return
        if not VALID_WORD.fullmatch(surface) or not VALID_WORD.fullmatch(lemma):
            return
        forms[surface][lemma].update(features)

    for row in rows:
        word = row["word"]
        exc = parse_exchange(row["exchange"])
        # Lemma table: p/d/i/3/s/r/t values.
        for key in "pdi3srt":
            for value in exc.get(key, []):
                for form in re.split(r"[,;]", value):
                    form = nfc_lower(form)
                    if form and form != word and VALID_WORD.fullmatch(form):
                        add(form, word, [FEATURE[key]])
        # Reverse entries: `went 0:go/1:p`, `children 0:child/1:s`.
        if "0" in exc:
            for origin in exc["0"]:
                lemma = nfc_lower(origin)
                if lemma == word or not VALID_WORD.fullmatch(lemma):
                    continue
                for codes in exc.get("1", []):
                    for char in codes:
                        if char in FEATURE:
                            add(word, lemma, [FEATURE[char]])
                        else:
                            unresolved_direct += 1
        # A form row's own direct table can also define a legitimate lemma
        # (e.g. `saw` as a verb), but self-references are already skipped.
    # Base forms for the selected vocabulary allow base-word ambiguity detection
    # (e.g. saw = see's past OR the base word saw).
    for word in target_words:
        add(word, word, ["base"])
    # Add regular-looking fallbacks only when ECDICT had no exchange for a
    # target lemma (kept conservative; irregulars remain source-driven).
    no_exchange = [row["word"] for row in rows if row["word"] in target_words and not row["exchange"]]
    stats = {
        "surfaces": len(forms),
        "analyses": sum(len(v) for v in forms.values()),
        "featureCodes": sum(len(f) for v in forms.values() for f in v.values()),
        "lemmas": len({lemma for by_lemma in forms.values() for lemma in by_lemma}),
        "targetWords": len(target_words),
        "targetWordsWithBase": sum(1 for w in target_words if w in forms),
        "unresolvedReverseCodes": unresolved_direct,
        "wordsWithoutExchangeInEcdict": len(no_exchange),
        "wordsWithoutExchangeExamples": no_exchange[:20],
    }
    return forms, stats


def write_forms(forms: dict[str, dict[str, set[str]]], stats: dict[str, Any]) -> dict[str, Any]:
    PUBLIC_FORMS.mkdir(parents=True, exist_ok=True)
    buckets: dict[str, dict[str, Any]] = {}
    for surface, by_lemma in forms.items():
        key = initial(surface)
        bucket = buckets.setdefault(key, {"schemaVersion": 1, "version": FORMS_VERSION, "forms": {}})
        bucket["forms"][surface] = [
            [lemma, sorted(features)] for lemma, features in sorted(by_lemma.items())
        ]
    shard_stats: dict[str, Any] = {}
    total_compressed = 0
    total_uncompressed = 0
    for key in sorted(buckets):
        payload = json.dumps(buckets[key], ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        compressed = gzip.compress(payload, compresslevel=9, mtime=0)
        name = f"{key}.json.gz"
        (PUBLIC_FORMS / name).write_bytes(compressed)
        shard_stats[key] = {
            "file": name, "surfaces": len(buckets[key]["forms"]),
            "analyses": sum(len(v) for v in buckets[key]["forms"].values()),
            "uncompressedBytes": len(payload), "compressedBytes": len(compressed),
            "sha256": hashlib.sha256(compressed).hexdigest(),
        }
        total_compressed += len(compressed)
        total_uncompressed += len(payload)
    manifest = {
        "schemaVersion": 1, "version": FORMS_VERSION, "language": "en",
        "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "source": {
            "name": "ECDICT", "url": "https://github.com/skywind3000/ECDICT",
            "license": "MIT", "csvSha256": sha256_file(ECDICT), "csvBytes": ECDICT.stat().st_size,
            "note": "Forms extracted from ECDICT exchange; base forms added only for the selected 11k vocabulary.",
        },
        "features": {
            "base": "base form", "past": "past tense", "past.participle": "past participle",
            "pres.part": "present participle / gerund", "3sg": "third-person singular",
            "s-form": "plural or -s form", "comparative": "comparative", "superlative": "superlative",
        },
        "stats": stats,
        "shards": shard_stats,
        "sizes": {"shardCompressedBytes": total_compressed, "shardUncompressedBytes": total_uncompressed},
    }
    manifest_len = len((json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))
    (PUBLIC_FORMS / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    attr = f"""# English forms attribution

Inflected-form data is derived from **ECDICT** by skywind3000
(<https://github.com/skywind3000/ECDICT>), used under the MIT License, copyright
(c) Linwei. The source CSV SHA-256 is `{manifest['source']['csvSha256']}`.
Only the exchange/form columns and selected word list are used; ECDICT's
Chinese translations are used separately for the optional exam wordlists.

Changes: parsed ECDICT `exchange` fields into a compact surface-first index,
added a base-form entry for the selected vocabulary, and did not include
pronunciation audio. See `.cache/ecdict-LICENSE.txt` for the MIT licence text.
Generated: {manifest['generatedAt']}.
"""
    (PUBLIC_FORMS / "ATTRIBUTION.md").write_text(attr, encoding="utf-8")
    return manifest


def write_wordlists(rows: list[dict[str, Any]], tag_words: dict[str, list[str]]) -> tuple[dict[str, Any], dict[str, Any]]:
    PUBLIC_LISTS.mkdir(parents=True, exist_ok=True)
    by_word = {row["word"]: row for row in rows}
    manifest: dict[str, Any] = {
        "schemaVersion": 1, "version": VERSION, "language": "en",
        "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "source": {"name": "ECDICT", "url": "https://github.com/skywind3000/ECDICT", "license": "MIT",
                   "licenseUrl": "https://github.com/skywind3000/ECDICT/blob/master/LICENSE",
                   "csvSha256": sha256_file(ECDICT)},
        "lists": {},
    }
    report_lists = {}
    for list_id, (tag, label) in EXAM_TAGS.items():
        entries: list[dict[str, Any]] = []
        for word in tag_words[list_id]:
            row = by_word.get(word)
            if not row or not row["definition"]:
                continue
            entries.append({
                "word": word,
                "phonetic": row["phonetic"],
                "definition": row["definition"].replace("\r\n", "\n").replace("\n", "；"),
            })
        entries.sort(key=lambda item: item["word"])
        payload = json.dumps(entries, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        compressed = gzip.compress(payload, compresslevel=9, mtime=0)
        filename = f"{list_id}.json.gz"
        (PUBLIC_LISTS / filename).write_bytes(compressed)
        manifest["lists"][list_id] = {
            "title": {"zh": label, "en": {"gaokao": "Gaokao English", "cet4": "CET-4", "cet6": "CET-6", "kaoyan": "Postgraduate entrance exam"}[list_id]},
            "tag": tag, "file": filename, "count": len(entries),
            "uncompressedBytes": len(payload), "compressedBytes": len(compressed),
            "sha256": hashlib.sha256(compressed).hexdigest(),
        }
        report_lists[list_id] = {"tag": tag, "count": len(entries), "bytes": len(compressed)}
    manifest_payload = json.dumps(manifest, ensure_ascii=False, indent=2) + "\n"
    (PUBLIC_LISTS / "manifest.json").write_text(manifest_payload, encoding="utf-8")
    attr = f"""# Exam wordlists attribution

These four wordlists are filtered from **ECDICT** (<https://github.com/skywind3000/ECDICT>)
by ECDICT's `tag` column: `gk` (高考英语), `cet4` (大学英语四级), `cet6`
(大学英语六级), `ky` (考研英语). ECDICT is distributed under the MIT License,
copyright (c) Linwei; see `.cache/ecdict-LICENSE.txt` and
<https://github.com/skywind3000/ECDICT/blob/master/LICENSE>. The source CSV
SHA-256 is `{manifest['source']['csvSha256']}`. Definitions are ECDICT Chinese
translations, line breaks joined with `；`, and phonetics are preserved from
ECDICT. The lists are supplied as built-in learner lists, not as official exam
authority publications. Generated: {manifest['generatedAt']}.
"""
    (PUBLIC_LISTS / "ATTRIBUTION.md").write_text(attr, encoding="utf-8")
    return manifest, report_lists


def main() -> None:
    started = time.time()
    print("loading ECDICT…", flush=True)
    rows, by_word = load_ecdict()
    print("selecting vocabulary…", flush=True)
    selection, tag_words = select_words(rows)
    target_words = {row["word"] for row in selection}
    print("building forms…", flush=True)
    forms, form_stats = build_forms(rows, target_words)
    forms_manifest = write_forms(forms, form_stats)
    print("building wordlists…", flush=True)
    list_manifest, list_report = write_wordlists(rows, tag_words)
    selection_doc = {
        "version": VERSION, "source": {"name": "ECDICT", "license": "MIT", "csvSha256": sha256_file(ECDICT)},
        "criteria": {
            "common": "Top 10,000 alpha-only headwords by ECDICT frq rank with a Chinese translation.",
            "examUnion": "All alpha-only ECDICT headwords tagged gk, cet4, cet6 or ky with a Chinese translation.",
            "targetWords": len(selection),
            "examLists": {key: len(value) for key, value in tag_words.items()},
        },
        "words": selection,
        "tagWords": tag_words,
    }
    (DOCS / "english-word-selection.json").write_text(json.dumps(selection_doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    forms_report = {"manifest": forms_manifest, "durationSeconds": round(time.time() - started, 1)}
    (DOCS / "english-forms-report.json").write_text(json.dumps(forms_report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    exam_report = {"manifest": list_manifest, "lists": list_report, "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds")}
    (DOCS / "english-exam-report.json").write_text(json.dumps(exam_report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"targetWords": len(selection), "forms": form_stats, "exam": {k: v["count"] for k, v in list_manifest["lists"].items()}, "durationSeconds": round(time.time() - started, 1)}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()

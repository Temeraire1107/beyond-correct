#!/usr/bin/env python3
"""Build the English Tatoeba example pool (Chinese translations prioritised).

Inputs: .cache/tatoeba official exports + docs/english-word-selection.json +
public/forms/en (built by build_english_resources.py).
No API or machine translation is called. Chinese translations are existing
Tatoeba `cmn` links only. Candidates WITH a Chinese translation are ranked ahead
of candidates without one; up to 10 examples per selected lemma.
"""
from __future__ import annotations

import bz2
import gzip
import hashlib
import heapq
import json
import re
import sys
import time
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(Path(__file__).resolve().parent))
from analyze_tatoeba import iter_tar_text, read_detailed, read_detailed_ids, tags_negative, has_ok  # noqa: E402

CACHE = ROOT / ".cache/tatoeba"
PUBLIC = ROOT / "public/examples/en"
DOCS = ROOT / "docs"
VERSION = "tatoeba-en-11068x10-2026-12-26"
SEED = "20261228"
MAX_EXAMPLES = 10
TOKEN = re.compile(r"[A-Za-z]+(?:['’][A-Za-z]+)*")
VALID = re.compile(r"^[a-z]+$")


def url(sid: int) -> str:
    return f"https://tatoeba.org/en/sentences/show/{sid}"


def author(value: str | None) -> str | None:
    return None if value in (None, "", "\\N") else value


def load_forms(targets: set[str]) -> tuple[dict[str, set[str]], dict[str, set[str]]]:
    forms_by_lemma: dict[str, set[str]] = defaultdict(set)
    lemmas_by_surface: dict[str, set[str]] = defaultdict(set)
    for path in sorted((ROOT / "public/forms/en").glob("*.json.gz")):
        doc = json.loads(gzip.decompress(path.read_bytes()))
        for surface, items in doc["forms"].items():
            for lemma, _features in items:
                if lemma in targets:
                    forms_by_lemma[lemma].add(surface)
                    lemmas_by_surface[surface].add(lemma)
    return forms_by_lemma, lemmas_by_surface


def choose_cmn(ids: set[int], cmn: dict[int, dict[str, Any]], tags: dict[int, set[str]]) -> int | None:
    clean = [tid for tid in ids if tid in cmn and not tags_negative(tags.get(tid, set()))]
    if not clean:
        return None
    return min(clean, key=lambda tid: (
        0 if has_ok(tags.get(tid, set())) else 1,
        0 if author(cmn[tid].get("author")) else 1,
        len(cmn[tid].get("text", "")), tid,
    ))


def main() -> None:
    started = time.time()
    selection = json.loads((DOCS / "english-word-selection.json").read_text(encoding="utf-8"))
    selection_words = {row["word"]: row for row in selection["words"]}
    targets = set(selection_words)
    print(f"targets={len(targets)}", flush=True)
    forms_by_lemma, lemmas_by_surface = load_forms(targets)
    missing = sorted(word for word in targets if not forms_by_lemma.get(word))
    assert not missing, f"missing English form entries: {missing[:20]}"

    print("reading English/Chinese sentence IDs and links…", flush=True)
    eng_ids = read_detailed_ids(CACHE / "eng_sentences_detailed.tsv.bz2")
    cmn_ids = read_detailed_ids(CACHE / "cmn_sentences_detailed.tsv.bz2")
    eng_cmn: dict[int, set[int]] = defaultdict(set)
    link_rows = 0
    for raw in iter_tar_text(CACHE / "links.tar.bz2", "links.csv"):
        parts = raw.rstrip(b"\n").split(b"\t")
        if len(parts) != 2:
            continue
        link_rows += 1
        try:
            a, b = int(parts[0]), int(parts[1])
        except ValueError:
            continue
        if a in eng_ids and b in cmn_ids:
            eng_cmn[a].add(b)
        elif b in eng_ids and a in cmn_ids:
            eng_cmn[b].add(a)
    needed_cmn = set().union(*eng_cmn.values()) if eng_cmn else set()
    print(f"  eng={len(eng_ids)} cmn={len(cmn_ids)} links={link_rows} eng_with_cmn={len(eng_cmn)} pairs={sum(len(v) for v in eng_cmn.values())}", flush=True)

    print("loading needed Chinese translations and tags…", flush=True)
    cmn = read_detailed(CACHE / "cmn_sentences_detailed.tsv.bz2", needed_cmn)
    relevant_ids = eng_ids | needed_cmn
    tags: dict[int, set[str]] = {}
    for raw in iter_tar_text(CACHE / "tags.tar.bz2", "tags.csv"):
        parts = raw.rstrip(b"\n").split(b"\t", 1)
        if len(parts) != 2:
            continue
        try:
            sid = int(parts[0])
        except ValueError:
            continue
        if sid in relevant_ids:
            tags.setdefault(sid, set()).add(parts[1].decode("utf-8", "replace"))

    print("streaming English sentences and selecting up to 10 per lemma…", flush=True)
    heaps: dict[str, list[tuple[int, int, int, int, str, str | None]]] = defaultdict(list)
    available = Counter()
    available_cmn = Counter()
    source_clean_count = 0
    with bz2.open(CACHE / "eng_sentences_detailed.tsv.bz2", "rt", encoding="utf-8", newline="") as handle:
        for line in handle:
            parts = line.rstrip("\n").split("\t")
            if len(parts) < 4:
                continue
            try:
                sid = int(parts[0])
            except ValueError:
                continue
            text = parts[2]
            words = text.split()
            if not (8 <= len(words) <= 15):
                continue
            src_tags = tags.get(sid, set())
            if tags_negative(src_tags):
                continue
            tokens = TOKEN.findall(text.lower())
            counts: Counter[str] = Counter()
            for token in tokens:
                for lemma in lemmas_by_surface.get(token, ()):
                    counts[lemma] += 1
            if not counts:
                continue
            cmn_id = choose_cmn(eng_cmn.get(sid, set()), cmn, tags)
            has_chinese = cmn_id is not None
            trans_tags = tags.get(cmn_id, set()) if cmn_id is not None else set()
            source_ok = has_ok(src_tags)
            trans_ok = has_ok(trans_tags) if cmn_id is not None else False
            for lemma, occurrences in counts.items():
                if occurrences != 1:
                    continue
                available[lemma] += 1
                if has_chinese:
                    available_cmn[lemma] += 1
                score = 0
                if has_chinese:
                    score += 100
                if source_ok or trans_ok:
                    score += 4
                if any("list 907" in tag.lower() for tag in src_tags):
                    score += 2
                if len(words) <= 12:
                    score += 1
                tie = int.from_bytes(hashlib.sha256(f"{SEED}:{lemma}:{sid}".encode()).digest()[:8], "big")
                item = (-score, tie, sid, cmn_id if cmn_id is not None else -1, text, author(parts[3]))
                heap = heaps[lemma]
                if len(heap) < MAX_EXAMPLES:
                    heapq.heappush(heap, item)
                elif item < heap[0]:
                    heapq.heapreplace(heap, item)
            source_clean_count += 1

    print("writing English shards…", flush=True)
    buckets: dict[str, dict[str, Any]] = {}
    for word in sorted(targets):
        selected = sorted(heaps.get(word, []), key=lambda item: (item[0], item[1], item[2]))
        examples: list[dict[str, Any]] = []
        for _score, _tie, sid, cmn_id, text, src_author in selected:
            source_tags = tags.get(sid, set())
            example: dict[str, Any] = {
                "source": {
                    "id": sid, "text": text, "author": src_author, "url": url(sid),
                    "tags": sorted(source_tags),
                },
                "translations": {},
            }
            if cmn_id >= 0:
                tr = cmn[cmn_id]
                example["translations"]["cmn"] = {
                    "id": cmn_id, "text": tr["text"], "author": author(tr["author"]),
                    "url": url(cmn_id), "tags": sorted(tags.get(cmn_id, set())),
                }
            examples.append(example)
        meta = selection_words[word]
        key = word[:1] if "a" <= word[:1] <= "z" else "_"
        bucket = buckets.setdefault(key, {"schemaVersion": 1, "version": VERSION, "words": {}})
        bucket["words"][word] = {
            "rank": meta["rank"], "pos": "", "freqLemme": meta["frq"], "examples": examples,
        }

    PUBLIC.mkdir(parents=True, exist_ok=True)
    shard_stats: dict[str, Any] = {}
    total_compressed = total_uncompressed = 0
    for key in sorted(buckets):
        payload = json.dumps(buckets[key], ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        compressed = gzip.compress(payload, compresslevel=9, mtime=0)
        filename = f"{key}.json.gz"
        (PUBLIC / filename).write_bytes(compressed)
        shard_stats[key] = {
            "file": filename, "words": len(buckets[key]["words"]),
            "examples": sum(len(v["examples"]) for v in buckets[key]["words"].values()),
            "uncompressedBytes": len(payload), "compressedBytes": len(compressed),
            "sha256": hashlib.sha256(compressed).hexdigest(),
        }
        total_compressed += len(compressed)
        total_uncompressed += len(payload)

    total_examples = sum(len(v["examples"]) for bucket in buckets.values() for v in bucket["words"].values())
    words_with_any = sum(1 for bucket in buckets.values() for v in bucket["words"].values() if v["examples"])
    words_with_ten = sum(1 for bucket in buckets.values() for v in bucket["words"].values() if len(v["examples"]) == 10)
    chinese_examples = sum(1 for bucket in buckets.values() for v in bucket["words"].values() for ex in v["examples"] if "cmn" in ex["translations"])
    chinese_words = sum(1 for bucket in buckets.values() for v in bucket["words"].values() if any("cmn" in ex["translations"] for ex in v["examples"]))
    manifest = {
        "schemaVersion": 1, "version": VERSION, "language": "en",
        "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "license": {
            "tatoebaText": "CC BY 2.0 FR (some sentences also CC0); source/translation authors and URLs are included",
            "tatoebaUrl": "https://tatoeba.org/en/downloads",
            "tatoebaLicenseUrl": "https://creativecommons.org/licenses/by/2.0/fr/",
            "wordSelection": "ECDICT (MIT) filtered word list; see public/wordlists/ATTRIBUTION.md",
        },
        "selection": {
            "rule": "English ECDICT top 10,000 alpha-only headwords by frq plus all alpha-only gk/cet4/cet6/ky exam words; source ECDICT",
            "targetWords": len(targets),
            "englishSource": "eng_sentences_detailed.tsv.bz2",
            "translationSource": "cmn_sentences_detailed.tsv.bz2; existing links only, no API",
            "maxExamplesPerWord": MAX_EXAMPLES,
            "ordering": "Chinese-translated candidates first (score +100), then tag/proofread/length and deterministic tie-break; fills remaining slots with valid candidates without Chinese when needed",
            "wordFormMatching": "surface forms from public/forms/en, including base forms and ECDICT past/past-participle/plural/third-person/comparative/superlative forms",
            "groupContaminationFilter": "not applied at build time; per-target pool; runtime filters group peers",
        },
        "source": {
            "name": "Tatoeba official weekly export", "retrievedDate": "2026-12-28",
            "files": {
                name: {"bytes": (CACHE / name).stat().st_size, "sha256": hashlib.sha256((CACHE / name).read_bytes()).hexdigest()}
                for name in ("eng_sentences_detailed.tsv.bz2", "cmn_sentences_detailed.tsv.bz2", "links.tar.bz2", "tags.tar.bz2")
            },
        },
        "stats": {
            "targetWords": len(targets), "wordsWithAtLeastOneExample": words_with_any,
            "wordsWithAtLeastOneExamplePct": round(100 * words_with_any / len(targets), 2),
            "wordsWithTenExamples": words_with_ten, "wordsWithTenExamplesPct": round(100 * words_with_ten / len(targets), 2),
            "storedExamples": total_examples, "averageStoredExamplesPerWord": round(total_examples / len(targets), 3),
            "averageStoredExamplesAmongCoveredWords": round(total_examples / words_with_any, 3) if words_with_any else 0,
            "availabilityBeforeCap": sum(available.values()), "averageCandidatesBeforeCapPerWord": round(sum(available.values()) / len(targets), 3),
            "candidatesWithChineseBeforeCap": sum(available_cmn.values()),
            "chineseExamples": chinese_examples, "chineseExamplePct": round(100 * chinese_examples / total_examples, 2) if total_examples else 0,
            "wordsWithAtLeastOneChineseExample": chinese_words,
            "englishEngCmnPairs": sum(len(v) for v in eng_cmn.values()),
            "englishSentencesWithCmnLink": len(eng_cmn),
            "sourceCleanSentencesScanned": source_clean_count,
            "examplesDistribution": {str(k): sum(1 for bucket in buckets.values() for v in bucket["words"].values() if len(v["examples"]) == k) for k in range(MAX_EXAMPLES + 1)},
        },
        "shards": shard_stats,
        "sizes": {"shardCompressedBytes": total_compressed, "shardUncompressedBytes": total_uncompressed, "shardFiles": len(shard_stats)},
    }
    manifest_payload = json.dumps(manifest, ensure_ascii=False, indent=2) + "\n"
    (PUBLIC / "manifest.json").write_text(manifest_payload, encoding="utf-8")
    attr = f"""# English Tatoeba example-pool attribution

Source sentences and existing Chinese translations are from **Tatoeba**
(<https://tatoeba.org/en/downloads>) under **CC BY 2.0 FR**
(<https://creativecommons.org/licenses/by/2.0/fr/>); a subset is also CC0.
Each example retains its source sentence ID, text, author username (or null),
URL, tags and the translation's separate ID, author, URL and tags. Changes:
filtering, selecting up to 10 examples per lemma, preferring existing Chinese
pairs, scoring/ordering. No translation API or model was used. The selected
English word list is filtered from ECDICT (MIT); see
`public/wordlists/ATTRIBUTION.md`.

Generated: {manifest['generatedAt']}. Version: {VERSION}. Source export date:
2026-12-26, retrieved 2026-12-28. Not an official Tatoeba product.
"""
    (PUBLIC / "ATTRIBUTION.md").write_text(attr, encoding="utf-8")
    report = {
        "manifest": manifest,
        "wordsWithExamples": words_with_any,
        "durationSeconds": round(time.time() - started, 1),
        "published": {"manifestBytes": (PUBLIC / "manifest.json").stat().st_size, "attributionBytes": (PUBLIC / "ATTRIBUTION.md").stat().st_size,
                      "totalBytes": total_compressed + (PUBLIC / "manifest.json").stat().st_size + (PUBLIC / "ATTRIBUTION.md").stat().st_size},
    }
    (DOCS / "english-examples-report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"stats": manifest["stats"], "sizes": manifest["sizes"], "published": report["published"], "durationSeconds": report["durationSeconds"]}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Build the 10,000-lemma x up-to-10 Tatoeba candidate pool.

Word selection: top 10,000 single-token content lemmas by Lexique 4.15 lemma
frequency, restricted to Kaikki primary POS nom/verbe/adjectif and an existing
form-index entry for that POS. This is a French content-vocabulary pool, not a
list of all frequent function words (articles, pronouns, prepositions).

Sentence selection: 8–15 whitespace words, exactly one target form occurrence,
at least one clean English translation, clean (non-negatively-tagged) source;
Chinese is included only when Tatoeba already has it. No translation API is
called and no machine translation is generated.

Outputs:
  public/examples/fr/{a..z,_}.json.gz
  public/examples/fr/manifest.json
  public/examples/fr/ATTRIBUTION.md
  docs/tatoeba-pool-report.json
  docs/tatoeba-10000-words.json
  docs/tatoeba-100-evaluation.json
"""
from __future__ import annotations

import argparse
import bz2
import csv
import gzip
import hashlib
import heapq
import io
import json
import random
import re
import sys
import time
import unicodedata
import zipfile
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(Path(__file__).resolve().parent))
from analyze_tatoeba import (  # noqa: E402
    NEGATIVE_TAG, TOKEN_RE, has_ok, iter_tar_text, read_detailed,
    read_detailed_ids, sha256_file, tags_negative,
)

CACHE = ROOT / ".cache/tatoeba"
PUBLIC = ROOT / "public/examples/fr"
DOCS = ROOT / "docs"
VERSION = "tatoeba-fr-10000x10-2026-12-26"
SEED = 20261228
MAX_EXAMPLES = 10
MAX_WORDS = 10000
DISCOURAGED_TAG = re.compile(r"(^by\s|\bquote\b|\bproverb\b|\bpoem\b|\bpoetry\b|\bsong\b|\blyrics?\b)", re.IGNORECASE)


def normalize_word(value: str) -> str:
    return unicodedata.normalize("NFC", value).strip().lower()


def shard_key(word: str) -> str:
    base = unicodedata.normalize("NFD", word).lower()
    base = "".join(c for c in base if unicodedata.category(c) != "Mn")
    first = base[:1]
    return first if "a" <= first <= "z" else "_"


def author_or_none(value: Any) -> str | None:
    if value in (None, "", "\\N"):
        return None
    return value


def read_lexique() -> tuple[dict[str, float], dict[str, set[str]]]:
    archive = ROOT / ".cache/Lexique415.zip"
    with zipfile.ZipFile(archive) as zf:
        name = max(
            (n for n in zf.namelist() if n.endswith(".txt") and "readme" not in n.lower() and not n.startswith("__MACOSX")),
            key=lambda n: zf.getinfo(n).file_size,
        )
        freq: dict[str, float] = {}
        categories: dict[str, set[str]] = defaultdict(set)
        with io.TextIOWrapper(zf.open(name), encoding="utf-8-sig", newline="") as handle:
            for row in csv.DictReader(handle, delimiter="\t"):
                lemma = normalize_word(row.get("4_Lemme", ""))
                if not lemma or not re.fullmatch(r"[^\W\d_]+", lemma, re.UNICODE):
                    continue
                try:
                    value = float(row.get("12_FreqLemme") or 0)
                except ValueError:
                    value = 0.0
                freq[lemma] = max(freq.get(lemma, 0.0), value)
                categories[lemma].add(row.get("5_Cgram", ""))
    return freq, categories


def load_dictionary_primary_pos() -> dict[str, str]:
    result: dict[str, str] = {}
    for path in sorted((ROOT / "public/dictionary/fr").glob("*.json.gz")):
        doc = json.loads(gzip.decompress(path.read_bytes()))
        for word, entries in doc["words"].items():
            if entries:
                result[word] = entries[0]["pos"]
    return result


def load_form_lemma_pos() -> dict[str, set[str]]:
    result: dict[str, set[str]] = defaultdict(set)
    for path in sorted((ROOT / "public/forms/fr").glob("*.json.gz")):
        doc = json.loads(gzip.decompress(path.read_bytes()))
        for items in doc["forms"].values():
            for lemma, pos, _codes in items:
                result[lemma].add(pos)
    return result


def select_eligable(
    freq: dict[str, float], categories: dict[str, set[str]],
    primary: dict[str, str], form_pos: dict[str, set[str]],
) -> list[dict[str, Any]]:
    code_for_pos = {"nom": "n", "verbe": "v", "adjectif": "a"}
    content_categories = {"NOM", "VER", "ADJ"}
    rows: list[dict[str, Any]] = []
    for lemma, value in freq.items():
        if value <= 0 or len(lemma) < 2 or not re.fullmatch(r"[^\W\d_]+", lemma, re.UNICODE):
            continue
        pos = primary.get(lemma)
        code = code_for_pos.get(pos or "")
        if not code or code not in form_pos.get(lemma, set()):
            continue
        if not (categories.get(lemma, set()) & content_categories):
            continue
        rows.append({"lemma": lemma, "pos": pos, "freqLemme": value, "lexiqueCategories": sorted(categories.get(lemma, set()))})
    rows.sort(key=lambda row: (-row["freqLemme"], row["lemma"]))
    for rank, row in enumerate(rows, 1):
        row["rank"] = rank
    return rows


def load_holdout(path: Path | None, eligible: list[dict[str, Any]]) -> tuple[list[str], dict[str, Any]]:
    if path is not None:
        raw = path.read_text(encoding="utf-8").strip()
        if raw.startswith("[") or raw.startswith("{"):
            parsed = json.loads(raw)
            words = parsed.get("words", []) if isinstance(parsed, dict) else parsed
        else:
            words = [line.strip() for line in raw.splitlines() if line.strip()]
        clean = sorted({normalize_word(str(word)) for word in words if normalize_word(str(word))})
        return clean, {"kind": "provided-original-or-supplied", "path": path.name, "words": len(clean)}
    rng = random.Random(SEED)
    pool = eligible[:10000]
    words = sorted({row["lemma"] for row in rng.sample(pool, 100)})
    return words, {
        "kind": "generated-fallback",
        "reason": "The previously mentioned 100-word list was not present in the workspace; this is a new deterministic 100-word sample, not claimed to be the original list.",
        "seed": SEED,
        "pool": "the first 10,000 eligible content lemmas, before the 10,000-word cutoff",
        "words": len(words),
    }


def choose_translation(tids: list[int], table: dict[int, dict[str, Any]], tags: dict[int, set[str]]) -> int | None:
    if not tids:
        return None
    return min(
        tids,
        key=lambda tid: (
            0 if has_ok(tags.get(tid, set())) else 1,
            0 if author_or_none(table.get(tid, {}).get("author")) else 1,
            len(table.get(tid, {}).get("text", "")),
            tid,
        ),
    )


def read_links(
    fra_ids: set[int], eng_ids: set[int], cmn_ids: set[int],
) -> tuple[dict[int, set[int]], dict[int, set[int]]]:
    eng_links: dict[int, set[int]] = defaultdict(set)
    cmn_links: dict[int, set[int]] = defaultdict(set)
    for raw in iter_tar_text(CACHE / "links.tar.bz2", "links.csv"):
        parts = raw.rstrip(b"\n").split(b"\t")
        if len(parts) != 2:
            continue
        try:
            a, b = int(parts[0]), int(parts[1])
        except ValueError:
            continue
        if a in fra_ids:
            if b in eng_ids:
                eng_links[a].add(b)
            elif b in cmn_ids:
                cmn_links[a].add(b)
        elif b in fra_ids:
            if a in eng_ids:
                eng_links[b].add(a)
            elif a in cmn_ids:
                cmn_links[b].add(a)
    return dict(eng_links), dict(cmn_links)


def load_tags(relevant_ids: set[int]) -> dict[int, set[str]]:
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
    return tags


def is_discouraged(tag_set: set[str]) -> bool:
    return any(DISCOURAGED_TAG.search(tag) for tag in tag_set)


def best_translation_ids(
    sid: int, eng_clean: dict[int, list[int]], cmn_clean: dict[int, list[int]],
    eng: dict[int, dict[str, Any]], cmn: dict[int, dict[str, Any]],
    tags: dict[int, set[str]],
) -> tuple[int | None, int | None]:
    eng_id = choose_translation(eng_clean.get(sid, []), eng, tags)
    cmn_id = choose_translation(cmn_clean.get(sid, []), cmn, tags)
    return eng_id, cmn_id


def shard_documents(
    examples_by_word: dict[str, list[dict[str, Any]]], words_by_lemma: dict[str, dict[str, Any]],
) -> dict[str, dict[str, Any]]:
    buckets: dict[str, dict[str, Any]] = {}
    for word, meta in words_by_lemma.items():
        key = shard_key(word)
        bucket = buckets.setdefault(key, {"schemaVersion": 1, "version": VERSION, "words": {}})
        bucket["words"][word] = {
            "rank": meta["rank"], "pos": meta["pos"], "freqLemme": meta["freqLemme"],
            "examples": examples_by_word.get(word, []),
        }
    return buckets


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--eval-words", type=Path, default=Path("docs/lfm-original-100-words.txt"), help="Optional original 100-word list (JSON/list or one lemma per line)")
    args = parser.parse_args()
    started = time.time()

    print("selecting words from Lexique + Kaikki dictionary + form index…", flush=True)
    freq, categories = read_lexique()
    primary = load_dictionary_primary_pos()
    form_pos = load_form_lemma_pos()
    eligible = select_eligable(freq, categories, primary, form_pos)
    assert len(eligible) >= 10000, len(eligible)
    pack_meta = eligible[:MAX_WORDS]
    pack_words = {row["lemma"] for row in pack_meta}
    eval_words, eval_meta = load_holdout(args.eval_words, eligible)
    if args.eval_words is not None and len(eval_words) != 100:
        print(f"WARNING: supplied eval list has {len(eval_words)} unique words, expected 100", flush=True)
    # The specified focus eight + previously sampled 32 are also measured for continuity.
    eval_dictionary = json.loads((DOCS / "french-dictionary-evaluation.json").read_text(encoding="utf-8"))
    old_selected = eval_dictionary["sampling"]["selected"]
    previous_32 = sorted({word for words in old_selected.values() for word in words})
    focus_eight = ["responsabilité", "dévouement", "patience", "gentillesse", "jalousie", "honnêteté", "confiance", "courage"]
    extra_words = set(previous_32) | set(focus_eight) | {"prendre"} | set(eval_words)
    scan_words = pack_words | extra_words
    print(
        f"eligible={len(eligible)} pack={len(pack_words)} eval100={len(eval_words)} ({eval_meta['kind']}) "
        f"cutoffFreq={pack_meta[-1]['freqLemme']} nextFreq={eligible[MAX_WORDS]['freqLemme']}", flush=True,
    )

    print("loading Tatoeba sentences and links…", flush=True)
    fra = read_detailed(CACHE / "fra_sentences_detailed.tsv.bz2")
    eng_ids = read_detailed_ids(CACHE / "eng_sentences_detailed.tsv.bz2")
    cmn_ids = read_detailed_ids(CACHE / "cmn_sentences_detailed.tsv.bz2")
    eng_links, cmn_links = read_links(set(fra), eng_ids, cmn_ids)
    needed_eng = set().union(*eng_links.values())
    needed_cmn = set().union(*cmn_links.values())
    print(f"  fra={len(fra)} eng_links={len(eng_links)} cmn_links={len(cmn_links)}; loading translations", flush=True)
    eng = read_detailed(CACHE / "eng_sentences_detailed.tsv.bz2", needed_eng)
    cmn = read_detailed(CACHE / "cmn_sentences_detailed.tsv.bz2", needed_cmn)
    relevant_ids = set(fra) | needed_eng | needed_cmn
    tags = load_tags(relevant_ids)
    source_clean = {sid for sid in fra if not tags_negative(tags.get(sid, set()))}
    eng_clean: dict[int, list[int]] = {}
    cmn_clean: dict[int, list[int]] = {}
    for sid, tids in eng_links.items():
        clean = [tid for tid in tids if tid in eng and not tags_negative(tags.get(tid, set()))]
        if clean:
            eng_clean[sid] = clean
    for sid, tids in cmn_links.items():
        clean = [tid for tid in tids if tid in cmn and not tags_negative(tags.get(tid, set()))]
        if clean:
            cmn_clean[sid] = clean

    print("loading target forms…", flush=True)
    forms_by_lemma: dict[str, set[str]] = defaultdict(set)
    lemmas_by_surface: dict[str, set[str]] = defaultdict(set)
    for path in sorted((ROOT / "public/forms/fr").glob("*.json.gz")):
        doc = json.loads(gzip.decompress(path.read_bytes()))
        for surface, items in doc["forms"].items():
            for lemma, _pos, _codes in items:
                if lemma in scan_words:
                    forms_by_lemma[lemma].add(surface)
                    lemmas_by_surface[surface].add(lemma)
    # Kaikki's form tables are not complete for invariant lemmas (e.g. "quatre"
    # only had "quatres"), and Tatoeba mixes œ/oe spellings. The lemma itself
    # and ligature variants are safe supplements; accents are NOT stripped.
    def surface_variants(surface: str) -> set[str]:
        variants = {surface, surface.replace("œ", "oe").replace("æ", "ae")}
        if "oe" in surface:
            variants.add(surface.replace("oe", "œ"))
        if "ae" in surface:
            variants.add(surface.replace("ae", "æ"))
        return variants

    for lemma in scan_words:
        forms_by_lemma[lemma].update(surface_variants(lemma))
        for surface in list(forms_by_lemma[lemma]):
            for variant in surface_variants(surface):
                forms_by_lemma[lemma].add(variant)
                lemmas_by_surface[variant].add(lemma)
    missing = sorted(word for word in scan_words if not forms_by_lemma.get(word))
    assert not missing, f"words without form-index forms: {missing[:20]}"

    print("scanning 734k French sentences, scoring every valid pair…", flush=True)
    availability: Counter[str] = Counter()
    heaps: dict[str, list[tuple[int, int, int, int, int | None]]] = defaultdict(list)

    def offer_candidate(word: str, sid: int, length: int, eng_id: int, cmn_id: int | None) -> None:
        src_tags = tags.get(sid, set())
        trans_tags = tags.get(eng_id, set()) | (tags.get(cmn_id, set()) if cmn_id is not None else set())
        proofread = has_ok(src_tags) or has_ok(tags.get(eng_id, set())) or (cmn_id is not None and has_ok(tags.get(cmn_id, set())))
        discouraged = is_discouraged(src_tags) or is_discouraged(trans_tags)
        score = 0
        if proofread:
            score += 4
        if not discouraged:
            score += 2
        if cmn_id is not None:
            score += 2
        if any("list 907" in tag.lower() for tag in tags.get(eng_id, set())):
            score += 1
        if length <= 12:
            score += 1
        # Untagged is the norm and not a proofreading signal; do not count it as quality.
        tie = int.from_bytes(hashlib.sha256(f"{SEED}:{word}:{sid}".encode()).digest()[:8], "big")
        item = (-score, tie, sid, eng_id, cmn_id)
        heap = heaps[word]
        if len(heap) < MAX_EXAMPLES:
            heapq.heappush(heap, item)
        elif item < heap[0]:
            heapq.heapreplace(heap, item)

    for sid, row in fra.items():
        text = row["text"]
        whitespace_count = len(text.split())
        in_length = 8 <= whitespace_count <= 15
        if not in_length:
            continue
        tokens = TOKEN_RE.findall(unicodedata.normalize("NFC", text).lower())
        counts: Counter[str] = Counter()
        for token in tokens:
            for lemma in lemmas_by_surface.get(token, ()):
                counts[lemma] += 1
        if not counts:
            continue
        for lemma, occurrences in counts.items():
            if occurrences != 1:
                continue
            if sid not in source_clean:
                continue
            eng_id, cmn_id = best_translation_ids(sid, eng_clean, cmn_clean, eng, cmn, tags)
            if eng_id is None:
                continue  # usable examples require an existing Tatoeba English translation
            availability[lemma] += 1
            if lemma in pack_words:
                offer_candidate(lemma, sid, whitespace_count, eng_id, cmn_id)

    print("packing examples, attribution and coverage…", flush=True)
    examples_by_word: dict[str, list[dict[str, Any]]] = {}
    for word in pack_words:
        heap = sorted(heaps.get(word, []), key=lambda item: (item[0], item[1], item[2]))
        examples: list[dict[str, Any]] = []
        for _score, _tie, sid, eng_id, cmn_id in heap:
            src = fra[sid]
            src_tags = tags.get(sid, set())
            src_item: dict[str, Any] = {
                "id": sid, "text": src["text"], "author": author_or_none(src["author"]),
                "url": f"https://tatoeba.org/en/sentences/show/{sid}",
                "tags": sorted(src_tags),
            }
            translations: dict[str, Any] = {}
            for lang, tid, table in (("eng", eng_id, eng), ("cmn", cmn_id, cmn)):
                if tid is None:
                    continue
                tr = table[tid]
                translations[lang] = {
                    "id": tid, "text": tr["text"], "author": author_or_none(tr["author"]),
                    "url": f"https://tatoeba.org/en/sentences/show/{tid}",
                    "tags": sorted(tags.get(tid, set())),
                }
            examples.append({"source": src_item, "translations": translations})
        examples_by_word[word] = examples

    words_by_lemma = {row["lemma"]: row for row in pack_meta}
    shards = shard_documents(examples_by_word, words_by_lemma)
    shard_stats: dict[str, Any] = {}
    shard_compressed_total = 0
    shard_uncompressed_total = 0
    PUBLIC.mkdir(parents=True, exist_ok=True)
    for key in sorted(shards):
        payload = json.dumps(shards[key], ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        compressed = gzip.compress(payload, compresslevel=9, mtime=0)
        filename = f"{key}.json.gz"
        (PUBLIC / filename).write_bytes(compressed)
        shard_stats[key] = {
            "file": filename, "words": len(shards[key]["words"]),
            "examples": sum(len(v["examples"]) for v in shards[key]["words"].values()),
            "uncompressedBytes": len(payload), "compressedBytes": len(compressed),
            "sha256": hashlib.sha256(compressed).hexdigest(),
        }
        shard_compressed_total += len(compressed)
        shard_uncompressed_total += len(payload)

    stored_examples = sum(len(v) for v in examples_by_word.values())
    distribution = Counter(len(examples_by_word.get(word, [])) for word in pack_words)
    availability_sum = sum(availability[word] for word in pack_words)
    unique_sentence_ids = {ex["source"]["id"] for examples in examples_by_word.values() for ex in examples}
    cmn_examples = sum(1 for examples in examples_by_word.values() for ex in examples if "cmn" in ex["translations"])
    eng_examples = sum(1 for examples in examples_by_word.values() for ex in examples if "eng" in ex["translations"])
    words_with_any = sum(1 for examples in examples_by_word.values() if examples)
    frequency_total = sum(row["freqLemme"] for row in eligible)
    top10k_frequency = sum(row["freqLemme"] for row in pack_meta)

    # Coverage for the fallback/supplied 100-word eval set, plus the old 32 and focus 8.
    def word_coverage(words: list[str]) -> dict[str, Any]:
        unique = sorted(set(words))
        in_pack = [word for word in unique if word in pack_words]
        with_candidates = [word for word in unique if availability.get(word, 0) > 0]
        with_stored = [word for word in unique if examples_by_word.get(word)]
        return {
            "words": len(unique),
            "inPack": len(in_pack),
            "inPackPct": round(100 * len(in_pack) / len(unique), 2) if unique else 0,
            "withAtLeastOneCandidate": len(with_candidates),
            "withAtLeastOneCandidatePct": round(100 * len(with_candidates) / len(unique), 2) if unique else 0,
            "withStoredExample": len(with_stored),
            "withStoredExamplePct": round(100 * len(with_stored) / len(unique), 2) if unique else 0,
            "details": [
                {
                    "word": word, "inPack": word in pack_words,
                    "candidateCountBeforeCap": availability.get(word, 0),
                    "storedExamples": len(examples_by_word.get(word, [])),
                }
                for word in unique
            ],
        }

    eval100_coverage = word_coverage(eval_words)
    previous32_coverage = word_coverage(previous_32)
    focus8_coverage = word_coverage(focus_eight)
    previous32_coverage["wordsList"] = previous_32
    focus8_coverage["wordsList"] = focus_eight

    priority_stats = {
        "targetWords": MAX_WORDS,
        "wordsWithAtLeastOneExample": words_with_any,
        "wordsWithAtLeastOneExamplePct": round(100 * words_with_any / MAX_WORDS, 2),
        "wordsWithTenExamples": distribution.get(10, 0),
        "wordsWithTenExamplesPct": round(100 * distribution.get(10, 0) / MAX_WORDS, 2),
        "storedExamples": stored_examples,
        "averageStoredExamplesPerWord": round(stored_examples / MAX_WORDS, 3),
        "averageStoredExamplesAmongCoveredWords": round(stored_examples / words_with_any, 3) if words_with_any else 0,
        "availabilityBeforeCapTotal": availability_sum,
        "averageCandidatesBeforeCapPerWord": round(availability_sum / MAX_WORDS, 3),
        "examplesDistribution": {str(count): distribution.get(count, 0) for count in range(0, MAX_EXAMPLES + 1)},
        "englishExamples": eng_examples,
        "chineseExamples": cmn_examples,
        "chineseExamplePct": round(100 * cmn_examples / stored_examples, 2) if stored_examples else 0,
        "uniqueSentenceIds": len(unique_sentence_ids),
        "eligibleContentLemmas": len(eligible),
        "cutoffLexiqueFreqLemme": pack_meta[-1]["freqLemme"],
        "nextLexiqueFreqLemme": eligible[MAX_WORDS]["freqLemme"],
        "eligibleFrequencyMassPctCoveredByTop10000": round(100 * top10k_frequency / frequency_total, 2) if frequency_total else 0,
        "posCounts": dict(Counter(row["pos"] for row in pack_meta)),
    }
    coverage = {
        "eval100": eval100_coverage,
        "previousSampled32": previous32_coverage,
        "focus8": focus8_coverage,
        "previous32AndFocus8": word_coverage(sorted(set(previous_32) | set(focus_eight))),
    }

    source_files = {}
    for filename in ("fra_sentences_detailed.tsv.bz2", "eng_sentences_detailed.tsv.bz2", "cmn_sentences_detailed.tsv.bz2", "links.tar.bz2", "tags.tar.bz2"):
        path = CACHE / filename
        source_files[filename] = {"bytes": path.stat().st_size, "sha256": sha256_file(path)}

    manifest = {
        "schemaVersion": 1,
        "version": VERSION,
        "language": "fr",
        "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "license": {
            "compiledDatabase": "CC BY-SA 4.0 (word selection/ranking derived from Lexique 4.15); Tatoeba sentence text/translations remain CC BY 2.0 FR",
            "tatoebaText": "CC BY 2.0 FR (some sentences also CC0); per-sentence source author and URL are included",
            "tatoebaUrl": "https://tatoeba.org/en/downloads",
            "tatoebaLicenseUrl": "https://creativecommons.org/licenses/by/2.0/fr/",
            "lexique": "Lexique 4.15, CC BY-SA 4.0; used only for lemma frequency ranking",
            "lexiqueUrl": "http://www.lexique.org/",
        },
        "selection": {
            "rule": "Top 10,000 single-token content lemmas by Lexique 4.15 12_FreqLemme; Kaikki primary POS in nom/verbe/adjectif; matching form-index POS entry; Lexique cgram includes NOM/VER/ADJ; length >= 2 letters.",
            "targetWords": MAX_WORDS,
            "eligibleContentLemmas": len(eligible),
            "cutoffLexiqueFreqLemme": pack_meta[-1]["freqLemme"],
            "nextRank": {"rank": eligible[MAX_WORDS]["rank"], "lemma": eligible[MAX_WORDS]["lemma"], "freqLemme": eligible[MAX_WORDS]["freqLemme"]},
            "posCounts": priority_stats["posCounts"],
            "excludedScope": "Function-word lemmas whose primary POS is not noun/verb/adjective (articles, pronouns, prepositions, adverbs, etc.) are not in this 10,000-word content pool.",
        },
        "sentenceSelection": {
            "rule": "8–15 whitespace words; exactly one occurrence of the target lemma via public/forms/fr; a clean English translation is required; source/translation negative tags excluded; at most 10 per lemma; Chinese only when already in Tatoeba.",
            "englishRequired": True,
            "chinese": "existing Tatoeba cmn only; no API/machine translation",
            "score": "prefer proofread tags (OK), non-quote/proverb sources, existing Chinese translation, List 907, sentence <=12 words; deterministic seeded tie-break; seed " + str(SEED),
            "maxExamplesPerWord": MAX_EXAMPLES,
            "groupContaminationFilter": "not applied globally; this is a per-lemma pool. A sentence can be a valid example for multiple target lemmas and contain other common words.",
            "translationCountPerLanguage": "at most one best translation per language; English present, Chinese optional",
        },
        "source": {
            "name": "Tatoeba official weekly export",
            "retrievedDate": "2026-12-28",
            "updateCadence": "weekly, Saturday 06:30 UTC (page description); export Last-Modified 2026-12-26",
            "files": source_files,
            "lexiqueArchive": ".cache/Lexique415.zip",
            "urlTemplate": "https://tatoeba.org/en/sentences/show/{id}",
        },
        "fields": {
            "words": "object keyed by lemma",
            "examples": "at most 10 per word; source {id,text,author,url,tags}; translations.eng and optional translations.cmn {id,text,author,url,tags}; author may be null when the export has no username",
            "author": "Tatoeba display username from the detailed export; null for missing \\N",
            "tags": "Tatoeba user tags; negative-tag filtering already applied; tags are sparse and not a proofreading guarantee",
        },
        "stats": priority_stats,
        "coverage": coverage,
        "shards": shard_stats,
        "sizes": {
            "shardCompressedBytes": shard_compressed_total,
            "shardUncompressedBytes": shard_uncompressed_total,
            "shardFiles": len(shard_stats),
        },
    }

    manifest_payload = json.dumps(manifest, ensure_ascii=False, indent=2) + "\n"
    (PUBLIC / "manifest.json").write_text(manifest_payload, encoding="utf-8")
    attribution = f"""# Tatoeba French example pool attribution

This directory contains a selection of example sentences and translations from
[Tatoeba](https://tatoeba.org) (official weekly exports retrieved 2026-12-28;
export files dated 2026-12-26). Sentence text and translations are by Tatoeba
contributors and are used under **CC BY 2.0 FR**
(<https://creativecommons.org/licenses/by/2.0/fr/>). A subset of Tatoeba
sentences is also available under CC0 1.0; this pool uses the main export and
does not relicense third-party text. Audio is not included.

Each example in the shards contains the source sentence ID, text, author
username (or `null` when the detailed export has no username) and a link to its
Tatoeba sentence page. Each translation likewise carries its own ID/author/URL.
To attribute a sentence, retain the author, the Tatoeba link and the CC BY 2.0 FR
licence link, and note any changes. Changes made by this project: filtering,
deduplication, scoring and ordering, selecting at most 10 examples per lemma,
keeping at most one translation per language, and replacing the blanked word in
any later learning exercise. We did not use the Tatoeba API or translation APIs.

The 10,000-word selection and lemma-frequency ranking are derived from
**Lexique 4.15** (CC BY-SA 4.0, <http://www.lexique.org/>). The compiled selection,
ranking, scores and this database are therefore distributed under **CC BY-SA
4.0**; Tatoeba sentence/translation text remains under its own CC BY 2.0 FR
terms. Attribution to Lexique: New, B., Pallier, C., Brysbaert, M., & Ferrand, L.
(2004), *Lexique 2: A new French lexical database*, Behavior Research Methods,
Instruments, & Computers, 36(3), 445–464.

This is not an official Tatoeba product and is not endorsed by Tatoeba. Tatoeba
tags and automated filters are sparse; this pool is not a claim of complete
proofreading. See `docs/tatoeba-pool-report.json` for version, hashes, coverage
and selection statistics. Generated: {manifest['generatedAt']}.
"""
    (PUBLIC / "ATTRIBUTION.md").write_text(attribution, encoding="utf-8")

    published_manifest_bytes = (PUBLIC / "manifest.json").stat().st_size
    published_attribution_bytes = (PUBLIC / "ATTRIBUTION.md").stat().st_size
    report = {
        "manifest": manifest,
        "eval100": {"metadata": eval_meta, "coverage": eval100_coverage},
        "shards": shard_stats,
        "published": {
            "manifestBytes": published_manifest_bytes,
            "attributionBytes": published_attribution_bytes,
            "totalBytes": shard_compressed_total + published_manifest_bytes + published_attribution_bytes,
        },
        "generatedAt": manifest["generatedAt"],
        "durationSeconds": round(time.time() - started, 1),
    }
    (DOCS / "tatoeba-pool-report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    word_list = {
        "version": VERSION,
        "selection": manifest["selection"],
        "words": pack_meta,
        "previousSampled32": previous_32,
        "focusEight": focus_eight,
        "eval100": {"metadata": eval_meta, "coverage": eval100_coverage},
    }
    (DOCS / "tatoeba-10000-words.json").write_text(json.dumps(word_list, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    (DOCS / "tatoeba-100-evaluation.json").write_text(json.dumps({
        "note": eval_meta.get("reason", "Supplied original or evaluation list"),
        "metadata": eval_meta,
        "words": eval_words,
        "coverage": eval100_coverage,
    }, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    # Self-check: read every shard back; check counts, cap and required fields.
    rehydrated_words = 0
    rehydrated_examples = 0
    for key, info in shard_stats.items():
        doc = json.loads(gzip.decompress((PUBLIC / info["file"]).read_bytes()))
        for word, entry in doc["words"].items():
            rehydrated_words += 1
            assert len(entry["examples"]) <= MAX_EXAMPLES
            for ex in entry["examples"]:
                rehydrated_examples += 1
                assert ex["source"]["id"] and ex["source"]["text"] and ex["source"]["url"]
                assert "eng" in ex["translations"] and ex["translations"]["eng"]["text"]
    assert rehydrated_words == MAX_WORDS, rehydrated_words
    assert rehydrated_examples == stored_examples, (rehydrated_examples, stored_examples)

    summary = {
        "version": VERSION,
        "sizes": {**manifest["sizes"], "manifestBytes": published_manifest_bytes, "attributionBytes": published_attribution_bytes},
        "totalPublishedBytes": shard_compressed_total + published_manifest_bytes + published_attribution_bytes,
        "stats": priority_stats,
        "eval100": {"metadata": eval_meta, **{k: v for k, v in eval100_coverage.items() if k != "details"}},
        "previous32": {k: v for k, v in previous32_coverage.items() if k != "details"},
        "focus8": {k: v for k, v in focus8_coverage.items() if k != "details"},
        "durationSeconds": report["durationSeconds"],
    }
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    print(f"wrote {PUBLIC} ({len(shard_stats)} shards), {DOCS / 'tatoeba-pool-report.json'}")
    if eval_meta["kind"] == "generated-fallback":
        print("NOTE: eval100 is a new fixed-seed sample; the original 100-word list was not found.")


if __name__ == "__main__":
    main()

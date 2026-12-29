#!/usr/bin/env python3
"""Analyze Tatoeba's official French sentence/translation exports locally.

Inputs are downloaded weekly exports under .cache/tatoeba (never published):
  * fra/eng/cmn sentences_detailed.tsv.bz2
  * links.tar.bz2 (links.csv)
  * tags.tar.bz2 (tags.csv)
and the existing public/forms/fr form index for lemma -> surface matching.

Outputs:
  * docs/tatoeba-analysis.json  (aggregate counts and per-word coverage)
  * docs/tatoeba-samples.json   (seeded, attributed sample pairs for review)

No Tatoeba text is copied into the web bundle by this script.
"""
from __future__ import annotations

import bz2
import gzip
import hashlib
import json
import math
import random
import re
import tarfile
import time
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any, Iterable, TextIO

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / ".cache/tatoeba"
FORMS_DIR = ROOT / "public/forms/fr"
OUT_ANALYSIS = ROOT / "docs/tatoeba-analysis.json"
OUT_SAMPLES = ROOT / "docs/tatoeba-samples.json"
OUT_PREVIEW = ROOT / "docs/tatoeba-preview.json"
SEED = 20261228
TOKEN_RE = re.compile(r"[^\W\d_]+", re.UNICODE)
NEGATIVE_TAG = re.compile(
    r"(@change|@check|@please adopt|needs native|native check|incorrect|wrong|typo|"
    r"vulgaire|vulgar|sexual|insult|racist|sexist|controversial|archaic|vieilli|"
    r"nonsense|literal translation|non literal translation|machine translation|"
    r"not natural|unnatural)",
    re.IGNORECASE,
)
FOCUS = ["prendre", "responsabilité", "dévouement", "patience", "gentillesse", "jalousie", "honnêteté", "confiance", "courage"]
GROUP_FOCUS = FOCUS[1:]


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(4 * 1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def sentence_url(sentence_id: int) -> str:
    return f"https://tatoeba.org/en/sentences/show/{sentence_id}"


def read_detailed(path: Path, wanted: set[int] | None = None) -> dict[int, dict[str, Any]]:
    result: dict[int, dict[str, Any]] = {}
    with bz2.open(path, "rt", encoding="utf-8", newline="") as handle:
        for line in handle:
            parts = line.rstrip("\n").split("\t")
            if len(parts) < 4:
                continue
            try:
                sentence_id = int(parts[0])
            except ValueError:
                continue
            if wanted is not None and sentence_id not in wanted:
                continue
            result[sentence_id] = {
                "text": parts[2],
                "author": parts[3],
                "added": parts[4] if len(parts) > 4 else None,
                "modified": parts[5] if len(parts) > 5 else None,
            }
    return result


def read_detailed_ids(path: Path) -> set[int]:
    ids: set[int] = set()
    with bz2.open(path, "rt", encoding="utf-8", newline="") as handle:
        for line in handle:
            first = line.split("\t", 1)[0]
            if first.isdigit():
                ids.add(int(first))
    return ids


def iter_tar_text(archive: Path, member: str) -> Iterable[bytes]:
    with tarfile.open(archive, "r|bz2") as tar:
        for entry in tar:
            if entry.name == member:
                extracted = tar.extractfile(entry)
                if extracted is None:
                    return
                yield from extracted
                return


def load_targets() -> tuple[dict[str, list[str]], dict[str, list[str]]]:
    evaluation = json.loads((ROOT / "docs/french-dictionary-evaluation.json").read_text(encoding="utf-8"))
    selected = evaluation["sampling"]["selected"]
    seeded = {group: selected[group] for group in selected}
    return {"focus": FOCUS, "previouslySampled": seeded}, selected


def load_target_forms(targets: set[str]) -> tuple[dict[str, set[str]], dict[str, set[str]]]:
    forms_by_lemma: dict[str, set[str]] = defaultdict(set)
    lemmas_by_surface: dict[str, set[str]] = defaultdict(set)
    for path in sorted(FORMS_DIR.glob("*.json.gz")):
        doc = json.loads(gzip.decompress(path.read_bytes()))
        for surface, items in doc["forms"].items():
            for lemma, _pos, _codes in items:
                if lemma in targets:
                    forms_by_lemma[lemma].add(surface)
                    lemmas_by_surface[surface].add(lemma)
    return forms_by_lemma, lemmas_by_surface


def tokenize(text: str) -> list[str]:
    return TOKEN_RE.findall(unicodedata.normalize("NFC", text).lower())


def tags_negative(tags: set[str]) -> bool:
    return any(NEGATIVE_TAG.search(tag) for tag in tags)


def has_ok(tags: set[str]) -> bool:
    return any(tag == "OK" for tag in tags)


def pct(numerator: int, denominator: int) -> float:
    return round(100 * numerator / denominator, 2) if denominator else 0.0


def main() -> None:
    started = time.time()
    print("reading French sentences and translation IDs…", flush=True)
    fra = read_detailed(CACHE / "fra_sentences_detailed.tsv.bz2")
    eng_ids = read_detailed_ids(CACHE / "eng_sentences_detailed.tsv.bz2")
    cmn_ids = read_detailed_ids(CACHE / "cmn_sentences_detailed.tsv.bz2")
    print(f"  fra={len(fra)} eng={len(eng_ids)} cmn={len(cmn_ids)} ({time.time()-started:.1f}s)", flush=True)

    print("streaming 28.8M link rows…", flush=True)
    eng_links: dict[int, set[int]] = defaultdict(set)
    cmn_links: dict[int, set[int]] = defaultdict(set)
    raw_link_rows = 0
    for raw in iter_tar_text(CACHE / "links.tar.bz2", "links.csv"):
        parts = raw.rstrip(b"\n").split(b"\t")
        if len(parts) != 2:
            continue
        raw_link_rows += 1
        try:
            a, b = int(parts[0]), int(parts[1])
        except ValueError:
            continue
        if a in fra:
            if b in eng_ids:
                eng_links[a].add(b)
            elif b in cmn_ids:
                cmn_links[a].add(b)
        elif b in fra:
            if a in eng_ids:
                eng_links[b].add(a)
            elif a in cmn_ids:
                cmn_links[b].add(a)
    print(f"  rows={raw_link_rows} fra_with_eng={len(eng_links)} fra_with_cmn={len(cmn_links)}", flush=True)

    needed_eng = set().union(*eng_links.values()) if eng_links else set()
    needed_cmn = set().union(*cmn_links.values()) if cmn_links else set()
    print(f"loading translation texts ({len(needed_eng)} eng, {len(needed_cmn)} cmn)…", flush=True)
    eng = read_detailed(CACHE / "eng_sentences_detailed.tsv.bz2", needed_eng)
    cmn = read_detailed(CACHE / "cmn_sentences_detailed.tsv.bz2", needed_cmn)

    print("loading tags for French and needed translation sentences…", flush=True)
    relevant_ids = set(fra) | needed_eng | needed_cmn
    tags: dict[int, set[str]] = {}
    for raw in iter_tar_text(CACHE / "tags.tar.bz2", "tags.csv"):
        parts = raw.rstrip(b"\n").split(b"\t", 1)
        if len(parts) != 2:
            continue
        try:
            sentence_id = int(parts[0])
        except ValueError:
            continue
        if sentence_id in relevant_ids:
            tags.setdefault(sentence_id, set()).add(parts[1].decode("utf-8", "replace"))
    fra_ok = sum(1 for sid in fra if has_ok(tags.get(sid, set())))
    needed_eng_ok = sum(1 for sid in needed_eng if has_ok(tags.get(sid, set())))
    needed_cmn_ok = sum(1 for sid in needed_cmn if has_ok(tags.get(sid, set())))

    source_clean = {sid for sid, row in fra.items() if not tags_negative(tags.get(sid, set()))}
    eng_clean: dict[int, list[int]] = {}
    cmn_clean: dict[int, list[int]] = {}
    for sid in eng_links:
        clean = [tid for tid in sorted(eng_links[sid]) if tid in eng and not tags_negative(tags.get(tid, set()))]
        if clean:
            eng_clean[sid] = clean
    for sid in cmn_links:
        clean = [tid for tid in sorted(cmn_links[sid]) if tid in cmn and not tags_negative(tags.get(tid, set()))]
        if clean:
            cmn_clean[sid] = clean

    print("loading target forms and scanning French sentences…", flush=True)
    target_groups, loaded_selected = load_targets()
    focus = set(FOCUS)
    seeded_words = {word for words in target_groups["previouslySampled"].values() for word in words}
    targets = focus | seeded_words
    forms_by_lemma, lemmas_by_surface = load_target_forms(targets)
    missing_forms = sorted(word for word in targets if not forms_by_lemma.get(word))

    # Each sampled word belongs to one category group; the focus eight form one
    # group and prendre is a standalone focus case.
    group_of: dict[str, set[str]] = {}
    for word in GROUP_FOCUS:
        group_of[word] = set(GROUP_FOCUS)
    group_of["prendre"] = {"prendre"}
    for group_name, words in target_groups["previouslySampled"].items():
        for word in words:
            group_of[word] = set(words)

    stats: dict[str, Counter[str]] = {word: Counter() for word in targets}
    candidate_ids: dict[str, list[int]] = {word: [] for word in targets}
    sentence_lengths = Counter()
    length_8_15 = 0
    for sid, row in fra.items():
        text = row["text"]
        words = text.split()
        length = len(words)
        sentence_lengths[length] += 1
        in_length = 8 <= length <= 15
        if in_length:
            length_8_15 += 1
        tokens = tokenize(text)
        counts: Counter[str] = Counter()
        for token in tokens:
            for lemma in lemmas_by_surface.get(token, ()):
                counts[lemma] += 1
        if not counts:
            continue
        present = set(counts)
        eng_raw = any(tid in eng for tid in eng_links.get(sid, ()))
        cmn_raw = any(tid in cmn for tid in cmn_links.get(sid, ()))
        eng_safe = bool(eng_clean.get(sid))
        cmn_safe = bool(cmn_clean.get(sid))
        src_clean = sid in source_clean
        for lemma, occurrences in counts.items():
            c = stats[lemma]
            c["sentences_any_form"] += 1
            if occurrences == 1:
                c["target_once"] += 1
            if in_length and occurrences == 1:
                c["once_len8_15"] += 1
                if eng_raw:
                    c["once_len8_15_eng_raw"] += 1
                if cmn_raw:
                    c["once_len8_15_cmn_raw"] += 1
                if eng_raw or cmn_raw:
                    c["once_len8_15_either_raw"] += 1
                if eng_raw and cmn_raw:
                    c["once_len8_15_both_raw"] += 1
                if src_clean and (eng_safe or cmn_safe):
                    c["once_len8_15_either_safe"] += 1
                if src_clean and eng_safe:
                    c["once_len8_15_eng_safe"] += 1
                if src_clean and cmn_safe:
                    c["once_len8_15_cmn_safe"] += 1
                same_group_other = any(other != lemma and other in present for other in group_of.get(lemma, {lemma}))
                if not same_group_other:
                    c["once_len8_15_group_clean_raw"] += 1
                    if eng_raw:
                        c["once_len8_15_group_clean_eng_raw"] += 1
                    if cmn_raw:
                        c["once_len8_15_group_clean_cmn_raw"] += 1
                    if src_clean and eng_safe:
                        c["once_len8_15_group_clean_eng_safe"] += 1
                    if src_clean and cmn_safe:
                        c["once_len8_15_group_clean_cmn_safe"] += 1
                    if src_clean and (eng_safe or cmn_safe):
                        c["once_len8_15_group_clean_either_safe"] += 1
                    if eng_safe or cmn_safe:
                        candidate_ids[lemma].append(sid)
            exact_count = sum(1 for token in tokens if token == lemma)
            if exact_count:
                c["sentences_exact_lemma"] += 1
            elif occurrences:
                c["sentences_inflected_only"] += 1
    assert not missing_forms, f"missing form lists: {missing_forms}"

    # Global translation totals for reference.
    fra_with_eng = sum(1 for sid in eng_links if any(tid in eng for tid in eng_links[sid]))
    fra_with_cmn = sum(1 for sid in cmn_links if any(tid in cmn for tid in cmn_links[sid]))
    fra_with_both = sum(
        1 for sid in fra
        if any(tid in eng for tid in eng_links.get(sid, ())) and any(tid in cmn for tid in cmn_links.get(sid, ()))
    )
    safe_fra_with_eng = sum(1 for sid in eng_clean if sid in source_clean)
    safe_fra_with_cmn = sum(1 for sid in cmn_clean if sid in source_clean)

    def pair(sid: int, tid: int, language: str) -> dict[str, Any] | None:
        table = eng if language == "eng" else cmn
        translation = table.get(tid)
        if not translation:
            return None
        return {
            "id": tid,
            "text": translation["text"],
            "author": translation["author"],
            "url": sentence_url(tid),
            "tags": sorted(tags.get(tid, set())),
            "negativeTag": tags_negative(tags.get(tid, set())),
        }

    def example(sid: int, word: str, translation_ids: list[int] | None = None) -> dict[str, Any]:
        row = fra[sid]
        eng_ids_for = sorted(eng_links.get(sid, ())) if translation_ids is None else translation_ids
        cmn_ids_for = sorted(cmn_links.get(sid, ()))
        return {
            "lemma": word,
            "source": {
                "id": sid, "text": row["text"], "author": row["author"],
                "url": sentence_url(sid), "tags": sorted(tags.get(sid, set())),
                "negativeTag": tags_negative(tags.get(sid, set())),
                "words": len(row["text"].split()),
            },
            "english": [item for tid in eng_ids_for if (item := pair(sid, tid, "eng")) is not None],
            "chinese": [item for tid in cmn_ids_for if (item := pair(sid, tid, "cmn")) is not None],
        }

    rng = random.Random(SEED)

    def take_safe(sid_list: list[int], count: int, require_english: bool = False, require_chinese: bool = False) -> list[int]:
        eligible = []
        for sid in sorted(set(sid_list)):
            src_ok = sid in source_clean
            if require_english and not (src_ok and sid in eng_clean):
                continue
            if require_chinese and not (src_ok and sid in cmn_clean):
                continue
            if not (src_ok and (sid in eng_clean or sid in cmn_clean)):
                continue
            eligible.append(sid)
        if len(eligible) <= count:
            return eligible
        return sorted(rng.sample(eligible, count))

    samples: dict[str, Any] = {"seed": SEED, "groups": target_groups["focus"], "examples": {}}
    for word in FOCUS:
        ids = take_safe(candidate_ids[word], 8, require_english=True)
        chinese_ids = take_safe(candidate_ids[word], 3, require_chinese=True)
        samples["examples"][word] = {
            "englishFocused": [example(sid, word, sorted(eng_clean.get(sid, []))) for sid in ids],
            "chineseFocused": [example(sid, word, sorted(cmn_clean.get(sid, [])) if sid in cmn_clean else None) for sid in chinese_ids],
        }
    OUT_SAMPLES.write_text(json.dumps(samples, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    per_word = {}
    for word in FOCUS + sorted(seeded_words):
        c = stats[word]
        per_word[word] = {
            "forms": len(forms_by_lemma[word]),
            "sentences_any_form": c["sentences_any_form"],
            "target_once": c["target_once"],
            "sentences_exact_lemma": c["sentences_exact_lemma"],
            "sentences_inflected_only": c["sentences_inflected_only"],
            "once_len8_15": c["once_len8_15"],
            "once_len8_15_eng_raw": c["once_len8_15_eng_raw"],
            "once_len8_15_cmn_raw": c["once_len8_15_cmn_raw"],
            "once_len8_15_either_raw": c["once_len8_15_either_raw"],
            "once_len8_15_both_raw": c["once_len8_15_both_raw"],
            "once_len8_15_either_safe": c["once_len8_15_either_safe"],
            "once_len8_15_group_clean_either_safe": c["once_len8_15_group_clean_either_safe"],
            "once_len8_15_group_clean_eng_raw": c["once_len8_15_group_clean_eng_raw"],
            "once_len8_15_group_clean_cmn_raw": c["once_len8_15_group_clean_cmn_raw"],
            "once_len8_15_group_clean_eng_safe": c["once_len8_15_group_clean_eng_safe"],
            "once_len8_15_group_clean_cmn_safe": c["once_len8_15_group_clean_cmn_safe"],
        }
    seeded_sorted = sorted(seeded_words)
    coverage_thresholds = {}
    for key in ("once_len8_15_group_clean_eng_safe", "once_len8_15_group_clean_cmn_safe"):
        values = [per_word[word][key] for word in seeded_sorted]
        coverage_thresholds[key] = {
            "min": min(values), "median": sorted(values)[len(values) // 2], "max": max(values),
            "atLeast5": sum(value >= 5 for value in values),
            "atLeast10": sum(value >= 10 for value in values),
            "atLeast20": sum(value >= 20 for value in values),
            "atLeast50": sum(value >= 50 for value in values),
            "atLeast100": sum(value >= 100 for value in values),
        }
    seeded_totals = {
        key: sum(per_word[word][key] for word in seeded_sorted)
        for key in (
            "sentences_any_form", "sentences_exact_lemma", "sentences_inflected_only",
            "once_len8_15", "once_len8_15_eng_raw", "once_len8_15_cmn_raw",
            "once_len8_15_either_safe", "once_len8_15_group_clean_either_safe",
            "once_len8_15_group_clean_eng_safe", "once_len8_15_group_clean_cmn_safe",
        )
    }
    seeded_without_etre = [word for word in seeded_sorted if word != "être"]
    seeded_without_etre_any = sum(per_word[word]["sentences_any_form"] for word in seeded_without_etre)
    seeded_without_etre_inflected = sum(per_word[word]["sentences_inflected_only"] for word in seeded_without_etre)

    # A deliberately crude script check for the mixed cmn export. This is not a
    # locale-grade script detector; it tells us whether traditional characters
    # require normalization before presenting an otherwise valid translation.
    traditional_chars = set("這個們來來說時國學會為與後裡麼對過還進發現實應該讓從沒隻幾臺灣體點兒關開啟經萬億專業東車長門問間見覺聽讀寫買賣價錢銀行風雲龍鳳愛戀戰爭醫藥藝術體育運動員圖書館電腦網絡軟體資訊數據庫")
    simplified_chars = set("这个们来时说时国学会为与后里么对过还进发现实应该让从没只几台湾体点儿关开启经万亿专业东车长门问间见觉听读写买卖价钱银行风云龙凤爱恋战争医药艺术体育运动员图书馆电脑网络软体资讯数据库")
    script_counts = Counter()
    with bz2.open(CACHE / "cmn_sentences_detailed.tsv.bz2", "rt", encoding="utf-8", newline="") as handle:
        for line in handle:
            parts = line.rstrip("\n").split("\t")
            if len(parts) < 4:
                continue
            script_counts["total"] += 1
            text = parts[2]
            traditional = sum(ch in traditional_chars for ch in text)
            simplified = sum(ch in simplified_chars for ch in text)
            if traditional > simplified:
                script_counts["traditionalLeaning"] += 1
            elif simplified > traditional:
                script_counts["simplifiedLeaning"] += 1
            else:
                script_counts["neutralOrMixed"] += 1

    # Prototype compact preview: up to 3 safe candidate pairs per target (prefer
    # English plus include Chinese when present), then gzip JSON to estimate size.
    preview_words: dict[str, list[dict[str, Any]]] = {}
    for word in FOCUS + sorted(seeded_words):
        ids = take_safe(candidate_ids[word], 3, require_english=True)
        if not ids:
            ids = take_safe(candidate_ids[word], 3, require_chinese=True)
        preview_words[word] = [example(sid, word, sorted(eng_clean.get(sid, [])) if sid in eng_clean else None) for sid in ids]
    preview_payload = json.dumps({"source": "Tatoeba", "license": "CC BY 2.0 FR (some sentences also CC0)", "seed": SEED, "words": preview_words}, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    OUT_PREVIEW.write_bytes(preview_payload)  # temporarily uncompressed; .gz written below
    preview_gz = gzip.compress(preview_payload, compresslevel=9, mtime=0)
    (OUT_PREVIEW.with_suffix(".json.gz")).write_bytes(preview_gz)

    summary = {
        "sentences": {
            "fra": len(fra), "eng": len(eng_ids), "cmn": len(cmn_ids),
            "links_rows": raw_link_rows,
            "fra_with_eng_raw": fra_with_eng,
            "fra_with_cmn_raw": fra_with_cmn,
            "fra_with_both_raw": fra_with_both,
            "fra_with_eng_safe_tag_filtered": safe_fra_with_eng,
            "fra_with_cmn_safe_tag_filtered": safe_fra_with_cmn,
            "fra_unique_eng_pairs": sum(len(v) for v in eng_links.values()),
            "fra_unique_cmn_pairs": sum(len(v) for v in cmn_links.values()),
            "fra_length_8_15": length_8_15,
            "fra_length_8_15_pct": pct(length_8_15, len(fra)),
            "fra_sentences_any_tag": sum(1 for sid in fra if tags.get(sid)),
            "fra_sentences_OK_tag": fra_ok,
            "needed_eng_sentences_OK_tag": needed_eng_ok,
            "needed_cmn_sentences_OK_tag": needed_cmn_ok,
            "negatively_tagged_fra_sources": len(fra) - len(source_clean),
        },
        "cmnScriptHeuristic": dict(script_counts),
        "coverageThresholdsForPreviouslySampled32": coverage_thresholds,
        "previouslySampled32Totals": seeded_totals,
        "previouslySampled32WithoutEtre": {
            "sentencesAnyForm": seeded_without_etre_any,
            "sentencesInflectedOnly": seeded_without_etre_inflected,
            "inflectedOnlyPct": pct(seeded_without_etre_inflected, seeded_without_etre_any),
        },
        "perWord": per_word,
        "preview": {
            "words": len(preview_words),
            "examples": sum(len(v) for v in preview_words.values()),
            "jsonBytes": len(preview_payload),
            "jsonGzipBytes": len(preview_gz),
            "note": "41-word preview only; not representative of the whole dictionary.",
        },
        "license": {
            "text": "CC BY 2.0 FR (some sentences also CC0 1.0)",
            "url": "https://creativecommons.org/licenses/by/2.0/fr/",
            "downloads": "https://tatoeba.org/en/downloads",
            "attribution": "Tatoeba contributors; include author per sentence and link to the sentence. Main exports are updated weekly.",
        },
    }
    analysis = {
        "generatedAt": __import__("datetime").datetime.now(__import__("datetime").timezone.utc).isoformat(timespec="seconds"),
        "sourceFiles": {
            "fra_sentences_detailed.tsv.bz2": {"bytes": (CACHE / "fra_sentences_detailed.tsv.bz2").stat().st_size, "sha256": sha256_file(CACHE / "fra_sentences_detailed.tsv.bz2")},
            "eng_sentences_detailed.tsv.bz2": {"bytes": (CACHE / "eng_sentences_detailed.tsv.bz2").stat().st_size, "sha256": sha256_file(CACHE / "eng_sentences_detailed.tsv.bz2")},
            "cmn_sentences_detailed.tsv.bz2": {"bytes": (CACHE / "cmn_sentences_detailed.tsv.bz2").stat().st_size, "sha256": sha256_file(CACHE / "cmn_sentences_detailed.tsv.bz2")},
            "links.tar.bz2": {"bytes": (CACHE / "links.tar.bz2").stat().st_size, "sha256": sha256_file(CACHE / "links.tar.bz2")},
            "tags.tar.bz2": {"bytes": (CACHE / "tags.tar.bz2").stat().st_size, "sha256": sha256_file(CACHE / "tags.tar.bz2")},
        },
        "scope": "Official Tatoeba weekly exports retrieved 2026-12-28. Target coverage uses public/forms/fr to match inflected/agreed forms, one target occurrence, 8–15 whitespace words. English=eng, Chinese=cmn. 'safe' removes a conservative set of tagged quality/register problems; it is not human proofreading.",
        "targetGroups": target_groups,
        "summary": summary,
        "durationSeconds": round(time.time() - started, 1),
    }
    OUT_ANALYSIS.write_text(json.dumps(analysis, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    print(json.dumps({"summary": summary, "durationSeconds": analysis["durationSeconds"]}, ensure_ascii=False, indent=2)[:8000])
    print("wrote", OUT_ANALYSIS, OUT_SAMPLES, OUT_PREVIEW, OUT_PREVIEW.with_suffix(".json.gz"))


if __name__ == "__main__":
    main()

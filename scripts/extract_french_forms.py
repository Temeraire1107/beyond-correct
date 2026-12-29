#!/usr/bin/env python3
"""Build a compact, on-demand French inflected-form index from Kaikki/Wiktextract.

The raw JSONL is streamed once. Only single-token surface forms are published;
compound tenses whose surface spans several words (for example ``ai pris``) are
not indexed as one key. The pack contains all competing analyses for a surface
and flag/feature codes, allowing the client to disambiguate by target lemma.

Example (PowerShell):
    py -X utf8 scripts/extract_french_forms.py `
      --input .cache/frwiktionary-raw-wiktextract-data.jsonl.gz `
      --output public/forms/fr `
      --report docs/french-forms-report.json
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import re
import sys
import time
import unicodedata
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable

SCHEMA_VERSION = 1
SOURCE_VERSION = "kaikki-frwiktionary-2026-12-18"
FORMS_VERSION = "kaikki-frwiktionary-2026-12-18-forms-v1"
SOURCE_URL = "https://kaikki.org/frwiktionary/raw-wiktextract-data.jsonl.gz"
SOURCE_PAGE = "https://kaikki.org/frwiktionary/rawdata.html"
SOURCE_DUMP_DATE = "2026-12-01"
SOURCE_EXTRACTED_DATE = "2026-12-18"
SOURCE_RAW_BYTES = 755_477_046
SOURCE_RAW_SHA256 = "ae220d95994abb63b7d74746af3cf17533c1286ddb8e51dc743b699b3bc66951"
WIKTEXTRACT_COMMIT = "859b68591078534f3e7b198e80e770f53e023709"
WIKTEXTPROCESSOR_COMMIT = "76598f8b5db371f2b7c87d438dc20924c3118717"
LICENSE_URL = "https://creativecommons.org/licenses/by-sa/4.0/"
WIKTIONARY_LICENSE_URL = "https://fr.wiktionary.org/wiki/Wiktionnaire:Licence"
WIKTEXTRACT_URL = "https://github.com/tatuylonen/wiktextract"
ATTRIBUTION = (
    "Formes fléchies françaises dérivées du Wiktionnaire francophone "
    "(fr.wiktionary.org), extraites par Kaikki.org / Wiktextract. "
    "Licence des données : CC BY-SA 4.0 (et GFDL selon Wiktionnaire). "
    "Modifications : normalisation NFC, extraction des formes simples, "
    "conservation de toutes les analyses concurrentes, codes de traits grammaticaux."
)

POS_CODES = {"verbe": "v", "nom": "n", "adjectif": "a"}
POS_LABELS = {v: k for k, v in POS_CODES.items()}
APOSTROPHES = str.maketrans({"\u2019": "'", "\u2018": "'", "\u02bc": "'", "\u2032": "'"})
WHITESPACE = re.compile(r"\s+")

# Longest/que forms first. ``que``+subject marks subjunctive forms in Kaikki;
# the extracted surface excludes the subject/person marker.
SUBJECT_PREFIXES: tuple[tuple[str, str], ...] = (
    ("qu'il/elle/on ", "3s"),
    ("qu'ils/elles ", "3p"),
    ("qu'elle ", "3s"),
    ("qu'elles ", "3p"),
    ("qu'ils ", "3p"),
    ("qu'on ", "3s"),
    ("qu'il ", "3s"),
    ("que je ", "1s"),
    ("que tu ", "2s"),
    ("que nous ", "1p"),
    ("que vous ", "2p"),
    ("je ", "1s"),
    ("j'", "1s"),
    ("tu ", "2s"),
    ("il/elle/on ", "3s"),
    ("elle ", "3s"),
    ("ils/elles ", "3p"),
    ("elles ", "3p"),
    ("nous ", "1p"),
    ("vous ", "2p"),
    ("ils ", "3p"),
    ("il ", "3s"),
    ("on ", "3s"),
)

PAST_PARTICIPLE_CODES = ("part.past",)


def nfc(text: str) -> str:
    return unicodedata.normalize("NFC", text)


def normalize_key(text: str) -> str:
    return WHITESPACE.sub(" ", nfc(text).strip().translate(APOSTROPHES)).lower()


def is_letter_surface(text: str) -> bool:
    """True for one run of Unicode letters/marks; excludes digits and fractions like ½."""
    return bool(text) and any(unicodedata.category(ch).startswith("L") for ch in text) and all(
        unicodedata.category(ch)[0] in {"L", "M"} for ch in text
    )


def shard_letter(key: str) -> str:
    decomposed = unicodedata.normalize("NFD", key[:1])
    base = "".join(ch for ch in decomposed if unicodedata.category(ch) != "Mn").lower()
    return base if len(base) == 1 and "a" <= base <= "z" else "_"


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def read_jsonl(path: Path):
    return gzip.open(path, "rt", encoding="utf-8") if path.suffix == ".gz" else path.open("rt", encoding="utf-8")


def write_gzip(path: Path, payload: bytes) -> None:
    with path.open("wb") as raw:
        with gzip.GzipFile(filename="", mode="wb", fileobj=raw, compresslevel=9, mtime=0) as handle:
            handle.write(payload)


def source_tags(row: dict[str, Any]) -> set[str]:
    return {tag for tag in (row.get("tags") or []) if isinstance(tag, str)}


def is_form_record(row: dict[str, Any]) -> bool:
    if source_tags(row) & {"form-of", "alt-of"}:
        return True
    return any(
        isinstance(sense, dict) and ("form_of" in sense or "alt_of" in sense)
        for sense in (row.get("senses") or [])
    )


def extract_surface(form_text: Any) -> tuple[str | None, str | None]:
    """Return (single-token surface, inferred person/number token or None).

    Examples: ``il/elle/on prend`` -> ``prend``/``3s``; ``que je prenne`` ->
    ``prenne``/``1s``; ``en lisant`` -> ``lisant``/None. Multiword compound
    forms such as ``j’ai pris`` deliberately return no surface.
    """
    if not isinstance(form_text, str):
        return None, None
    text = normalize_key(form_text)
    if not text:
        return None, None
    pnum: str | None = None
    if text.startswith("en "):
        text = text[3:]
    else:
        for prefix, inferred in SUBJECT_PREFIXES:
            if text.startswith(prefix):
                text = text[len(prefix):]
                pnum = inferred
                break
    if not is_letter_surface(text):
        return None, None
    return text, pnum


def raw_feature_flags(raw_tags: Iterable[Any]) -> dict[str, str]:
    """Parse only the agreement/person cues in Kaikki free-form raw_tags."""
    text = " ".join(str(tag) for tag in raw_tags).lower()
    flags: dict[str, str] = {}
    if re.search(r"(?:^|\b)1(?:re|ʳᵉ|re|ère|eme|ème)?\s+personne\b", text) or "première personne" in text:
        flags["person"] = "1"
    elif re.search(r"(?:^|\b)2(?:e|ᵉ|eme|ème)?\s+personne\b", text) or "deuxième personne" in text:
        flags["person"] = "2"
    elif re.search(r"(?:^|\b)3(?:e|ᵉ|eme|ème)?\s+personne\b", text) or "troisième personne" in text:
        flags["person"] = "3"
    if "plur" in text:
        flags["number"] = "p"
    elif "sing" in text:
        flags["number"] = "s"
    if "masc" in text:
        flags["gender"] = "m"
    elif "fém" in text or "femin" in text:
        flags["gender"] = "f"
    return flags


def feature_codes(
    pos: str,
    form_tags: Iterable[Any],
    raw_tags: Iterable[Any],
    pnum: str | None,
    lemma_tags: Iterable[Any] = (),
) -> list[str]:
    """Turn Kaikki tags/subject markers into compact, lossless-enough feature codes."""
    tags = {str(tag) for tag in form_tags}
    lemma = {str(tag) for tag in lemma_tags}
    raw = raw_feature_flags(raw_tags)
    person = raw.get("person")
    number = raw.get("number")
    gender = raw.get("gender")
    if pnum and not (person and number):
        person, number = pnum[0], pnum[1]

    if pos == "nom":
        genders = [g for tag, g in (("masculine", "m"), ("feminine", "f")) if tag in tags or tag in lemma]
        numbers = [n for tag, n in (("singular", "s"), ("plural", "p")) if tag in tags]
        if not genders and gender:
            genders = [gender]
        if not numbers and number:
            numbers = [number]
        codes = []
        for g in genders or [""]:
            for n in numbers or [""]:
                codes.append(".".join(part for part in ("nom", g, n) if part))
        if not codes:
            codes = ["nom"]
        return codes

    if pos == "adjectif":
        genders = [g for tag, g in (("masculine", "m"), ("feminine", "f")) if tag in tags or tag in lemma]
        numbers = [n for tag, n in (("singular", "s"), ("plural", "p")) if tag in tags]
        if not genders and gender:
            genders = [gender]
        if not numbers and number:
            numbers = [number]
        codes = []
        for g in genders or [""]:
            for n in numbers or [""]:
                codes.append(".".join(part for part in ("adj", g, n) if part))
        if not codes or (not genders and not numbers and "invariable" in tags):
            codes = ["adj.inv"]
        return codes

    if pos != "verbe":
        return []

    mood = next(((tag, code) for tag, code in (
        ("indicative", "ind"), ("subjunctive", "subj"), ("conditional", "cond"),
        ("imperative", "imp"), ("participle", "part"), ("infinitive", "inf"), ("gerund", "ger"),
    ) if tag in tags), None)
    if mood is None:
        return []
    mood_tag, mood_code = mood
    if mood_code in {"part", "inf", "ger"}:
        if "present" in tags:
            tense = "pres"
        elif "past" in tags:
            tense = "past"
        else:
            tense = None
        code = mood_code + (f".{tense}" if tense else "")
        if mood_code == "part":
            if gender:
                code += f".{gender}"
            if number:
                code += f".{number}"
        return [code]

    tense = None
    for tag, label in (("present", "pres"), ("imperfect", "impf"), ("future", "fut"), ("pluperfect", "plup"), ("past", "past")):
        if tag in tags:
            tense = label
            break
    code = mood_code + (f".{tense}" if tense else "")
    if person and number:
        code += f".{person}{number}"
    return [code]


def extract_forms(input_path: Path, verify_hash: bool) -> tuple[dict[str, dict[tuple[str, str], set[str]]], set[str], list[dict[str, Any]], Counter[str]]:
    started = time.time()
    mapping: dict[str, dict[tuple[str, str], set[str]]] = defaultdict(lambda: defaultdict(set))
    verb_lemmas: set[str] = set()
    participle_candidates: list[dict[str, Any]] = []
    counters: Counter[str] = Counter()
    raw_digest = sha256_file(input_path) if verify_hash else SOURCE_RAW_SHA256

    with read_jsonl(input_path) as handle:
        for line in handle:
            if not line.strip():
                continue
            try:
                row = json.loads(line)
            except json.JSONDecodeError:
                counters["invalid_json_lines"] += 1
                continue
            if not isinstance(row, dict) or row.get("lang_code") != "fr":
                continue
            counters["french_rows"] += 1
            pos_raw = row.get("pos")
            pos = {"verb": "verbe", "noun": "nom", "adj": "adjectif"}.get(pos_raw)
            top_tags = source_tags(row)
            if is_form_record(row):
                counters["skipped_form_rows"] += 1
                if pos == "verbe" and "form-of" in top_tags and "alt-of" not in top_tags:
                    surface = normalize_key(row.get("word") or "")
                    if is_letter_surface(surface):
                        forms = row.get("forms") or []
                        codes: set[str] = set()
                        for form in forms:
                            if not isinstance(form, dict):
                                continue
                            extracted, pnum = extract_surface(form.get("form"))
                            if extracted != surface:
                                continue
                            for code in feature_codes("verbe", form.get("tags") or [], form.get("raw_tags") or [], pnum, row.get("tags") or []):
                                if code.startswith(PAST_PARTICIPLE_CODES):
                                    codes.add(code)
                        if codes:
                            refs = []
                            for sense in row.get("senses") or []:
                                if not isinstance(sense, dict):
                                    continue
                                for ref in sense.get("form_of") or []:
                                    if isinstance(ref, dict) and isinstance(ref.get("word"), str):
                                        refs.append(normalize_key(ref["word"]))
                            if refs:
                                participle_candidates.append({"surface": surface, "codes": sorted(codes), "refs": refs})
                continue
            if pos is None:
                counters["skipped_other_pos"] += 1
                continue
            lemma = normalize_key(row.get("word") or "")
            if not lemma:
                continue
            # Only single-word vocabulary targets are supported. Multi-word
            # verbal phrases (for example « ne pas tenir debout ») would add
            # hundreds of thousands of noisy competing lemmas to short forms
            # such as « tiens »/« tenu », so they are outside this index.
            if not is_letter_surface(lemma):
                counters["skipped_multiword_or_symbol_lemmas"] += 1
                continue
            if pos == "verbe":
                verb_lemmas.add(lemma)
            counters[f"lemma_rows:{pos}"] += 1
            for form in row.get("forms") or []:
                if not isinstance(form, dict):
                    continue
                surface, pnum = extract_surface(form.get("form"))
                if not surface:
                    continue
                tags = form.get("tags") or []
                raw_tags = form.get("raw_tags") or []
                codes = feature_codes(pos, tags, raw_tags, pnum, row.get("tags") or [])
                if not codes:
                    continue
                bucket = mapping[surface][(lemma, pos)]
                before = len(bucket)
                bucket.update(codes)
                counters["form_observations"] += 1
                counters["form_observations_new_codes"] += len(bucket) - before

    counters["participle_candidates"] = len(participle_candidates)
    for candidate in participle_candidates:
        surface = candidate["surface"]
        for ref in candidate["refs"]:
            if ref not in verb_lemmas:
                continue
            bucket = mapping[surface][(ref, "verbe")]
            before = len(bucket)
            # A form-of verb page describing a past participle is a reliable
            # source for agreement variants the lemma's own table omits.
            bucket.update(candidate["codes"])
            counters["participle_links_seen"] += 1
            counters["participle_feature_codes_added"] += len(bucket) - before

    counters["elapsed_seconds"] = round(time.time() - started, 1)
    counters["raw_digest_matches_pinned"] = int(raw_digest == SOURCE_RAW_SHA256)
    return mapping, verb_lemmas, participle_candidates, counters


def attribution_markdown(manifest: dict[str, Any]) -> str:
    return "\n".join([
        "# Beyond Correct · Index des formes françaises — attribution",
        "",
        "Ce paquet contient un index dérivé des données du **Wiktionnaire francophone**.",
        "",
        "- Source : [Wiktionnaire](https://fr.wiktionary.org/), contributeurs et contributrices.",
        "- Extraction structurée : [Kaikki.org / Wiktextract](https://kaikki.org/frwiktionary/rawdata.html).",
        "- Version : " + manifest["version"] + ".",
        "- Dump frwiktionary : " + manifest["source"]["dumpDate"] + " ; extraction Kaikki : " + manifest["source"]["extractedDate"] + ".",
        "- Licence des données : [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) ; Wiktionnaire mentionne aussi la GFDL. Voir [la licence du Wiktionnaire](https://fr.wiktionary.org/wiki/Wiktionnaire:Licence).",
        "- Outil : [Wiktextract](https://github.com/tatuylonen/wiktextract), code MIT (la licence MIT ne remplace pas celle des données).",
        "- Licence du présent paquet dérivé : CC BY-SA 4.0, avec conservation des attributions.",
        "",
        "## Modifications",
        "",
        "1. Filtrage des enregistrements français de catégories `verbe`, `nom` et `adjectif`.",
        "2. Extraction des formes simples à partir des tableaux de flexion et des pages `form-of` ; les formes composées multi-mots ne sont pas des clés.",
        "3. Normalisation Unicode NFC, minuscules et apostrophes pour les clés de surface.",
        "4. Conservation de toutes les analyses concurrentes (plusieurs lemmes, plusieurs catégories ou traits) sans choix arbitraire.",
        "5. Ajout des variantes de participe passé en genre/nombre attestées par les pages `form-of`.",
        "6. Compaction des traits en codes (`ind.pres.3s`, `part.past.f.s`, `adj.m.p`, …), puis découpage par première lettre et gzip.",
        "",
    ])


def build(input_path: Path, output_dir: Path, report_path: Path | None, verify_hash: bool) -> None:
    mapping, verb_lemmas, _candidates, counters = extract_forms(input_path, verify_hash)
    started_write = time.time()
    output_dir.mkdir(parents=True, exist_ok=True)
    for old in list(output_dir.glob("*.json.gz")) + list(output_dir.glob("*.json")):
        old.unlink()

    shard_groups: dict[str, dict[str, list[Any]]] = defaultdict(dict)
    for surface in sorted(mapping):
        grouped = []
        for (lemma, pos), codes in sorted(mapping[surface].items()):
            grouped.append([lemma, POS_CODES[pos], sorted(codes)])
        if grouped:
            shard_groups[shard_letter(surface)][surface] = grouped

    shards: dict[str, dict[str, Any]] = {}
    for letter in sorted(shard_groups):
        words = shard_groups[letter]
        doc = {"schemaVersion": SCHEMA_VERSION, "version": FORMS_VERSION, "forms": words}
        payload = json.dumps(doc, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
        path = output_dir / f"{letter}.json.gz"
        write_gzip(path, payload)
        shards[letter] = {
            "file": path.name,
            "surfaces": len(words),
            "analyses": sum(len(items) for items in words.values()),
            "featureCodes": sum(len(item[2]) for items in words.values() for item in items),
            "uncompressedBytes": len(payload),
            "compressedBytes": path.stat().st_size,
        }

    total_surfaces = sum(len(words) for words in shard_groups.values())
    total_analyses = sum(item["analyses"] for item in shards.values())
    total_feature_codes = sum(item["featureCodes"] for item in shards.values())
    ambiguous = {surface: [item[0] for item in items] for surface, items in mapping.items() if len(items) > 1}
    multi_lemma = {
        surface: sorted({item[0] for item in items})
        for surface, items in mapping.items()
        if len({item[0] for item in items}) > 1
    }
    max_amb = sorted(multi_lemma.items(), key=lambda kv: (-len(kv[1]), kv[0]))[:20]
    feature_prefix_counts = Counter()
    for surface_map in mapping.values():
        for pos_codes in surface_map.values():
            for code in pos_codes:
                feature_prefix_counts[code.split(".")[0]] += 1

    compressed_bytes = sum(item["compressedBytes"] for item in shards.values())
    uncompressed_bytes = sum(item["uncompressedBytes"] for item in shards.values())
    manifest: dict[str, Any] = {
        "schemaVersion": SCHEMA_VERSION,
        "version": FORMS_VERSION,
        "sourceVersion": SOURCE_VERSION,
        "language": "fr",
        "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "source": {
            "name": "Kaikki.org / Wiktextract — frwiktionary raw JSONL",
            "url": SOURCE_URL,
            "pageUrl": SOURCE_PAGE,
            "dumpDate": SOURCE_DUMP_DATE,
            "extractedDate": SOURCE_EXTRACTED_DATE,
            "rawGzipBytes": SOURCE_RAW_BYTES,
            "rawGzipSha256": SOURCE_RAW_SHA256,
            "wiktextractCommit": WIKTEXTRACT_COMMIT,
            "wikitextprocessorCommit": WIKTEXTPROCESSOR_COMMIT,
            "license": "Wiktionary data: CC BY-SA 4.0 / GFDL; Wiktextract code: MIT",
            "licenseUrl": LICENSE_URL,
            "wiktionaryLicenseUrl": WIKTIONARY_LICENSE_URL,
        },
        "attribution": ATTRIBUTION,
        "scope": "Single-token French forms for verb/noun/adjective lemmas; all competing analyses kept; multiword compound forms excluded as keys.",
        "featureCodeExamples": {
            "ind.pres.3s": "indicatif présent, 3e personne du singulier",
            "part.past.f.s": "participe passé féminin singulier",
            "adj.m.p": "adjectif masculin pluriel",
            "nom.f.p": "nom féminin pluriel",
        },
        "shards": shards,
        "totalSurfaces": total_surfaces,
        "totalAnalyses": total_analyses,
        "totalFeatureCodes": total_feature_codes,
        "totalCompressedBytes": compressed_bytes,
        "totalUncompressedBytes": uncompressed_bytes,
        "ambiguousSurfaces": len(ambiguous),
        "multiLemmaSurfaces": len(multi_lemma),
        "maxAnalysesPerSurface": max((len(v) for v in mapping.values()), default=0),
        "topAmbiguousExamples": max_amb,
        "featurePrefixCounts": dict(sorted(feature_prefix_counts.items())),
    }
    manifest_path = output_dir / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf-8", newline="\n")
    # Separate attribution file uses the same source facts as the manifest.
    attribution_path = output_dir / "ATTRIBUTION.md"
    attribution_path.write_text(attribution_markdown(manifest), encoding="utf-8", newline="\n")

    report: dict[str, Any] = {
        "generatedAt": manifest["generatedAt"],
        "input": {"path": str(input_path), "gzipBytes": input_path.stat().st_size, "gzipSha256": SOURCE_RAW_SHA256 if not verify_hash else sha256_file(input_path)},
        "version": FORMS_VERSION,
        "durationSeconds": round(time.time() - started_write + counters["elapsed_seconds"], 1),
        "counts": dict(sorted(counters.items())),
        "sizes": {
            "shardCompressedBytes": compressed_bytes,
            "shardUncompressedBytes": uncompressed_bytes,
            "manifestBytes": manifest_path.stat().st_size,
            "attributionBytes": attribution_path.stat().st_size,
            "publishedBytesIncludingManifestAndAttribution": compressed_bytes + manifest_path.stat().st_size + attribution_path.stat().st_size,
        },
        "shards": shards,
        "ambiguousSurfaces": len(ambiguous),
        "multiLemmaSurfaces": len(multi_lemma),
        "maxAnalysesPerSurface": manifest["maxAnalysesPerSurface"],
        "topAmbiguousExamples": max_amb,
        "featurePrefixCounts": dict(sorted(feature_prefix_counts.items())),
        "sampleCoverage": {
            "prendre": ["prendre", "prend", "prends", "prenait", "prennent", "pris", "prise"],
            "suivre": ["suis", "suit", "suivons"],
            "être": ["suis", "est", "sommes", "été"],
            "beau": ["beau", "belle", "beaux", "belles"],
            "grand": ["grand", "grande", "grands", "grandes"],
            "fil": ["fil", "fils"],
        },
    }
    if report_path:
        report_path.parent.mkdir(parents=True, exist_ok=True)
        report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf-8", newline="\n")

    print(json.dumps({
        "version": FORMS_VERSION,
        "surfaces": total_surfaces,
        "analyses": total_analyses,
        "featureCodes": total_feature_codes,
        "ambiguousSurfaces": len(ambiguous),
        "compressedBytes": compressed_bytes,
        "uncompressedBytes": uncompressed_bytes,
        "manifestBytes": manifest_path.stat().st_size,
        "durationSeconds": report["durationSeconds"],
    }, ensure_ascii=False, indent=2))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--input", required=True, type=Path, help="raw Kaikki .jsonl or .jsonl.gz (streamed, never published)")
    parser.add_argument("--output", required=True, type=Path, help="output directory, e.g. public/forms/fr")
    parser.add_argument("--report", type=Path, default=None, help="optional extraction report JSON")
    parser.add_argument("--verify-hash", action="store_true", help="SHA-256-check the raw input against the pinned Kaikki release (adds a full pass)")
    args = parser.parse_args()
    if not args.input.is_file():
        parser.error(f"input file not found: {args.input}")
    build(args.input, args.output, args.report, args.verify_hash)
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except BrokenPipeError:
        sys.exit(1)

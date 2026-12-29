#!/usr/bin/env python3
"""Build the small, browser-ready French dictionary from Kaikki/Wiktextract JSONL.

The raw JSONL is read once, one record at a time. It is never modified or copied into
the web bundle. Only a deliberately narrow set of source-backed facts is published:

* French lemmas, excluding inflected / alternative forms;
* part of speech, noun gender, noun number forms, adjective agreement, and verb
  transitivity / pronominal / auxiliary information when the source states it;
* the first gloss only when it is a complete sentence of at most 80 characters;
* multi-word ``derived`` terms for nouns that contain the exact target token.
  Derived-term sections are not POS-tagged, so we do not reuse them for verbs
  or adjectives where a listed phrase could use the word in another category.

This script uses only the Python standard library so the extraction can be
reproduced without installing a large NLP stack.

Example (PowerShell):
    py -X utf8 scripts/extract_french_dictionary.py `
      --input .cache/frwiktionary-raw-wiktextract-data.jsonl.gz `
      --lexique .cache/Lexique415.zip `
      --output public/dictionary/fr `
      --report docs/french-dictionary-report.json
"""

from __future__ import annotations

import argparse
import csv
import gzip
import hashlib
import io
import json
import math
import re
import sys
import time
import unicodedata
import zipfile
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable, TextIO

SCHEMA_VERSION = 1
SOURCE_VERSION = "kaikki-frwiktionary-2026-12-18"
SOURCE_URL = "https://kaikki.org/frwiktionary/raw-wiktextract-data.jsonl.gz"
SOURCE_PAGE = "https://kaikki.org/frwiktionary/rawdata.html"
SOURCE_DUMP_DATE = "2026-12-01"
SOURCE_EXTRACTED_DATE = "2026-12-18"
SOURCE_RAW_BYTES = 755_477_046
SOURCE_RAW_SHA256 = "ae220d95994abb63b7d74746af3cf17533c1286ddb8e51dc743b699b3bc66951"
WIKTEXTRACT_COMMIT = "859b68591078534f3e7b198e80e770f53e023709"
WIKTEXTPROCESSOR_COMMIT = "76598f8b5db371f2b7c87d438dc20924c3118717"
ATTRIBUTION = (
    "Données lexicographiques : contributeurs du Wiktionnaire francophone "
    "(fr.wiktionary.org), extraites par Kaikki.org / Wiktextract. "
    "Licence des données : CC BY-SA 4.0 (et GFDL selon Wiktionnaire). "
    "Modifications : filtrage des lemmes français, normalisation Unicode NFC, "
    "sélection de formes, de gloses et d’expressions dérivées."
)
LICENSE_URL = "https://creativecommons.org/licenses/by-sa/4.0/"
WIKTIONARY_LICENSE_URL = "https://fr.wiktionary.org/wiki/Wiktionnaire:Licence"
WIKTEXTRACT_URL = "https://github.com/tatuylonen/wiktextract"
LEXIQUE_VERSION = "4.15"
LEXIQUE_URL = "https://www.lexique.org/"
LEXIQUE_ARCHIVE_URL = "https://www.lexique.org/databases/Lexique/Lexique415.zip"
LEXIQUE_LICENSE_URL = "https://creativecommons.org/licenses/by-sa/4.0/"
LEXIQUE_ARCHIVE_SHA256 = "4919964adc4e45ef17c93bdc816152bc8f0857e4c29654299b517e366fd93166"

# Only lexical categories that are useful as vocabulary targets. Proper names,
# symbols, prefixes/suffixes, phrase entries and proverbs are outside this pack.
POS_MAP = {
    "noun": "nom",
    "verb": "verbe",
    "adj": "adjectif",
    "adv": "adverbe",
    "intj": "interjection",
    "pron": "pronom",
    "prep": "préposition",
    "det": "déterminant",
    "conj": "conjonction",
    "article": "article",
    "particle": "particule",
    "num": "numéral",
}
EXCLUDED_TOP_TAGS = {"form-of", "alt-of"}
MAX_EXPRESSIONS = 6
MAX_GLOSS_CHARS = 80
MAX_EXPRESSION_WORDS = 8
APOSTROPHES = str.maketrans({"\u2019": "'", "\u2018": "'", "\u02bc": "'", "\u2032": "'"})
WHITESPACE = re.compile(r"\s+")
WORD_TOKEN = re.compile(r"[^\W\d_]+", re.UNICODE)
TARGET_BOUNDARY_BEFORE = r"(?<![\w\u0300-\u036f])"
TARGET_BOUNDARY_AFTER = r"(?![\w\u0300-\u036f])"
# Single Latin letters in derived terms are usually labels/species codes
# (« arbre B », « arbre M »), not ordinary French words. Keep only common
# one-letter function words/elisions.
ALLOWED_SINGLE_LETTER_TOKENS = frozenset({"a", "à", "y", "d", "l", "j", "m", "t", "s", "n", "c", "œ"})
# Starting a displayed expression with a bare preposition or predicative être
# often yields a fragment (« de confiance », « être service »). Prefer standalone-looking candidates when the
# source offers them, without removing any source expression from the data
# candidate pool before ranking.
FRAGMENT_STARTERS = frozenset({"à", "au", "aux", "de", "des", "du", "en", "par", "pour", "sans", "sous", "sur", "dans", "être"})
FRENCH_STOPWORDS = frozenset({
    "le", "la", "les", "un", "une", "des", "de", "du", "au", "aux", "en", "et", "ou", "à", "a",
    "d", "l", "s", "n", "c", "j", "m", "t", "y", "que", "qu", "qui", "se", "sur", "sous", "dans",
    "par", "pour", "avec", "sans", "son", "sa", "ses", "mon", "ma", "mes", "ton", "ta", "tes",
    "notre", "votre", "leur", "leurs", "ce", "cet", "cette", "ces", "être", "avoir",
})


def nfc(text: str) -> str:
    return unicodedata.normalize("NFC", text)


def normalize_key(text: str) -> str:
    """Lookup/data key: NFC, lower case, folded apostrophes, collapsed whitespace.

    Accents and hyphens are deliberately kept. They distinguish French lexemes;
    removing them would create incorrect matches (for example ``cote``/``côté``).
    """
    return WHITESPACE.sub(" ", nfc(text).strip().translate(APOSTROPHES)).lower()


def shard_letter(key: str) -> str:
    """Same accent-insensitive initial-letter routing as the TypeScript client."""
    decomposed = unicodedata.normalize("NFD", key[:1])
    base = "".join(ch for ch in decomposed if unicodedata.category(ch) != "Mn").lower()
    return base if len(base) == 1 and "a" <= base <= "z" else "_"


class LexiqueRanker:
    """Rank already-attested Kaikki expressions using Lexique word frequency.

    Lexique never contributes a word, definition, category, or expression. It
    only orders candidates that Kaikki already lists. ``10_FreqMot`` (frequency
    per million words in a 316M-word subtitle corpus) is used; no frequency
    numbers are copied into the published dictionary.
    """

    def __init__(self, word_frequency: dict[str, float], phrase_frequency: dict[str, float], source_sha256: str):
        self.word_frequency = word_frequency
        self.phrase_frequency = phrase_frequency
        self.source_sha256 = source_sha256
        self.rows = 0

    @classmethod
    def from_path(cls, path: Path) -> "LexiqueRanker":
        ranker = cls({}, {}, sha256_file(path))
        if path.suffix.lower() == ".zip":
            with zipfile.ZipFile(path) as archive:
                candidates = [
                    name for name in archive.namelist()
                    if name.lower().endswith(".txt")
                    and not name.startswith("__MACOSX/")
                    and "readme" not in name.lower()
                ]
                if not candidates:
                    raise ValueError(f"no Lexique TSV in {path}")
                # The data file is by far the largest text file; README/licence
                # files are tiny and already excluded by name.
                data_name = max(candidates, key=lambda name: archive.getinfo(name).file_size)
                with archive.open(data_name) as raw:
                    with io.TextIOWrapper(raw, encoding="utf-8-sig", newline="") as text:
                        ranker._read(text)
        else:
            with path.open("rt", encoding="utf-8-sig", newline="") as text:
                ranker._read(text)
        if not ranker.word_frequency:
            raise ValueError(f"Lexique frequency table is empty: {path}")
        return ranker

    def _read(self, handle: TextIO) -> None:
        reader = csv.DictReader(handle, delimiter="\t")
        if not reader.fieldnames or "1_Mot" not in reader.fieldnames or "10_FreqMot" not in reader.fieldnames:
            raise ValueError("Lexique TSV is missing 1_Mot / 10_FreqMot columns")
        for row in reader:
            key = normalize_key(row.get("1_Mot") or "")
            if not key:
                continue
            try:
                frequency = max(0.0, float((row.get("10_FreqMot") or "0").replace(",", ".")))
            except ValueError:
                continue
            self.rows += 1
            if " " in key:
                self.phrase_frequency[key] = max(self.phrase_frequency.get(key, 0.0), frequency)
            else:
                self.word_frequency[key] = max(self.word_frequency.get(key, 0.0), frequency)

    def score(self, expression: str, target_key: str) -> tuple[int, int, float, float, float, int]:
        key = normalize_key(expression)
        tokens = WORD_TOKEN.findall(key)
        exact = self.phrase_frequency.get(key, 0.0)
        # Rank by the least frequent *companion* content word, not by the
        # target's own frequency. This favours ordinary collocations and sends
        # technical species/administrative names with a missing token to the
        # bottom, while retaining source-backed candidates as a fallback.
        companions = [token for token in tokens if token != target_key and token not in FRENCH_STOPWORDS]
        if not companions:
            companions = [token for token in tokens if token != target_key]
        frequencies = [self.word_frequency.get(token, 0.0) for token in companions] or [0.0]
        minimum = min(frequencies)
        log_sum = sum(math.log1p(value) for value in frequencies)
        standalone = 0 if tokens and tokens[0] in FRAGMENT_STARTERS else 1
        return (standalone, 1 if exact > 0 else 0, exact, minimum, log_sum, -len(tokens))

    def metadata(self) -> dict[str, Any]:
        return {
            "name": "Lexique",
            "version": LEXIQUE_VERSION,
            "homepage": LEXIQUE_URL,
            "archiveUrl": LEXIQUE_ARCHIVE_URL,
            "license": "CC BY-SA 4.0",
            "licenseUrl": LEXIQUE_LICENSE_URL,
            "archiveSha256": self.source_sha256,
            "frequencyField": "10_FreqMot",
            "rowsRead": self.rows,
            "usedFor": "Ordering only: shortlist among expressions already attested by Kaikki; no frequency value or Lexique-only lexeme is published.",
        }


def clean_text(value: Any) -> str:
    if not isinstance(value, str):
        return ""
    # Strip control characters and collapse all source whitespace to one space.
    value = "".join(" " if unicodedata.category(ch) in {"Cc", "Cf"} else ch for ch in nfc(value))
    return WHITESPACE.sub(" ", value).strip()


def source_tags(row: dict[str, Any]) -> set[str]:
    return {tag for tag in (row.get("tags") or []) if isinstance(tag, str)}


def is_form_record(row: dict[str, Any]) -> bool:
    """True for inflection/alternative-form pages, which are not useful as prompts' lemmas."""
    if source_tags(row) & EXCLUDED_TOP_TAGS:
        return True
    return any(
        isinstance(sense, dict) and ("form_of" in sense or "alt_of" in sense)
        for sense in (row.get("senses") or [])
    )


def noun_numbers(row: dict[str, Any], word: str, forms: Iterable[Any]) -> tuple[list[str], list[str]]:
    singular: list[str] = []
    plural: list[str] = []

    def add(target: list[str], value: str) -> None:
        value = clean_text(value)
        if value and value != "-" and value not in target:
            target.append(value)

    for form in forms:
        if not isinstance(form, dict):
            continue
        value = form.get("form")
        tags = {tag for tag in (form.get("tags") or []) if isinstance(tag, str)}
        if not isinstance(value, str) or not value:
            continue
        if "singular" in tags:
            add(singular, value)
        if "plural" in tags:
            add(plural, value)

    # Some French noun pages state the number on the top-level record instead of
    # repeating singular/plural blocks in ``forms`` (for example ``souris``).
    tags = source_tags(row)
    if "singular" in tags and "plural" in tags:
        add(singular, word)
        add(plural, word)
    elif "singular" in tags:
        add(singular, word)
    elif "plural" in tags:
        add(plural, word)
    return singular, plural


GENDER_TAGS = (
    ("masculine", "masculin"),
    ("feminine", "féminin"),
)


def noun_gender(tags: set[str]) -> str | None:
    values = [label for tag, label in GENDER_TAGS if tag in tags]
    if not values:
        return None
    if len(values) == 2:
        return "masculin et féminin"
    return values[0]


def adjective_agreement(forms: Iterable[Any]) -> dict[str, dict[str, list[str]]]:
    agreement: dict[str, dict[str, list[str]]] = {}
    for form in forms:
        if not isinstance(form, dict):
            continue
        value = clean_text(form.get("form")) if isinstance(form.get("form"), str) else ""
        tags = {tag for tag in (form.get("tags") or []) if isinstance(tag, str)}
        if not value or value == "-":
            continue
        genders = [label for tag, label in GENDER_TAGS if tag in tags]
        numbers = [(tag, label) for tag, label in (("singular", "singulier"), ("plural", "pluriel")) if tag in tags]
        for gender in genders:
            for _, number in numbers:
                bucket = agreement.setdefault(gender, {}).setdefault(number, [])
                if value not in bucket:
                    bucket.append(value)
    return agreement


def verb_info(row: dict[str, Any], forms: Iterable[Any]) -> dict[str, Any]:
    tags = source_tags(row)
    info: dict[str, Any] = {}
    auxiliary: str | None = None
    for form in forms:
        if not isinstance(form, dict):
            continue
        value = clean_text(form.get("form")) if isinstance(form.get("form"), str) else ""
        form_tags = {tag for tag in (form.get("tags") or []) if isinstance(tag, str)}
        if "infinitive" in form_tags and "past" in form_tags:
            normalized = normalize_key(value)
            if normalized.startswith("avoir "):
                auxiliary = "avoir"
                break
            if normalized.startswith("être ") or normalized.startswith("s'être "):
                auxiliary = "être"
                break
    if auxiliary:
        info["auxiliary"] = auxiliary
    for tag, field in (
        ("transitive", "transitive"),
        ("intransitive", "intransitive"),
        ("pronominal", "pronominal"),
        ("impersonal", "impersonal"),
        ("reciprocal", "reciprocal"),
    ):
        if tag in tags:
            info[field] = True
    return info


def iter_derived(row: dict[str, Any]) -> Iterable[Any]:
    """Yield the non-disambiguated and sense-disambiguated derived-term records."""
    yield from (row.get("derived") or [])
    for sense in row.get("senses") or []:
        if isinstance(sense, dict):
            yield from (sense.get("derived") or [])


def expressions_for(
    word_key: str,
    row: dict[str, Any],
    counters: Counter[str],
    ranker: LexiqueRanker | None,
) -> list[str]:
    """Select multi-word derived forms containing the exact target token.

    A Wiktionary “derived forms” section is a reliable source that the listed
    expression exists. Kaikki itself is not a corpus-frequency ranking, so an
    optional Lexique frequency table may only order these already-attested
    candidates; it never adds or changes an expression. Without it, fall back
    to the shortest candidates in source order. Never invent a collocation.
    Callers use this only for noun entries: the source does not POS-tag each
    derived term, and a phrase derived under a verb/adjective can use the word
    as another category (for example a nominal infinitive). Omitting those is
    safer than prompting a small model with a category-incompatible phrase.
    """
    pattern = re.compile(TARGET_BOUNDARY_BEFORE + re.escape(word_key) + TARGET_BOUNDARY_AFTER)
    candidates: list[tuple[int, int, int, str]] = []
    seen: set[str] = set()
    for index, item in enumerate(iter_derived(row)):
        if not isinstance(item, dict) or not isinstance(item.get("word"), str):
            continue
        expression = clean_text(item["word"])
        normalized = normalize_key(expression)
        if not expression or " " not in normalized:
            continue
        if len(normalized.split(" ")) > MAX_EXPRESSION_WORDS:
            counters["expressions_too_long"] += 1
            continue
        occurrences = len(pattern.findall(normalized))
        if occurrences != 1:
            if occurrences > 1:
                counters["expressions_target_repeated"] += 1
            continue
        tokens = WORD_TOKEN.findall(normalized)
        if any(len(token) == 1 and token not in ALLOWED_SINGLE_LETTER_TOKENS for token in tokens):
            counters["expressions_single_letter_rejected"] += 1
            continue
        if normalized in seen:
            continue
        seen.add(normalized)
        candidates.append((len(normalized.split(" ")), len(expression), index, expression))
    if ranker:
        counters["entries_ranked_with_lexique"] += 1
        # Earlier source position wins an exact tie (hence the negative index).
        candidates.sort(
            key=lambda item: (ranker.score(item[3], word_key), -item[2]),
            reverse=True,
        )
    else:
        # Short expressions are easier to embed verbatim; source order is the
        # stable tie breaker when no frequency helper was supplied.
        candidates.sort(key=lambda item: (item[0], item[1], item[2]))
    counters["expression_candidates"] += len(candidates)
    return [item[3] for item in candidates[:MAX_EXPRESSIONS]]


def first_gloss(row: dict[str, Any]) -> str:
    for sense in row.get("senses") or []:
        if not isinstance(sense, dict):
            continue
        glosses = sense.get("glosses") or []
        for gloss in glosses:
            if isinstance(gloss, str) and clean_text(gloss):
                return clean_text(gloss)
    return ""


def extract_row(
    row: dict[str, Any],
    counters: Counter[str],
    ranker: LexiqueRanker | None,
) -> tuple[str, dict[str, Any] | None, str | None]:
    """Return (lookup_key, entry, source_word) or a skip reason."""
    if row.get("lang_code") != "fr":
        return "", None, "not_french"
    word = clean_text(row.get("word") or "")
    key = normalize_key(word)
    if not key:
        return "", None, "empty_word"
    if is_form_record(row):
        counters["skipped_forms"] += 1
        return key, None, "form"
    pos = POS_MAP.get(row.get("pos"))
    if not pos:
        counters["skipped_other_pos"] += 1
        return key, None, "pos"
    counters["kept_entries"] += 1
    counters[f"pos:{pos}"] += 1

    tags = source_tags(row)
    forms = row.get("forms") or []
    entry: dict[str, Any] = {"pos": pos}

    if pos == "nom":
        gender = noun_gender(tags)
        if gender:
            entry["gender"] = gender
            counters["noun_entries_with_gender"] += 1
        singular, plural = noun_numbers(row, word, forms)
        if singular:
            entry["singular"] = singular
            counters["noun_entries_with_singular"] += 1
        if plural:
            entry["plural"] = plural
            counters["noun_entries_with_plural"] += 1
    elif pos == "adjectif":
        agreement = adjective_agreement(forms)
        if agreement:
            entry["agreement"] = agreement
            counters["adjective_entries_with_agreement"] += 1
    elif pos == "verbe":
        info = verb_info(row, forms)
        if info:
            entry["verb"] = info
            if "auxiliary" in info:
                counters["verb_entries_with_auxiliary"] += 1
            if any(field in info for field in ("transitive", "intransitive", "pronominal")):
                counters["verb_entries_with_usage"] += 1

    # Only noun entries use these as prompt collocations. For verbs/adjectives
    # the derived list is not POS-disambiguated, so it is deliberately not
    # republished as an "expression" that the model is told to use.
    expressions = expressions_for(key, row, counters, ranker) if pos == "nom" else []
    if expressions:
        entry["expressions"] = expressions
        counters["entries_with_expressions"] += 1
        counters["expressions_included"] += len(expressions)

    gloss = first_gloss(row)
    if gloss and len(gloss) <= MAX_GLOSS_CHARS:
        entry["gloss"] = gloss
        counters["entries_with_gloss"] += 1
    elif gloss:
        # Never publish a fragment that looks like the complete definition.
        counters["glosses_omitted_too_long"] += 1
    return key, entry, None


def read_jsonl(path: Path) -> TextIO:
    if path.suffix == ".gz":
        return gzip.open(path, "rt", encoding="utf-8")
    return path.open("rt", encoding="utf-8")


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def write_gzip(path: Path, payload: bytes) -> None:
    # mtime=0 and an empty stored filename make rebuilds byte-for-byte stable.
    with path.open("wb") as raw:
        with gzip.GzipFile(filename="", mode="wb", fileobj=raw, compresslevel=9, mtime=0) as handle:
            handle.write(payload)


def percent(numerator: int, denominator: int) -> float:
    return round(100 * numerator / denominator, 2) if denominator else 0.0


def output_coverage(words: dict[str, list[dict[str, Any]]]) -> tuple[dict[str, Any], dict[str, int]]:
    """Counts that describe the deduplicated shards actually published."""
    c: Counter[str] = Counter()
    for entries in words.values():
        for entry in entries:
            c["entries"] += 1
            pos = entry["pos"]
            c[f"pos:{pos}"] += 1
            if pos == "nom":
                c["noun_entries"] += 1
                if entry.get("gender"):
                    c["noun_entries_with_gender"] += 1
                if entry.get("singular"):
                    c["noun_entries_with_singular"] += 1
                if entry.get("plural"):
                    c["noun_entries_with_plural"] += 1
            elif pos == "adjectif":
                c["adjective_entries"] += 1
                if entry.get("agreement"):
                    c["adjective_entries_with_agreement"] += 1
            elif pos == "verbe":
                c["verb_entries"] += 1
                info = entry.get("verb") or {}
                if "auxiliary" in info:
                    c["verb_entries_with_auxiliary"] += 1
                if any(field in info for field in ("transitive", "intransitive", "pronominal")):
                    c["verb_entries_with_usage"] += 1
            if entry.get("expressions"):
                c["entries_with_expressions"] += 1
                if pos == "nom":
                    c["noun_entries_with_expressions"] += 1
                c["expressions_included"] += len(entry["expressions"])
            if entry.get("gloss"):
                c["entries_with_gloss"] += 1

    coverage = {
        "nounEntries": c["noun_entries"],
        "nounEntriesWithGender": c["noun_entries_with_gender"],
        "nounGenderPct": percent(c["noun_entries_with_gender"], c["noun_entries"]),
        "nounEntriesWithSingular": c["noun_entries_with_singular"],
        "nounEntriesWithPlural": c["noun_entries_with_plural"],
        "nounSingularPct": percent(c["noun_entries_with_singular"], c["noun_entries"]),
        "nounPluralPct": percent(c["noun_entries_with_plural"], c["noun_entries"]),
        "adjectiveEntries": c["adjective_entries"],
        "adjectiveEntriesWithAgreement": c["adjective_entries_with_agreement"],
        "verbEntries": c["verb_entries"],
        "verbEntriesWithAuxiliary": c["verb_entries_with_auxiliary"],
        "verbEntriesWithUsage": c["verb_entries_with_usage"],
        "entriesWithExpressions": c["entries_with_expressions"],
        "entriesWithExpressionsPct": percent(c["entries_with_expressions"], c["entries"]),
        "nounEntriesWithExpressions": c["noun_entries_with_expressions"],
        "nounEntriesWithExpressionsPct": percent(c["noun_entries_with_expressions"], c["noun_entries"]),
        "entriesWithGloss": c["entries_with_gloss"],
        "entriesWithGlossPct": percent(c["entries_with_gloss"], c["entries"]),
        "expressionsIncluded": c["expressions_included"],
    }
    return coverage, dict(c)


def attribution_markdown(manifest: dict[str, Any]) -> str:
    lines = [
        "# Beyond Correct · Dictionnaire français local — attribution",
        "",
        "Ce paquet contient des données dérivées du **Wiktionnaire francophone**.",
        "",
        "- Source lexicographique : [Wiktionnaire](https://fr.wiktionary.org/), contributeurs et contributrices.",
        "- Extraction structurée : [Kaikki.org / Wiktextract](https://kaikki.org/frwiktionary/rawdata.html).",
        "- Version de travail : " + manifest["version"] + ".",
        "- Version du dump frwiktionary : " + manifest["source"]["dumpDate"] + ".",
        "- Licence des données : [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) ; Wiktionnaire mentionne aussi la GFDL. Voir [la page de licence du Wiktionnaire](https://fr.wiktionary.org/wiki/Wiktionnaire:Licence).",
        "- Outil d’extraction : [Wiktextract](https://github.com/tatuylonen/wiktextract), code sous licence MIT (la licence MIT ne remplace pas la licence des données).",
        "- Licence du présent paquet dérivé : CC BY-SA 4.0, avec conservation des attributions ci-dessus.",
    ]
    ranking = manifest.get("rankingSource")
    if ranking:
        lines += [
            "",
            "## Classement des expressions",
            "",
            "- [Lexique " + ranking["version"] + "](https://www.lexique.org/), Boris New, Christophe Pallier et al., [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).",
            "- Empreinte SHA-256 de l’archive utilisée : `" + ranking["archiveSha256"] + "`.",
            "- Lexique sert uniquement à ordonner des expressions déjà attestées par Kaikki (`derived`) ; aucune fréquence et aucun mot provenant de Lexique seul ne sont publiés dans le dictionnaire.",
        ]
    lines += [
        "",
        "## Modifications",
        "",
        "Les données brutes de 6,6 Go n’ont pas été embarquées. Le script d’extraction :",
        "",
        "1. ne garde que les enregistrements français et les lemmes des catégories lexicales prises en charge ;",
        "2. écarte les formes fléchies ou alternatives (`form-of`, `alt-of`) ;",
        "3. normalise l’orthographe en Unicode NFC et plie apostrophes/espaces pour la recherche ;",
        "4. reprend le genre et les formes uniquement lorsqu’ils sont présents dans la source ;",
        "5. pour les noms uniquement, garde au plus six termes dérivés multi-mots contenant le lemme exact, sans en inventer ; les sections « derived » n’étant pas étiquetées par catégorie grammaticale, elles ne servent pas de collocations imposées aux verbes ou adjectifs ;",
        "6. garde la première glose uniquement lorsqu’elle est complète et fait au plus 80 caractères (sinon elle est omise, sans troncature) ;",
        "7. découpe le résultat en fichiers JSON gzip par lettre initiale.",
        "",
        "Le paquet n’est pas un fac-similé du Wiktionnaire. Le classement éventuel par fréquence porte sur les mots d’une expression attestée et ne constitue pas une mesure de fréquence de l’expression entière.",
        "",
    ]
    return "\n".join(lines)


def build(
    input_path: Path,
    output_dir: Path,
    report_path: Path | None,
    verify_hash: bool,
    lexique_path: Path | None,
) -> None:
    started = time.time()
    counters: Counter[str] = Counter()
    words: dict[str, list[dict[str, Any]]] = defaultdict(list)
    signatures: dict[str, set[str]] = defaultdict(set)
    line_count = 0

    raw_digest = sha256_file(input_path) if verify_hash else SOURCE_RAW_SHA256
    ranker = LexiqueRanker.from_path(lexique_path) if lexique_path else None
    release_version = SOURCE_VERSION + (f"+lexique-{LEXIQUE_VERSION}" if ranker else "")
    attribution = ATTRIBUTION
    if ranker:
        attribution += (
            " Classement des expressions : Lexique " + LEXIQUE_VERSION + " (New, Pallier et al.), "
            "CC BY-SA 4.0, utilisé uniquement pour ordonner des expressions déjà attestées par Kaikki."
        )

    with read_jsonl(input_path) as handle:
        for line in handle:
            if not line.strip():
                continue
            line_count += 1
            try:
                row = json.loads(line)
            except json.JSONDecodeError:
                counters["invalid_json_lines"] += 1
                continue
            if not isinstance(row, dict):
                counters["invalid_json_lines"] += 1
                continue
            if row.get("lang_code") == "fr":
                counters["french_rows"] += 1
            key, entry, _reason = extract_row(row, counters, ranker)
            if not key or entry is None:
                continue
            signature = json.dumps(entry, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
            if signature in signatures[key]:
                counters["duplicate_entries_removed"] += 1
                continue
            signatures[key].add(signature)
            words[key].append(entry)

    counters["source_lines"] = line_count
    counters["unique_words"] = len(words)
    counters["unique_entries"] = sum(len(entries) for entries in words.values())

    output_dir.mkdir(parents=True, exist_ok=True)
    for old in list(output_dir.glob("*.json.gz")) + list(output_dir.glob("*.json")):
        old.unlink()

    shard_groups: dict[str, dict[str, list[dict[str, Any]]]] = defaultdict(dict)
    for key in sorted(words):
        shard_groups[shard_letter(key)][key] = words[key]

    shards: dict[str, dict[str, Any]] = {}
    for letter in sorted(shard_groups):
        shard_words = shard_groups[letter]
        shard_doc = {
            "schemaVersion": SCHEMA_VERSION,
            "version": release_version,
            "words": shard_words,
        }
        payload = json.dumps(shard_doc, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
        path = output_dir / f"{letter}.json.gz"
        write_gzip(path, payload)
        shards[letter] = {
            "file": path.name,
            "words": len(shard_words),
            "entries": sum(len(entries) for entries in shard_words.values()),
            "uncompressedBytes": len(payload),
            "compressedBytes": path.stat().st_size,
        }

    kept_entries = counters["unique_entries"]
    coverage, output_counts = output_coverage(words)
    compressed_bytes = sum(item["compressedBytes"] for item in shards.values())
    uncompressed_bytes = sum(item["uncompressedBytes"] for item in shards.values())
    total_bytes = compressed_bytes

    manifest: dict[str, Any] = {
        "schemaVersion": SCHEMA_VERSION,
        "version": release_version,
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
            "rawGzipSha256": raw_digest,
            "wiktextractCommit": WIKTEXTRACT_COMMIT,
            "wikitextprocessorCommit": WIKTEXTPROCESSOR_COMMIT,
            "license": "Wiktionary data: CC BY-SA 4.0 / GFDL; Wiktextract code: MIT",
            "licenseUrl": LICENSE_URL,
            "wiktionaryLicenseUrl": WIKTIONARY_LICENSE_URL,
            "wiktextractUrl": WIKTEXTRACT_URL,
        },
        "rankingSource": ranker.metadata() if ranker else None,
        "attribution": attribution,
        "modifications": (
            "French lexical lemmas only; form-of/alt-of excluded; NFC lookup keys; "
            f"up to {MAX_EXPRESSIONS} multi-word derived forms for noun entries containing the exact token, "
            + ("frequency-ranked with Lexique 4.15 word frequencies among Kaikki-attested candidates; " if ranker else "shortest candidates in source order; ")
            + f"first gloss kept only when complete and at most {MAX_GLOSS_CHARS} characters; "
            "JSON split by initial letter and gzip-compressed."
        ),
        "shards": shards,
        "totalWords": counters["unique_words"],
        "totalEntries": kept_entries,
        "totalCompressedBytes": total_bytes,
        "totalUncompressedBytes": uncompressed_bytes,
        "coverage": coverage,
    }

    manifest_payload = json.dumps(manifest, ensure_ascii=False, indent=2, sort_keys=True) + "\n"
    manifest_path = output_dir / "manifest.json"
    manifest_path.write_text(manifest_payload, encoding="utf-8", newline="\n")
    attribution_path = output_dir / "ATTRIBUTION.md"
    attribution_path.write_text(attribution_markdown(manifest), encoding="utf-8", newline="\n")

    report: dict[str, Any] = {
        "generatedAt": manifest["generatedAt"],
        "input": {
            "path": str(input_path),
            "gzipBytes": input_path.stat().st_size,
            "gzipSha256": raw_digest,
        },
        "rankingSource": manifest["rankingSource"],
        "durationSeconds": round(time.time() - started, 2),
        "counts": dict(sorted(counters.items())),
        "outputCounts": output_counts,
        "sizes": {
            "shardCompressedBytes": compressed_bytes,
            "shardUncompressedBytes": uncompressed_bytes,
            "manifestBytes": manifest_path.stat().st_size,
            "attributionBytes": attribution_path.stat().st_size,
            "publishedBytesIncludingManifestAndAttribution": compressed_bytes
            + manifest_path.stat().st_size
            + attribution_path.stat().st_size,
        },
        "coverage": manifest["coverage"],
        "shards": shards,
    }
    if report_path:
        report_path.parent.mkdir(parents=True, exist_ok=True)
        report_path.write_text(
            json.dumps(report, ensure_ascii=False, indent=2, sort_keys=True) + "\n",
            encoding="utf-8",
            newline="\n",
        )

    print(json.dumps({
        "version": release_version,
        "words": counters["unique_words"],
        "entries": kept_entries,
        "compressedBytes": compressed_bytes,
        "uncompressedBytes": uncompressed_bytes,
        "manifestBytes": manifest_path.stat().st_size,
        "expressionsPct": manifest["coverage"]["entriesWithExpressionsPct"],
        "durationSeconds": report["durationSeconds"],
    }, ensure_ascii=False, indent=2))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--input", required=True, type=Path, help="raw Kaikki .jsonl or .jsonl.gz (streamed, never published)")
    parser.add_argument("--output", required=True, type=Path, help="output directory, e.g. public/dictionary/fr")
    parser.add_argument("--report", type=Path, default=None, help="optional extraction report JSON (outside the web bundle)")
    parser.add_argument("--lexique", type=Path, default=None, help="optional Lexique 4.15 .zip or TSV, used only to rank Kaikki-attested expressions; never published")
    parser.add_argument("--verify-hash", action="store_true", help="SHA-256-check the raw input against the pinned Kaikki release (adds a full pass)")
    args = parser.parse_args()
    if not args.input.is_file():
        parser.error(f"input file not found: {args.input}")
    if args.lexique and not args.lexique.is_file():
        parser.error(f"Lexique file not found: {args.lexique}")
    build(args.input, args.output, args.report, args.verify_hash, args.lexique)
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except BrokenPipeError:
        sys.exit(1)

# Beyond Correct

An AI-powered adaptive language learning platform featuring browser-based LLM inference, context-aware vocabulary exercises, and confidence-based mastery tracking.

## Local French dictionary (test page only)

The dictionary helper is wired into `lfm-test.html`. The formal French quiz now also uses the separate inflected-form index (while keeping its default model and API-key logic); the test page defaults to LFM2.5-1.2B.

- Data: filtered from Kaikki.org / Wiktextract (frwiktionary), with source-backed forms, gender, short glosses and noun expressions. Lexique 4.15 word frequencies are used only to order Kaikki-attested expressions.
- Published size: 350,400 lookup keys / 402,730 entries; 27 gzip shards, **9,200,721 bytes total including manifest and attribution**.
- Lookup: `src/dictionary.ts` loads only the requested initial-letter shard, uses NFC lookup keys and Cache Storage where available, and resolves assets relative to `document.baseURI` for GitHub Pages subpaths.
- Inflected forms: independent surface-first index in `public/forms/fr` (1,455,423 forms, 1,672,628 analyses, **9,948,646 bytes** including manifest/attribution; 27 gzip shards). `src/forms.ts` recognizes conjugations and gender/number agreement, preserves all competing lemmas, resolves by target lemma and flags group ambiguity. The test page and formal quiz now blank `prend` for a `prendre` question while keeping `prendre` in the answer dropdown and showing `prendre → prend` after submit. See [`docs/french-forms.md`](docs/french-forms.md).
- The test page now defaults to **LFM2.5-1.2B-Instruct**. Part of speech, gender, gloss and collocations are optional auxiliary hints. Prompts require concrete observable behavior, forbid the other target words of the same group, and use a conservative abstract-framing retry guard. After the sentence passes, a separate call generates the chosen Chinese or English translation/explanation.
- Latest bilingual CPU regression after inflected-form integration (LFM q4; not browser WebGPU): French 1/8 first-pass and 2/8 final, English 8/8 first-pass and final; 20/20 translations passed the mechanical language check. French failures were mostly the model replacing the target lemma with a synonym; the reference `prendre` prompt produced inflected `prend` on all six attempts and was blanked correctly (rejected only for being 5–7 words). Raw outputs are in `docs/lfm-bilingual-cpu-validation.json` and `docs/french-forms-model-smoke.json`.
- Earlier French-only/Qwen runs remain as historical files: `docs/lfm-cpu-validation.json`, `docs/lfm-cpu-validation-required-expression.json`, and `docs/qwen17-cpu-validation.json`.
- Extraction: `scripts/extract_french_dictionary.py` (Python standard library only, streams raw JSONL).
- Full source verification, licence notes, coverage, timings, validation results and limitations: [`docs/french-dictionary.md`](docs/french-dictionary.md).
- Tatoeba research: [`docs/tatoeba-feasibility.md`](docs/tatoeba-feasibility.md) quantifies English/Chinese translation coverage, CC BY 2.0 FR attribution duties, and the lexical-limit caveats. Re-run with `py -X utf8 scripts/analyze_tatoeba.py` after downloading the official exports into `.cache/tatoeba/`.
- Tatoeba example pool (now wired into formal French questions): 10,000 French lemmas, 8,738 with examples, 59,095 records in 25 gzip shards. Total size including metadata is 5,226,776 bytes. See [coverage and attribution](docs/tatoeba-pool.md). Run `py -X utf8 scripts/build_tatoeba_pool.py` then `npm.cmd run test:examples`.
- Vocabulary entries keep learner definitions verbatim from manual input, PDF, and image OCR. French questions prefer definition-matched Tatoeba examples, fall back to the existing form index when there is no definition or sense match, and never force a Chinese translation; a missing Chinese pair shows the original definition. See [`docs/vocabulary-definitions.md`](docs/vocabulary-definitions.md).
- English resources: Chinese UI now defaults to practising English and English/other UI defaults to French. English imports parse POS abbreviations, IPA and phrases; `public/forms/en` has 61,837 forms from ECDICT (MIT); `public/examples/en` has 11,068 words / 95,823 examples, 78,269 direct English→Chinese Tatoeba pairs and 9,387 Chinese-translated stored examples; `public/wordlists` contains Gaokao, CET-4, CET-6 and Kaoyan lists (3,674 / 3,837 / 5,396 / 4,801 words). See [`docs/english-resources.md`](docs/english-resources.md).

Reproduce checks and build from PowerShell:

```powershell
npm.cmd run test:dictionary
npm.cmd run test:forms
npm.cmd run test:examples
npm.cmd run test:vocabulary
npm.cmd run test:english
npm.cmd run report:dictionary
# optional CPU validations; these download model weights into .cache/transformers:
npm.cmd run report:bilingual-cpu
npm.cmd run report:lfm-cpu
npm.cmd run report:qwen17-cpu
npm.cmd run build
npm.cmd run lint
```

Raw dictionaries, model weights and the optional Lexique archive stay in the ignored `.cache/` directory and must not be committed. Static attribution is at `public/dictionary/fr/ATTRIBUTION.md`, `public/forms/fr/ATTRIBUTION.md`, and `public/examples/fr/ATTRIBUTION.md`.

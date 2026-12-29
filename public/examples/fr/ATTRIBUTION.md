# Tatoeba French example pool attribution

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
and selection statistics. Generated: 2026-12-29T00:48:08+00:00.

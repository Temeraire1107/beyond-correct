# Beyond Correct · Index des formes françaises — attribution

Ce paquet contient un index dérivé des données du **Wiktionnaire francophone**.

- Source : [Wiktionnaire](https://fr.wiktionary.org/), contributeurs et contributrices.
- Extraction structurée : [Kaikki.org / Wiktextract](https://kaikki.org/frwiktionary/rawdata.html).
- Version : kaikki-frwiktionary-2026-12-18-forms-v1.
- Dump frwiktionary : 2026-12-01 ; extraction Kaikki : 2026-12-18.
- Licence des données : [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) ; Wiktionnaire mentionne aussi la GFDL. Voir [la licence du Wiktionnaire](https://fr.wiktionary.org/wiki/Wiktionnaire:Licence).
- Outil : [Wiktextract](https://github.com/tatuylonen/wiktextract), code MIT (la licence MIT ne remplace pas celle des données).
- Licence du présent paquet dérivé : CC BY-SA 4.0, avec conservation des attributions.

## Modifications

1. Filtrage des enregistrements français de catégories `verbe`, `nom` et `adjectif`.
2. Extraction des formes simples à partir des tableaux de flexion et des pages `form-of` ; les formes composées multi-mots ne sont pas des clés.
3. Normalisation Unicode NFC, minuscules et apostrophes pour les clés de surface.
4. Conservation de toutes les analyses concurrentes (plusieurs lemmes, plusieurs catégories ou traits) sans choix arbitraire.
5. Ajout des variantes de participe passé en genre/nombre attestées par les pages `form-of`.
6. Compaction des traits en codes (`ind.pres.3s`, `part.past.f.s`, `adj.m.p`, …), puis découpage par première lettre et gzip.

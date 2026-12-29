# Beyond Correct · Dictionnaire français local — attribution

Ce paquet contient des données dérivées du **Wiktionnaire francophone**.

- Source lexicographique : [Wiktionnaire](https://fr.wiktionary.org/), contributeurs et contributrices.
- Extraction structurée : [Kaikki.org / Wiktextract](https://kaikki.org/frwiktionary/rawdata.html).
- Version de travail : kaikki-frwiktionary-2026-12-18+lexique-4.15.
- Version du dump frwiktionary : 2026-12-01.
- Licence des données : [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) ; Wiktionnaire mentionne aussi la GFDL. Voir [la page de licence du Wiktionnaire](https://fr.wiktionary.org/wiki/Wiktionnaire:Licence).
- Outil d’extraction : [Wiktextract](https://github.com/tatuylonen/wiktextract), code sous licence MIT (la licence MIT ne remplace pas la licence des données).
- Licence du présent paquet dérivé : CC BY-SA 4.0, avec conservation des attributions ci-dessus.

## Classement des expressions

- [Lexique 4.15](https://www.lexique.org/), Boris New, Christophe Pallier et al., [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
- Empreinte SHA-256 de l’archive utilisée : `4919964adc4e45ef17c93bdc816152bc8f0857e4c29654299b517e366fd93166`.
- Lexique sert uniquement à ordonner des expressions déjà attestées par Kaikki (`derived`) ; aucune fréquence et aucun mot provenant de Lexique seul ne sont publiés dans le dictionnaire.

## Modifications

Les données brutes de 6,6 Go n’ont pas été embarquées. Le script d’extraction :

1. ne garde que les enregistrements français et les lemmes des catégories lexicales prises en charge ;
2. écarte les formes fléchies ou alternatives (`form-of`, `alt-of`) ;
3. normalise l’orthographe en Unicode NFC et plie apostrophes/espaces pour la recherche ;
4. reprend le genre et les formes uniquement lorsqu’ils sont présents dans la source ;
5. pour les noms uniquement, garde au plus six termes dérivés multi-mots contenant le lemme exact, sans en inventer ; les sections « derived » n’étant pas étiquetées par catégorie grammaticale, elles ne servent pas de collocations imposées aux verbes ou adjectifs ;
6. garde la première glose uniquement lorsqu’elle est complète et fait au plus 80 caractères (sinon elle est omise, sans troncature) ;
7. découpe le résultat en fichiers JSON gzip par lettre initiale.

Le paquet n’est pas un fac-similé du Wiktionnaire. Le classement éventuel par fréquence porte sur les mots d’une expression attestée et ne constitue pas une mesure de fréquence de l’expression entière.

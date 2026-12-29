import assert from "node:assert/strict"
import { readFile, readdir, stat } from "node:fs/promises"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { gunzipSync } from "node:zlib"

import {
    DictionaryLoadError,
    FrenchDictionary,
    frenchDictionaryShardFor,
    normalizeFrenchLookup,
} from "../src/dictionary.ts"
import { buildFrenchDictionaryPrompt } from "../src/prompts/frenchDictionary.ts"
import { buildTestSentencePrompt, buildTranslationPrompt, concreteBehaviorInstructions } from "../src/prompts/testPrompts.ts"
import { checkGeneratedSentence, otherTargetWords } from "../src/sentenceCheck.ts"
import { checkGeneratedTranslation } from "../src/translationCheck.ts"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const dictionaryDir = resolve(root, "public/dictionary/fr")
const manifestUrl = "https://dictionary.test/dictionary/fr/"
let passed = 0

async function check(name, fn) {
    await fn()
    passed++
    console.log("PASS", name)
}

function makeLocalFetcher(counts = new Map()) {
    const fetcher = async (input) => {
        const url = new URL(String(input))
        assert.equal(url.origin, "https://dictionary.test")
        const prefix = "/dictionary/fr/"
        assert.ok(url.pathname.startsWith(prefix), `unexpected dictionary URL: ${url.href}`)
        const relative = decodeURIComponent(url.pathname.slice(prefix.length))
        assert.ok(!relative.includes("..") && !relative.startsWith("/"))
        counts.set(relative, (counts.get(relative) ?? 0) + 1)
        const bytes = await readFile(resolve(dictionaryDir, relative))
        return new Response(bytes, {
            status: 200,
            headers: { "content-type": relative.endsWith(".gz") ? "application/gzip" : "application/json" },
        })
    }
    return { fetcher, counts }
}

function countOccurrences(text, target) {
    const foldedText = text.normalize("NFC").replace(/[’‘‛ʼ′]/gu, "'")
    const foldedTarget = target.normalize("NFC").replace(/[’‘‛ʼ′]/gu, "'")
    const escaped = foldedTarget.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    return foldedText.match(new RegExp(`(?<![\\p{L}\\p{M}])${escaped}(?![\\p{L}\\p{M}])`, "giu"))?.length ?? 0
}

await check("normalisation NFC, casse, apostrophes et routage par lettre", () => {
    assert.equal(normalizeFrenchLookup("  Responsabilité  "), "responsabilité")
    assert.equal(normalizeFrenchLookup("E\u0301COLE"), "école")
    assert.equal(normalizeFrenchLookup("s’armer   de courage"), "s'armer de courage")
    assert.equal(normalizeFrenchLookup("s‘armer"), "s'armer")
    assert.equal(frenchDictionaryShardFor("Élan"), "e")
    assert.equal(frenchDictionaryShardFor("Ça"), "c")
    assert.equal(frenchDictionaryShardFor("À propos"), "a")
    assert.equal(frenchDictionaryShardFor("œuvre"), "_")
    assert.equal(frenchDictionaryShardFor("   "), "_")
    assert.notEqual(normalizeFrenchLookup("cote"), normalizeFrenchLookup("côté"))
})

await check("manifeste, tailles, totaux et intégrité de tous les fragments", async () => {
    const manifestBytes = await readFile(resolve(dictionaryDir, "manifest.json"))
    const manifest = JSON.parse(manifestBytes.toString("utf8"))
    assert.equal(manifest.schemaVersion, 1)
    assert.equal(manifest.language, "fr")
    assert.equal(manifest.version, "kaikki-frwiktionary-2026-12-18+lexique-4.15")
    assert.equal(manifest.sourceVersion, "kaikki-frwiktionary-2026-12-18")
    assert.equal(manifest.source.rawGzipBytes, 755477046)
    assert.equal(manifest.source.rawGzipSha256, "ae220d95994abb63b7d74746af3cf17533c1286ddb8e51dc743b699b3bc66951")
    assert.match(manifest.attribution, /Wiktionnaire/)
    assert.match(manifest.attribution, /CC BY-SA 4\.0/)
    assert.match(manifest.attribution, /Lexique 4\.15/)
    assert.equal(manifest.rankingSource.name, "Lexique")
    assert.equal(manifest.rankingSource.version, "4.15")
    assert.equal(manifest.rankingSource.license, "CC BY-SA 4.0")
    assert.equal(manifest.rankingSource.archiveSha256, "4919964adc4e45ef17c93bdc816152bc8f0857e4c29654299b517e366fd93166")
    assert.match(manifest.rankingSource.usedFor, /Ordering only/)

    const files = (await readdir(dictionaryDir)).sort()
    assert.deepEqual(files, [...Object.values(manifest.shards).map(s => s.file), "ATTRIBUTION.md", "manifest.json"].sort())

    let words = 0, entries = 0, compressed = 0, uncompressed = 0
    let entriesWithExpressions = 0, expressionCount = 0, glossCount = 0
    let nounEntries = 0, nounGender = 0
    for (const [letter, info] of Object.entries(manifest.shards)) {
        const bytes = await readFile(resolve(dictionaryDir, info.file))
        assert.equal(bytes.length, info.compressedBytes, `${letter}: compressed size`)
        compressed += bytes.length
        const raw = gunzipSync(bytes)
        assert.equal(raw.length, info.uncompressedBytes, `${letter}: uncompressed size`)
        uncompressed += raw.length
        const doc = JSON.parse(raw.toString("utf8"))
        assert.equal(doc.schemaVersion, 1)
        assert.equal(doc.version, manifest.version)
        assert.equal(Object.keys(doc.words).length, info.words, `${letter}: word count`)
        let shardEntries = 0
        for (const [key, list] of Object.entries(doc.words)) {
            words++
            assert.equal(normalizeFrenchLookup(key), key, `unnormalized key: ${key}`)
            assert.equal(frenchDictionaryShardFor(key), letter, `wrong shard for ${key}`)
            assert.ok(list.length > 0)
            for (const entry of list) {
                entries++
                shardEntries++
                assert.ok(typeof entry.pos === "string" && entry.pos.length > 0)
                if (entry.pos === "nom") {
                    nounEntries++
                    if (entry.gender) nounGender++
                }
                if (entry.gloss) {
                    glossCount++
                    assert.ok([...entry.gloss].length <= 80, `long gloss: ${key}`)
                    assert.ok(!entry.gloss.includes("\n"))
                }
                if (entry.expressions?.length) {
                    assert.equal(entry.pos, "nom", `expressions without a safe noun category: ${key}`)
                    assert.ok(entry.expressions.length <= 6)
                    entriesWithExpressions++
                    expressionCount += entry.expressions.length
                    for (const expression of entry.expressions) {
                        assert.match(expression, /\s/u)
                        assert.equal(countOccurrences(expression, key), 1, `expression target must occur exactly once: ${key}: ${expression}`)
                        for (const token of expression.normalize("NFC").toLowerCase().match(/\p{L}+/gu) ?? []) {
                            if (token.length === 1) assert.ok("aàydljmtsncœ".includes(token), `technical single-letter token in ${key}: ${expression}`)
                        }
                    }
                }
                if (entry.pos === "nom" && entry.singular) assert.ok(entry.singular.includes(key) || entry.singular.length > 0)
                if (entry.pos === "adjectif" && entry.agreement) {
                    assert.ok(Object.keys(entry.agreement).some(g => g === "masculin" || g === "féminin"))
                }
            }
        }
        assert.equal(shardEntries, info.entries, `${letter}: entry count`)
    }
    assert.equal(words, manifest.totalWords)
    assert.equal(entries, manifest.totalEntries)
    assert.equal(compressed, manifest.totalCompressedBytes)
    assert.equal(uncompressed, manifest.totalUncompressedBytes)
    assert.equal(manifest.coverage.entriesWithExpressions, entriesWithExpressions)
    assert.equal(manifest.coverage.expressionsIncluded, expressionCount)
    assert.equal(manifest.coverage.entriesWithGloss, glossCount)
    assert.equal(manifest.coverage.nounEntries, nounEntries)
    assert.equal(manifest.coverage.nounEntriesWithGender, nounGender)

    const attributionBytes = (await stat(resolve(dictionaryDir, "ATTRIBUTION.md"))).size
    const published = compressed + manifestBytes.length + attributionBytes
    assert.ok(published < 10_000_000, `published dictionary should stay under 10 MB, got ${published}`)
    assert.ok(compressed < 10_000_000)
    console.log(`  ${manifest.totalWords} mots, ${manifest.totalEntries} entrées, ${compressed} octets gzip, ${published} octets publiés`)
})

await check("les huit mots suivent le genre réel de la source", async () => {
    const { fetcher } = makeLocalFetcher()
    const dictionary = new FrenchDictionary({ baseUrl: manifestUrl, fetcher, useCacheStorage: false })
    const expected = {
        responsabilité: "féminin", dévouement: "masculin", patience: "féminin", gentillesse: "féminin",
        jalousie: "féminin", honnêteté: "féminin", confiance: "féminin", courage: "masculin",
    }
    for (const [word, gender] of Object.entries(expected)) {
        const result = await dictionary.lookup(word)
        assert.ok(result, `missing ${word}`)
        assert.equal(result.entries[0].pos, "nom")
        assert.equal(result.entries[0].gender, gender)
    }
    const courage = await dictionary.lookup("courage")
    assert.ok(courage.entries[0].expressions.includes("bon courage"))
    assert.ok(!courage.entries[0].expressions.includes("avoir du courage"))
    assert.ok(!courage.entries[0].expressions.includes("faire preuve de courage"))
    const dedicated = await dictionary.lookup("dévouement")
    assert.equal(dedicated.entries[0].expressions, undefined)
})

await check("mots-outils, homographes, verbes, adjectifs et formes composées", async () => {
    const { fetcher } = makeLocalFetcher()
    const dictionary = new FrenchDictionary({ baseUrl: manifestUrl, fetcher, useCacheStorage: false })

    const livre = await dictionary.lookup("livre")
    assert.deepEqual(livre.entries.slice(0, 2).map(e => [e.pos, e.gender]), [["nom", "masculin"], ["nom", "féminin"]])
    const pouvoir = await dictionary.lookup("pouvoir")
    assert.deepEqual(pouvoir.entries.slice(0, 2).map(e => e.pos), ["verbe", "nom"])
    assert.equal(pouvoir.entries[0].verb.transitive, true)
    assert.equal(pouvoir.entries[0].verb.auxiliary, "avoir")
    const aller = await dictionary.lookup("aller")
    assert.equal(aller.entries[0].verb.auxiliary, "être")
    const lire = await dictionary.lookup("lire")
    assert.equal(lire.entries[0].pos, "verbe")
    assert.equal(lire.entries[0].expressions, undefined)
    const beau = await dictionary.lookup("beau")
    assert.deepEqual(beau.entries.slice(0, 3).map(e => e.pos), ["adjectif", "adjectif", "nom"])
    assert.deepEqual(beau.entries[0].agreement.féminin.singulier, ["belle"])
    assert.ok(beau.entries[0].agreement.masculin.pluriel.includes("beaux"))
    const tour = await dictionary.lookup("tour")
    assert.ok(tour.entries.some(e => e.gender === "féminin"))
    assert.ok(tour.entries.some(e => e.gender === "masculin"))
    const oeuvre = await dictionary.lookup("œuvre")
    assert.ok(oeuvre, "œ doit être routé vers le fragment _")
    assert.equal(oeuvre.entries[0].pos, "nom")
    const souris = await dictionary.lookup("SOURIS".normalize("NFD"))
    assert.ok(souris)
    assert.equal(souris.word, "souris")
    assert.ok(souris.entries.some(e => e.pos === "adjectif"))
})

await check("chargement à la demande, déduplication mémoire et requêtes concurrentes", async () => {
    const { fetcher, counts } = makeLocalFetcher()
    const dictionary = new FrenchDictionary({ baseUrl: manifestUrl, fetcher, useCacheStorage: false })
    await dictionary.lookup("courage")
    assert.equal(counts.get("manifest.json"), 1)
    assert.equal(counts.get("c.json.gz"), 1)
    await dictionary.lookup("confiance")
    await dictionary.lookup("COURAGE".normalize("NFD"))
    assert.equal(counts.get("manifest.json"), 1)
    assert.equal(counts.get("c.json.gz"), 1)
    await dictionary.lookup("responsabilité".normalize("NFD"))
    assert.equal(counts.get("r.json.gz"), 1)
    assert.equal(await dictionary.lookup("couragezzzintrouvable"), null)
    assert.equal(counts.get("c.json.gz"), 1)

    const second = makeLocalFetcher()
    const concurrent = new FrenchDictionary({ baseUrl: manifestUrl, fetcher: second.fetcher, useCacheStorage: false })
    const [a, b, c] = await Promise.all([concurrent.lookup("courage"), concurrent.lookup("confiance"), concurrent.lookup("courage")])
    assert.ok(a && b && c)
    assert.equal(second.counts.get("manifest.json"), 1)
    assert.equal(second.counts.get("c.json.gz"), 1)
})

await check("résolution relative au document pour GitHub Pages /beyond-correct/", async () => {
    const originalDocument = globalThis.document
    globalThis.document = { baseURI: "https://pages.test/beyond-correct/lfm-test.html" }
    try {
        const seen = []
        const fetcher = async (input) => {
            const url = new URL(String(input))
            seen.push(url.href)
            const prefix = "/beyond-correct/dictionary/fr/"
            assert.ok(url.pathname.startsWith(prefix), `wrong Pages subpath: ${url.pathname}`)
            const relative = decodeURIComponent(url.pathname.slice(prefix.length))
            return new Response(await readFile(resolve(dictionaryDir, relative)), { status: 200 })
        }
        const dictionary = new FrenchDictionary({ fetcher, useCacheStorage: false })
        const result = await dictionary.lookup("courage")
        assert.ok(result)
        assert.ok(seen[0].startsWith("https://pages.test/beyond-correct/dictionary/fr/manifest.json"))
        assert.ok(seen[1].startsWith("https://pages.test/beyond-correct/dictionary/fr/c.json.gz?v="))
        assert.ok(!seen.some(url => /^https:\/\/pages\.test\/dictionary\//u.test(url)))
    } finally {
        if (originalDocument === undefined) delete globalThis.document
        else globalThis.document = originalDocument
    }
})

await check("Cache Storage simulé : un second onglet ne retélécharge pas le fragment", async () => {
    const store = new Map()
    const originalCaches = globalThis.caches
    globalThis.caches = {
        async open() {
            return {
                async match(key) {
                    const bytes = store.get(String(key))
                    return bytes ? new Response(bytes) : undefined
                },
                async put(key, response) {
                    store.set(String(key), new Uint8Array(await response.arrayBuffer()))
                },
            }
        },
    }
    try {
        const { fetcher, counts } = makeLocalFetcher()
        const first = new FrenchDictionary({ baseUrl: manifestUrl, fetcher })
        assert.ok(await first.lookup("courage"))
        assert.equal(counts.get("manifest.json"), 1)
        assert.equal(counts.get("c.json.gz"), 1)
            assert.ok([...store.keys()].some(key => key.includes("c.json.gz") && key.includes("v=kaikki-frwiktionary-2026-12-18")))

        const secondCounts = new Map()
        const secondFetcher = (input) => fetcher(input).then(response => {
            const path = new URL(String(input)).pathname.split("/").pop()
            secondCounts.set(path, (secondCounts.get(path) ?? 0) + 1)
            return response
        })
        const second = new FrenchDictionary({ baseUrl: manifestUrl, fetcher: secondFetcher })
        assert.ok(await second.lookup("courage"))
        assert.equal(secondCounts.get("manifest.json"), 1)
        assert.equal(secondCounts.get("c.json.gz"), undefined)
    } finally {
        if (originalCaches === undefined) delete globalThis.caches
        else globalThis.caches = originalCaches
    }
})

await check("erreur de chargement explicite, absence de résultat et repli possible", async () => {
    const failing = new FrenchDictionary({
        baseUrl: manifestUrl,
        fetcher: async () => new Response("absent", { status: 404 }),
        useCacheStorage: false,
    })
    await assert.rejects(() => failing.lookup("courage"), error => {
        assert.ok(error instanceof DictionaryLoadError)
        assert.equal(error.status, 404)
        return true
    })
    const { fetcher } = makeLocalFetcher()
    const dictionary = new FrenchDictionary({ baseUrl: manifestUrl, fetcher, useCacheStorage: false })
    assert.equal(buildFrenchDictionaryPrompt("courage", null), null)
    assert.equal(buildFrenchDictionaryPrompt("motinconnu", await dictionary.lookup("motinconnu")), null)
})

await check("prompt français ancré : catégorie, expressions facultatives et repli", async () => {
    const { fetcher } = makeLocalFetcher()
    const dictionary = new FrenchDictionary({ baseUrl: manifestUrl, fetcher, useCacheStorage: false })
    const courage = buildFrenchDictionaryPrompt("courage", await dictionary.lookup("courage"))
    assert.ok(courage)
    assert.match(courage.text, /^Mot : courage\nCatégorie : nom masculin\n/u)
    assert.ok(courage.expressions.length >= 2 && courage.expressions.length <= 3)
    assert.ok(courage.expressions.includes("bon courage"))
    for (const expression of courage.expressions) {
        assert.ok(courage.text.includes(`Expressions utiles (facultatif) : `))
        assert.ok(courage.text.includes(expression))
        assert.equal(countOccurrences(expression, "courage"), 1)
    }
    assert.match(courage.text, /8 à 15 mots/u)
    assert.match(courage.text, /Utilise exactement une fois le mot cible « courage » : sa forme de base ou une seule forme conjuguée\/accordée reconnue\./u)
    assert.match(courage.text, /Les expressions ci-dessus sont des suggestions facultatives, pas une obligation\./u)
    assert.match(courage.text, /Tu peux en utiliser une, t’en inspirer, ou écrire une autre phrase naturelle sans les employer\./u)
    assert.match(courage.text, /conjuguer ou accorder normalement les autres verbes et mots/u)
    assert.match(courage.text, /comme un nom ; ne l’utilise jamais comme un adverbe\. Ajoute devant lui un déterminant ou une préposition appropriés/u)
    assert.doesNotMatch(courage.text, /Choisis une seule|recopie-la exactement/u)
    assert.match(courage.text, /Fais comprendre le sens par une action ou un comportement concret et observable/u)
    assert.match(courage.text, /Ne donne pas de définition abstraite et évite les formules vagues/u)
    assert.match(courage.text, /Réponds uniquement par la phrase complète\./u)
    assert.ok(courage.gloss === undefined || courage.gloss.length <= 80)

    const avoided = buildFrenchDictionaryPrompt("jalousie", await dictionary.lookup("jalousie"), {
        avoidWords: ["jalousie", "courage", "patience", "courage"],
    })
    assert.ok(avoided)
    assert.match(avoided.text, /N’utilise aucun de ces autres mots cibles dans la phrase : « courage », « patience »\./u)
    assert.doesNotMatch(avoided.text, /autres mots cibles dans la phrase : [^\n]*« jalousie »/u)

    const devotion = buildFrenchDictionaryPrompt("dévouement", await dictionary.lookup("dévouement"))
    assert.ok(devotion)
    assert.match(devotion.text, /^Mot : dévouement\nCatégorie : nom masculin\n/u)
    assert.doesNotMatch(devotion.text, /Expressions utiles/u)
    assert.doesNotMatch(devotion.text, /suggestions facultatives/u)
    assert.deepEqual(devotion.expressions, [])

    const pouvoir = buildFrenchDictionaryPrompt("pouvoir", await dictionary.lookup("pouvoir"))
    assert.ok(pouvoir)
    assert.match(pouvoir.text, /Catégorie : verbe transitif/u)
    assert.match(pouvoir.text, /Tu peux conjuguer le verbe cible à un temps simple \(ou employer l’infinitif\), avec un sujet clair ; n’utilise qu’une seule forme de ce verbe et ne le répète pas\./u)
    assert.doesNotMatch(pouvoir.text, /Expressions utiles/u)
    assert.deepEqual(pouvoir.expressions, [])

    const beau = buildFrenchDictionaryPrompt("beau", await dictionary.lookup("beau"))
    assert.ok(beau)
    assert.match(beau.text, /Catégorie : adjectif/u)
    assert.deepEqual(beau.expressions, [])
    assert.match(beau.text, /Emploie le mot cible comme un adjectif se rapportant clairement à un nom\. Tu peux l’accorder en genre et en nombre/u)

    const differentCase = buildFrenchDictionaryPrompt("Courage", await dictionary.lookup("COURAGE"))
    assert.ok(differentCase)
    assert.match(differentCase.text, /^Mot : Courage\n/u)
    assert.match(differentCase.text, /Utilise exactement une fois le mot cible « Courage » : sa forme de base ou une seule forme conjuguée\/accordée reconnue\./u)
})

await check("contrôle mécanique : cible + phrase complète, aucune expression obligatoire", () => {
    const natural = checkGeneratedSentence("À un moment, la collègue a soudain montré une jalousie intense.", "jalousie", true)
    assert.equal(natural.passed, true, "une phrase naturelle sans expression imposée doit passer")
    assert.equal(natural.blankSentence, "À un moment, la collègue a soudain montré une _____ intense.")

    const inflectedVerb = checkGeneratedSentence("Elle a pris patience pendant que son fils répétait son exercice.", "patience", true)
    assert.equal(inflectedVerb.passed, true, "le verbe d’une collocation peut se conjuguer normalement")

    const noHintUsed = checkGeneratedSentence("Elle a ressenti une jalousie intense devant le succès de sa rivale.", "jalousie", true)
    assert.equal(noHintUsed.passed, true, "ne pas employer d’expression proposée ne doit pas faire échouer")

    const repeated = checkGeneratedSentence("La jalousie est une jalousie difficile à cacher dans ce groupe.", "jalousie", true)
    assert.equal(repeated.passed, false)
    assert.ok(repeated.reasons.includes("cible_2_fois"))

    const wrongSpelling = checkGeneratedSentence("Une amie sourit gentilesse pour apaiser un ami stressé.", "gentillesse", true)
    assert.equal(wrongSpelling.passed, false)
    assert.ok(wrongSpelling.reasons.includes("cible_0_fois"))

    const fragment = checkGeneratedSentence("Jalousie intense", "jalousie", true)
    assert.equal(fragment.passed, false)
    assert.ok(fragment.reasons.includes("longueur_2"))
    assert.ok(fragment.reasons.includes("phrase_incomplète_ou_multiple"))

    const apostrophe = checkGeneratedSentence("Aujourd’hui, elle explique la leçon avec beaucoup de patience à ses élèves.", "aujourd'hui", true)
    assert.equal(apostrophe.passed, true)

    const contaminated = checkGeneratedSentence("Elle a montré beaucoup de courage et de patience pendant la récupération.", "courage", true, ["patience", "jalousie"])
    assert.equal(contaminated.passed, false, "la phrase ne doit pas contenir un autre mot cible du groupe")
    assert.deepEqual(contaminated.otherTargetsFound, ["patience"])
    assert.ok(contaminated.reasons.includes("autres_mots_cibles:patience"))

    const cleanGroup = checkGeneratedSentence("Elle a montré beaucoup de courage et de patience pendant la récupération.", "courage", true, ["jalousie", "orgueil"])
    assert.equal(cleanGroup.passed, true)
    assert.deepEqual(cleanGroup.otherTargetsFound, [])

    assert.deepEqual(otherTargetWords("Courage", ["courage", "COURAGE", "patience", " Cœur "]), ["patience", "Cœur"])

    const abstractFrench = checkGeneratedSentence("La patience guidait ses choix face à la situation complexe.", "patience", true, [], true)
    assert.equal(abstractFrench.passed, false)
    assert.equal(abstractFrench.abstractFraming, true)
    assert.ok(abstractFrench.reasons.includes("cadrage_abstrait"))
    assert.equal(checkGeneratedSentence("La confiance guide sa décision dans la pièce.", "confiance", true, [], true).abstractFraming, true)
    const concreteFrench = checkGeneratedSentence("Elle range ses outils un par un avec patience avant de fermer l’atelier.", "patience", true, [], true)
    assert.equal(concreteFrench.passed, true)
    const abstractEnglish = checkGeneratedSentence("Curiosity represents the desire to learn new things every day.", "curiosity", false, [], true)
    assert.equal(abstractEnglish.passed, false)
    assert.ok(abstractEnglish.reasons.includes("cadrage_abstrait"))
    const concreteEnglish = checkGeneratedSentence("She opened every drawer to solve the puzzle out of curiosity.", "curiosity", false, [], true)
    assert.equal(concreteEnglish.passed, true)
})

await check("prompts génériques : comportement observable et autres cibles interdites", () => {
    const french = buildTestSentencePrompt("fr", "courage", ["jalousie", "courage", "patience", "courage"])
    assert.match(french, /^Mot cible : « courage »/u)
    assert.match(french, /N’utilise aucun de ces autres mots cibles dans la phrase : « jalousie », « patience »\./u)
    assert.match(french, /Fais comprendre le sens par une action ou un comportement concret et observable/u)
    assert.match(french, /Ne donne pas de définition abstraite et évite les formules vagues/u)
    assert.match(french, /Réponds uniquement par la phrase complète\./u)
    assert.doesNotMatch(french, /Décris une situation concrète de la vie quotidienne\./u)

    const english = buildTestSentencePrompt("en", "curiosity", ["ambition", "curiosity", "courage"])
    assert.match(english, /^Target word: "curiosity"/u)
    assert.match(english, /Do not use any of these other target words in the sentence: "ambition", "courage"\./u)
    assert.match(english, /Show the meaning through a concrete, observable action or behavior/u)
    assert.match(english, /Do not give an abstract definition/u)
    assert.match(english, /Use correct English grammar\./u)
    assert.equal(concreteBehaviorInstructions("fr").length, 5)
    assert.equal(concreteBehaviorInstructions("en").length, 5)
})

await check("traductions : prompts FR/EN vers ZH/EN et contrôles mécaniques", () => {
    const frToZh = buildTranslationPrompt("Il a eu du courage pour terminer la course.", "fr", "zh")
    assert.match(frToZh, /Traduis la phrase suivante en chinois simplifié naturel\./u)
    assert.match(frToZh, /Phrase : Il a eu du courage pour terminer la course\./u)
    const frToEn = buildTranslationPrompt("Elle a montré de la patience.", "fr", "en")
    assert.match(frToEn, /Traduis la phrase suivante en anglais naturel\./u)
    const enToZh = buildTranslationPrompt("She showed courage during the race.", "en", "zh")
    assert.match(enToZh, /Translate the following English sentence into natural Simplified Chinese\./u)
    const enToEn = buildTranslationPrompt("She showed courage during the race.", "en", "en")
    assert.match(enToEn, /Explain the meaning of the following English sentence in simpler English\./u)
    assert.doesNotMatch(enToEn, /Translate the following/u)

    assert.equal(checkGeneratedTranslation("他鼓起勇气完成了比赛。", "Il a eu du courage pour terminer la course.", "zh").passed, true)
    const wrongScript = checkGeneratedTranslation("He showed courage during the race.", "Il a eu du courage.", "zh")
    assert.equal(wrongScript.passed, false)
    assert.ok(wrongScript.reasons.includes("langue_cible_non_chinoise"))

    const identical = checkGeneratedTranslation("She showed courage during the race.", "She showed courage during the race.", "en")
    assert.equal(identical.passed, false)
    assert.ok(identical.reasons.includes("traduction_identique_a_la_phrase"))
    const empty = checkGeneratedTranslation("   ", "She showed courage during the race.", "en")
    assert.equal(empty.passed, false)
    assert.ok(empty.reasons.includes("traduction_vide"))
    const echoedInstruction = checkGeneratedTranslation("She maintained the meaning of the sentence, without adding any explanation or comment.", "La patience guidait ses choix.", "en")
    assert.equal(echoedInstruction.passed, false)
    assert.ok(echoedInstruction.reasons.includes("texte_d_instruction_dans_la_traduction"))
    assert.equal(checkGeneratedTranslation("She stayed brave even when the race became difficult.", "She showed courage during the race.", "en").passed, true)
})

await check("les prompts de mots polysémiques ne mélangent pas les expressions d’un autre homographe", async () => {
    const { fetcher } = makeLocalFetcher()
    const dictionary = new FrenchDictionary({ baseUrl: manifestUrl, fetcher, useCacheStorage: false })
    for (const word of ["livre", "tour", "souris", "cœur", "temps"]) {
        const result = await dictionary.lookup(word)
        assert.ok(result, `missing ${word}`)
        const prompt = buildFrenchDictionaryPrompt(word, result)
        assert.ok(prompt)
        const firstNounExpressions = result.entries[0].expressions ?? []
        assert.deepEqual(prompt.expressions, firstNounExpressions.slice(0, 3))
        assert.match(prompt.text, new RegExp(`Catégorie : ${result.entries[0].pos}(?: |\\n)`, "u"))
    }
})

console.log(`\n${passed} contrôles réussis.`)

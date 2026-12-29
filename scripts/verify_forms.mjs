import assert from "node:assert/strict"
import { readFile, readdir, stat } from "node:fs/promises"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { gunzipSync } from "node:zlib"

import {
    FormIndexLoadError,
    FrenchFormIndex,
    describeFrenchFormAnalyses,
    describeFrenchFormFeature,
    frenchFormShardFor,
    normalizeFrenchForm,
} from "../src/forms.ts"
import { checkGeneratedSentence, cleanGeneratedSentence } from "../src/sentenceCheck.ts"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const formsDir = resolve(root, "public/forms/fr")
const manifestUrl = "https://forms.test/forms/fr/"
let passed = 0
async function check(name, fn) { await fn(); passed++; console.log("PASS", name) }

function makeLocalFetcher(counts = new Map()) {
    const fetcher = async (input) => {
        const url = new URL(String(input))
        assert.equal(url.origin, "https://forms.test")
        const prefix = "/forms/fr/"
        assert.ok(url.pathname.startsWith(prefix), `unexpected forms URL: ${url.href}`)
        const relative = decodeURIComponent(url.pathname.slice(prefix.length))
        assert.ok(!relative.includes("..") && !relative.startsWith("/"))
        counts.set(relative, (counts.get(relative) ?? 0) + 1)
        return new Response(await readFile(resolve(formsDir, relative)), { status: 200 })
    }
    return { fetcher, counts }
}

await check("normalisation des clés et routage par lettre", () => {
    assert.equal(normalizeFrenchForm("  ÉTÉ  "), "été")
    assert.equal(normalizeFrenchForm("PREND"), "prend")
    assert.equal(frenchFormShardFor("Été"), "e")
    assert.equal(frenchFormShardFor("œuvre"), "_")
    assert.equal(frenchFormShardFor("prend"), "p")
    assert.match(describeFrenchFormFeature("ind.pres.3s"), /indicatif présent.*3e personne du singulier/u)
    assert.equal(describeFrenchFormFeature("part.past.f.s"), "participe passé féminin singulier")
    assert.equal(describeFrenchFormFeature("adj.m.p"), "adjectif masculin pluriel")
})

await check("manifest, toutes les analyses et quota sous 10 MB", async () => {
    const manifestBytes = await readFile(resolve(formsDir, "manifest.json"))
    const manifest = JSON.parse(manifestBytes.toString("utf8"))
    assert.equal(manifest.schemaVersion, 1)
    assert.equal(manifest.version, "kaikki-frwiktionary-2026-12-18-forms-v1")
    assert.equal(manifest.source.rawGzipBytes, 755477046)
    assert.equal(manifest.source.rawGzipSha256, "ae220d95994abb63b7d74746af3cf17533c1286ddb8e51dc743b699b3bc66951")
    assert.match(manifest.scope, /Single-token/u)
    assert.match(manifest.attribution, /CC BY-SA 4\.0/u)
    const files = (await readdir(formsDir)).sort()
    assert.deepEqual(files, [...Object.values(manifest.shards).map(s => s.file), "ATTRIBUTION.md", "manifest.json"].sort())
    let surfaces = 0, analyses = 0, featureCodes = 0, compressed = 0, uncompressed = 0
    for (const [letter, info] of Object.entries(manifest.shards)) {
        const bytes = await readFile(resolve(formsDir, info.file))
        assert.equal(bytes.length, info.compressedBytes)
        compressed += bytes.length
        const raw = gunzipSync(bytes)
        assert.equal(raw.length, info.uncompressedBytes)
        uncompressed += raw.length
        const doc = JSON.parse(raw.toString("utf8"))
        assert.equal(doc.schemaVersion, 1)
        assert.equal(doc.version, manifest.version)
        assert.equal(Object.keys(doc.forms).length, info.surfaces)
        let shardAnalyses = 0, shardCodes = 0
        for (const [surface, items] of Object.entries(doc.forms)) {
            surfaces++
            assert.equal(normalizeFrenchForm(surface), surface, `non-normalized surface: ${surface}`)
            assert.equal(frenchFormShardFor(surface), letter, `wrong shard for ${surface}`)
            assert.match(surface, /^[\p{L}\p{M}]+$/u, `not a single token: ${surface}`)
            assert.ok(items.length > 0)
            for (const item of items) {
                assert.equal(item.length, 3)
                assert.equal(normalizeFrenchForm(item[0]), item[0], `non-normalized lemma: ${item[0]}`)
                assert.ok(["v", "n", "a"].includes(item[1]))
                assert.ok(Array.isArray(item[2]) && item[2].length > 0)
                shardAnalyses++
                shardCodes += item[2].length
                for (const code of item[2]) assert.ok(["ind", "subj", "cond", "imp", "part", "inf", "ger", "nom", "adj"].includes(code.split(".")[0]), `bad code ${code}`)
            }
        }
        assert.equal(shardAnalyses, info.analyses)
        assert.equal(shardCodes, info.featureCodes)
        analyses += shardAnalyses
        featureCodes += shardCodes
    }
    assert.equal(surfaces, manifest.totalSurfaces)
    assert.equal(analyses, manifest.totalAnalyses)
    assert.equal(featureCodes, manifest.totalFeatureCodes)
    assert.equal(compressed, manifest.totalCompressedBytes)
    assert.equal(uncompressed, manifest.totalUncompressedBytes)
    const attributionBytes = (await stat(resolve(formsDir, "ATTRIBUTION.md"))).size
    const published = compressed + manifestBytes.length + attributionBytes
    assert.ok(published < 10_000_000, `form library should stay under 10 MB, got ${published}`)
    console.log(`  ${surfaces} formes, ${analyses} analyses, ${published} octets publiés, ${manifest.ambiguousSurfaces} surfaces ambiguës`)
})

await check("le cas de référence prendre → prend → prendre", async () => {
    const { fetcher } = makeLocalFetcher()
    const index = new FrenchFormIndex({ baseUrl: manifestUrl, fetcher, useCacheStorage: false })
    const direct = await index.lookup("prend")
    assert.ok(direct)
    assert.equal(direct.analyses.length, 1)
    const target = direct.analyses.find(a => a.lemma === "prendre" && a.pos === "verbe")
    assert.deepEqual(target.features, ["ind.pres.3s"])
    assert.match(describeFrenchFormAnalyses(direct.analyses), /verbe.*indicatif présent.*3e personne du singulier/u)

    const sentence = "Elle prend le bus chaque matin pour aller au travail."
    const found = await index.findMatches(sentence, "prendre")
    assert.equal(found.matches.length, 1)
    const match = found.matches[0]
    assert.equal(match.text, "prend")
    assert.equal(match.surface, "prend")
    assert.deepEqual(match.analyses.map(a => a.lemma), ["prendre"])
    assert.deepEqual(match.competingLemmas, [])
    assert.equal(sentence.slice(0, match.start) + "_____" + sentence.slice(match.end), "Elle _____ le bus chaque matin pour aller au travail.")
})

await check("le contrôle de phrase utilise la forme fléchie et signale les ambiguïtés/multiplicités", async () => {
    const { fetcher } = makeLocalFetcher()
    const index = new FrenchFormIndex({ baseUrl: manifestUrl, fetcher, useCacheStorage: false })
    const sentence = "Elle prend le bus chaque matin pour aller au travail."
    const resolved = await index.findMatches(sentence, "prendre", ["prendre", "courage"])
    const checked = checkGeneratedSentence(sentence, "prendre", true, [], true, resolved.matches)
    assert.equal(checked.passed, true)
    assert.equal(checked.matchedForm, "prend")
    assert.match(checked.matchedFormLabel, /indicatif présent.*3e personne du singulier/u)
    assert.equal(checked.blankSentence, "Elle _____ le bus chaque matin pour aller au travail.")

    const twice = await index.findMatches("Elle prend le bus et prend le métro chaque matin.", "prendre")
    assert.equal(twice.matches.length, 2)
    const rejectedTwice = checkGeneratedSentence("Elle prend le bus et prend le métro chaque matin.", "prendre", true, [], true, twice.matches)
    assert.equal(rejectedTwice.passed, false)
    assert.ok(rejectedTwice.reasons.includes("cible_2_fois"))

    const ambiguousSentence = "Je suis le chemin chaque matin pour aller au travail."
    const ambiguous = await index.findMatches(cleanGeneratedSentence(ambiguousSentence), "suivre", ["suivre", "être"])
    const rejectedAmbiguous = checkGeneratedSentence(ambiguousSentence, "suivre", true, [], true, ambiguous.matches)
    assert.equal(rejectedAmbiguous.passed, false)
    assert.ok(rejectedAmbiguous.reasons.includes("forme_ambiguë_dans_le_groupe"))

    const unambig = await index.findMatches(ambiguousSentence, "suivre", ["suivre"])
    assert.equal(checkGeneratedSentence(ambiguousSentence, "suivre", true, [], true, unambig.matches).passed, true)
})

await check("formes irrégulières, participes et accords (être, prendre, beau, grand, fil)", async () => {
    const { fetcher } = makeLocalFetcher()
    const index = new FrenchFormIndex({ baseUrl: manifestUrl, fetcher, useCacheStorage: false })
    const prendre = await index.findMatches("Elle a pris le bus et sa décision fut prise rapidement.", "prendre")
    assert.deepEqual(prendre.matches.map(m => m.surface), ["pris", "prise"])
    const pris = prendre.matches[0].analyses[0].features
    assert.ok(pris.includes("part.past"))
    assert.ok(pris.includes("part.past.m.s"))
    assert.ok(prendre.matches[1].analyses[0].features.includes("part.past.f.s"))

    const etre = await index.lookup("suis")
    assert.ok(etre)
    assert.ok(etre.analyses.some(a => a.lemma === "être" && a.features.includes("ind.pres.1s")))
    assert.ok(etre.analyses.some(a => a.lemma === "suivre" && a.features.includes("ind.pres.2s")))
    assert.ok(new Set(etre.analyses.map(a => a.lemma)).size >= 2, "suis doit conserver plusieurs lemmes")

    assert.ok((await index.lookup("été"))?.analyses.some(a => a.lemma === "être" && a.features.includes("part.past")))
    assert.deepEqual((await index.lookup("grande"))?.analyses.find(a => a.lemma === "grand")?.features, ["adj.f.s"])
    assert.ok((await index.lookup("belle"))?.analyses.some(a => a.lemma === "beau" && a.pos === "adjectif" && a.features.includes("adj.f.s")))
    const fils = await index.lookup("fils")
    assert.ok(fils.analyses.some(a => a.lemma === "fil" && a.pos === "nom" && a.features.includes("nom.m.p")))
    assert.ok(fils.analyses.some(a => a.lemma === "fils" && a.pos === "nom"))
    assert.ok((await index.lookup("ouverte"))?.analyses.some(a => a.lemma === "ouvrir" && a.features.includes("part.past.f.s")))
    assert.ok((await index.lookup("prises"))?.analyses.some(a => a.lemma === "prendre" && a.features.includes("part.past.f.p")))
})

await check("homographie : toutes les analyses sont conservées et l’ambiguïté de groupe est signalée", async () => {
    const { fetcher } = makeLocalFetcher()
    const index = new FrenchFormIndex({ baseUrl: manifestUrl, fetcher, useCacheStorage: false })
    const surface = await index.lookup("suis")
    assert.ok(surface)
    const lemmas = [...new Set(surface.analyses.map(a => a.lemma))]
    assert.ok(lemmas.includes("être"))
    assert.ok(lemmas.includes("suivre"))
    const sentence = "Je suis le chemin chaque matin pour aller au travail."
    const asSuivre = await index.findMatches(sentence, "suivre", ["suivre", "être"])
    assert.equal(asSuivre.matches.length, 1)
    assert.ok(asSuivre.matches[0].competingLemmas.includes("être"))
    assert.deepEqual(asSuivre.matches[0].ambiguousWithGroup, ["être"])
    const withoutCompetitor = await index.findMatches(sentence, "suivre", ["suivre"])
    assert.deepEqual(withoutCompetitor.matches[0].ambiguousWithGroup, [])
    assert.ok(withoutCompetitor.matches[0].analyses.every(a => a.lemma === "suivre"))
    const asEtre = await index.findMatches(sentence, "être")
    assert.equal(asEtre.matches.length, 1)
    assert.ok(asEtre.matches[0].analyses.some(a => a.features.includes("ind.pres.1s")))
})

await check("chargement par lettre de surface, déduplication et absence de téléchargement global", async () => {
    const { fetcher, counts } = makeLocalFetcher()
    const index = new FrenchFormIndex({ baseUrl: manifestUrl, fetcher, useCacheStorage: false })
    const found = await index.findMatches("Elle prend le bus chaque matin pour aller au travail.", "prendre")
    assert.equal(found.matches.length, 1)
    assert.equal(counts.get("manifest.json"), 1)
    assert.equal(counts.get("p.json.gz"), 1)
    const initialKeys = [...counts.keys()].filter(k => k.endsWith(".json.gz")).sort()
    assert.deepEqual(initialKeys, ["a.json.gz", "b.json.gz", "c.json.gz", "e.json.gz", "l.json.gz", "m.json.gz", "p.json.gz", "t.json.gz"], "seules les lettres présentes dans la phrase doivent être chargées")
    await index.findMatches("Elle a pris le bus.", "prendre")
    assert.equal(counts.get("p.json.gz"), 1)
    const invalid = await index.lookup("deux mots")
    assert.equal(invalid, null)
    const missing = await index.lookup("zzzzintrouvable")
    assert.equal(missing, null)
    assert.equal(counts.get("z.json.gz"), 1)
})

await check("résolution relative pour GitHub Pages et erreur explicite", async () => {
    const originalDocument = globalThis.document
    globalThis.document = { baseURI: "https://pages.test/beyond-correct/lfm-test.html" }
    try {
        const seen = []
        const fetcher = async (input) => {
            const url = new URL(String(input))
            seen.push(url.href)
            const prefix = "/beyond-correct/forms/fr/"
            assert.ok(url.pathname.startsWith(prefix), `wrong Pages subpath: ${url.pathname}`)
            return new Response(await readFile(resolve(formsDir, decodeURIComponent(url.pathname.slice(prefix.length)))), { status: 200 })
        }
        const index = new FrenchFormIndex({ fetcher, useCacheStorage: false })
        assert.ok(await index.lookup("prend"))
        assert.ok(seen[0].startsWith("https://pages.test/beyond-correct/forms/fr/manifest.json"))
        assert.ok(seen[1].startsWith("https://pages.test/beyond-correct/forms/fr/p.json.gz?v="))
        assert.ok(!seen.some(url => url.startsWith("https://pages.test/forms/")))
    } finally {
        if (originalDocument === undefined) delete globalThis.document
        else globalThis.document = originalDocument
    }
    const failing = new FrenchFormIndex({ baseUrl: manifestUrl, fetcher: async () => new Response("gone", { status: 404 }), useCacheStorage: false })
    await assert.rejects(() => failing.lookup("prend"), error => {
        assert.ok(error instanceof FormIndexLoadError)
        assert.equal(error.status, 404)
        return true
    })
})

console.log(`\n${passed} contrôles de formes réunis.`)

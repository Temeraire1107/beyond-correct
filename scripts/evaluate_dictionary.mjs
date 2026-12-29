/**
 * Deterministic dictionary-only evaluation.
 *
 * This measures lookup/coverage and local file-backed query latency. It does
 * not measure browser network time or model generation quality; those are
 * reported separately by lfm-test.html and must not be inferred from these
 * format/coverage numbers.
 */
import { readFile, writeFile } from "node:fs/promises"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { FrenchDictionary } from "../src/dictionary.ts"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const dictionaryDir = resolve(root, "public/dictionary/fr")
const outputPath = resolve(root, "docs/french-dictionary-evaluation.json")
const manifestUrl = "https://dictionary.test/dictionary/fr/"
const SEED = 20261228
const PER_CATEGORY = 8

const benchmarkWords = [
    "responsabilité", "dévouement", "patience", "gentillesse",
    "jalousie", "honnêteté", "confiance", "courage",
]

// A curated pool of ordinary words, NOT chosen from the published shards.
// The seeded draw is reproducible and is independent from the eight target
// words above. It is a small validation set, not a frequency-stratified corpus.
const pools = {
    noms: [
        "maison", "école", "enfant", "voiture", "jardin", "musique", "boulanger", "fenêtre",
        "fromage", "oiseau", "médecin", "bonheur", "rivière", "cadeau", "voyage", "cuisine",
        "montagne", "chien", "chat", "table", "chaise", "pain", "eau", "ville", "village",
        "matin", "soirée", "famille", "ami", "soleil", "pluie", "neige", "route", "pont",
        "arbre", "fleur", "couleur", "silence",
    ],
    verbes: [
        "manger", "courir", "écrire", "comprendre", "choisir", "réussir", "devenir", "prendre",
        "laisser", "ouvrir", "fermer", "parler", "regarder", "écouter", "travailler", "habiter",
        "voyager", "acheter", "donner", "trouver", "aimer", "finir", "partir", "venir", "voir",
        "dire", "faire", "boire", "dormir", "lire", "tenir", "mettre", "connaître", "vivre",
        "croire", "attendre",
    ],
    adjectifs: [
        "heureux", "petit", "rapide", "difficile", "ancien", "rouge", "gentil", "calme",
        "nouveau", "content", "triste", "grand", "beau", "jeune", "vieux", "facile", "lent",
        "fort", "faible", "propre", "chaud", "froid", "clair", "sombre", "pauvre", "riche",
        "simple", "utile", "important", "possible", "premier", "dernier", "bon", "mauvais",
        "joli", "drôle", "sérieux", "curieux",
    ],
    polysemiques: [
        "livre", "tour", "souris", "feuille", "glace", "banque", "voler", "lumière", "temps",
        "pièce", "café", "langue", "carte", "note", "avocat", "pouvoir", "devoir", "être",
        "avoir", "faire", "compte", "somme", "cher", "manche", "bouton", "orange", "rose",
        "mousse", "poste", "bureau", "ordre", "service", "clé",
    ],
}

function mulberry32(seed) {
    let state = seed >>> 0
    return () => {
        state = (state + 0x6D2B79F5) >>> 0
        let value = state
        value = Math.imul(value ^ (value >>> 15), value | 1)
        value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
        return ((value ^ (value >>> 14)) >>> 0) / 4294967296
    }
}

function seededSample(pool, count, random) {
    const copy = [...pool]
    for (let i = copy.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1))
        ;[copy[i], copy[j]] = [copy[j], copy[i]]
    }
    return copy.slice(0, count)
}

function makeLocalFetcher() {
    return async (input) => {
        const url = new URL(String(input))
        const prefix = "/dictionary/fr/"
        if (url.origin !== "https://dictionary.test" || !url.pathname.startsWith(prefix)) {
            throw new Error(`unexpected URL ${url.href}`)
        }
        const relative = decodeURIComponent(url.pathname.slice(prefix.length))
        if (relative.includes("..") || relative.startsWith("/")) throw new Error(`unsafe path ${relative}`)
        return new Response(await readFile(resolve(dictionaryDir, relative)), {
            status: 200,
            headers: { "content-type": relative.endsWith(".gz") ? "application/gzip" : "application/json" },
        })
    }
}

function percentage(numerator, denominator) {
    return denominator ? Number(((100 * numerator) / denominator).toFixed(2)) : 0
}

function median(values) {
    const sorted = [...values].sort((a, b) => a - b)
    if (!sorted.length) return 0
    const middle = Math.floor(sorted.length / 2)
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

function percentile(values, fraction) {
    const sorted = [...values].sort((a, b) => a - b)
    if (!sorted.length) return 0
    return sorted[Math.min(sorted.length - 1, Math.floor(fraction * sorted.length))]
}

function summarize(records) {
    const hits = records.filter(record => record.result)
    const entries = hits.flatMap(record => record.result.entries)
    const nouns = entries.filter(entry => entry.pos === "nom")
    const withExpressions = entries.filter(entry => entry.expressions?.length)
    const positions = [...new Set(entries.map(entry => entry.pos))].sort()
    const posCounts = {}
    for (const entry of entries) posCounts[entry.pos] = (posCounts[entry.pos] ?? 0) + 1
    return {
        requestedWords: records.length,
        hitWords: hits.length,
        hitRatePct: percentage(hits.length, records.length),
        entries: entries.length,
        wordsWithPos: hits.filter(record => record.result.entries.some(entry => entry.pos)).length,
        posCoveragePct: percentage(hits.filter(record => record.result.entries.some(entry => entry.pos)).length, hits.length),
        entriesWithPosPct: percentage(entries.filter(entry => entry.pos).length, entries.length),
        positions,
        posCounts,
        nounEntries: nouns.length,
        nounEntriesWithGender: nouns.filter(entry => entry.gender).length,
        nounGenderCoveragePct: percentage(nouns.filter(entry => entry.gender).length, nouns.length),
        entriesWithExpressions: withExpressions.length,
        expressionEntryCoveragePct: percentage(withExpressions.length, entries.length),
        wordsWithExpressions: hits.filter(record => record.result.entries.some(entry => entry.expressions?.length)).length,
        expressionWordCoveragePct: percentage(hits.filter(record => record.result.entries.some(entry => entry.expressions?.length)).length, hits.length),
        entriesWithGloss: entries.filter(entry => entry.gloss).length,
        glossEntryCoveragePct: percentage(entries.filter(entry => entry.gloss).length, entries.length),
    }
}

async function evaluateGroup(dictionary, words) {
    const records = []
    for (const word of words) {
        const start = performance.now()
        const result = await dictionary.lookup(word)
        const lookupMs = performance.now() - start
        records.push({
            word,
            hit: Boolean(result),
            lookupMs: Number(lookupMs.toFixed(3)),
            result,
            summary: result ? {
                entries: result.entries.length,
                pos: result.entries.map(entry => entry.pos),
                genders: result.entries.filter(entry => entry.gender).map(entry => entry.gender),
                expressions: result.entries.flatMap(entry => entry.expressions ?? []).slice(0, 8),
                gloss: result.entries[0].gloss ?? null,
            } : null,
        })
    }
    return records
}

const random = mulberry32(SEED)
const sampled = {}
for (const [category, pool] of Object.entries(pools)) {
    sampled[category] = seededSample(pool, PER_CATEGORY, random)
}

const dictionary = new FrenchDictionary({ baseUrl: manifestUrl, fetcher: makeLocalFetcher(), useCacheStorage: false })

const benchmarkRecords = await evaluateGroup(dictionary, benchmarkWords)
const sampledRecords = Object.fromEntries(
    await Promise.all(Object.entries(sampled).map(async ([category, words]) => [category, await evaluateGroup(dictionary, words)])),
)

const firstPassAll = [...benchmarkRecords, ...Object.values(sampledRecords).flat()]
const warmTimes = []
for (const record of firstPassAll) {
    const start = performance.now()
    const result = await dictionary.lookup(record.word)
    warmTimes.push(performance.now() - start)
    if (!result !== !record.result) throw new Error(`inconsistent lookup for ${record.word}`)
}

// A fresh instance loads manifest + the initial shard, so this includes file
// I/O, gzip decompression and JSON parsing, but no real network/browser cost.
const freshColdTimes = []
for (let i = 0; i < 5; i++) {
    const fresh = new FrenchDictionary({ baseUrl: manifestUrl, fetcher: makeLocalFetcher(), useCacheStorage: false })
    const start = performance.now()
    const result = await fresh.lookup("responsabilité")
    freshColdTimes.push(performance.now() - start)
    if (!result) throw new Error("cold lookup failed")
}

const manifest = JSON.parse(await readFile(resolve(dictionaryDir, "manifest.json"), "utf8"))
const extractionReport = JSON.parse(await readFile(resolve(root, "docs/french-dictionary-report.json"), "utf8"))
const allFirstTimes = firstPassAll.map(record => record.lookupMs)

function publicRecords(records) {
    return records.map(({ result: _result, ...record }) => record)
}

const report = {
    generatedAt: new Date().toISOString(),
    note: "Dictionary/coverage and local file-backed lookup timing only. No model was run by this script; generation pass rates and grammar/semantic quality are not claimed here.",
    sampling: {
        seed: SEED,
        method: "Mulberry32 seeded Fisher-Yates shuffle of a curated common-word pool, 8 words per category; fixed eight user words are reported separately.",
        pools,
        selected: sampled,
    },
    summary: {
        benchmarkEight: summarize(benchmarkRecords),
        sampledByCategory: Object.fromEntries(Object.entries(sampledRecords).map(([category, records]) => [category, summarize(records)])),
        sampledAll: summarize(Object.values(sampledRecords).flat()),
        allFirstPass: summarize(firstPassAll),
    },
    timingMs: {
        environment: `Node ${process.version}; Windows; injected in-process file fetcher; no browser/network`,
        firstPassSharedInstance: {
            total: Number(allFirstTimes.reduce((sum, value) => sum + value, 0).toFixed(3)),
            mean: Number((allFirstTimes.reduce((sum, value) => sum + value, 0) / allFirstTimes.length).toFixed(3)),
            median: Number(median(allFirstTimes).toFixed(3)),
            p95: Number(percentile(allFirstTimes, 0.95).toFixed(3)),
            max: Math.max(...allFirstTimes),
        },
        warmSharedInstance: {
            mean: Number((warmTimes.reduce((sum, value) => sum + value, 0) / warmTimes.length).toFixed(3)),
            median: Number(median(warmTimes).toFixed(3)),
            p95: Number(percentile(warmTimes, 0.95).toFixed(3)),
        },
        freshInstanceSingleColdLookup: {
            runsMs: freshColdTimes.map(value => Number(value.toFixed(3))),
            medianMs: Number(median(freshColdTimes).toFixed(3)),
        },
    },
    sizes: {
        rawKaikkiGzipBytes: manifest.source.rawGzipBytes,
        rawKaikkiGzipMiB: Number((manifest.source.rawGzipBytes / 1048576).toFixed(2)),
        rawKaikkiGzipSha256: manifest.source.rawGzipSha256,
        publishedShardGzipBytes: manifest.totalCompressedBytes,
        publishedShardGzipMB: Number((manifest.totalCompressedBytes / 1_000_000).toFixed(2)),
        publishedShardUncompressedBytes: manifest.totalUncompressedBytes,
        manifestBytes: extractionReport.sizes.manifestBytes,
        attributionBytes: extractionReport.sizes.attributionBytes,
        totalPublishedBytesIncludingManifestAndAttribution: extractionReport.sizes.publishedBytesIncludingManifestAndAttribution,
    },
    rankingSource: manifest.rankingSource,
    dictionaryCoverage: manifest.coverage,
    benchmarkEight: publicRecords(benchmarkRecords),
    sampledWords: Object.fromEntries(Object.entries(sampledRecords).map(([category, records]) => [category, publicRecords(records)])),
}

await writeFile(outputPath, JSON.stringify(report, null, 2) + "\n", "utf8")

const summary = report.summary
console.log(JSON.stringify({
    output: outputPath,
    benchmarkEight: summary.benchmarkEight,
    sampledAll: summary.sampledAll,
    timingMs: report.timingMs,
    publishedGzipBytes: manifest.totalCompressedBytes,
    publishedTotalBytes: report.sizes.totalPublishedBytesIncludingManifestAndAttribution,
}, null, 2))

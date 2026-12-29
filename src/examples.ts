/**
 * On-demand Tatoeba example-sentence pool (French).
 *
 * The pool is built offline from official Tatoeba exports. At runtime this
 * module loads only the initial-letter shard for the target lemma. When the
 * learner supplied a definition, candidates whose existing translations/source
 * overlap it are preferred. Ambiguous inflections require translation evidence.
 * No translation API or model is called for
 * a pool example, and a missing Chinese translation is represented by leaving
 * Question.translation undefined (the caller may then show the learner's own
 * definition).
 */

import {
    describeFrenchFormAnalyses, frenchFormShardFor, getFrenchFormIndex, normalizeFrenchLemma,
    type FrenchFormIndex,
} from "./forms.ts"
import type { ExampleAttribution, Question } from "./types.ts"

export const FRENCH_EXAMPLES_SCHEMA_VERSION = 1
export const FRENCH_EXAMPLES_CACHE = "beyond-correct-french-examples-v1"
const DEFAULT_EXAMPLES_BASE = "examples/fr/"

export interface TatoebaSentence {
    id: number
    text: string
    author: string | null
    url: string
    tags: string[]
}

export interface TatoebaTranslation extends TatoebaSentence {}

export interface TatoebaExample {
    source: TatoebaSentence
    translations: {
        /** Present for the French pool; optional for the English pool (source is English). */
        eng?: TatoebaTranslation
        cmn?: TatoebaTranslation
    }
}

export interface TatoebaWordEntry {
    rank: number
    pos: string
    freqLemme: number
    examples: TatoebaExample[]
}

interface FrenchExamplesShardInfo {
    file: string
    words: number
    examples: number
    uncompressedBytes: number
    compressedBytes: number
}

export interface FrenchExamplesManifest {
    schemaVersion: number
    version: string
    language: "fr"
    shards: Record<string, FrenchExamplesShardInfo>
    [key: string]: unknown
}

interface FrenchExamplesShard {
    schemaVersion: number
    version: string
    words: Record<string, TatoebaWordEntry>
}

export type ExamplesFetcher = (input: string | URL, init?: RequestInit) => Promise<Response>

export interface FrenchExampleIndexOptions {
    baseUrl?: string | URL
    fetcher?: ExamplesFetcher
    cacheName?: string
    useCacheStorage?: boolean
}

export class ExampleIndexLoadError extends Error {
    readonly url: string
    readonly status: number | undefined

    constructor(message: string, url: string, status?: number) {
        super(message)
        this.name = "ExampleIndexLoadError"
        this.url = url
        this.status = status
    }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value)
}

function parseManifest(value: unknown, url: string): FrenchExamplesManifest {
    if (!isRecord(value)
        || value.schemaVersion !== FRENCH_EXAMPLES_SCHEMA_VERSION
        || typeof value.version !== "string" || !value.version
        || !isRecord(value.shards)) {
        throw new ExampleIndexLoadError("Invalid French example-index manifest", url)
    }
    return value as unknown as FrenchExamplesManifest
}

async function decodeGzipBytes(response: Response, url: string): Promise<string> {
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.length < 2) throw new ExampleIndexLoadError("Empty French example shard", url)
    if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return new TextDecoder().decode(bytes)
    if (typeof DecompressionStream === "undefined") {
        throw new ExampleIndexLoadError("This browser cannot decompress example shards", url)
    }
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))
    return new Response(stream).text()
}

export class FrenchExampleIndex {
    private readonly baseUrl: string | URL | undefined
    private readonly fetcher: ExamplesFetcher
    private readonly cacheName: string
    private readonly useCacheStorage: boolean
    private readonly manifestPromises = new Map<string, Promise<FrenchExamplesManifest>>()
    private readonly memoryShards = new Map<string, FrenchExamplesShard>()
    private readonly shardPromises = new Map<string, Promise<FrenchExamplesShard>>()
    private cachePromise: Promise<Cache | null> | undefined
    private resolvedBase: URL | undefined

    constructor(options: FrenchExampleIndexOptions = {}) {
        this.baseUrl = options.baseUrl
        this.fetcher = options.fetcher ?? ((input, init) => globalThis.fetch(input, init))
        this.cacheName = options.cacheName ?? FRENCH_EXAMPLES_CACHE
        this.useCacheStorage = options.useCacheStorage ?? true
    }

    clearMemoryCache(): void {
        this.manifestPromises.clear()
        this.memoryShards.clear()
        this.shardPromises.clear()
    }

    private getBaseUrl(): URL {
        if (this.resolvedBase) return this.resolvedBase
        const documentBase = typeof document === "undefined" ? "http://localhost/" : document.baseURI
        const base = new URL(this.baseUrl ?? DEFAULT_EXAMPLES_BASE, documentBase)
        if (!base.pathname.endsWith("/")) base.pathname += "/"
        this.resolvedBase = base
        return base
    }

    private loadManifest(base: URL): Promise<FrenchExamplesManifest> {
        const url = new URL("manifest.json", base)
        const existing = this.manifestPromises.get(url.href)
        if (existing) return existing
        const promise = (async () => {
            const response = await this.fetcher(url.href, { cache: "no-cache", credentials: "same-origin" })
            if (!response.ok) throw new ExampleIndexLoadError(`Example-index manifest request failed (${response.status})`, url.href, response.status)
            return parseManifest(await response.json(), url.href)
        })()
        this.manifestPromises.set(url.href, promise)
        void promise.catch(() => this.manifestPromises.delete(url.href))
        return promise
    }

    private async openCache(): Promise<Cache | null> {
        if (!this.useCacheStorage || typeof caches === "undefined") return null
        if (!this.cachePromise) this.cachePromise = caches.open(this.cacheName).catch(() => null)
        return this.cachePromise
    }

    private async fetchShardResponse(url: URL): Promise<Response> {
        const cache = await this.openCache()
        if (cache) {
            try {
                const hit = await cache.match(url.href)
                if (hit) return hit
            } catch {
                // Cache Storage is optional.
            }
        }
        const response = await this.fetcher(url.href, { credentials: "same-origin" })
        if (!response.ok) throw new ExampleIndexLoadError(`Example-index shard request failed (${response.status})`, url.href, response.status)
        if (cache) {
            try { await cache.put(url.href, response.clone()) } catch { /* allow uncached lookup */ }
        }
        return response
    }

    private loadShard(base: URL, key: string, manifest: FrenchExamplesManifest): Promise<FrenchExamplesShard> {
        const memory = this.memoryShards.get(key)
        if (memory) return Promise.resolve(memory)
        const pending = this.shardPromises.get(key)
        if (pending) return pending
        const info = manifest.shards[key]
        if (!info) return Promise.reject(new ExampleIndexLoadError(`Missing example shard: ${key}`, new URL("manifest.json", base).href))
        const url = new URL(info.file, base)
        url.searchParams.set("v", manifest.version)
        const promise = (async () => {
            const response = await this.fetchShardResponse(url)
            const text = await decodeGzipBytes(response, url.href)
            let parsed: unknown
            try { parsed = JSON.parse(text) } catch { throw new ExampleIndexLoadError("French example shard is not valid JSON", url.href) }
            if (!isRecord(parsed) || parsed.schemaVersion !== FRENCH_EXAMPLES_SCHEMA_VERSION
                || parsed.version !== manifest.version || !isRecord(parsed.words)) {
                throw new ExampleIndexLoadError("Invalid French example shard", url.href)
            }
            const shard = parsed as unknown as FrenchExamplesShard
            this.memoryShards.set(key, shard)
            return shard
        })()
        this.shardPromises.set(key, promise)
        void promise.catch(() => this.shardPromises.delete(key))
        return promise
    }

    /** Return one lemma's ranked pool entry, or null if the lemma is not in the pool. */
    async lookup(word: string): Promise<TatoebaWordEntry | null> {
        const key = normalizeFrenchLemma(word)
        if (!key) return null
        const base = this.getBaseUrl()
        const manifest = await this.loadManifest(base)
        const lookupKey = async (candidate: string): Promise<TatoebaWordEntry | null> => {
            const letter = frenchFormShardFor(candidate)
            if (!manifest.shards[letter]) return null
            const shard = await this.loadShard(base, letter, manifest)
            return shard.words[candidate] ?? null
        }
        const direct = await lookupKey(key)
        if (direct) return direct
        const folded = foldLigatures(key)
        return folded === key ? null : lookupKey(folded)
    }
}

let defaultExampleIndex: FrenchExampleIndex | undefined

export function getFrenchExampleIndex(): FrenchExampleIndex {
    defaultExampleIndex ??= new FrenchExampleIndex()
    return defaultExampleIndex
}

const HAN_RUN = /\p{Script=Han}+/gu
const LATIN_RUN = /\p{L}+/gu
const HAN_TEST = /\p{Script=Han}/u
const STOP_WORDS = new Set([
    "the", "and", "but", "for", "with", "from", "into", "onto", "about", "over", "under", "this", "that",
    "these", "those", "there", "here", "they", "them", "their", "she", "her", "his", "him", "you", "your",
    "have", "has", "had", "are", "was", "were", "been", "being", "will", "would", "could", "should", "can",
    "not", "but", "all", "any", "its", "it", "is", "be", "to", "of", "in", "on", "at", "as", "or", "by",
    "les", "des", "une", "dans", "sur", "pour", "par", "avec", "sans", "aux", "est", "sont", "être", "avoir",
    "qui", "que", "dont", "où", "ses", "son", "sa", "leur", "leurs", "nous", "vous", "ils", "elles",
])
// A few grammatical characters are too common to be useful evidence on their
// own; content characters remain useful for one-character definitions such as
// 左/跑 while bigrams still capture longer phrases.
const HAN_STOP = new Set([... "的了是在有和与或及就都而也很不这那要会能将把被为对从到个等之其以于上下里中"])

function latinKeys(text: string): Set<string> {
    const result = new Set<string>()
    for (const token of text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("fr-FR").match(LATIN_RUN) ?? []) {
        if (!HAN_TEST.test(token) && token.length >= 3 && !STOP_WORDS.has(token)) result.add(token)
    }
    return result
}

function hanKeys(text: string): Set<string> {
    const result = new Set<string>()
    for (const run of text.match(HAN_RUN) ?? []) {
        for (const character of run) if (!HAN_STOP.has(character)) result.add(character)
        if (run.length === 1) {
            result.add(run)
            continue
        }
        for (let i = 0; i < run.length - 1; i++) result.add(run.slice(i, i + 2))
    }
    return result
}

interface DefinitionKeys {
    latin: Set<string>
    han: Set<string>
}

function definitionKeys(definition: string | undefined, exclude: readonly string[] = []): DefinitionKeys {
    if (!definition?.trim()) return { latin: new Set(), han: new Set() }
    const excludedLatin = new Set(exclude.flatMap(word => [...latinKeys(word)]))
    const excludedHan = new Set(exclude.flatMap(word => [...hanKeys(word)]))
    return {
        latin: new Set([...latinKeys(definition)].filter(token => !excludedLatin.has(token))),
        han: new Set([...hanKeys(definition)].filter(token => !excludedHan.has(token))),
    }
}

export interface ExampleDefinitionScore {
    example: TatoebaExample
    /** Position in the stored pool order. */
    index: number
    /** Higher means more lexical overlap with the learner-provided definition. */
    score: number
    matched: string[]
}

/**
 * Score example candidates against a learner definition. This is a
 * deliberately small, deterministic lexical aid, not semantic understanding:
 * Chinese bigrams are compared with the existing Chinese translation, while
 * Latin words are compared with the English translation and French source.
 * Candidates are always returned; sorting positively matched candidates first
 * lets the caller fall back to normal form matching when no overlap is found.
 */
export function rankExamplesByDefinition(
    examples: readonly TatoebaExample[], definition: string | undefined, excludeWords: readonly string[] = [],
): ExampleDefinitionScore[] {
    const keys = definitionKeys(definition, excludeWords)
    const scored: ExampleDefinitionScore[] = []
    for (let index = 0; index < examples.length; index++) {
        const example = examples[index]
        const eng = latinKeys(example.translations.eng?.text ?? "")
        const source = latinKeys(example.source.text)
        const cmn = hanKeys(example.translations.cmn?.text ?? "")
        const matched: string[] = []
        for (const token of keys.latin) if (eng.has(token) || source.has(token)) matched.push(token)
        for (const token of keys.han) if (cmn.has(token)) matched.push(token)
        scored.push({ example, index, score: matched.length, matched })
    }
    scored.sort((a, b) => b.score - a.score || a.index - b.index)
    return scored
}

export interface ExampleTargetMatch {
    start: number
    end: number
    text: string
    answerFormLabel?: string
    ambiguousWithGroup: string[]
    competingLemmas: string[]
}

export function isFrenchLemmaForm(word: string, text: string): boolean {
    return foldLigatures(normalizeFrenchLemma(word)) === foldLigatures(normalizeFrenchLemma(text))
}

// Do not let the target homograph itself count as evidence for its own sense.
export function supportsDefinitionEvidence(word: string, definition: string | undefined, translations: string[]): boolean {
    const keys = definitionKeys(definition, [word])
    return translations.some(text => {
        const latin = latinKeys(text)
        return [...keys.latin].some(key => latin.has(key)) ||
            [...keys.han].some(key => text.includes(key))
    })
}

export function supportsFrenchInflection(word: string, definition: string | undefined, translations: string[]): boolean {
    return supportsDefinitionEvidence(word, definition, translations)
}

function foldLigatures(value: string): string {
    return value.replace(/œ/g, "oe").replace(/æ/g, "ae")
}

/**
 * Resolve target forms in a pool sentence. The normal form index is tried
 * first. Two gaps of the current index are then covered: ligature spellings
 * (œuf/oeuf) via an ASCII fold, and invariant lemmas (quatre) via the lemma
 * itself. This is the same exact-lemma fallback used by generateQuestion when
 * the form index has no entry.
 */
export async function findExampleTargetMatches(
    sentence: string, lemma: string, groupLemmas: readonly string[] = [], formIndex: FrenchFormIndex = getFrenchFormIndex(),
): Promise<ExampleTargetMatch[]> {
    const primary = await formIndex.findMatches(sentence, lemma, groupLemmas)
    if (primary.matches.length) {
        return primary.matches.map(match => ({
            start: match.start, end: match.end, text: match.text,
            answerFormLabel: describeFrenchFormAnalyses(match.analyses) || undefined,
            ambiguousWithGroup: match.ambiguousWithGroup,
            competingLemmas: match.competingLemmas,
        }))
    }

    const target = normalizeFrenchLemma(lemma)
    const group = new Set(groupLemmas.map(normalizeFrenchLemma).filter(Boolean))
    const matches: ExampleTargetMatch[] = []
    for (const token of sentence.matchAll(/\p{L}+/gu)) {
        const text = token[0]
        const normalized = normalizeFrenchLemma(text)
        let result = await formIndex.lookup(text)
        if (!result) {
            const folded = foldLigatures(normalized)
            if (folded !== normalized) result = await formIndex.lookup(folded)
        }
        if (result) {
            const targetAnalyses = result.analyses.filter(analysis => normalizeFrenchLemma(analysis.lemma) === target)
            if (targetAnalyses.length) {
                const competing = [...new Set(result.analyses
                    .map(analysis => normalizeFrenchLemma(analysis.lemma))
                    .filter(other => other !== target))]
                matches.push({
                    start: token.index ?? 0, end: (token.index ?? 0) + text.length, text,
                    answerFormLabel: describeFrenchFormAnalyses(targetAnalyses) || undefined,
                    ambiguousWithGroup: competing.filter(other => group.has(other)),
                    competingLemmas: competing,
                })
                continue
            }
        }
        if (foldLigatures(normalized) === foldLigatures(target)) {
            matches.push({ start: token.index ?? 0, end: (token.index ?? 0) + text.length, text, ambiguousWithGroup: [], competingLemmas: [] })
        }
    }
    return matches
}

export interface TatoebaQuestionOptions {
    word: string
    id: number
    definition?: string
    groupWords?: readonly string[]
    /** Which existing Tatoeba translation to expose after submission. */
    translationLanguage: "zh" | "en"
    usedSentenceIds?: ReadonlySet<number>
    index?: FrenchExampleIndex
    formIndex?: FrenchFormIndex
}

function attributionFor(example: TatoebaExample, translationId: number | undefined): ExampleAttribution {
    const translation = translationId !== undefined && translationId === example.translations.eng?.id
        ? example.translations.eng
        : translationId !== undefined && translationId === example.translations.cmn?.id ? example.translations.cmn : undefined
    return {
        provider: "Tatoeba" as const,
        sourceId: example.source.id,
        sourceAuthor: example.source.author,
        sourceUrl: example.source.url,
        ...(translation ? {
            translationId: translation.id,
            translationAuthor: translation.author,
            translationUrl: translation.url,
        } : {}),
        license: "CC BY 2.0 FR" as const,
        licenseUrl: "https://creativecommons.org/licenses/by/2.0/fr/",
    }
}

/**
 * Try to turn a stored Tatoeba pair into a complete Question without calling a
 * model. Returns null when the lemma is not in the pool, no candidate fits,
 * or a group-level form conflict removes every candidate.
 */
export async function tryTatoebaQuestion(options: TatoebaQuestionOptions): Promise<Question | null> {
    const { word, id, definition, translationLanguage, usedSentenceIds } = options
    const groupWords = options.groupWords?.length ? [...options.groupWords] : [word]
    const index = options.index ?? getFrenchExampleIndex()
    const formIndex = options.formIndex ?? getFrenchFormIndex()
    const entry = await index.lookup(word)
    if (!entry?.examples.length) return null
    // Prefer the requested sense, then literal, unambiguous and supported forms.
    const ranked = rankExamplesByDefinition(entry.examples, definition, [word])
    let best: Question | null = null
    let bestScore = -1
    let bestPriority = -1
    for (const candidate of ranked) {
        if (candidate.score < bestScore) break
        const example = candidate.example
        if (usedSentenceIds?.has(example.source.id)) continue
        let hasOtherGroupWord = false
        for (const other of groupWords) {
            if (normalizeFrenchLemma(other) === normalizeFrenchLemma(word)) continue
            if ((await findExampleTargetMatches(example.source.text, other, groupWords, formIndex)).length) {
                hasOtherGroupWord = true
                break
            }
        }
        if (hasOtherGroupWord) continue
        const matches = await findExampleTargetMatches(example.source.text, word, groupWords, formIndex)
        if (matches.length !== 1) continue
        const match = matches[0]
        if (match.ambiguousWithGroup.length) continue
        const literal = isFrenchLemmaForm(word, match.text)
        const priority = literal ? 2 : match.competingLemmas.length ? 0 : 1
        if (priority <= bestPriority) continue
        if (!priority && !supportsFrenchInflection(word, definition, [
            example.translations.eng?.text ?? "", example.translations.cmn?.text ?? "",
        ])) continue
        bestPriority = priority
        bestScore = candidate.score
        const translation = translationLanguage === "zh" ? example.translations.cmn : example.translations.eng
        const selection = attributionFor(example, translation?.id)
        best = {
            id, word, answer: word, language: "fr",
            sentence: example.source.text.slice(0, match.start) + "_____" + example.source.text.slice(match.end),
            ...(translation ? { translation: translation.text } : {}),
            ...(definition ? { definition } : {}),
            answerForm: match.text,
            ...(match.answerFormLabel ? { answerFormLabel: match.answerFormLabel } : {}),
            exampleId: example.source.id,
            exampleAttribution: selection,
        }
        if (literal) break
    }
    return best
}

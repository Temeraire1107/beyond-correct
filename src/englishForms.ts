/**
 * On-demand English inflected-form index.
 *
 * Data is built from ECDICT's `exchange` fields (see
 * scripts/build_english_resources.py). Shards are keyed by the first letter of
 * the surface form. Every competing lemma is retained so a target can be
 * checked against homographs such as `saw` (see / saw) or `left` (leave / left).
 */

export const ENGLISH_FORMS_SCHEMA_VERSION = 1
export const ENGLISH_FORMS_CACHE = "beyond-correct-english-forms-v1"
const DEFAULT_ENGLISH_FORMS_BASE = "forms/en/"

export interface EnglishFormAnalysis {
    lemma: string
    /** past, past.participle, pres.part, 3sg, s-form, comparative, superlative, base */
    features: string[]
}

export interface EnglishFormResult {
    surface: string
    analyses: EnglishFormAnalysis[]
}

export interface EnglishFormMatch {
    start: number
    end: number
    text: string
    surface: string
    analyses: EnglishFormAnalysis[]
    /** Other lemmas that can also explain this surface. */
    competingLemmas: string[]
    /** Competing lemmas which are targets in the same exercise group. */
    ambiguousWithGroup: string[]
}

export interface EnglishFormMatchResult {
    lemma: string
    matches: EnglishFormMatch[]
    competingLemmas: string[]
}

interface EnglishFormsShardInfo {
    file: string
    surfaces: number
    analyses: number
    uncompressedBytes: number
    compressedBytes: number
}

export interface EnglishFormsManifest {
    schemaVersion: number
    version: string
    language: "en"
    shards: Record<string, EnglishFormsShardInfo>
}

interface EnglishFormsShard {
    schemaVersion: number
    version: string
    forms: Record<string, [string, string[]][]>
}

export type EnglishFormsFetcher = (input: string | URL, init?: RequestInit) => Promise<Response>

export interface EnglishFormIndexOptions {
    baseUrl?: string | URL
    fetcher?: EnglishFormsFetcher
    cacheName?: string
    useCacheStorage?: boolean
}

export class EnglishFormIndexLoadError extends Error {
    readonly url: string
    readonly status: number | undefined

    constructor(message: string, url: string, status?: number) {
        super(message)
        this.name = "EnglishFormIndexLoadError"
        this.url = url
        this.status = status
    }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value)
}

const APOSTROPHES = /[’‘‛ʼ′]/gu
const SINGLE_SURFACE = /^\p{L}+(?:['-]\p{L}+)*$/u
const TOKEN_PATTERN = /[\p{L}]+(?:['’‘‛ʼ′][\p{L}]+)*/gu

export function normalizeEnglishForm(value: string): string {
    return value.normalize("NFC").trim().replace(APOSTROPHES, "'").replace(/\s+/gu, " ").toLocaleLowerCase("en-US")
}

export function englishFormShardFor(value: string): string {
    const first = normalizeEnglishForm(value).charAt(0)
    return /^[a-z]$/u.test(first) ? first : "_"
}

function parseManifest(value: unknown, url: string): EnglishFormsManifest {
    if (!isRecord(value) || value.schemaVersion !== ENGLISH_FORMS_SCHEMA_VERSION
        || typeof value.version !== "string" || !value.version || !isRecord(value.shards)) {
        throw new EnglishFormIndexLoadError("Invalid English form-index manifest", url)
    }
    return value as unknown as EnglishFormsManifest
}

function decodeAnalyses(raw: unknown, surface: string, url: string): EnglishFormAnalysis[] {
    if (!Array.isArray(raw)) throw new EnglishFormIndexLoadError("Invalid English form-index analysis list", url)
    const analyses: EnglishFormAnalysis[] = []
    for (const item of raw) {
        if (!Array.isArray(item) || item.length < 2 || typeof item[0] !== "string" || !Array.isArray(item[1])) {
            throw new EnglishFormIndexLoadError("Invalid English form-index analysis entry", url)
        }
        analyses.push({ lemma: item[0], features: item[1].filter((code): code is string => typeof code === "string") })
    }
    if (!analyses.length) throw new EnglishFormIndexLoadError(`English form-index entry has no analyses: ${surface}`, url)
    return analyses
}

async function decodeGzipBytes(response: Response, url: string): Promise<string> {
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.length < 2) throw new EnglishFormIndexLoadError("Empty English form-index shard", url)
    if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return new TextDecoder().decode(bytes)
    if (typeof DecompressionStream === "undefined") {
        throw new EnglishFormIndexLoadError("This browser cannot decompress English form-index shards", url)
    }
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))
    return new Response(stream).text()
}

export class EnglishFormIndex {
    private readonly baseUrl: string | URL | undefined
    private readonly fetcher: EnglishFormsFetcher
    private readonly cacheName: string
    private readonly useCacheStorage: boolean
    private readonly manifestPromises = new Map<string, Promise<EnglishFormsManifest>>()
    private readonly memoryShards = new Map<string, EnglishFormsShard>()
    private readonly shardPromises = new Map<string, Promise<EnglishFormsShard>>()
    private cachePromise: Promise<Cache | null> | undefined
    private resolvedBase: URL | undefined

    constructor(options: EnglishFormIndexOptions = {}) {
        this.baseUrl = options.baseUrl
        this.fetcher = options.fetcher ?? ((input, init) => globalThis.fetch(input, init))
        this.cacheName = options.cacheName ?? ENGLISH_FORMS_CACHE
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
        const base = new URL(this.baseUrl ?? DEFAULT_ENGLISH_FORMS_BASE, documentBase)
        if (!base.pathname.endsWith("/")) base.pathname += "/"
        this.resolvedBase = base
        return base
    }

    private loadManifest(base: URL): Promise<EnglishFormsManifest> {
        const url = new URL("manifest.json", base)
        const existing = this.manifestPromises.get(url.href)
        if (existing) return existing
        const promise = (async () => {
            const response = await this.fetcher(url.href, { cache: "no-cache", credentials: "same-origin" })
            if (!response.ok) throw new EnglishFormIndexLoadError(`English form-index manifest request failed (${response.status})`, url.href, response.status)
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
        if (!response.ok) throw new EnglishFormIndexLoadError(`English form-index shard request failed (${response.status})`, url.href, response.status)
        if (cache) {
            try { await cache.put(url.href, response.clone()) } catch { /* allow uncached lookup */ }
        }
        return response
    }

    private loadShard(base: URL, letter: string, manifest: EnglishFormsManifest): Promise<EnglishFormsShard> {
        const memory = this.memoryShards.get(letter)
        if (memory) return Promise.resolve(memory)
        const pending = this.shardPromises.get(letter)
        if (pending) return pending
        const info = manifest.shards[letter]
        if (!info) return Promise.reject(new EnglishFormIndexLoadError(`Missing English form shard: ${letter}`, new URL("manifest.json", base).href))
        const url = new URL(info.file, base)
        url.searchParams.set("v", manifest.version)
        const promise = (async () => {
            const response = await this.fetchShardResponse(url)
            const text = await decodeGzipBytes(response, url.href)
            let parsed: unknown
            try { parsed = JSON.parse(text) } catch { throw new EnglishFormIndexLoadError("English form-index shard is not valid JSON", url.href) }
            if (!isRecord(parsed) || parsed.schemaVersion !== ENGLISH_FORMS_SCHEMA_VERSION
                || parsed.version !== manifest.version || !isRecord(parsed.forms)) {
                throw new EnglishFormIndexLoadError("Invalid English form-index shard", url.href)
            }
            for (const [surface, raw] of Object.entries(parsed.forms)) decodeAnalyses(raw, surface, url.href)
            const shard = parsed as unknown as EnglishFormsShard
            this.memoryShards.set(letter, shard)
            return shard
        })()
        this.shardPromises.set(letter, promise)
        void promise.catch(() => this.shardPromises.delete(letter))
        return promise
    }

    /** Load analyses for one surface, or null when not indexed. */
    async lookup(surface: string): Promise<EnglishFormResult | null> {
        const key = normalizeEnglishForm(surface)
        if (!key || !SINGLE_SURFACE.test(key)) return null
        const base = this.getBaseUrl()
        const manifest = await this.loadManifest(base)
        const letter = englishFormShardFor(key)
        if (!manifest.shards[letter]) return null
        const shard = await this.loadShard(base, letter, manifest)
        const raw = shard.forms[key]
        if (!raw) return null
        return { surface: key, analyses: decodeAnalyses(raw, key, new URL(manifest.shards[letter].file, base).href) }
    }

    /** Find every occurrence whose analyses include the requested lemma. */
    async findMatches(
        sentence: string,
        lemma: string,
        groupLemmas: readonly string[] = [],
    ): Promise<EnglishFormMatchResult> {
        const target = normalizeEnglishForm(lemma)
        const group = new Set(groupLemmas.map(normalizeEnglishForm).filter(Boolean))
        const tokens = [...sentence.matchAll(TOKEN_PATTERN)].map(match => ({
            text: match[0], start: match.index ?? 0, end: (match.index ?? 0) + match[0].length,
        }))
        const results = await Promise.all(tokens.map(token => this.lookup(token.text)))
        const matches: EnglishFormMatch[] = []
        const allCompeting = new Set<string>()
        for (let i = 0; i < tokens.length; i++) {
            const result = results[i]
            if (!result) continue
            const targetAnalyses = result.analyses.filter(analysis => normalizeEnglishForm(analysis.lemma) === target)
            if (!targetAnalyses.length) continue
            const competing = [...new Set(result.analyses
                .map(analysis => normalizeEnglishForm(analysis.lemma))
                .filter(other => other !== target))]
            for (const other of competing) allCompeting.add(other)
            matches.push({
                ...tokens[i], surface: result.surface, analyses: targetAnalyses,
                competingLemmas: competing,
                ambiguousWithGroup: competing.filter(other => group.has(other)),
            })
        }
        return { lemma: target, matches, competingLemmas: [...allCompeting] }
    }
}

let defaultEnglishFormIndex: EnglishFormIndex | undefined

export function getEnglishFormIndex(): EnglishFormIndex {
    defaultEnglishFormIndex ??= new EnglishFormIndex()
    return defaultEnglishFormIndex
}

export function lookupEnglishForm(surface: string): Promise<EnglishFormResult | null> {
    return getEnglishFormIndex().lookup(surface)
}

export function findEnglishFormMatches(
    sentence: string, lemma: string, groupLemmas: readonly string[] = [],
): Promise<EnglishFormMatchResult> {
    return getEnglishFormIndex().findMatches(sentence, lemma, groupLemmas)
}

const FEATURE_LABELS: Record<string, string> = {
    base: "base form",
    past: "past tense",
    "past.participle": "past participle",
    "pres.part": "present participle / gerund",
    "3sg": "third-person singular",
    "s-form": "plural / -s form",
    comparative: "comparative",
    superlative: "superlative",
}

export function describeEnglishFormAnalyses(analyses: readonly EnglishFormAnalysis[]): string {
    const labels = new Set<string>()
    for (const analysis of analyses) {
        const features = analysis.features.map(feature => FEATURE_LABELS[feature] ?? feature).join(" · ")
        labels.add(features || "base form")
    }
    return [...labels].join(" / ")
}

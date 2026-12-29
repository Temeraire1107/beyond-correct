/**
 * Built-in English exam wordlists (Gaokao, CET-4, CET-6, Kaoyan), filtered
 * from ECDICT's open tag/metadata by scripts/build_english_resources.py.
 */

import type { VocabularyEntry } from "./vocabulary.ts"

export type ExamListId = "gaokao" | "cet4" | "cet6" | "kaoyan"

export interface ExamListInfo {
    title: { zh: string; en: string }
    tag: string
    file: string
    count: number
    uncompressedBytes: number
    compressedBytes: number
}

export interface ExamListManifest {
    schemaVersion: number
    version: string
    source: { name: string; url: string; license: string; licenseUrl?: string }
    lists: Record<ExamListId, ExamListInfo>
}

export type ExamListFetcher = (input: string | URL, init?: RequestInit) => Promise<Response>

const DEFAULT_BASE = "wordlists/"

export class ExamListLoadError extends Error {
    readonly url: string
    readonly status: number | undefined
    constructor(message: string, url: string, status?: number) {
        super(message)
        this.name = "ExamListLoadError"
        this.url = url
        this.status = status
    }
}

function resolveBase(url?: string | URL): URL {
    const documentBase = typeof document === "undefined" ? "http://localhost/" : document.baseURI
    const base = new URL(url ?? DEFAULT_BASE, documentBase)
    if (!base.pathname.endsWith("/")) base.pathname += "/"
    return base
}

async function gzipJson(response: Response, url: string): Promise<unknown> {
    if (!response.ok) throw new ExamListLoadError(`Exam-list request failed (${response.status})`, url, response.status)
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.length < 2) throw new ExamListLoadError("Empty exam-list file", url)
    if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) {
        return JSON.parse(new TextDecoder().decode(bytes))
    }
    if (typeof DecompressionStream === "undefined") {
        throw new ExamListLoadError("This browser cannot decompress exam lists", url)
    }
    const text = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).text()
    return JSON.parse(text)
}

export async function loadExamManifest(options: {
    baseUrl?: string | URL
    fetcher?: ExamListFetcher
} = {}): Promise<ExamListManifest> {
    const base = resolveBase(options.baseUrl)
    const fetcher = options.fetcher ?? ((input, init) => globalThis.fetch(input, init))
    const url = new URL("manifest.json", base).href
    const response = await fetcher(url, { cache: "no-cache", credentials: "same-origin" })
    if (!response.ok) throw new ExamListLoadError(`Exam-list manifest request failed (${response.status})`, url, response.status)
    const value = await response.json() as ExamListManifest
    if (value?.schemaVersion !== 1 || !value.lists || typeof value.version !== "string") {
        throw new ExamListLoadError("Invalid exam-list manifest", url)
    }
    return value
}

export async function loadExamList(id: ExamListId, options: {
    baseUrl?: string | URL
    fetcher?: ExamListFetcher
} = {}): Promise<VocabularyEntry[]> {
    const base = resolveBase(options.baseUrl)
    const fetcher = options.fetcher ?? ((input, init) => globalThis.fetch(input, init))
    const manifest = await loadExamManifest({ baseUrl: base, fetcher })
    const info = manifest.lists[id]
    if (!info) throw new ExamListLoadError(`Unknown exam list: ${id}`, base.href)
    const url = new URL(info.file, base)
    url.searchParams.set("v", manifest.version)
    const value = await gzipJson(await fetcher(url.href, { credentials: "same-origin" }), url.href)
    if (!Array.isArray(value)) throw new ExamListLoadError("Invalid exam-list content", url.href)
    return value.filter((item): item is VocabularyEntry =>
        typeof item === "object" && item !== null &&
        typeof (item as VocabularyEntry).word === "string" &&
        typeof (item as VocabularyEntry).definition === "string")
        .map(item => ({
            word: item.word,
            ...(item.definition ? { definition: item.definition } : {}),
            ...(typeof item.phonetic === "string" && item.phonetic ? { phonetic: item.phonetic } : {}),
            ...(typeof item.partOfSpeech === "string" && item.partOfSpeech ? { partOfSpeech: item.partOfSpeech } : {}),
        }))
}

/**
 * English Tatoeba example pool (Chinese translations prioritised at build
 * time) and definition-aware question construction. The pool source is the
 * English sentence with its existing Tatoeba cmn translation; no model or
 * translation API is invoked for a pool example.
 */

import {
    FrenchExampleIndex, rankExamplesByDefinition, supportsDefinitionEvidence,
    type FrenchExampleIndexOptions, type TatoebaExample, type TatoebaWordEntry,
} from "./examples.ts"
import { describeEnglishFormAnalyses, getEnglishFormIndex, normalizeEnglishForm, type EnglishFormIndex } from "./englishForms.ts"
import type { ExampleAttribution, Question } from "./types.ts"

export const ENGLISH_EXAMPLES_CACHE = "beyond-correct-english-examples-v1"
const DEFAULT_ENGLISH_EXAMPLES_BASE = "examples/en/"

/**
 * Reuse the already-tested on-demand shard loader: the English manifest has
 * the same schema/shape and this subclass only changes the default directory
 * and Cache Storage name. English words use the same initial-letter routing.
 */
export class EnglishExampleIndex extends FrenchExampleIndex {
    constructor(options: FrenchExampleIndexOptions = {}) {
        super({
            ...options,
            baseUrl: options.baseUrl ?? DEFAULT_ENGLISH_EXAMPLES_BASE,
            cacheName: options.cacheName ?? ENGLISH_EXAMPLES_CACHE,
        })
    }
}

let defaultEnglishExampleIndex: EnglishExampleIndex | undefined

export function getEnglishExampleIndex(): EnglishExampleIndex {
    defaultEnglishExampleIndex ??= new EnglishExampleIndex()
    return defaultEnglishExampleIndex
}

export interface EnglishExampleTargetMatch {
    start: number
    end: number
    text: string
    answerFormLabel?: string
    ambiguousWithGroup: string[]
    competingLemmas: string[]
}

export async function findEnglishExampleTargetMatches(
    sentence: string, lemma: string, groupLemmas: readonly string[] = [], formIndex: EnglishFormIndex = getEnglishFormIndex(),
): Promise<EnglishExampleTargetMatch[]> {
    const primary = await formIndex.findMatches(sentence, lemma, groupLemmas)
    if (primary.matches.length) {
        return primary.matches.map(match => ({
            start: match.start, end: match.end, text: match.text,
            answerFormLabel: describeEnglishFormAnalyses(match.analyses) || undefined,
            ambiguousWithGroup: match.ambiguousWithGroup, competingLemmas: match.competingLemmas,
        }))
    }
    // Base forms of vocabulary words are indexed; this fallback covers an
    // unknown/invariant lemma for the same reason as the French helper.
    const target = normalizeEnglishForm(lemma)
    const matches: EnglishExampleTargetMatch[] = []
    for (const token of sentence.matchAll(/[\p{L}]+(?:['’][\p{L}]+)*/gu)) {
        if (normalizeEnglishForm(token[0]) === target) {
            matches.push({
                start: token.index ?? 0, end: (token.index ?? 0) + token[0].length,
                text: token[0], ambiguousWithGroup: [], competingLemmas: [],
            })
        }
    }
    return matches
}

function attributionFor(example: TatoebaExample, translationId: number | undefined): ExampleAttribution {
    const translation = translationId !== undefined && translationId === example.translations.cmn?.id
        ? example.translations.cmn : undefined
    return {
        provider: "Tatoeba", sourceId: example.source.id, sourceAuthor: example.source.author,
        sourceUrl: example.source.url,
        ...(translation ? {
            translationId: translation.id, translationAuthor: translation.author, translationUrl: translation.url,
        } : {}),
        license: "CC BY 2.0 FR", licenseUrl: "https://creativecommons.org/licenses/by/2.0/fr/",
    }
}

// A custom gloss specifies one intended sense. Exam entries instead describe
// the full headword and may list multiple senses across several parts of speech.
export function matchesEnglishGloss(definition: string, translation: string): boolean {
    const senses = definition.match(/[\u3400-\u9fff]+/gu) ?? []
    return senses.some(sense => translation.includes(sense))
}

export function plausibleEnglishPart(pos: string | undefined, sentence: string, start: number, end: number): boolean {
    if (!pos) return true
    const tag = pos.toLowerCase().replaceAll(".", "")
    const before = sentence.slice(0, start).trim().toLowerCase()
    const after = sentence.slice(end).trim().toLowerCase()
    const determiner = /\b(a|an|the|my|his|her|our|your|their|this|that|each|every)$/u.test(before)
    const modal = /\b(will|would|can|could|should|must|might|did|does|do)$/u.test(before)
    const subject = /\b(i|we|you|they|he|she|it)$/u.test(before)
    if (/^(v|vi|vt)$/u.test(tag)) return !determiner && !/\bin$/u.test(before)
    if (tag === "n") return !modal && !subject
    if (tag === "adj" || tag === "a") return !modal && !subject &&
        !(determiner && (!after || /^[.,!?;:]|^(of|in|on|at|to|for|from|about|and|is|was)\b/u.test(after)))
    return true
}

export interface EnglishTatoebaQuestionOptions {
    partOfSpeech?: string
    dictionaryEntry?: boolean
    word: string
    id: number
    definition?: string
    groupWords?: readonly string[]
    /** English pool stores existing cmn translations; other targets yield no translation. */
    translationLanguage: "zh" | "en"
    usedSentenceIds?: ReadonlySet<number>
    index?: FrenchExampleIndex
    formIndex?: EnglishFormIndex
}

/**
 * Select an English pool example. Definition evidence is used first to pick a
 * sense (important for common-but-uncommon-sense exam words), followed by the
 * same literal/ambiguous-form safeguards as the French path.
 */
export async function tryEnglishTatoebaQuestion(options: EnglishTatoebaQuestionOptions): Promise<Question | null> {
    const { word, id, definition, translationLanguage, usedSentenceIds } = options
    const groupWords = options.groupWords?.length ? [...options.groupWords] : [word]
    const index = options.index ?? getEnglishExampleIndex()
    const formIndex = options.formIndex ?? getEnglishFormIndex()
    const entry: TatoebaWordEntry | null = await index.lookup(word)
    if (!entry?.examples.length) return null
    const ranked = rankExamplesByDefinition(entry.examples, definition, [word])
    let best: Question | null = null
    let bestScore = -1
    let bestPriority = -1
    for (const candidate of ranked) {
        if (candidate.score < bestScore) break
        const example = candidate.example
        if (definition && !options.dictionaryEntry) {
            const supported = /[\u3400-\u9fff]/u.test(definition)
                ? matchesEnglishGloss(definition, example.translations.cmn?.text ?? "")
                : candidate.score > 0
            if (!supported) continue
        }
        if (usedSentenceIds?.has(example.source.id)) continue
        let hasOtherGroupWord = false
        for (const other of groupWords) {
            if (normalizeEnglishForm(other) === normalizeEnglishForm(word)) continue
            if ((await findEnglishExampleTargetMatches(example.source.text, other, groupWords, formIndex)).length) {
                hasOtherGroupWord = true
                break
            }
        }
        if (hasOtherGroupWord) continue
        const matches = await findEnglishExampleTargetMatches(example.source.text, word, groupWords, formIndex)
        if (matches.length !== 1) continue
        const match = matches[0]
        if (match.ambiguousWithGroup.length || !plausibleEnglishPart(options.partOfSpeech, example.source.text, match.start, match.end)) continue
        const literal = normalizeEnglishForm(match.text) === normalizeEnglishForm(word)
        const priority = literal ? 2 : match.competingLemmas.length ? 0 : 1
        if (priority <= bestPriority) continue
        if (!priority && !supportsDefinitionEvidence(word, definition, [
            example.source.text, example.translations.cmn?.text ?? "",
        ])) continue
        bestPriority = priority
        bestScore = candidate.score
        const translation = translationLanguage === "zh" ? example.translations.cmn : undefined
        best = {
            id, word, answer: word, language: "en",
            sentence: example.source.text.slice(0, match.start) + "_____" + example.source.text.slice(match.end),
            ...(translation ? { translation: translation.text } : {}),
            ...(definition ? { definition } : {}),
            answerForm: match.text,
            ...(match.answerFormLabel ? { answerFormLabel: match.answerFormLabel } : {}),
            exampleId: example.source.id,
            exampleAttribution: attributionFor(example, translation?.id),
        }
        if (literal) break
    }
    return best
}

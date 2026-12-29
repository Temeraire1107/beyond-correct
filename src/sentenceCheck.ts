/**
 * Mechanical, source-independent checks for a generated vocabulary sentence.
 *
 * Target spelling/count and a complete single sentence are the hard gate.
 * Dictionary collocations are hints only and deliberately do NOT appear here:
 * the model may ignore them or conjugate another verb inside them normally.
 * This gate cannot decide grammar or meaning (for example a subject/agreement
 * error can still pass); callers must not present "passed" as grammatical truth.
 */

import { describeFrenchFormAnalyses, type FrenchFormMatch } from "./forms.ts"

export const SENTENCE_MIN_WORDS = 8
export const SENTENCE_MAX_WORDS = 15

export interface SentenceCheckResult {
    /** Cleaned model output, without surrounding quotes/think block. */
    sentence: string
    /** Cleaned sentence with the unique target occurrence replaced by _____. */
    blankSentence: string
    /** Whitespace-separated word count used by the gate. */
    words: number
    /** Mechanical reasons the sentence was rejected; empty when passed. */
    reasons: string[]
    /** Other words from the current target group that were found in the sentence. */
    otherTargetsFound: string[]
    /** Whether a conservative abstract-framing pattern was matched. */
    abstractFraming: boolean
    /** Actual inflected surface used in the sentence, when matched through the form index. */
    matchedForm?: string
    /** Human-readable feature label for the matched inflected surface. */
    matchedFormLabel?: string
    passed: boolean
}

export type FormSentenceMatch = Pick<FrenchFormMatch, "start" | "end" | "text" | "analyses" | "ambiguousWithGroup">

const FRENCH_ABSTRACT_FRAMING = /\b(?:se manifest\p{L}*|s['’]exprim\p{L}*|pren\p{L}* son essor|jou\p{L}* un rôle|représent\p{L}*|symbolis\p{L}*|incarn\p{L}*|est (?:très )?(?:important\p{L}*|essentiel\p{L}*)|(?:guid|détermin)\p{L}*\s+(?:ses|son|sa|nos|notre|leurs|leur|mes|ma|tes|ta|vos|votre|des|les?|la|un|une)\s+(?:actions?|choix|décisions?|comportements?|passages?))\b/iu
const ENGLISH_ABSTRACT_FRAMING = /\b(?:represents?|symbolizes?|incarnates?|plays? a (?:important |key )?role|is (?:very )?(?:important|essential)|shows? the meaning of|(?:guides?|determines?|shapes?) (?:his|her|their|our|my|its|someone's) (?:actions?|choices?|decisions?|behavior|behaviour)|seems? to (?:show|represent))\b/i

/** Conservative flag for common abstract-definition templates; not a general grammar classifier. */
export function hasAbstractFraming(sentence: string, french: boolean): boolean {
    return (french ? FRENCH_ABSTRACT_FRAMING : ENGLISH_ABSTRACT_FRAMING).test(sentence)
}

/**
 * Build the exact-target matcher. Apostrophe glyphs are treated as equivalent
 * typography; accents, letters and hyphens remain exact. Case-insensitive
 * matching allows normal sentence-initial capitalization.
 */
export function targetPattern(word: string): RegExp {
    const escaped = word.normalize('NFC').replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/['’‘‛ʼ′]/gu, "['’‘‛ʼ′]")
    return new RegExp('(?<![\\p{L}\\p{M}])' + escaped + '(?![\\p{L}\\p{M}])', 'giu')
}

/** Case/apostrophe/NFC-insensitive key used only to compare target words with each other. */
export function normalizeTargetWord(word: string): string {
    return word
        .normalize('NFC')
        .trim()
        .replace(/['’‘‛ʼ′]/gu, "'")
        .replace(/\s+/gu, ' ')
        .toLocaleLowerCase()
}

/**
 * The other target words from a group, preserving the teacher's spelling for
 * prompt hints and removal of duplicates/case variants of the current word.
 */
export function otherTargetWords(word: string, targets: readonly string[]): string[] {
    const current = normalizeTargetWord(word)
    const seen = new Set([current])
    const others: string[] = []
    for (const target of targets) {
        const display = target.normalize('NFC').trim()
        const key = normalizeTargetWord(display)
        if (!key || seen.has(key)) continue
        seen.add(key)
        others.push(display)
    }
    return others
}

/** Strip model reasoning wrappers and stray block quotes before checking. */
export function cleanGeneratedSentence(raw: string): string {
    return raw
        .replace(/^\s*<think>[\s\S]*?<\/think>/i, '')
        .trim()
        .replace(/["“”«»]/gu, '')
        .trim()
        .normalize('NFC')
}

/**
 * Hard gate from the test page: one exact target occurrence, 8–15 words, one
 * sentence with final punctuation, a basic contextual clue, no common
 * English-leak words when practicing French, and no other target word from the
 * same exercise group. When requireConcrete is set, a conservative blocklist
 * of common abstract-definition templates is also rejected (reason
 * "cadrage_abstrait"). Collocations are intentionally not an argument. When
 * formMatches is supplied (from src/forms.ts), target counting/blanking uses
 * those inflected matches instead of the literal lemma regex.
 */
export function checkGeneratedSentence(
    raw: string,
    word: string,
    french: boolean,
    avoidWords: readonly string[] = [],
    requireConcrete = false,
    formMatches?: readonly FormSentenceMatch[],
    limits: readonly [number, number] = [SENTENCE_MIN_WORDS, SENTENCE_MAX_WORDS],
): SentenceCheckResult {
    const sentence = cleanGeneratedSentence(raw)
    const re = targetPattern(word)
    const words = sentence.split(/\s+/).length
    const exactMatches = sentence.match(re)?.length ?? 0
    const matches = formMatches ? formMatches.length : exactMatches
    const reasons: string[] = []

    if (matches !== 1) reasons.push(`cible_${matches}_fois`)
    if (words < limits[0] || words > limits[1]) reasons.push(`longueur_${words}`)
    if (!/^[^.!?\n:]+[.!?]$/.test(sentence)) reasons.push('phrase_incomplète_ou_multiple')

    const frenchClues = /\b(le|la|les|une?|des|de|du|au|pour|il|elle|nous|vous|je|en|avec|est|dans|sa|son|ses|que|qui|et|a|sur|se|ce|aux|mon|ma|mes|ont|ne|par)\b/i
    const englishClues = /\b(the|an?|to|he|she|it|his|her|they|their|we|our|my|i|is|was|in|on|for|and|of|with|that|by|from|at|him|as|when)\b/i
    const selectedForm = formMatches && matches === 1 ? formMatches[0] : undefined
    const validFormOffset = selectedForm ? sentence.slice(selectedForm.start, selectedForm.end) === selectedForm.text : false
    if (selectedForm && !validFormOffset) reasons.push('alignement_de_la_forme_invalide')
    const withoutTarget = selectedForm && validFormOffset
        ? sentence.slice(0, selectedForm.start) + ' ' + sentence.slice(selectedForm.end)
        : sentence.replace(re, '')
    const cluePattern = french ? frenchClues : englishClues
    if (!cluePattern.test(withoutTarget)) reasons.push('indices_contextuels_insuffisants')
    if (french && /\b(the|with|his|her|their|she|they|and|is|was|for)\b/i.test(sentence)) reasons.push('mots_anglais')

    const targetKey = normalizeTargetWord(word)
    const otherTargetsFound: string[] = []
    const seen = new Set<string>()
    for (const other of avoidWords) {
        const otherKey = normalizeTargetWord(other)
        if (!otherKey || otherKey === targetKey || seen.has(otherKey)) continue
        seen.add(otherKey)
        if (targetPattern(other).test(sentence)) otherTargetsFound.push(other.normalize('NFC').trim())
    }
    if (otherTargetsFound.length) {
        reasons.push('autres_mots_cibles:' + otherTargetsFound.join(','))
    }
    if (formMatches?.some(match => match.ambiguousWithGroup.length)) {
        reasons.push('forme_ambiguë_dans_le_groupe')
    }
    const abstractFraming = hasAbstractFraming(sentence, french)
    if (requireConcrete && abstractFraming) reasons.push('cadrage_abstrait')

    return {
        sentence,
        blankSentence: selectedForm && validFormOffset
            ? sentence.slice(0, selectedForm.start) + '_____' + sentence.slice(selectedForm.end)
            : sentence.replace(re, '_____'),
        words,
        reasons,
        otherTargetsFound,
        abstractFraming,
        matchedForm: selectedForm?.text,
        matchedFormLabel: selectedForm ? describeFrenchFormAnalyses(selectedForm.analyses) : undefined,
        passed: reasons.length === 0,
    }
}

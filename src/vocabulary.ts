/**
 * Vocabulary entries imported manually or from PDF/image OCR.
 *
 * The definition is always the text supplied by the learner/import. Nothing in
 * this module asks a model to rewrite, translate, normalise or complete it.
 */

export interface VocabularyEntry {
    word: string
    /** Verbatim definition supplied by the learner (only outer whitespace is trimmed). */
    definition?: string
    /** Optional English IPA (without the surrounding slashes), preserved verbatim. */
    phonetic?: string
    /** Optional part-of-speech abbreviation as written, e.g. "v." or "adj.". */
    partOfSpeech?: string
}

export type VocabularyLanguage = "fr" | "en"

const WORD_PATTERN = /[A-Za-zÀ-ÖØ-öø-ÿŒœŸ]+(?:['’-][A-Za-zÀ-ÖØ-öø-ÿŒœŸ]+)*/g
const HAN = /[\u3400-\u9fff]/
const STRONG_SEPARATOR = /\t|\s*[:=]\s*|\s+[-–—]\s+|\s*[—–]\s*/u
const LIST_SEPARATOR = /[,，;；]+/
const PHONETIC_PATTERN = /(?:\/|\[)[^/\]\n]{1,80}(?:\/|\])/gu
const ENGLISH_POS = /^(?:n|v|vt|vi|adj|adv|prep|pron|conj|num|art|aux|int|interj|phr|abbr|det|modal|pl|sing|a|ad)\.?$/iu

/** Normalised key used only to join words with their definitions, never for display. */
export function vocabularyKey(word: string): string {
    return word.normalize("NFC").trim().toLocaleLowerCase("fr-FR")
}

function trimOuter(value: string): string {
    return value.replace(/^\s+|\s+$/gu, "")
}

function headword(text: string, phrases: boolean): string | undefined {
    const words = text.match(WORD_PATTERN) ?? []
    if (!words.length) return undefined
    return phrases ? words.join(" ") : words[0]
}

function addEntry(result: VocabularyEntry[], entry: VocabularyEntry, seen?: Map<string, VocabularyEntry>): void {
    const word = entry.word.normalize("NFC").trim()
    if (!word) return
    const key = vocabularyKey(word)
    const existing = seen ? seen.get(key) : result.find(item => vocabularyKey(item.word) === key)
    if (!existing) {
        result.push({
            word,
            ...(entry.definition ? { definition: entry.definition } : {}),
            ...(entry.phonetic ? { phonetic: entry.phonetic } : {}),
            ...(entry.partOfSpeech ? { partOfSpeech: entry.partOfSpeech } : {}),
        })
        seen?.set(key, result[result.length - 1])
        return
    }
    // Duplicate input is removed. Never replace a definition the learner
    // supplied; only fill it in if an earlier duplicate had no definition.
    if (!existing.definition && entry.definition) existing.definition = entry.definition
    if (!existing.phonetic && entry.phonetic) existing.phonetic = entry.phonetic
    if (!existing.partOfSpeech && entry.partOfSpeech) existing.partOfSpeech = entry.partOfSpeech
}

/**
 * Parse one already-numbered/bulleted line into an entry, if it contains a
 * definition. Returns null when the line is only a list of words.
 */
function parseDefinedLine(line: string, phrases: boolean): VocabularyEntry | null {
    const cleaned = line.normalize("NFC").trim()
        .replace(/^\s*(?:\d+[.)]?|[-•*])\s*/u, "")
        .replace(/^\s+|\s+$/gu, "")
    if (!cleaned) return null

    let head = cleaned
    let definition: string | undefined
    const separator = STRONG_SEPARATOR.exec(cleaned)
    const hanIndex = cleaned.search(HAN)
    if (separator && (hanIndex === -1 || separator.index <= hanIndex)) {
        head = cleaned.slice(0, separator.index)
        definition = trimOuter(cleaned.slice(separator.index + separator[0].length))
    } else if (hanIndex !== -1) {
        head = cleaned.slice(0, hanIndex)
        definition = trimOuter(cleaned.slice(hanIndex))
    } else {
        return null
    }
    // Parenthesised notes such as "(verbe)" are layout noise, not part of a
    // headword. Removing them keeps phrase imports usable from the textarea.
    const word = headword(head.replace(/\([^)]*\)/gu, " "), phrases)
    if (!word) return null
    return { word, ...(definition ? { definition } : {}) }
}

function extractEnglishMetadata(text: string): { text: string; phonetic?: string; partOfSpeech?: string } {
    let phonetic: string | undefined
    const withoutPhonetic = text.replace(PHONETIC_PATTERN, span => {
        if (!phonetic) phonetic = span.slice(1, -1).trim() || undefined
        return " "
    }).replace(/\s+/gu, " ").trim()
    const pieces = withoutPhonetic.split(/\s+/u).filter(Boolean)
    const kept: string[] = []
    const pos: string[] = []
    let sawWord = false
    for (const piece of pieces) {
        if (sawWord && ENGLISH_POS.test(piece)) {
            pos.push(piece)
            continue
        }
        if (!ENGLISH_POS.test(piece) || !sawWord) sawWord = true
        kept.push(piece)
    }
    return {
        text: kept.join(" "),
        ...(phonetic ? { phonetic } : {}),
        ...(pos.length ? { partOfSpeech: pos.join(" ") } : {}),
    }
}

/**
 * English lines often look like `abandon /əˈbændən/ v. 放弃` or
 * `give up /…/ phr. 放弃`. Extract the IPA/POS head metadata without touching
 * the learner's definition text. The metadata is optional; a line with only a
 * word (or a plain word list) still follows the existing fallback.
 */
function parseEnglishLine(line: string, _phrases: boolean): VocabularyEntry | null {
    const cleaned = line.normalize("NFC").trim()
        .replace(/^\s*(?:\d+[.)]?|[-•*])\s*/u, "")
        .replace(/^\s+|\s+$/gu, "")
    if (!cleaned) return null

    let head = cleaned
    let definition: string | undefined
    let standalonePhonetic: string | undefined
    // Mask IPA punctuation without shifting offsets in the original string.
    const masked = cleaned.replace(PHONETIC_PATTERN, span => "x".repeat(span.length))
    const separator = STRONG_SEPARATOR.exec(masked)
    const hanIndex = cleaned.search(HAN)
    if (separator && (hanIndex === -1 || separator.index <= hanIndex)) {
        head = cleaned.slice(0, separator.index)
        definition = trimOuter(cleaned.slice(separator.index + separator[0].length))
    } else if (hanIndex !== -1) {
        head = cleaned.slice(0, hanIndex)
        definition = trimOuter(cleaned.slice(hanIndex))
    } else {
        // No colon/Han separator: IPA or a POS abbreviation can still delimit
        // an English-English definition.
        const phoneticMatch = [...cleaned.matchAll(PHONETIC_PATTERN)][0]
        if (phoneticMatch?.index !== undefined) {
            head = cleaned.slice(0, phoneticMatch.index)
            standalonePhonetic = phoneticMatch[0].slice(1, -1).trim() || undefined
            const after = cleaned.slice(phoneticMatch.index + phoneticMatch[0].length).trim()
            const afterTokens = after.split(/\s+/u).filter(Boolean)
            const pos: string[] = []
            while (afterTokens.length && ENGLISH_POS.test(afterTokens[0])) pos.push(afterTokens.shift()!)
            definition = afterTokens.join(" ").trim() || undefined
            if (pos.length && !definition && afterTokens.length === 0) {
                // An entry such as `abandon /…/ v.` has metadata but no gloss.
                definition = undefined
                head += " " + pos.join(" ")
                // Reconstruct the head so the shared metadata extractor sees it.
            } else if (pos.length) {
                head += " " + pos.join(" ")
            }
        } else {
            const tokens = cleaned.split(/\s+/u).filter(Boolean)
            let index = -1
            for (let i = 1; i < tokens.length; i++) {
                if (ENGLISH_POS.test(tokens[i])) { index = i; break }
            }
            if (index > 0) {
                const pos: string[] = [tokens[index]]
                let next = index + 1
                while (next < tokens.length && ENGLISH_POS.test(tokens[next])) pos.push(tokens[next++])
                head = tokens.slice(0, index).join(" ") + " " + pos.join(" ")
                definition = tokens.slice(next).join(" ").trim() || undefined
            } else {
                return null
            }
        }
    }

    // The branch above can put POS abbreviations into head; remove IPA/POS and
    // keep only the headword tokens.
    const meta = extractEnglishMetadata(head)
    // A defined English head can be a phrase (`give up`, `look after`). Keep
    // its words even in single-word OCR mode; the checkbox still controls how
    // undefined plain word-list lines are split.
    const word = headword(meta.text.replace(/\([^)]*\)/gu, " "), true)
    if (!word) return null
    // Metadata at the beginning of the definition is common in dictionary
    // lists, but the definition itself is deliberately kept as supplied.
    return {
        word,
        ...(definition ? { definition } : {}),
        ...((meta.phonetic ?? standalonePhonetic) ? { phonetic: meta.phonetic ?? standalonePhonetic } : {}),
        ...(meta.partOfSpeech ? { partOfSpeech: meta.partOfSpeech } : {}),
    }
}

/**
 * Parse the editable vocabulary textarea. One entry per line is recommended;
 * `word : definition`, `word — definition`, tab-separated and `word 释义` are
 * accepted. A line without a definition separator is a comma/newline word list.
 */
export function parseVocabularyInput(input: string, language: VocabularyLanguage = "fr"): VocabularyEntry[] {
    const entries: VocabularyEntry[] = []
    const seen = new Map<string, VocabularyEntry>()
    for (const raw of input.normalize("NFC").split(/\r?\n/u)) {
        const line = raw.trim()
        if (!line) continue
        // The textarea can contain phrases imported by WordImport; keeping all
        // words in a defined headword makes that round-trip lossless.
        const defined = language === "en" ? parseEnglishLine(line, true) : parseDefinedLine(line, true)
        if (defined) {
            addEntry(entries, defined, seen)
            continue
        }
        // No definition on this line. Preserve the previous comma-separated
        // word-list behaviour, but never split inside a line that has a
        // definition (definitions commonly contain commas).
        const cleaned = line.replace(/^\s*(?:\d+[.)]?|[-•*])\s*/u, "")
        for (const part of cleaned.split(LIST_SEPARATOR)) {
            const word = part.trim()
            if (word) addEntry(entries, { word }, seen)
        }
    }
    return entries
}

/**
 * Turn OCR/PDF text into entries. Unlike the manual textarea, plain Latin
 * lines from OCR are treated as one word per token in word-list mode, matching
 * the old importer's behaviour. Lines with a definition preserve the complete
 * text after the headword.
 */
export function extractVocabularyEntries(text: string, phrases: boolean, language: VocabularyLanguage = "fr"): VocabularyEntry[] {
    const entries: VocabularyEntry[] = []
    for (const raw of text.normalize("NFC").split(/\r?\n/u)) {
        const line = raw.trim()
        if (!line) continue
        const defined = language === "en" ? parseEnglishLine(line, phrases) : parseDefinedLine(line, phrases)
        if (defined) {
            addEntry(entries, defined)
            continue
        }
        const cleaned = line.replace(/^\s*(?:\d+[.)]?|[-•*])\s*/u, "")
        const words = cleaned.match(WORD_PATTERN) ?? []
        if (phrases) {
            const phrase = words.join(" ")
            if (phrase) addEntry(entries, { word: phrase })
        } else {
            for (const word of words) addEntry(entries, { word })
        }
    }
    return entries
}

/** Backwards-compatible word-only extraction. Definitions are intentionally not returned. */
export function extractWords(text: string, phrases: boolean): string[] {
    return extractVocabularyEntries(text, phrases).map(entry => entry.word)
}

export function formatVocabularyEntry(entry: VocabularyEntry): string {
    const phonetic = entry.phonetic ? ` /${entry.phonetic}/` : ""
    const pos = entry.partOfSpeech ? ` ${entry.partOfSpeech}` : ""
    return `${entry.word}${phonetic}${pos}${entry.definition ? ` : ${entry.definition}` : ""}`
}

export function formatVocabularyEntries(entries: readonly VocabularyEntry[]): string {
    return entries.map(formatVocabularyEntry).join("\n")
}

/** Definitions keyed by normalised word for generation; values are never rewritten. */
export function buildDefinitionMap(entries: readonly VocabularyEntry[]): Record<string, string> {
    const result: Record<string, string> = {}
    for (const entry of entries) {
        if (entry.definition) result[vocabularyKey(entry.word)] = entry.definition
    }
    return result
}

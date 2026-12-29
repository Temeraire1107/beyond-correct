import { generateQuestion, GenerationError, NoPoolExample, type LocalSize, type ApiConfig } from "./ai"
import type { PracticeLanguage, Question } from "./types"
import { parseVocabularyInput, vocabularyKey } from "./vocabulary"

export function parseWords(input: string, language: "fr" | "en" = "fr"): string[] {
    return parseVocabularyInput(input, language).map(entry => entry.word)
}

export function shuffle<T>(array: T[]): T[] {
    const result = [...array]

    for (let i = result.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1))

        const temp = result[i]
        result[i] = result[j]
        result[j] = temp
    }

    return result
}

export function groupWords(
    words: string[],
    size: number = 8
): string[][] {

    const groups: string[][] = []

    for (let i = 0; i < words.length; i += size) {
        groups.push(words.slice(i, i + size))
    }

    return groups
}

export async function generateBatch(
    words: string[],
    onProgress: (current: number, total: number) => void,
    api?: ApiConfig,
    language: PracticeLanguage = "fr",
    options: {
        /** Learner definitions keyed by vocabularyKey(), or by the exact word. */
        localSize?: LocalSize
        poolOnly?: boolean
        parts?: ReadonlyMap<string, string | undefined>
        examDefinitions?: ReadonlyMap<string, string | undefined>
        definitions?: Readonly<Record<string, string>>
        report?: (message: string) => void
    } = {}
): Promise<Question[]> {

    const questions: Question[] = []
    const usedExampleIds = new Set<number>()

    for (let i = 0; i < words.length; i++) {

        let success = false
        const wordKey = vocabularyKey(words[i])

        for (let attempt = 0; attempt < (api || options.poolOnly ? 1 : 3); attempt++) {

            try {
                const definition = options.definitions?.[wordKey] ?? options.definitions?.[words[i]]
                const question = await generateQuestion(
                    words[i],
                    i + 1, api, language, words,
                    { definition, usedExampleIds, report: options.report, poolOnly: options.poolOnly, localSize: options.localSize,
                      partOfSpeech: options.parts?.get(wordKey),
                      dictionaryEntry: !!definition && options.examDefinitions?.get(wordKey) === definition }
                )

                questions.push(question)
                if (question.exampleId !== undefined) usedExampleIds.add(question.exampleId)

                success = true
                break

            } catch (error) {
                if (error instanceof NoPoolExample) break
                if (options.poolOnly) throw error
                if (error instanceof GenerationError) {
                    if (!questions.length) throw error
                    return questions
                }
                if (api) break
                console.warn(
                    `Failed: ${words[i]}, attempt ${attempt + 1}`,
                    error
                )
            }
        }

        if (!success && !options.poolOnly) {
            console.error(`Skipped: ${words[i]}`)
        }

        onProgress(i + 1, words.length)
    }

    return questions
}
export function buildWordBank(
    questions: Question[],
    masteredWords: Set<string>,
    size: number = 8
): string[] {

    const correctWords = questions.map(
        question => question.answer
    )

    const correctSet = new Set(correctWords)

    const candidates = Array.from(masteredWords)
        .filter(word => !correctSet.has(word))

    const needed = Math.max(
        0,
        size - correctWords.length
    )

    const distractors = shuffle(candidates)
        .slice(0, needed)

    return shuffle([
        ...correctWords,
        ...distractors
    ])
}

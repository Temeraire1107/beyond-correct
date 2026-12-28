import { generateQuestion, GenerationError, type ApiConfig } from "./ai"
import type { PracticeLanguage, Question } from "./types"

export function parseWords(input: string): string[] {
    const words = input
        .split(/[\n,，;；]+/)
        .map(word => word.trim())
        .filter(word => word.length > 0)

    return [...new Set(words)]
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
    language: PracticeLanguage = "fr"
): Promise<Question[]> {

    const questions: Question[] = []

    for (let i = 0; i < words.length; i++) {

        let success = false

        for (let attempt = 0; attempt < (api ? 1 : 3); attempt++) {

            try {
                const question = await generateQuestion(
                    words[i],
                    i + 1, api, language
                )

                questions.push(question)

                success = true
                break

            } catch (error) {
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

        if (!success) {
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

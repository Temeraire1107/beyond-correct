import { generateQuestion } from "./ai"
import type { Question } from "./types"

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
    onProgress: (current: number, total: number) => void
): Promise<Question[]> {

    const questions: Question[] = []

    for (let i = 0; i < words.length; i++) {

        let success = false

        for (let attempt = 0; attempt < 3; attempt++) {

            try {
                const question = await generateQuestion(
                    words[i],
                    i + 1
                )

                questions.push(question)

                success = true
                break

            } catch (error) {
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
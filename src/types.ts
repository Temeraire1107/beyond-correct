export type PracticeLanguage = "fr" | "en"
export type Language = PracticeLanguage | "es" | "de" | "zh"

export interface ExampleAttribution {
    provider: "Tatoeba"
    sourceId: number
    sourceAuthor: string | null
    sourceUrl: string
    translationId?: number
    translationAuthor?: string | null
    translationUrl?: string
    license: "CC BY 2.0 FR"
    licenseUrl: string
}

export interface Question {
    id: number
    word: string
    sentence: string
    answer: string
    /** Existing Tatoeba or model-produced translation; absent when no Chinese pair exists. */
    translation?: string
    language: Language
    /** Learner-provided definition, kept verbatim. Never replaced by model output. */
    definition?: string
    /** Tatoeba source id when the sentence came from the local example pool. */
    exampleId?: number
    exampleAttribution?: ExampleAttribution
    /** Actual inflected/agreed form used in the sentence, when detected for French. */
    answerForm?: string
    /** Short morphological description of answerForm, for example "verbe · indicatif présent …". */
    answerFormLabel?: string
}

export interface UserAnswer {
    questionId: number
    answer: string
    guessed: boolean
}

export interface QuizResult {
    total: number
    correct: number
    incorrect: number
    luckyGuesses: number
    mastered: number
    accuracy: number
    masteryRate: number
    reviewWords: string[]
}

export interface StudySession {
    totalWords: number
    totalAttempts: number
    totalCorrect: number
    totalGuesses: number
    masteredWords: Set<string>
    reviewWords: Set<string>
    round: number
}

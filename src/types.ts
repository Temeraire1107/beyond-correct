export type PracticeLanguage = "fr" | "en"
export type Language = PracticeLanguage | "es" | "de" | "zh"

export interface Question {
    id: number
    word: string
    sentence: string
    answer: string
    translation: string
    language: Language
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

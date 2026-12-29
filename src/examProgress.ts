import type { ExamListId } from "./examLists"
import type { Question, StudySession, UserAnswer } from "./types"

export interface QuizDraft {
    answers: UserAnswer[]
    wordBank: string[]
}

export interface ExamProgress {
    session: StudySession
    groups: string[][]
    groupIndex: number
    questions: Question[]
    submitted: boolean
    finished: boolean
    skipped: string[]
    failedWords: string[]
    draft?: QuizDraft
    editedInput?: string
}

const key = (id: ExamListId) => "beyond-correct:exam:v1:" + id

export function saveProgress(id: ExamListId, data: ExamProgress, storage: Storage = localStorage) {
    const { masteredWords, reviewWords, ...counts } = data.session
    storage.setItem(key(id), JSON.stringify({
        ...data,
        session: { ...counts, masteredWords: [...masteredWords], reviewWords: [...reviewWords] },
    }))
}

export function readProgress(id: ExamListId, storage: Storage = localStorage): ExamProgress | null {
    const raw = storage.getItem(key(id))
    if (!raw) return null
    const data = JSON.parse(raw)
    const session = data?.session
    if (!Array.isArray(session?.masteredWords) || !Array.isArray(session.reviewWords) ||
        !Array.isArray(data.groups?.[data.groupIndex]) || !Array.isArray(data.questions) ||
        !Array.isArray(data.skipped) || !Array.isArray(data.failedWords) ||
        (data.draft && (!Array.isArray(data.draft.wordBank) ||
            !Array.isArray(data.draft.answers) || data.draft.answers.length !== data.questions.length ||
            data.draft.answers.some((answer: UserAnswer, i: number) => answer.questionId !== data.questions[i].id)))) {
        throw Error("Invalid exam progress")
    }
    session.masteredWords = new Set(session.masteredWords)
    session.reviewWords = new Set(session.reviewWords)
    return data
}

export function clearProgress(id: ExamListId, storage: Storage = localStorage) {
    storage.removeItem(key(id))
}

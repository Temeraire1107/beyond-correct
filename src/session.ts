import type {
    StudySession,
    Question,
    QuizResult
} from "./types"

export function createSession(
    totalWords: number
): StudySession {

    return {
        totalWords,
        totalAttempts: 0,
        totalCorrect: 0,
        totalGuesses: 0,
        masteredWords: new Set<string>(),
        reviewWords: new Set<string>(),
        round: 1
    }
}

export function updateSession(
    session: StudySession,
    questions: Question[],
    result: QuizResult
): StudySession {

    const masteredWords = new Set(session.masteredWords)
    const reviewWords = new Set(session.reviewWords)

    const failedWords = new Set(result.reviewWords)

    for (const question of questions) {

        const word = question.word

        if (failedWords.has(word)) {

            reviewWords.add(word)
            masteredWords.delete(word)

        } else {

            masteredWords.add(word)
            reviewWords.delete(word)

        }
    }

    return {
        ...session,

        totalAttempts:
            session.totalAttempts + result.total,

        totalCorrect:
            session.totalCorrect + result.correct,

        totalGuesses:
            session.totalGuesses + result.luckyGuesses,

        masteredWords,
        reviewWords
    }
}
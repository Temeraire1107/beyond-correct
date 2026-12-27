import type {
    Question,
    UserAnswer,
    QuizResult
} from "./types"

export function gradeQuiz(
    questions: Question[],
    answers: UserAnswer[]
): QuizResult {

    let correct = 0
    let luckyGuesses = 0

    const reviewWords: string[] = []

    const answerMap = new Map(
        answers.map(answer => [answer.questionId, answer])
    )

    for (const question of questions) {

        const userAnswer = answerMap.get(question.id)

        const isCorrect =
            userAnswer?.answer === question.answer

        if (isCorrect) {
            correct++

            if (userAnswer?.guessed) {
                luckyGuesses++
            }
        }

        if (!isCorrect || userAnswer?.guessed) {
            reviewWords.push(question.word)
        }
    }

    const total = questions.length
    const mastered = correct - luckyGuesses

    return {
        total,
        correct,
        incorrect: total - correct,
        luckyGuesses,
        mastered,
        accuracy: total ? correct / total * 100 : 0,
        masteryRate: total ? mastered / total * 100 : 0,
        reviewWords
    }
}
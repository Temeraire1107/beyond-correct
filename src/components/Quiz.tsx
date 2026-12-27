import { useState } from "react"
import type {
    Question,
    UserAnswer,
    QuizResult
} from "../types"

import { shuffle } from "../quiz"
import { gradeQuiz } from "../grading"

interface QuizProps {
    questions: Question[]
}

export default function Quiz({ questions }: QuizProps) {

    const [wordBank] = useState(() =>
        shuffle(questions.map(q => q.answer))
    )

    const [answers, setAnswers] = useState<UserAnswer[]>(
        () => questions.map(q => ({
            questionId: q.id,
            answer: "",
            guessed: false
        }))
    )

    const [result, setResult] =
        useState<QuizResult | null>(null)

    function updateAnswer(id: number, value: string) {
        setAnswers(previous =>
            previous.map(a =>
                a.questionId === id
                    ? { ...a, answer: value }
                    : a
            )
        )
    }

    function toggleGuess(id: number) {
        setAnswers(previous =>
            previous.map(a =>
                a.questionId === id
                    ? { ...a, guessed: !a.guessed }
                    : a
            )
        )
    }

    function handleSubmit() {
        const score = gradeQuiz(questions, answers)
        setResult(score)
    }

    return (
        <div>
            <h2>Word Bank</h2>

            <p>{wordBank.join(" · ")}</p>

            {questions.map((question, index) => {

                const current = answers[index]

                const isCorrect =
                    current.answer === question.answer

                return (
                    <div key={question.id}>

                        <h3>Question {index + 1}</h3>

                        <p>{question.sentence}</p>

                        <select
                            value={current.answer}
                            disabled={result !== null}
                            onChange={e =>
                                updateAnswer(
                                    question.id,
                                    e.target.value
                                )
                            }
                        >
                            <option value="">
                                Select a word
                            </option>

                            {wordBank.map(word => (
                                <option
                                    key={word}
                                    value={word}
                                    disabled={answers.some(
                                        a =>
                                            a.answer === word &&
                                            a.questionId !== question.id
                                    )}
                                >
                                    {word}
                                </option>
                            ))}
                        </select>

                        <label>
                            <input
                                type="checkbox"
                                checked={current.guessed}
                                disabled={result !== null}
                                onChange={() =>
                                    toggleGuess(question.id)
                                }
                            />

                            I'm guessing
                        </label>

                        {result && (
                            <div>
                                <p>
                                    {isCorrect
                                        ? current.guessed
                                            ? "🟡 Correct but guessed"
                                            : "✅ Correct"
                                        : "❌ Incorrect"}
                                </p>

                                <p>
                                    Answer: {question.answer}
                                </p>

                                <p>
                                    Translation: {question.translation}
                                </p>
                            </div>
                        )}

                        <hr />

                    </div>
                )
            })}

            {!result && (
                <button
                    onClick={handleSubmit}
                    disabled={answers.some(a => !a.answer)}
                >
                    Submit Answers
                </button>
            )}

            {result && (
                <div>
                    <h2>Results</h2>

                    <p>
                        Score: {result.correct}/{result.total}
                    </p>

                    <p>
                        Accuracy: {result.accuracy.toFixed(1)}%
                    </p>

                    <p>
                        Lucky Guesses: {result.luckyGuesses}
                    </p>

                    <p>
                        Mastery Rate: {result.masteryRate.toFixed(1)}%
                    </p>

                    <h3>Words to Review</h3>

                    <p>
                        {result.reviewWords.join(", ") || "None"}
                    </p>
                </div>
            )}
        </div>
    )
}
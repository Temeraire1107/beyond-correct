import { ui } from "../language"
import { useState } from "react"
import type {
    Question,
    UserAnswer,
    QuizResult
} from "../types"

import { buildWordBank } from "../quiz"
import { gradeQuiz } from "../grading"

interface QuizProps {
    questions: Question[]
    masteredWords: Set<string>
    onComplete: (result: QuizResult) => void
}

export default function Quiz({
    questions,
    masteredWords,
    onComplete
}: QuizProps) {

    const [wordBank] = useState(() =>
        buildWordBank(questions, masteredWords)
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
        if (result !== null) return

        const score = gradeQuiz(questions, answers)

        setResult(score)

        onComplete(score)
    }

    return (
        <div className="quiz">
            <section className="panel bank"><h2>{ui("Word Bank", "词库")}</h2>
            {wordBank.map(word => <span lang={questions[0].language} key={word}>{word}</span>)}</section>

            {questions.map((question, index) => {

                const current = answers[index]

                const isCorrect =
                    current.answer === question.answer

                return (
                    <div className="panel question" key={question.id}>

                        <h3>{ui(`Question ${index + 1}`, `第 ${index + 1} 题`)}</h3>

                        <p lang={question.language}>{question.sentence}</p>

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
                                {ui("Select a word", "请选择单词")}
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

                            {ui("I'm guessing", "这题是蒙的")}
                        </label>

                        {result && (
                            <div>
                                <p>
                                    {isCorrect
                                        ? current.guessed
                                            ? ui("🟡 Correct but guessed", "🟡 蒙对了")
                                            : ui("✅ Correct", "✅ 回答正确")
                                        : ui("❌ Incorrect", "❌ 回答错误")}
                                </p>

                                <p>
                                    {ui("Answer:", "正确答案：")} {question.answer}
                                </p>

                                <p>
                                    {ui(question.language === "en" ? "Meaning:" : "Translation:", "中文翻译：")} <span>{question.translation}</span>
                                </p>
                            </div>
                        )}


                    </div>
                )
            })}

            {!result && (
                <button
                    onClick={handleSubmit}
                    disabled={answers.some(a => !a.answer)}
                >
                    {ui("Submit Answers", "提交答案")}
                </button>
            )}

            {result && (
                <div className="panel results">
                    <h2>{ui("Results", "本组成绩")}</h2>

                    <p>
                        {ui("Score:", "得分：")} {result.correct}/{result.total}
                    </p>

                    <p>
                        {ui("Accuracy:", "正确率：")} {result.accuracy.toFixed(1)}%
                    </p>

                    <p>
                        {ui("Lucky Guesses:", "蒙对次数：")} {result.luckyGuesses}
                    </p>

                    <p>
                        {ui("Mastery Rate:", "掌握率：")} {result.masteryRate.toFixed(1)}%
                    </p>

                    <h3>{ui("Words to Review", "待复测单词")}</h3>

                    <p>
                        {result.reviewWords.join(", ") || ui("None", "无")}
                    </p>
                </div>
            )}
        </div>
    )
}

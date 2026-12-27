import { useState } from "react"
import Quiz from "./components/Quiz"
import {
    parseWords,
    shuffle,
    groupWords,
    generateBatch
} from "./quiz"
import type { Question } from "./types"

function App() {
    const [input, setInput] = useState("")

    const [questions, setQuestions] =
        useState<Question[]>([])

    const [groups, setGroups] =
        useState<string[][]>([])

    const [groupIndex, setGroupIndex] = useState(0)

    const [loading, setLoading] = useState(false)

    const [progress, setProgress] = useState(0)

    const [total, setTotal] = useState(0)

    const [error, setError] = useState("")

    async function loadGroup(words: string[]) {
        setLoading(true)
        setProgress(0)
        setTotal(words.length)
        setQuestions([])
        setError("")

        try {
            const results = await generateBatch(
                words,
                (current, total) => {
                    setProgress(current)
                    setTotal(total)
                }
            )

            setQuestions(results)

            if (results.length < words.length) {
                setError(
                    `${words.length - results.length} question(s) failed.`
                )
            }

        } catch (error) {
            console.error(error)
            setError("Failed to generate questions.")
        } finally {
            setLoading(false)
        }
    }

    async function handleStart() {
        const words = parseWords(input)
        const shuffled = shuffle(words)
        const batches = groupWords(shuffled)

        if (batches.length === 0) return

        setGroups(batches)
        setGroupIndex(0)

        await loadGroup(batches[0])
    }

    async function handleNext() {
        const next = groupIndex + 1

        if (next >= groups.length) return

        setGroupIndex(next)

        await loadGroup(groups[next])
    }

    return (
        <div>
            <h1>Beyond Correct</h1>
            <p>AI-Assisted Adaptive Learning</p>

            <textarea
                rows={8}
                cols={45}
                placeholder="Enter your French vocabulary..."
                value={input}
                disabled={loading}
                onChange={(e) => setInput(e.target.value)}
            />

            <p>
                {parseWords(input).length} unique words
            </p>

            <button
                onClick={handleStart}
                disabled={loading || parseWords(input).length === 0}
            >
                Start Learning
            </button>

            {groups.length > 0 && (
                <h2>
                    Group {groupIndex + 1} / {groups.length}
                </h2>
            )}

            {loading && (
                <div>
                    <p>
                        Generating... {progress} / {total}
                    </p>

                    <progress
                        value={progress}
                        max={total}
                    />
                </div>
            )}

            {error && <p>{error}</p>}

            {questions.length > 0 && (
    <Quiz
        key={groupIndex}
        questions={questions}
    />
)}

            {!loading &&
                groupIndex + 1 < groups.length && (
                    <button onClick={handleNext}>
                        Next Group
                    </button>
                )}
        </div>
    )
}

export default App
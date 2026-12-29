import assert from "node:assert/strict"
import { saveProgress, readProgress, clearProgress } from "../src/examProgress.ts"
import { createSession, updateSession } from "../src/session.ts"
import { gradeQuiz } from "../src/grading.ts"

const values = new Map()
const storage = {
    setItem: (key, value) => values.set(key, value),
    getItem: key => values.get(key) ?? null,
    removeItem: key => values.delete(key),
}
const words = ["study", "go", "child"]
const questions = words.map((word, i) => ({
    id: i + 1, language: "en", word, answer: word, sentence: "Test _____ " + i,
}))
const draft = {
    wordBank: ["child", "study", "go"],
    answers: words.map((word, i) => ({ questionId: i + 1, answer: i === 2 ? "" : word, guessed: i === 1 })),
}
const snapshot = {
    session: createSession(4), questions, draft, groups: [words, ["cat"]], groupIndex: 0,
    skipped: ["missing"], submitted: false, finished: false, failedWords: [],
    editedInput: "study : 学习\ngo\nchild\ncat\nmissing",
}
for (const bank of ["gaokao","cet4","cet6","kaoyan"]) {
    assert.equal(readProgress(bank, storage), null)
    saveProgress(bank, snapshot, storage)
    assert.deepEqual(readProgress(bank, storage), snapshot)
}
assert.equal(values.size, 4)
const saved = readProgress("cet4", storage)
saved.draft.answers[2].answer = "study"
const result = gradeQuiz(saved.questions, saved.draft.answers)
saved.session = updateSession(saved.session, saved.questions, result)
saved.submitted = true
saveProgress("cet4", saved, storage)
const restored = readProgress("cet4", storage)
assert.deepEqual(gradeQuiz(restored.questions, restored.draft.answers), result)
assert.equal(restored.session.totalAttempts, 3)
assert.equal(restored.session.totalGuesses, 1)
assert.deepEqual(restored.session.masteredWords, new Set(["study"]))
assert.deepEqual(restored.session.reviewWords, new Set(["go","child"]))
assert.deepEqual(readProgress("cet6", storage), snapshot)
restored.session.round++
restored.groups = [["go","child"]]
restored.questions = questions.slice(1)
delete restored.draft
restored.submitted = false
saveProgress("cet4", restored, storage)
assert.deepEqual(readProgress("cet4", storage), restored)
clearProgress("cet4", storage)
assert.equal(readProgress("cet4", storage), null)
assert.equal(values.size, 3)
assert.throws(() => saveProgress("cet6", snapshot, { setItem() { throw Error("quota") } }), /quota/)
assert.throws(() => readProgress("cet6", { getItem: () => "{}" }), /Invalid/)
console.log("PASS separate banks, drafts, grading, review, clear and storage failures")

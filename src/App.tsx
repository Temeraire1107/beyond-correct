import { ui, chinese } from "./language"
import { readProgress, saveProgress, clearProgress, type QuizDraft } from "./examProgress"
import { useEffect, useMemo, useState } from "react"
import Quiz from "./components/Quiz"
import WordImport from "./components/WordImport"
import ModelCache from "./components/ModelCache"
import { demoQuestions } from "./demo"
import { useHardware, hardwareMessage } from "./hardware"
import type { PracticeLanguage } from "./types"
import { defaultSize, type LocalSize, GenerationError, providers, type Provider } from "./ai"
import { vocabularyKey, buildDefinitionMap, formatVocabularyEntries, parseVocabularyInput } from "./vocabulary"
import { loadExamList, type ExamListId } from "./examLists"

import {
    shuffle,
    groupWords,
    generateBatch
} from "./quiz"

import {
    createSession,
    updateSession
} from "./session"

import type {
    Question,
    QuizResult,
    StudySession
} from "./types"

const EXAM_BANKS: { id: ExamListId; label: string; count: number }[] = [
    { id: "gaokao", label: "高考英语", count: 3674 },
    { id: "cet4", label: "四级", count: 3837 },
    { id: "cet6", label: "六级", count: 5396 },
    { id: "kaoyan", label: "考研", count: 4801 },
]

function readExamSaves() {
    return EXAM_BANKS.map(({ id }) => {
        try { return readProgress(id) } catch { return null }
    })
}

function App() {

    const [bank, setBank] = useState<ExamListId | null>(null)
    const [originalInput, setOriginalInput] = useState("")
    const [draft, setDraft] = useState<QuizDraft>()
    const [saveFailed, setSaveFailed] = useState(false)
    const [saves, setSaves] = useState(readExamSaves)
    const [key, setKey] = useState("")
    const [provider, setProvider] = useState<Provider | LocalSize | "pool">(chinese && !new URLSearchParams(location.search).has("model") ? "pool" : defaultSize)
    const poolOnly = provider === "pool"
    const local = provider === "1.7B" || provider === "4B"
    const [examDefinitions, setExamDefinitions] = useState(new Map<string, string | undefined>())
    const [skipped, setSkipped] = useState<string[]>([])
    const cloud = !local && !poolOnly
    const [model, setModel] = useState(providers.DeepSeek.model)

    // Chinese UI defaults to practising English; English (and other) UI defaults to French.
    const [language, setLanguage] = useState<PracticeLanguage>(() => chinese ? "en" : "fr")
    const [lists, setLists] = useState({fr: "", en: ""})
    const input = lists[language]
    const entries = useMemo(() => parseVocabularyInput(input, language), [input, language])
    const english = language === "en"
    function setInput(value: string | ((old: string) => string)) {
        setLists(old => ({...old, [language]: typeof value === "string" ? value : value(old[language])}))
    }
    async function fillExamBank(id: ExamListId, resume = false) {
        if (importing || bankBusy || session) return
        setBankBusy(id)
        setError("")
        try {
            const entries = await loadExamList(id)
            setExamDefinitions(new Map(entries.map(e => [vocabularyKey(e.word), e.definition])))
            const original = formatVocabularyEntries(entries)
            setOriginalInput(original)
            setBank(id)
            setSaveFailed(false)
            const saved = resume ? readProgress(id) : null
            setInput(saved?.editedInput ?? original)
            if (saved) {
                setGroups(saved.groups)
                setGroupIndex(saved.groupIndex)
                setSession(saved.session)
                setSkipped(saved.skipped)
                setFailedWords(saved.failedWords)
                if (saved.failedWords.length) setError(ui("Retry the missing questions to continue.", "请重试未完成的题目，再继续学习。"))
                setQuestions(saved.questions)
                setDraft(saved.draft)
                setSubmitted(saved.submitted)
                setFinished(saved.finished)
            }
        } catch (error) {
            console.error(error)
            setError(ui("Could not load the built-in word list. Check the connection and try again.", "内置词库加载失败，请检查网络连接后重试。"))
        } finally {
            setBankBusy("")
        }
    }
    const [importing, setImporting] = useState(false)
    const [bankBusy, setBankBusy] = useState<ExamListId | "">("")

    const [questions, setQuestions] =
        useState<Question[]>([])

    const [groups, setGroups] =
        useState<string[][]>([])

    const [groupIndex, setGroupIndex] = useState(0)

    const [session, setSession] =
        useState<StudySession | null>(null)
    const [demo, setDemo] = useState(false)
    const hardware = useHardware(!session && local)
    const blocked = local && (hardware.status === "checking" || hardware.status === "unavailable")
    const downloadGB = provider === "1.7B" ? 1.2 : 2.8

    const [loading, setLoading] = useState(false)
    const [stage, setStage] = useState("")

    const [submitted, setSubmitted] = useState(false)

    const [finished, setFinished] = useState(false)

    const [progress, setProgress] = useState(0)

    const [total, setTotal] = useState(0)

    const [failedWords, setFailedWords] =
        useState<string[]>([])

    const [error, setError] = useState("")

    const activeBank = english && !demo ? bank : null
    useEffect(() => {
        // Keep the last complete group while its successor is loading.
        if (!activeBank || !session || loading) return
        const snapshot = {
            session, groups, groupIndex, questions, draft, submitted, finished, skipped, failedWords,
            editedInput: input === originalInput ? undefined : input,
        }
        let failed = false
        try {
            saveProgress(activeBank, snapshot)
        } catch {
            failed = true
        }
        // Persist synchronously, then publish the storage result after this render.
        let current = true
        queueMicrotask(() => { if (current) setSaveFailed(failed) })
        return () => { current = false }
    }, [activeBank, session, loading, groups, groupIndex, questions, draft, submitted,
        finished, skipped, failedWords, input, originalInput])

    function forgetBank(id: ExamListId) {
        if (!window.confirm(ui("Delete saved progress for this list?", "确定清除这套词库的学习进度？"))) return
        try {
            clearProgress(id)
            setSaves(old => old.map((item, i) => EXAM_BANKS[i].id === id ? null : item))
        } catch {
            setError(ui("Could not clear progress.", "无法清除学习进度。"))
        }
    }

    // Generate questions for a group
    async function loadGroup(
        words: string[],
        existing: Question[] = []
    ) {

        setDraft(undefined)
        setLoading(true)
        setSubmitted(false)
        setProgress(0)
        setTotal(words.length)
        setQuestions(existing)
        setFailedWords([])
        setError("")

        try {

            setStage("")
            const definitions = buildDefinitionMap(entries)
            const results = await generateBatch(
                words,
                (current, total) => {
                    setProgress(current)
                    setTotal(total)
                },
                cloud ? { provider, key: key.trim(), model: model.trim() } : undefined,
                language,
                { definitions, report: setStage, poolOnly, localSize: local ? provider : undefined,
                  parts: new Map(entries.map(e => [vocabularyKey(e.word), e.partOfSpeech])),
                  examDefinitions: english ? examDefinitions : undefined }
            )
            setStage("")

            const combined = [...existing, ...results]

            const generatedWords = new Set(
                combined.map(q => q.word)
            )

            const missing = words.filter(
                word => !generatedWords.has(word)
            )

            setQuestions(
                combined.map((q, index) => ({
                    ...q,
                    id: index + 1
                }))
            )

            if (poolOnly && missing.length) {
                setSkipped(old => [...old, ...missing])
                setSession(old => {
                    if (!old) return old
                    const reviewWords = new Set(old.reviewWords)
                    for (const word of missing) reviewWords.delete(word)
                    return { ...old, reviewWords, totalWords: old.totalWords - missing.length }
                })
                if (!combined.length) setSubmitted(true)
                return
            }
            setFailedWords(missing)

            if (missing.length > 0) {
                setError(
                    ui(`${missing.length} question(s) failed.`, `${missing.length} 道题生成失败。`)
                )
            }

        } catch (error) {

            console.error(error)
            setFailedWords(words)
            if (poolOnly) {
                setError(ui("Could not load the example pool. Check your connection and retry.", "例句库加载失败，请检查网络后重试。"))
                return
            }
            setError(error instanceof GenerationError ? error.message : ui("Failed to generate questions.", "题目生成失败。"))

        } finally {
            setLoading(false)
        }
    }

    function startDemo() {
        const cards = shuffle(demoQuestions(language, 1))
        setDemo(true)
        setKey("")
        setQuestions(cards)
        setGroups([cards.map(card => card.word)])
        setSession(createSession(cards.length))
        setGroupIndex(0)
        setSubmitted(false)
        setFinished(false)
        setError("")
        setFailedWords([])
    }

    // Start a new study session
    async function handleStart() {
        if (blocked || importing) return

        const words = entries.map(entry => entry.word)

        if (words.length === 0) return

        if (activeBank && saves[EXAM_BANKS.findIndex(b => b.id === activeBank)] &&
            !window.confirm(ui("Start over and replace the saved progress for this list?", "重新开始会覆盖该词库的存档。确定重新开始吗？"))) return
        const batches = groupWords(shuffle(words))

        setSession(createSession(words.length))

        setGroups(batches)
        setGroupIndex(0)
        setFinished(false)

        await loadGroup(batches[0])
    }

    // Receive grading results from Quiz.tsx
    function handleComplete(result: QuizResult): void {

        if (!session || submitted) return

        const updated = updateSession(
            session,
            questions,
            result
        )

        setSession(updated)
        setSubmitted(true)

        if (
            groupIndex === groups.length - 1 &&
            updated.masteredWords.size === updated.totalWords
        ) {
            setFinished(true)
        }
    }

    // Move to the next group
    async function handleNext() {

        if (!session || !submitted || loading) return

        const next = groupIndex + 1

        if (next < groups.length) {

            setGroupIndex(next)

            await loadGroup(groups[next])

        } else if (session.reviewWords.size > 0) {

            const reviewWords = shuffle(
                Array.from(session.reviewWords)
            )

            const reviewGroups = groupWords(reviewWords)

            setSession({
                ...session,
                round: session.round + 1
            })

            setGroups(reviewGroups)
            setGroupIndex(0)

            if (demo) {
                const cards = demoQuestions(language, session.round + 1)
                setQuestions(reviewWords.map(word => cards.find(card => card.word === word)!))
                setSubmitted(false)
            } else {
                await loadGroup(reviewGroups[0])
            }
        }
    }

    // Reset the current session
    function handleReset(): void {
        setSaves(readExamSaves())
        setDemo(false)

        setDraft(undefined)
        setSession(null)
        setSkipped([])
        setKey("")
        setGroups([])
        setQuestions([])
        setGroupIndex(0)
        setSubmitted(false)
        setFinished(false)
        setFailedWords([])
        setError("")
        setProgress(0)
        setTotal(0)
    }

    return (
        <div className={session ? "study" : "home"}>
            <header><strong><img src={import.meta.env.BASE_URL + "mark.svg"} alt="" width="34"/>Beyond Correct <small>v1.1.0</small></strong>
                <label className="language"><span>{ui("Practice", "练习语言")}</span>
                    <select aria-label={ui("Practice language","练习语言")} value={language}
                        disabled={!!session || importing || !!bankBusy}
                        onChange={e => setLanguage(e.target.value as PracticeLanguage)}>
                        <option value="fr">{ui("French","法语")} · Français</option>
                        <option value="en">{ui("English","英语 · English")}</option>
                    </select>
                </label>
            </header>

            {!session && (
                <main>
                    <section className="intro">
                        <h1>{ui("Learn words ", "在语境中")}<em>{ui("in context", "记单词")}</em></h1>
                        <p>{ui("Choose words to practise in context. Missed words and lucky guesses come back for review.", "选择词库或粘贴词表，在语境中练习填空。答错和蒙对的词会自动进入复测。")}</p>
                        <div className="demo-entry">
                            <button disabled={importing || !!bankBusy} onClick={startDemo}>{ui("Try 8 questions", "轻量体验 · 8 题")}</button>
                            <small>{ui("Built-in examples · No model download or API key", "内置例题 · 无需下载模型或填写 API 密钥")}</small>
                        </div>
                        <img src={import.meta.env.BASE_URL + (english ? "english.svg" : "cards.svg")} alt="" />
                    </section>
                    <section className="editor panel">
                        <div className="row"><h2>{ui("Vocabulary", "我的词表")}</h2>
                            <span className="count">{entries.length} {ui("unique words", "个单词")}</span></div>
                        <textarea rows={7} lang={language} aria-label={english ? ui("English vocabulary","英语单词") : ui("French vocabulary","法语单词")}
                            placeholder={ui("One word per line, or word : definition…", "每行一个单词；也可以写 `单词 : 原始释义`…")}
                            disabled={!!bankBusy} value={input} onChange={e => {
                                if (english && !e.target.value.trim()) { setExamDefinitions(new Map()); setBank(null) }
                                setInput(e.target.value)
                            }} />
                        {english && <div className="exam-banks">
                            <span>{ui("Built-in exam lists:", "内置词库：")}</span>
                            {EXAM_BANKS.map(bank => <button type="button" className="link bank-chip" key={bank.id}
                                disabled={importing || !!bankBusy} onClick={() => fillExamBank(bank.id)}>
                                {ui(bank.id === "gaokao" ? "Gaokao" : bank.id === "kaoyan" ? "Kaoyan" : bank.id.toUpperCase(), bank.label)}
                                {" "}· {bank.count}{bankBusy === bank.id ? "…" : ""}
                            </button>)}
                        </div>}
                        {english && EXAM_BANKS.map(({id, label}, i) => {
                            const saved = saves[i]
                            if (!saved) return null
                            return <div className="exam-save" key={id}>
                                <div><strong>{ui(id.toUpperCase(), label)}</strong> · {ui("Mastered", "已掌握")} {saved.session.masteredWords.size}/{saved.session.totalWords}
                                    <small>{ui("Round", "轮次")} {saved.session.round} · {ui("Group", "题组")} {saved.groupIndex + 1}/{saved.groups.length}</small>
                                </div>
                                <button type="button" disabled={!!bankBusy || importing || blocked || (cloud && (!key.trim() || !model.trim()))}
                                    onClick={() => fillExamBank(id, true)}>{saved.finished ? ui("Results", "查看成绩") : ui("Resume", "继续学习")}</button>
                                <button type="button" className="link" disabled={!!bankBusy || importing}
                                    onClick={() => forgetBank(id)}>{ui("Clear", "清除")}</button>
                            </div>
                        })}
                        {english && <small>{ui("Exam progress stays in this browser. Resume uses the selected question source for new groups.", "考试词库进度保存在当前浏览器。继续学习时，新题组使用当前选择的出题方式。")}</small>}
                        <small>{ui("Definitions are kept verbatim. Format: word : definition (one per line). PDF/image recognition also preserves the text after the word.", "释义会按原文保留。格式：每行写 `单词 : 原始释义`；也支持 Tab、破折号或中文直接跟在单词后。PDF、图片识别会保留单词后的释义文本。")}</small>
                        <div className="row note"><span>{ui("Duplicates are removed automatically", "自动过滤重复单词")}</span>
                            {!input.trim() && <button className="link" disabled={importing}
                                onClick={() => setInput(english ? "achieve\ncurious\nborrow\npatient\ndespite\nconfidence\nrarely\nfuture" : "réussir\ndévouement\nfainéant\naccueillir\nmalgré\nconfiance\nsouvent\navenir")}>
                                {ui("Fill sample words", "填入示例单词")}</button>}
                        </div>
                        <WordImport key={language} language={language} busy={importing} setBusy={setImporting}
                            append={lines => setInput(old => formatVocabularyEntries(parseVocabularyInput([old, ...lines].join("\n"), language)))} />
                    </section>
                    <section className="settings panel">
                        <h2>{ui("Practice settings", "练习设置")}</h2>
                        <label>{ui("Question source", "出题方式")}{" "}
                            <select value={provider} onChange={e => {
                                const next = e.target.value as Provider | LocalSize | "pool"
                                setKey("")
                                setProvider(next)
                                if (next !== "pool" && next !== "1.7B" && next !== "4B") setModel(providers[next].model)
                            }}>
                                <option value="pool">{ui("Examples only · Free", "纯例句 · 免费")}</option>
                                <optgroup label={ui("On this device", "本地模型")}>
                                    <option value="1.7B">Qwen3 1.7B</option>
                                    <option value="4B">Qwen3 4B</option>
                                </optgroup>
                                <optgroup label={ui("Your API key", "自带 API 密钥")}>
                                    {Object.keys(providers).map(name => <option key={name}>{name}</option>)}
                                </optgroup>
                            </select>
                        </label>
                        {poolOnly ? <small>{ui("No model, WebGPU or API key needed. Loads example data on demand. Words without a matching sentence are listed separately.", "无需模型、WebGPU 或 API 密钥。按需加载例句和词形数据。自填英语释义需有匹配依据，未匹配的词会跳过并单独列出。")}</small> : cloud ? <>
                        <label>{provider} {ui("API key", "API 密钥")} <input key={provider} type="password" autoComplete="off" value={key}
                            onChange={e => setKey(e.target.value)} /></label>
                        <p><label>{ui("Model", "模型")} <input value={model} onChange={e => setModel(e.target.value)} /></label></p>
                        <small>{ui(`Each word and prompt goes directly to ${provider} with your key. API charges apply, including reviews and manual retries. Switching providers, ending the session or reloading clears your key.`, `每个单词和出题提示会直接发送给 ${provider}。出题、复测和手动重试均可能产生 API 费用。切换服务商、结束学习或刷新页面会清除密钥。`)}</small>
                        </> : <small>
                            {ui("Runs locally with WebGPU. No API key needed. First use downloads about ", "通过 WebGPU 在本地运行，无需 API 密钥。首次开始学习时需下载约 ")}{provider === "1.7B" ? "1.2" : "2.8"} GB{ui(" after you start.", " 的模型文件。")}
                        </small>}
                    {local && <small>{ui("Download source: Hugging Face", provider === "4B"
                        ? "下载源：魔搭 ModelScope（社区 ONNX 版），连接失败时尝试 Hugging Face。"
                        : "下载源：Hugging Face（分离权重版）。国内网络建议选择 4B。")}</small>}
                    {local && <div className="hardware" role="status">
                        <div className="row"><b>{ui("Device check", "硬件检测")}</b>
                            <button className="link" disabled={hardware.status === "checking"} onClick={hardware.retry}>{ui("Check again","重新检测")}</button>
                        </div>
                        <small className={hardware.status}>{hardwareMessage(hardware.status)}</small>
                        {hardware.space !== undefined && <small>
                            {ui("Estimated browser storage available: ", "浏览器预计可用存储：")}{hardware.space.toFixed(1)} GB
                            {hardware.space < downloadGB && ui(" · May be too low for a new download.", " · 可能不足以缓存新模型。")}
                        </small>}
                        {!blocked && <small>{ui("Available GPU memory cannot be verified. Loading may still fail.", "无法检测剩余显存，内存不足时仍可能加载失败。")}</small>}
                        <small>{ui("On phones or low-memory computers, try the demo or API first. Use Wi-Fi for model downloads.", "手机或内存较小的电脑建议先用轻量体验或 API。下载模型建议连接 Wi-Fi。")}</small>
                    </div>}
                    {local && <ModelCache key={provider} size={provider} refresh={hardware.retry} />}
                    {provider === "1.7B" && (
                        <small className="model-note">
                            {ui("Qwen3 1.7B may produce awkward sentences or translations. We recommend Qwen3 4B for more natural wording.", "Qwen3 1.7B 生成的例句或译文有时不够自然，建议使用 Qwen3 4B。")}
                        </small>
                    )}
                    <div className="summary">
                        <div className="row">{ui("Group size","每组题量")}<b>{ui("Up to 8","最多 8 题")}</b></div>
                        <div className="row">{ui("Review","复测范围")}<b>{ui("Missed & guessed","错题和蒙对的题")}</b></div>
                    </div>
                    <button className="start"
                        onClick={handleStart}
                        disabled={blocked || importing || !!bankBusy || entries.length === 0 || (cloud && (!key.trim() || !model.trim()))}
                    >
                        {ui("Start Learning", "开始学习")}
                    </button>

                    </section>
                </main>
            )}

            {session && (
                <div className="panel metrics">
                    {activeBank && !loading && <small role="status">{saveFailed
                        ? ui("Could not save. Keep this page open.", "保存失败，请勿关闭页面。")
                        : ui("Progress saved in this browser", "进度已保存在当前浏览器")}</small>}
                    <h2>{ui("Study Progress", "学习进度")} <small>{demo ? ui("Quick demo", "轻量体验") : poolOnly ? ui("Examples only", "纯例句") : cloud ? provider + " · " + model : "Qwen3 " + provider}</small></h2>

                    <p>
                        {ui(`Round ${session.round}`, `第 ${session.round} 轮`)}
                        {" · "}
                        {ui(`Group ${groupIndex + 1} / ${groups.length}`, `第 ${groupIndex + 1} 组，共 ${groups.length} 组`)}
                    </p>

                    <progress
                        value={session.masteredWords.size}
                        max={session.totalWords || 1}
                    />

                    <p>
                        {ui("Mastered:", "已掌握：")} {session.masteredWords.size}
                        /{session.totalWords}
                    </p>

                    <p>
                        {ui("Questions Attempted:", "累计答题：")} {session.totalAttempts}
                    </p>

                    <p>
                        {ui("Overall Accuracy:", "累计正确率：")} {
                            session.totalAttempts > 0
                                ? (
                                    session.totalCorrect /
                                    session.totalAttempts * 100
                                ).toFixed(1) + "%"
                                : "—"
                        }
                    </p>

                    <p>
                        {ui("Mastery Rate:", "掌握率：")} {
                            (
                                session.masteredWords.size /
                                (session.totalWords || 1) * 100
                            ).toFixed(1)
                        }%
                    </p>

                    <p>
                        {ui("Lucky Guesses:", "蒙对次数：")} {session.totalGuesses}
                    </p>

                    <p>
                        {ui("Review Pool:", "待复测词数：")} {session.reviewWords.size}
                    </p>

                    <hr />

                </div>
            )}

            {loading && (
                <div>

                    <p>
                        {stage || `${ui("Generating...", "正在出题…")} ${progress}/${total}`}
                    </p>

                    <progress
                        value={progress}
                        max={total}
                    />

                </div>
            )}

            {session && skipped.length > 0 && <details className="panel">
                <summary>{ui("Skipped · no matching example", "未找到匹配例句，已跳过")} ({skipped.length})</summary>
                <p>{skipped.join(", ")}</p>
            </details>}

            {error && <p>{error}</p>}

            {!loading && failedWords.length > 0 && (
                <div>

                    <p>
                        {ui("Failed words:", "生成失败的词：")} {failedWords.join(", ")}
                    </p>

                    <button
                        onClick={() =>
                            loadGroup(failedWords, questions)
                        }
                    >
                        {ui("Retry Failed Words", "重新生成失败的题目")}
                    </button>

                </div>
            )}

            {!loading &&
                failedWords.length === 0 &&
                questions.length > 0 && (
                    <Quiz
                      key={`${session?.round}-${groupIndex}`}
                      draft={draft} onDraft={setDraft} submitted={submitted}
                      questions={questions}
                      masteredWords={
                          session?.masteredWords ?? new Set<string>()
                      }
                      onComplete={handleComplete}
                  />
                )}

            {session && submitted && !finished && !loading && groupIndex + 1 === groups.length && !session.reviewWords.size &&
                <p>{ui("No more matching examples. Edit your list or choose a model to practise skipped words.", "没有更多匹配例句。可结束学习后调整词表，或选择模型练习跳过的词。")}</p>}
            {submitted && !finished && !loading && (groupIndex + 1 < groups.length || !!session?.reviewWords.size) && (
                <button onClick={handleNext}>

                    {groupIndex + 1 < groups.length
                        ? ui("Next Group", "下一组")
                        : ui("Start Review Round", "开始复测")}

                </button>
            )}

            {finished && (
                <div>

                    <h2>{ui("Session Complete!", "本次学习完成！")}</h2>

                    <p>
                        {skipped.length ? ui("All practised words mastered. Skipped words are excluded.", "本次练习的词已全部掌握，不含跳过的词。") : ui("All vocabulary has been mastered.", "已掌握全部单词。")}
                    </p>

                </div>
            )}

            {session && !loading && (
                <div>

                    <br />

                    <button
                        onClick={() => {
                            if (
                                (activeBank && !saveFailed) || finished ||
                                window.confirm(ui("End this study session?", "确定要结束本次学习吗？"))
                            ) {
                                handleReset()
                            }
                        }}
                    >
                        {finished
                            ? ui("Start New Session", "开始新一轮学习")
                            : activeBank && !saveFailed ? ui("Save and exit", "保存并退出") : ui("End Session", "结束学习")}
                    </button>

                </div>
            )}

        </div>
    )
}

export default App

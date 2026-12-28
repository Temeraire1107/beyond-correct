import { ui } from "./language"
import { useState } from "react"
import Quiz from "./components/Quiz"
import WordImport from "./components/WordImport"
import ModelCache from "./components/ModelCache"
import { demoQuestions } from "./demo"
import { useHardware, hardwareMessage } from "./hardware"
import type { PracticeLanguage } from "./types"
import { defaultSize, type LocalSize, loadModel, GenerationError, providers, type Provider } from "./ai"

import {
    parseWords,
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

function App() {

    const [key, setKey] = useState("")
    const [provider, setProvider] = useState<Provider | LocalSize>(defaultSize)
    const cloud = provider !== "1.7B" && provider !== "4B"
    const [model, setModel] = useState(providers.DeepSeek.model)

    const [language, setLanguage] = useState<PracticeLanguage>("fr")
    const [lists, setLists] = useState({fr: "", en: ""})
    const input = lists[language]
    const english = language === "en"
    function setInput(value: string | ((old: string) => string)) {
        setLists(old => ({...old, [language]: typeof value === "string" ? value : value(old[language])}))
    }
    const [importing, setImporting] = useState(false)

    const [questions, setQuestions] =
        useState<Question[]>([])

    const [groups, setGroups] =
        useState<string[][]>([])

    const [groupIndex, setGroupIndex] = useState(0)

    const [session, setSession] =
        useState<StudySession | null>(null)
    const [demo, setDemo] = useState(false)
    const hardware = useHardware(!session && !cloud)
    const blocked = !cloud && (hardware.status === "checking" || hardware.status === "unavailable")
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

    // Generate questions for a group
    async function loadGroup(
        words: string[],
        existing: Question[] = []
    ) {

        setLoading(true)
        setSubmitted(false)
        setProgress(0)
        setTotal(words.length)
        setQuestions(existing)
        setFailedWords([])
        setError("")

        try {

            if (!cloud) {
                setStage(ui("Loading Qwen…", "正在加载 Qwen…"))
                await loadModel(setStage, provider)
            }
            setStage("")
            const results = await generateBatch(
                words,
                (current, total) => {
                    setProgress(current)
                    setTotal(total)
                },
                cloud ? { provider, key: key.trim(), model: model.trim() } : undefined,
                language
            )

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

            setFailedWords(missing)

            if (missing.length > 0) {
                setError(
                    ui(`${missing.length} question(s) failed.`, `${missing.length} 道题生成失败。`)
                )
            }

        } catch (error) {

            console.error(error)
            setFailedWords(words)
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

        const words = parseWords(input)

        if (words.length === 0) return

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
        setDemo(false)

        setSession(null)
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
            <header><strong><img src={import.meta.env.BASE_URL + "mark.svg"} alt="" width="34"/>Beyond Correct</strong>
                <label className="language"><span>{ui("Practice", "练习语言")}</span>
                    <select aria-label={ui("Practice language","练习语言")} value={language}
                        disabled={!!session || importing}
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
                        <p>{ui(english ? "Practice English in context and see simpler English explanations after submission." : "Practice French in context and see English translations after submission.", `用${english ? "英语" : "法语"}例句练习填空，提交后查看中文翻译。答错和蒙对的词会自动进入复测。`)}</p>
                        <div className="demo-entry">
                            <button disabled={importing} onClick={startDemo}>{ui("Try 8 questions", "轻量体验 · 8 题")}</button>
                            <small>{ui("Built-in examples · No model download or API key", "内置例题 · 无需下载模型或填写 API 密钥")}</small>
                        </div>
                        <img src={import.meta.env.BASE_URL + (english ? "english.svg" : "cards.svg")} alt="" />
                    </section>
                    <section className="editor panel">
                        <div className="row"><h2>{ui("Vocabulary", "我的词表")}</h2>
                            <span className="count">{parseWords(input).length} {ui("unique words", "个单词")}</span></div>
                        <textarea rows={7} lang={language} aria-label={english ? ui("English vocabulary","英语单词") : ui("French vocabulary","法语单词")}
                            placeholder={ui("Enter one word per line or separate with commas…", "每行输入一个单词，或用逗号分隔…")}
                            value={input} onChange={e => setInput(e.target.value)} />
                        <div className="row note"><span>{ui("Duplicates are removed automatically", "自动过滤重复单词")}</span>
                            {!input.trim() && <button className="link" disabled={importing}
                                onClick={() => setInput(english ? "achieve\ncurious\nborrow\npatient\ndespite\nconfidence\nrarely\nfuture" : "réussir\ndévouement\nfainéant\naccueillir\nmalgré\nconfiance\nsouvent\navenir")}>
                                {ui("Fill sample words", "填入示例单词")}</button>}
                        </div>
                        <WordImport key={language} language={language} busy={importing} setBusy={setImporting}
                            append={words => setInput(old => parseWords([old, ...words].join("\n")).join("\n"))} />
                    </section>
                    <section className="settings panel">
                        <h2>{ui("Practice settings", "练习设置")}</h2>
                        <label>{ui("Choose a model or API", "选择模型或 API")}{" "}
                            <select value={provider} onChange={e => {
                                const next = e.target.value as Provider | LocalSize
                                setKey("")
                                setProvider(next)
                                if (next !== "1.7B" && next !== "4B") setModel(providers[next].model)
                            }}>
                                <optgroup label={ui("On this device", "本地模型")}>
                                    <option value="1.7B">Qwen3 1.7B</option>
                                    <option value="4B">Qwen3 4B</option>
                                </optgroup>
                                <optgroup label={ui("Your API key", "自带 API 密钥")}>
                                    {Object.keys(providers).map(name => <option key={name}>{name}</option>)}
                                </optgroup>
                            </select>
                        </label>
                        {cloud ? <>
                        <label>{provider} {ui("API key", "API 密钥")} <input key={provider} type="password" autoComplete="off" value={key}
                            onChange={e => setKey(e.target.value)} /></label>
                        <p><label>{ui("Model", "模型")} <input value={model} onChange={e => setModel(e.target.value)} /></label></p>
                        <small>{ui(`Each word and prompt goes directly to ${provider} with your key. API charges apply, including reviews and manual retries. Switching providers, ending the session or reloading clears your key.`, `每个单词和出题提示会直接发送给 ${provider}。出题、复测和手动重试均可能产生 API 费用。切换服务商、结束学习或刷新页面会清除密钥。`)}</small>
                        </> : <small>
                            {ui("Runs locally with WebGPU. No API key needed. First use downloads about ", "通过 WebGPU 在本地运行，无需 API 密钥。首次开始学习时需下载约 ")}{provider === "1.7B" ? "1.2" : "2.8"} GB{ui(" after you start.", " 的模型文件。")}
                        </small>}
                    {!cloud && <small>{ui("Download source: Hugging Face", provider === "4B"
                        ? "下载源：魔搭 ModelScope（社区 ONNX 版），连接失败时尝试 Hugging Face。"
                        : "下载源：Hugging Face（分离权重版）。国内网络建议选择 4B。")}</small>}
                    {!cloud && <div className="hardware" role="status">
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
                    {!cloud && <ModelCache key={provider} size={provider} refresh={hardware.retry} />}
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
                        disabled={blocked || importing || parseWords(input).length === 0 || (cloud && (!key.trim() || !model.trim()))}
                    >
                        {ui("Start Learning", "开始学习")}
                    </button>

                    </section>
                </main>
            )}

            {session && (
                <div className="panel metrics">
                    <h2>{ui("Study Progress", "学习进度")} <small>{demo ? ui("Quick demo", "轻量体验") : cloud ? provider + " · " + model : "Qwen3 " + provider}</small></h2>

                    <p>
                        {ui(`Round ${session.round}`, `第 ${session.round} 轮`)}
                        {" · "}
                        {ui(`Group ${groupIndex + 1} / ${groups.length}`, `第 ${groupIndex + 1} 组，共 ${groups.length} 组`)}
                    </p>

                    <progress
                        value={session.masteredWords.size}
                        max={session.totalWords}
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
                                session.totalWords * 100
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
                      questions={questions}
                      masteredWords={
                          session?.masteredWords ?? new Set<string>()
                      }
                      onComplete={handleComplete}
                  />
                )}

            {submitted && !finished && !loading && (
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
                        {ui("All vocabulary has been mastered.", "已掌握全部单词。")}
                    </p>

                </div>
            )}

            {session && !loading && (
                <div>

                    <br />

                    <button
                        onClick={() => {
                            if (
                                finished ||
                                window.confirm(ui("End this study session?", "确定要结束本次学习吗？"))
                            ) {
                                handleReset()
                            }
                        }}
                    >
                        {finished
                            ? ui("Start New Session", "开始新一轮学习")
                            : ui("End Session", "结束学习")}
                    </button>

                </div>
            )}

        </div>
    )
}

export default App

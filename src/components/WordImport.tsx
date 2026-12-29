import { useEffect, useRef, useState } from "react"
import { ui } from "../language"
import { extractVocabularyEntries, formatVocabularyEntry } from "../vocabulary"

type Props = { language: "fr" | "en", busy: boolean, setBusy: (value: boolean) => void, append: (words: string[]) => void }

export default function WordImport({ language, busy, setBusy, append }: Props) {
    const [message, setMessage] = useState("")
    const [force, setForce] = useState(false)
    const [phrases, setPhrases] = useState(false)
    const cancel = useRef<() => void>(() => {})
    useEffect(() => () => cancel.current(), [])

    function read(file: File) {
        const frame = document.createElement("iframe")
        frame.hidden = true
        frame.sandbox.add("allow-scripts")
        frame.src = import.meta.env.BASE_URL + "recognize.html"
        let raw = ""
        let timer: number
        function stop() {
            clearTimeout(timer)
            window.removeEventListener("message", receive)
            frame.remove()
            setBusy(false)
            setMessage("")
        }
        function fail() {
            stop()
            setMessage(ui("Could not read the file. Check the file and your connection.", "识别失败，请检查文件和网络连接。"))
        }
        function receive({source, data}: MessageEvent) {
            if (source !== frame.contentWindow || !data) return
            clearTimeout(timer)
            timer = window.setTimeout(fail, 120000)
            if (data.ready) frame.contentWindow?.postMessage({file, force, language}, "*")
            if (data.progress) setMessage(ui("PDF page ", "正在识别 PDF 第 ") + data.progress + ui("", " 页"))
            if (typeof data.text === "string") raw += data.text + "\n"
            if (data.error) return fail()
            if (data.done) {
                stop()
                const entries = extractVocabularyEntries(raw, phrases, language)
                if (entries.length) append(entries.map(formatVocabularyEntry))
                setMessage(entries.length
                    ? ui(`Recognized ${entries.length} entries. Review the words and their original definitions below before starting.`, `识别出 ${entries.length} 个词条。请在下方核对、修改单词和原始释义，再开始学习。`)
                    : ui("No words found. Try a clearer image or force OCR.", "未识别到单词，请换清晰图片或强制使用 OCR。"))
            }
        }
        setMessage(ui("Reading file…", "正在识别文件…"))
        setBusy(true)
        cancel.current = stop
        timer = window.setTimeout(fail, 120000)
        window.addEventListener("message", receive)
        document.body.append(frame)
    }

    return <div className="import">
        <label className="upload">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 15V3m-5 5 5-5 5 5M4 14v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5"/></svg>
        {ui("Import PDF or image", "导入 PDF 或图片")}
        <input aria-label={ui("Choose file","选择文件")} type="file" disabled={busy}
            accept=".pdf,.png,.jpg,.jpeg,.webp" style={{maxWidth:"100%"}}
            onChange={e => {
                const file = e.target.files?.[0]
                e.target.value = ""
                if (file) read(file)
            }} /></label>
        <div><label><input type="checkbox" disabled={busy} checked={phrases}
            onChange={e => setPhrases(e.target.checked)} />{ui("Keep phrases by line", "按行保留短语")}</label>
        <label><input type="checkbox" disabled={busy} checked={force}
            onChange={e => setForce(e.target.checked)} />{ui("Force PDF OCR", "强制 PDF 文字识别")}</label></div>
        <small>{ui("Files are processed in your browser. Recognition tools load online.", "文件在浏览器内处理，识别工具需联网加载。")}</small>
        <small>{ui("Definitions use word : definition, tab, a dash, or directly follow a French/English word (OCR). Imported definitions remain editable and are never rewritten by a model.", "释义支持 `单词 : 释义`、Tab、破折号，或直接跟在法/英文单词后（中文 OCR 常见）；导入后可在词表中编辑，模型不会改写你的原始释义。")}</small>
        <div role="status">{message}</div>
        {busy && <button onClick={() => cancel.current()}>{ui("Cancel", "取消")}</button>}
    </div>
}

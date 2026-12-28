import { useEffect, useState } from "react"
import type { LocalSize } from "../ai"
import { ui } from "../language"

const cacheName = "transformers-cache"

export function belongsToModel(url: string, size: LocalSize) {
    const repo = size === "4B" ? "onnx-community/Qwen3-4B-ONNX" : "huggingworld/Qwen3-1.7B"
    return url.startsWith(`https://huggingface.co/${repo}/resolve/main/`) ||
        url.startsWith(`https://modelscope.cn/models/${repo}/resolve/master/`)
}

async function entries(size: LocalSize) {
    if (!await caches.has(cacheName)) return []
    const cache = await caches.open(cacheName)
    return (await cache.keys()).filter(request => belongsToModel(request.url, size))
}

export default function ModelCache({size, refresh}: {size: LocalSize, refresh: () => void}) {
    const [count, setCount] = useState<number>()
    const [message, setMessage] = useState("")
    const [busy, setBusy] = useState(false)
    useEffect(() => {
        let active = true
        entries(size).then(files => {
            if (active) setCount(files.length)
        }).catch(() => {
            if (active) setMessage(ui("Browser cache is inaccessible.", "无法读取浏览器缓存。"))
        })
        return () => { active = false }
    }, [size])

    async function clear() {
        if (!window.confirm(ui(
            `Clear Qwen3 ${size} files for this site? Other tabs on this origin may use them. You may need to download them again.`,
            `清除本站的 Qwen3 ${size} 缓存？同一域名下的其他页面也可能使用这些文件。下次使用可能需要重新下载。`
        ))) return
        setBusy(true)
        try {
            const files = await entries(size)
            const cache = await caches.open(cacheName)
            for (const file of files) await cache.delete(file)
            const remaining = await entries(size)
            setCount(remaining.length)
            setMessage(remaining.length
                ? ui("Some files remain. Close other tabs and try again.", "部分文件仍在缓存中，请关闭其他标签页后重试。")
                : ui("Model cache cleared. Close tabs using it to release memory.", "模型缓存已清除。关闭使用该模型的标签页可释放运行内存。"))
            refresh()
        } catch {
            setMessage(ui("Could not clear all files. Check browser site data.", "未能清除全部文件，请检查浏览器的网站数据。"))
        } finally {
            setBusy(false)
        }
    }

    return <div className="cache-info">
        <small>{ui("Saved in this browser’s site data, not Downloads.", "模型保存在当前浏览器的「网站数据」里，不在下载文件夹中。")}</small>
        <details>
            <summary>{ui("Manage model cache", "管理模型缓存")} · Qwen3 {size}</summary>
            <small>{location.host} · Cache Storage / {cacheName}</small>
            <small>{ui("On phones and computers, you can also clear this site’s data in browser settings. This removes other site data too.", "手机和电脑也可在浏览器设置中找到本站并清除网站数据，但这会一并删除本站的其他数据。")}</small>
            {count !== undefined && <small>{count ? ui(`Found ${count} cached files.`, `检测到 ${count} 个缓存文件。`) : ui("No cached files found.", "未检测到该模型的缓存文件。")}</small>}
            {!!count && <button className="link" disabled={busy} onClick={clear}>
                {ui("Clear this model’s cache", "仅清除此模型的缓存")}
            </button>}
            <small role="status">{message}</small>
        </details>
    </div>
}

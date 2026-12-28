import { useEffect, useState } from "react"
import { ui } from "./language"

type Status = "checking" | "unavailable" | "limited" | "ready" | "unknown"
type Hardware = { status: Status, space?: number }

export async function detectHardware(): Promise<Hardware> {
    const space = navigator.storage?.estimate?.().then(({ quota, usage }) =>
        quota == null || usage == null ? undefined : Math.max(0, quota - usage) / 1e9
    ).catch(() => undefined)
    let status: Status = "unavailable"
    try {
        const gpu = (navigator as Navigator & {
            gpu?: { requestAdapter(): Promise<{features: {has(feature: string): boolean}} | null> }
        }).gpu
        const adapter = await gpu?.requestAdapter()
        if (adapter) status = adapter.features.has("shader-f16") ? "ready" : "limited"
    } catch {
        status = "unknown"
    }
    return {status, space: await space}
}

export function useHardware(active: boolean) {
    const [result, setResult] = useState<Hardware>({status:"checking"})
    const [run, setRun] = useState(0)
    useEffect(() => {
        if (!active) return
        let current = true
        setResult({status:"checking"})
        const timeout = window.setTimeout(() => {
            if (current) setResult({status:"unknown"})
        }, 8000)
        detectHardware().then(value => {
            if (current) setResult(value)
        }).catch(() => {
            if (current) setResult({status:"unknown"})
        }).finally(() => clearTimeout(timeout))
        return () => { current = false; clearTimeout(timeout) }
    }, [active, run])
    return {...result, retry: () => setRun(n => n + 1)}
}

export function hardwareMessage(status: Status) {
    return {
        checking: ui("Checking WebGPU…", "正在检测 WebGPU…"),
        unavailable: ui("WebGPU unavailable. Try the demo or use an API.", "当前浏览器无法使用 WebGPU，请选择轻量体验或 API。"),
        limited: ui("WebGPU available, but FP16 is missing. Qwen may fail to load.", "WebGPU 可用，但缺少 FP16 支持，Qwen 可能无法加载。"),
        ready: ui("WebGPU and FP16 available", "WebGPU 和 FP16 可用"),
        unknown: ui("Unable to check WebGPU. Local inference may fail.", "无法确认 WebGPU 状态，本地模型可能无法运行。")
    }[status]
}

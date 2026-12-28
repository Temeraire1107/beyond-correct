const upstream = "https://huggingface.co/onnx-community/Qwen3-4B-ONNX/resolve/main/"
const domestic = "https://modelscope.cn/models/onnx-community/Qwen3-4B-ONNX/resolve/master/"

// Only intercept uncached files of this exact model. Keep Transformers.js cache
// keys unchanged so switching the interface language doesn't redownload weights.
type ModelFetch = (input: string | URL, init?: RequestInit) => Promise<Response>
export function preferModelScope(original: ModelFetch, fallback: () => void): ModelFetch {
    return async (input, init) => {
        const url = String(input)
        if (!url.startsWith(upstream) || (init?.method ?? "GET") !== "GET") {
            return original(input, init)
        }
        const controller = new AbortController()
        const timeout = setTimeout(() => controller.abort(), 15000)
        try {
            const response = await original(domestic + url.slice(upstream.length), {
                credentials: "omit",
                referrerPolicy: "no-referrer",
                signal: init?.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal
            })
            if (response.status === 200 && !response.headers.get("content-type")?.includes("text/html")) {
                return response
            }
            void response.body?.cancel().catch(() => {})
        } catch (error) {
            if (init?.signal?.aborted) throw error
        } finally {
            clearTimeout(timeout)
        }
        fallback()
        return original(input, init)
    }
}

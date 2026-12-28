import { ui } from "./language"
import { frenchPrompt } from './prompts/french'
import type { Question } from './types'

const params = new URLSearchParams(location.search)
export type LocalSize = "1.7B" | "4B"
export const defaultSize: LocalSize = params.get("model")?.toLowerCase() === "4b" ? "4B" : "1.7B"
let modelSize: LocalSize = defaultSize

async function createGenerator(report?: (message: string) => void) {
    const { pipeline } = await import('@huggingface/transformers')
    const split = modelSize === "1.7B"
    return await pipeline(
        "text-generation",
        split ? "huggingworld/Qwen3-1.7B" : `onnx-community/Qwen3-${modelSize}-ONNX`,
        {
            device: "webgpu",
            dtype: "q4f16",
            ...(split ? { use_external_data_format: true } : {}),
            progress_callback(event) {
                if (event.status === "progress" && event.file.includes(".onnx")) {
                    report?.(`${ui("Loading", "正在加载")} ${event.file} · ${Math.round(event.loaded / 1048576)} MiB`)
                }
                if (event.status === "done" && event.file.includes(".onnx")) {
                    report?.(ui("Preparing WebGPU session…", "正在初始化 WebGPU…"))
                }
            }
        }
    )
}

let generator: Awaited<ReturnType<typeof createGenerator>> | null = null

export async function loadModel(report?: (message: string) => void, size: LocalSize = modelSize) {
    if (size !== modelSize) {
        await generator?.dispose()
        generator = null
        modelSize = size
    }
    if (generator !== null) {
        return generator
    }

    console.log("Loading model...")

    try {
        generator = await createGenerator(report)
    } catch (error) {
        console.error(error)
        const reason = String(error)
        throw new GenerationError(reason.includes("bad_alloc")
            ? ui("Qwen could not allocate memory during initialization.", "Qwen 初始化时无法分配内存。")
            : reason.includes("fetch") ? ui("Could not fetch Qwen files. Check your connection.", "无法下载 Qwen 文件，请检查网络连接。")
            : ui("Qwen initialization failed. Check WebGPU and model files.", "Qwen 初始化失败，请检查 WebGPU 和模型文件。"))
    }

    console.log("Model loaded successfully!")

    return generator
}

export const providers = {
    DeepSeek: { url: "https://api.deepseek.com/chat/completions", model: "deepseek-flash" },
    OpenAI: { url: "https://api.openai.com/v1/chat/completions", model: "gpt-4o-mini" }
}
export type Provider = keyof typeof providers
export type ApiConfig = { provider: Provider, key: string, model: string }
export class GenerationError extends Error {}

async function apiText(word: string, api: ApiConfig) {
    const response = await fetch(providers[api.provider].url, {
        method: "POST",
        redirect: "error",
        credentials: "omit",
        signal: AbortSignal.timeout(60000),
        headers: {
            Authorization: `Bearer ${api.key}`,
            "Content-Type": "application/json"
        },
        body: JSON.stringify({
            model: api.model,
            ...(api.provider === "DeepSeek" ? { thinking: { type: "disabled" } } : {}),
            messages: [{ role: "user", content: frenchPrompt(word).replace("/no_think", "") }],
            response_format: { type: "json_object" }
        })
    }).catch(() => { throw new GenerationError(ui(`${api.provider} request failed. Check your connection and browser permissions.`, `${api.provider} 请求失败，请检查网络连接和浏览器权限。`)) })
    if (!response.ok) throw new GenerationError(ui(`${api.provider} error ${response.status}. Check your key, model and quota.`, `${api.provider} 错误 ${response.status}，请检查密钥、模型和可用额度。`))
    const data = await response.json()
    return data.choices?.[0]?.message?.content
}

async function localText(word: string) {
    const model = await loadModel()

    const prompt = frenchPrompt(word, modelSize === "1.7B")

    const messages = [
        {
            role: "user",
            content: prompt
        }
    ]

    const output = await model(messages, {
      max_new_tokens: 256,
      do_sample: true,
      temperature: 0.7,
      top_p: 0.9,
      top_k: 20
  })

    const result = output.flat()[0].generated_text

    const text = typeof result === "string"
        ? result
        : result[result.length - 1].content

    return text
}

export async function generateQuestion(word: string, id: number, api?: ApiConfig): Promise<Question> {
    const text = api ? await apiText(word, api) : await localText(word)
    if (typeof text !== "string") {
      throw new Error("AI output is not a string")
  }
    const start = text.indexOf("{")
    const end = text.lastIndexOf("}")

    if (start === -1 || end <= start) {
        throw new Error("AI did not return JSON")
    }

    const data = JSON.parse(text.slice(start, end + 1))

    if (
        typeof data.sentence !== "string" ||
        typeof data.translation !== "string"
    ) {
        throw new Error("Invalid question format")
    }

    const escapedWord = word.replace(
        /[.*+?^${}()|[\]\\]/g,
        '\\$&'
    )

    const pattern = new RegExp(
        `(?<!\\p{L})${escapedWord}(?!\\p{L})`,
        "giu"
    )

    const matches = data.sentence.match(pattern)

    if (!matches || matches.length !== 1) {
        throw new Error("Target word missing or repeated")
    }

    const blankSentence = data.sentence.replace(
        pattern,
        "_____"
    )

    return {
        id: id,
        word: word,
        sentence: blankSentence,
        answer: word,
        translation: data.translation,
        language: "fr"
    }
}

import { ui, chinese } from "./language"
import { preferModelScope } from "./modelSource"
import { frenchPrompt } from './prompts/french'
import { describeFrenchFormAnalyses, findFrenchFormMatches, type FrenchFormMatchResult } from './forms'
import { describeEnglishFormAnalyses, findEnglishFormMatches, normalizeEnglishForm, type EnglishFormMatchResult } from './englishForms'
import { matchesEnglishGloss, plausibleEnglishPart, tryEnglishTatoebaQuestion } from './englishExamples'
import { isFrenchLemmaForm, supportsDefinitionEvidence, supportsFrenchInflection, tryTatoebaQuestion } from './examples'
import type { PracticeLanguage, Question } from './types'

const params = new URLSearchParams(location.search)
export type LocalSize = "1.7B" | "4B"
const requested = params.get("model")?.toLowerCase()
export const defaultSize: LocalSize = requested === "1.7b" ? "1.7B" : requested === "4b" || chinese ? "4B" : "1.7B"
let modelSize: LocalSize = defaultSize

async function createGenerator(report?: (message: string) => void) {
    const { pipeline, env } = await import('@huggingface/transformers')
    const split = modelSize === "1.7B"
    const original = env.fetch
    if (chinese && !split) {
        env.fetch = preferModelScope(original, () => report?.("魔搭暂不可用，正在尝试 Hugging Face…"))
    }
    try {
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
    } finally {
        env.fetch = original
    }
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
export class NoPoolExample extends Error {}
export class GenerationError extends Error {}

function promptFor(word: string, language: PracticeLanguage, simple = false, definition = "") {
    if (language === "fr") return frenchPrompt(word, simple, ui("English", "Simplified Chinese"), definition)
    const meaningHint = definition.trim()
        ? `\nThe learner supplied this original definition for the target sense (respect its meaning; do not rewrite it): ${JSON.stringify(definition)}\n`
        : ""
    return `Create one English vocabulary exercise.
Write a natural English sentence of 8 to 15 words. Use exactly ONE correct form of "${word}" once: either the base form or one correctly inflected form (plural, past tense, past participle, third-person singular, etc.). Do not use two different forms of the same lemma. Do not leave a blank. Use simple everyday language.
Follow the requested sense and part of speech when supplied. When translating into Chinese, include the requested Chinese sense verbatim where possible. Use a natural tense for the sentence.
${meaningHint}
For example, "She borrowed my pen to write down the address." uses "borrowed" as the past form of "borrow".
Show the meaning through a concrete action, contrast or consequence.
${ui("Explain the meaning of the sentence in simpler English without repeating the original sentence.", "Translate the entire sentence into natural Simplified Chinese.")}
Return only valid JSON: {"sentence":"English sentence","translation":"${ui("Simple English explanation","简体中文翻译")}"}.
Target: "${word}"
/no_think`
}

async function apiText(word: string, api: ApiConfig, language: PracticeLanguage, definition = "") {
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
            messages: [{ role: "user", content: promptFor(word, language, false, definition).replace("/no_think", "") }],
            response_format: { type: "json_object" }
        })
    }).catch(() => { throw new GenerationError(ui(`${api.provider} request failed. Check your connection and browser permissions.`, `${api.provider} 请求失败，请检查网络连接和浏览器权限。`)) })
    if (!response.ok) throw new GenerationError(ui(`${api.provider} error ${response.status}. Check your key, model and quota.`, `${api.provider} 错误 ${response.status}，请检查密钥、模型和可用额度。`))
    const data = await response.json()
    return data.choices?.[0]?.message?.content
}

async function localText(word: string, language: PracticeLanguage, definition = "", report?: (message: string) => void, size?: LocalSize) {
    const model = await loadModel(report, size)

    const prompt = promptFor(word, language, modelSize === "1.7B", definition)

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

export interface QuestionContext {
    localSize?: LocalSize
    poolOnly?: boolean
    dictionaryEntry?: boolean
    partOfSpeech?: string
    /** Learner-supplied definition, shown verbatim and used only as a sense hint. */
    definition?: string
    /** Pool sentence IDs already used by earlier questions in the same exercise group. */
    usedExampleIds?: ReadonlySet<number>
    /** Optional callback for local-model loading progress. */
    report?: (message: string) => void
}

export async function generateQuestion(
    word: string,
    id: number,
    api?: ApiConfig,
    language: PracticeLanguage = "fr",
    groupWords: string[] = [word],
    context: QuestionContext = {},
): Promise<Question> {
    const definition = context.definition?.trim() ? context.definition : undefined

    // Try the French pool before loading a model or calling the API.
    if (language === "fr") {
        try {
            const exampleQuestion = await tryTatoebaQuestion({
                word, id, definition, groupWords,
                translationLanguage: chinese ? "zh" : "en",
                usedSentenceIds: context.usedExampleIds,
            })
            if (exampleQuestion) return exampleQuestion
        } catch (error) {
            if (context.poolOnly) throw error
            console.warn("French example pool unavailable; using model generation", error)
        }
    }

    // Chinese-interface English practice (the default for Chinese UI) uses the
    // English pool with its existing Chinese translations. Other UI modes keep
    // the model's simpler-English explanation behaviour.
    if (language === "en" && (chinese || context.poolOnly)) {
        try {
            const exampleQuestion = await tryEnglishTatoebaQuestion({
                partOfSpeech: context.partOfSpeech, dictionaryEntry: context.dictionaryEntry,
                word, id, definition, groupWords,
                translationLanguage: chinese ? "zh" : "en",
                usedSentenceIds: context.usedExampleIds,
            })
            if (exampleQuestion) return exampleQuestion
        } catch (error) {
            if (context.poolOnly) throw error
            console.warn("English example pool unavailable; using model generation", error)
        }
    }

    if (context.poolOnly) throw new NoPoolExample(word)
    const hint = language === "en" && context.partOfSpeech
        ? [context.partOfSpeech, definition].filter(Boolean).join(" ") : definition
    const text = api
        ? await apiText(word, api, language, hint ?? "")
        : await localText(word, language, hint ?? "", context.report, context.localSize)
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

    if (!data.translation.trim() || /\p{Script=Han}/u.test(data.sentence) ||
        /\p{Script=Han}/u.test(data.translation) !== chinese ||
        data.translation.trim() === data.sentence.trim()) {
        throw new Error("Unexpected sentence or translation language")
    }
    let blankSentence: string | undefined
    let answerForm: string | undefined
    let answerFormLabel: string | undefined

    if (language === "fr") {
        let resolved: FrenchFormMatchResult | undefined
        try {
            resolved = await findFrenchFormMatches(data.sentence, word, groupWords)
        } catch (error) {
            // Keep the formal flow usable if the optional form index cannot be
            // fetched; the exact-lemma fallback below handles that case.
            console.warn("French form index unavailable; using exact-lemma fallback", error)
        }
        if (resolved?.matches.length) {
            if (resolved.matches.length !== 1) {
                throw new Error("Target word missing or repeated")
            }
            const match = resolved.matches[0]
            if (match.ambiguousWithGroup.length) {
                throw new Error("Target form is ambiguous within this exercise group")
            }
            if (match.competingLemmas.length && !isFrenchLemmaForm(word, match.text) &&
                !supportsFrenchInflection(word, definition, [data.translation])) {
                throw new Error("Ambiguous French inflection without matching definition")
            }
            blankSentence = data.sentence.slice(0, match.start) + "_____" + data.sentence.slice(match.end)
            answerForm = match.text
            answerFormLabel = describeFrenchFormAnalyses(match.analyses)
        }
    } else if (language === "en") {
        if (chinese && definition && !context.dictionaryEntry && /[\u3400-\u9fff]/u.test(definition) &&
            !matchesEnglishGloss(definition, data.translation)) {
            throw new Error("English translation does not match the requested gloss")
        }
        let resolved: EnglishFormMatchResult | undefined
        try {
            resolved = await findEnglishFormMatches(data.sentence, word, groupWords)
        } catch (error) {
            console.warn("English form index unavailable; using exact-lemma fallback", error)
        }
        if (resolved?.matches.length) {
            if (resolved.matches.length !== 1) {
                throw new Error("Target word missing or repeated")
            }
            const match = resolved.matches[0]
            if (match.ambiguousWithGroup.length) {
                throw new Error("Target form is ambiguous within this exercise group")
            }
            if (!plausibleEnglishPart(context.partOfSpeech, data.sentence, match.start, match.end)) {
                throw new Error("English part of speech conflicts with context")
            }
            if (match.competingLemmas.length &&
                normalizeEnglishForm(match.text) !== normalizeEnglishForm(word) &&
                !supportsDefinitionEvidence(word, definition, [data.sentence, data.translation])) {
                throw new Error("Ambiguous English inflection without matching definition")
            }
            blankSentence = data.sentence.slice(0, match.start) + "_____" + data.sentence.slice(match.end)
            answerForm = match.text
            answerFormLabel = describeEnglishFormAnalyses(match.analyses)
        }
    }

    if (blankSentence === undefined) {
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

        blankSentence = data.sentence.replace(
            pattern,
            "_____"
        )
    }
    if (blankSentence === undefined) {
        throw new Error("Target word missing or repeated")
    }

    return {
        id: id,
        word: word,
        sentence: blankSentence,
        answer: word,
        translation: data.translation,
        language,
        ...(definition ? { definition } : {}),
        answerForm,
        answerFormLabel
    }
}

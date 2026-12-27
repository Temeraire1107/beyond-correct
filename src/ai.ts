import { pipeline } from '@huggingface/transformers'
import { frenchPrompt } from './prompts/french'
import type { Question } from './types'

async function createGenerator() {
    return await pipeline(
        "text-generation",
        "onnx-community/Qwen3-4B-ONNX",
        {
            device: "webgpu",
            dtype: "q4f16"
        }
    )
}

let generator: Awaited<ReturnType<typeof createGenerator>> | null = null

export async function loadModel() {
    if (generator !== null) {
        return generator
    }

    console.log("Loading model...")

    generator = await createGenerator()

    console.log("Model loaded successfully!")

    return generator
}

export async function generateQuestion(
    word: string,
    id: number
): Promise<Question> {

    const model = await loadModel()

    const prompt = frenchPrompt(word)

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

    console.log("AI output:", text)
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
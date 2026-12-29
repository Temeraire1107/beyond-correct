/**
 * Optional CPU substitute validation for the Qwen3-1.7B dictionary prompts.
 *
 * Run from the repository root: `npm.cmd run report:qwen17-cpu`.
 * It downloads the ~1.2 GB q4f16 ONNX model (the same huggingworld repository
 * and dtype selected by lfm-test.html) into .cache/transformers, adds the
 * same /no_think suffix for Qwen, and writes docs/qwen17-cpu-validation.json.
 * CPU is NOT the browser WebGPU path; the JSON records that distinction.
 * Sampling is stochastic, so a rerun will not be bit-for-bit identical.
 */
import { pipeline, env } from '@huggingface/transformers'
import { resolve } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import { FrenchDictionary } from '../src/dictionary.ts'
import { buildFrenchDictionaryPrompt } from '../src/prompts/frenchDictionary.ts'
import { checkGeneratedSentence } from '../src/sentenceCheck.ts'

const MAX_RETRIES = 5
const BENCHMARK = ['responsabilité', 'dévouement', 'patience', 'gentillesse', 'jalousie', 'honnêteté', 'confiance', 'courage']
const SEEDED_SAMPLE = ['jardin', 'neige', 'réussir', 'habiter', 'propre', 'clair', 'être', 'café']
const WORDS = [...BENCHMARK, ...SEEDED_SAMPLE]

const started = new Date().toISOString()
env.cacheDir = resolve('.cache/transformers')
env.allowLocalModels = false
const dictionary = new FrenchDictionary({
    baseUrl: 'https://dictionary.test/dictionary/fr/',
    fetcher: async (input) => {
        const url = new URL(String(input))
        const relative = decodeURIComponent(url.pathname.replace('/dictionary/fr/', ''))
        return new Response(await readFile(resolve('public/dictionary/fr', relative)), { status: 200 })
    },
    useCacheStorage: false,
})

console.log('Loading CPU q4f16 Qwen3-1.7B (huggingworld/Qwen3-1.7B)…')
const loadStart = performance.now()
const generator = await pipeline('text-generation', 'huggingworld/Qwen3-1.7B', {
    dtype: 'q4f16', device: 'cpu', use_external_data_format: true, progress_callback(event) {
        if (event.status === 'progress' && event.file?.includes('.onnx_data') && event.total && Math.round(100 * event.loaded / event.total) % 25 === 0) {
            console.log('download', event.file, Math.round(100 * event.loaded / event.total) + '%')
        }
    },
})
const loadMs = Math.round(performance.now() - loadStart)
console.log('MODEL_READY_MS', loadMs)

const results = []
try {
    for (const word of WORDS) {
        const lookup = await dictionary.lookup(word)
        const grounded = buildFrenchDictionaryPrompt(word, lookup)
        if (!grounded) throw new Error('missing prompt for ' + word)
        const before = performance.now()
        const attempts = []
        let passedAt = null
        for (let n = 0; n <= MAX_RETRIES; n++) {
            const t = performance.now()
            const out = await generator([{ role: 'user', content: grounded.text + '\n/no_think' }], {
                max_new_tokens: 56, do_sample: true, temperature: n < 3 ? 0.55 : 0.75, top_p: 0.9, top_k: 40, return_full_text: false,
            })
            const text = out.flat()[0].generated_text
            const raw = typeof text === 'string' ? text : text[text.length - 1].content
            if (typeof raw !== 'string') throw new Error('Unexpected model output')
            const checked = checkGeneratedSentence(raw, word, true)
            attempts.push({ attempt: n + 1, generationMs: Math.round(performance.now() - t), raw, ...checked })
            if (checked.passed) { passedAt = n; break }
        }
        const row = {
            word, category: grounded.category, glossShown: grounded.gloss ?? null, expressionsShown: grounded.expressions,
            prompt: grounded.text, totalMs: Math.round(performance.now() - before), attempts, passedAt,
            firstPass: passedAt === 0, finalPass: passedAt !== null,
        }
        results.push(row)
        console.log(JSON.stringify({ word, passedAt, attempts: attempts.length, last: attempts.at(-1)?.sentence }))
    }
} finally {
    await generator.dispose()
}

const output = {
    status: 'completed',
    startedAt: started,
    completedAt: new Date().toISOString(),
    environment: {
        runtime: `Node ${process.version}`,
        platform: process.platform,
        architecture: process.arch,
        model: 'huggingworld/Qwen3-1.7B',
        dtype: 'q4f16',
        device: 'cpu',
        note: 'This is a CPU substitute validation with the same repository, q4f16 files, prompt suffix and generation settings as the lfm-test.html Qwen3-1.7B path, NOT the browser WebGPU run. Sampling is stochastic; results are not bit-reproducible.',
    },
    modelLoadMs: loadMs,
    maxRetries: MAX_RETRIES,
    sampling: { do_sample: true, temperature: [0.55, 0.55, 0.55, 0.75, 0.75, 0.75], top_p: 0.9, top_k: 40, max_new_tokens: 56 },
    strategy: 'Optional dictionary expressions: collocations are hints only; other verbs may be conjugated. Hard gate: exact target token once; 8–15 whitespace words; one complete sentence; basic French clue list; no common English leakage.',
    validationGate: 'Target token exactly once; 8–15 whitespace words; one sentence with final punctuation; basic French clue list; no common English leakage. Dictionary expressions are NOT required and are not checked. This gate does NOT prove grammar or semantic quality.',
    wordSets: { benchmarkEight: BENCHMARK, seededSampleSubset: SEEDED_SAMPLE },
    results,
    summary: {
        words: results.length,
        firstPass: results.filter(r => r.firstPass).length,
        firstPassPct: +(100 * results.filter(r => r.firstPass).length / results.length).toFixed(2),
        finalPass: results.filter(r => r.finalPass).length,
        finalPassPct: +(100 * results.filter(r => r.finalPass).length / results.length).toFixed(2),
        passedAfterRetry: results.filter(r => r.finalPass && !r.firstPass).length,
        totalAttempts: results.reduce((sum, r) => sum + r.attempts.length, 0),
        firstPassBySet: {
            benchmarkEight: { passed: results.slice(0, 8).filter(r => r.firstPass).length, total: 8 },
            seededSampleSubset: { passed: results.slice(8).filter(r => r.firstPass).length, total: 8 },
        },
        finalPassBySet: {
            benchmarkEight: { passed: results.slice(0, 8).filter(r => r.finalPass).length, total: 8 },
            seededSampleSubset: { passed: results.slice(8).filter(r => r.finalPass).length, total: 8 },
        },
    },
}
await writeFile('docs/qwen17-cpu-validation.json', JSON.stringify(output, null, 2) + '\n', 'utf8')
console.log('SUMMARY', JSON.stringify(output.summary, null, 2))

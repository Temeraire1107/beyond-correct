/**
 * Optional CPU validation for the bilingual test-page prompts.
 *
 * Run from the repository root: `npm.cmd run report:bilingual-cpu`.
 * Uses the cached LFM2.5-1.2B q4 ONNX model on CPU (NOT browser WebGPU), the
 * actual shared prompt/gate modules, two 8-word groups (one French, one
 * English), group-avoidance checks, and a separate ZH/EN translation call for
 * each accepted sentence. Writes docs/lfm-bilingual-cpu-validation.json.
 * Sampling is stochastic; reruns are not bit-for-bit identical.
 */
import { pipeline, env } from '@huggingface/transformers'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import { FrenchDictionary } from '../src/dictionary.ts'
import { FrenchFormIndex } from '../src/forms.ts'
import { buildFrenchDictionaryPrompt } from '../src/prompts/frenchDictionary.ts'
import { buildTestSentencePrompt, buildTranslationPrompt } from '../src/prompts/testPrompts.ts'
import { checkGeneratedSentence, cleanGeneratedSentence, otherTargetWords } from '../src/sentenceCheck.ts'
import { checkGeneratedTranslation } from '../src/translationCheck.ts'

const MAX_RETRIES = 5
const TRANSLATION_TARGETS = ['zh', 'en']
const GROUPS = {
    fr: ['responsabilité', 'dévouement', 'patience', 'gentillesse', 'jalousie', 'honnêteté', 'confiance', 'courage'],
    en: ['ambition', 'curiosity', 'determination', 'generosity', 'independence', 'creativity', 'confidence', 'wisdom'],
}

function outputText(out) {
    const first = out.flat()[0].generated_text
    const raw = typeof first === 'string' ? first : first[first.length - 1].content
    if (typeof raw !== 'string') throw new Error('Unexpected model output')
    return raw
}

function countTranslations(rows) {
    const groups = {}
    for (const row of rows) {
        for (const item of row.translations) {
            const key = `${row.language}->${item.target}`
            const bucket = groups[key] ??= { calls: 0, passed: 0 }
            bucket.calls++
            if (item.passed) bucket.passed++
        }
    }
    return groups
}

const startedAt = new Date().toISOString()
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
const formIndex = new FrenchFormIndex({
    baseUrl: 'https://forms.test/forms/fr/',
    fetcher: async (input) => {
        const url = new URL(String(input))
        const relative = decodeURIComponent(url.pathname.replace('/forms/fr/', ''))
        return new Response(await readFile(resolve('public/forms/fr', relative)), { status: 200 })
    },
    useCacheStorage: false,
})

console.log('Loading cached CPU q4 LFM2.5-1.2B-Instruct-ONNX…')
const loadStart = performance.now()
const generator = await pipeline('text-generation', 'LiquidAI/LFM2.5-1.2B-Instruct-ONNX', {
    dtype: 'q4', device: 'cpu',
})
const modelLoadMs = Math.round(performance.now() - loadStart)
console.log('MODEL_READY_MS', modelLoadMs)

const rows = []
try {
    for (const [language, words] of Object.entries(GROUPS)) {
        for (const word of words) {
            const avoidWords = otherTargetWords(word, words)
            const lookup = language === 'fr' ? await dictionary.lookup(word) : null
            const grounded = language === 'fr'
                ? buildFrenchDictionaryPrompt(word, lookup, { avoidWords })
                : null
            const prompt = grounded?.text ?? buildTestSentencePrompt(language, word, avoidWords)
            const before = performance.now()
            const attempts = []
            let passedAt = null
            for (let n = 0; n <= MAX_RETRIES; n++) {
                const started = performance.now()
                const out = await generator([{ role: 'user', content: prompt }], {
                    max_new_tokens: 56, do_sample: true, temperature: n < 3 ? 0.55 : 0.75, top_p: 0.9, top_k: 40, return_full_text: false,
                })
                const raw = outputText(out)
                let formMatches
                if (language === 'fr') {
                    const resolved = await formIndex.findMatches(cleanGeneratedSentence(raw), word, words)
                    if (resolved.matches.length) formMatches = resolved.matches
                }
                const checked = checkGeneratedSentence(raw, word, language === 'fr', avoidWords, true, formMatches)
                attempts.push({ attempt: n + 1, generationMs: Math.round(performance.now() - started), raw, ...checked })
                if (checked.passed) { passedAt = n; break }
            }
            const final = attempts.at(-1)
            const accepted = passedAt !== null ? attempts[passedAt] : null
            const translations = []
            if (accepted) {
                for (const target of TRANSLATION_TARGETS) {
                    const translationPrompt = buildTranslationPrompt(accepted.sentence, language, target)
                    const started = performance.now()
                    const out = await generator([{ role: 'user', content: translationPrompt }], {
                        max_new_tokens: 96, do_sample: false, return_full_text: false,
                    })
                    const raw = outputText(out)
                    const checked = checkGeneratedTranslation(raw, accepted.sentence, target)
                    translations.push({
                        target, prompt: translationPrompt, generationMs: Math.round(performance.now() - started), raw, ...checked,
                    })
                }
            }
            const row = {
                language, word, avoidWords, dictionaryHit: Boolean(grounded), prompt,
                totalMs: Math.round(performance.now() - before), attempts, passedAt,
                firstPass: passedAt === 0, finalPass: passedAt !== null,
                translations,
            }
            rows.push(row)
            console.log(JSON.stringify({
                language, word, passedAt, attempts: attempts.length,
                sentence: accepted?.sentence ?? final?.sentence,
                contaminationRejections: attempts.filter(a => !a.passed && a.otherTargetsFound.length).length,
                translations: translations.map(t => ({ target: t.target, passed: t.passed, text: t.translation })),
            }))
        }
    }
} finally {
    await generator.dispose()
}

function summarize(items) {
    const sentenceAttempts = items.flatMap(row => row.attempts)
    const accepted = items.filter(row => row.finalPass)
    const translations = accepted.flatMap(row => row.translations)
    return {
        words: items.length,
        firstPass: items.filter(row => row.firstPass).length,
        firstPassPct: +(100 * items.filter(row => row.firstPass).length / items.length).toFixed(2),
        passedAfterRetry: items.filter(row => row.finalPass && !row.firstPass).length,
        finalPass: accepted.length,
        finalPassPct: +(100 * accepted.length / items.length).toFixed(2),
        sentenceAttempts: sentenceAttempts.length,
        contaminatedSentenceRejections: sentenceAttempts.filter(a => !a.passed && a.otherTargetsFound.length).length,
        translations: translations.length,
        translationsPassed: translations.filter(t => t.passed).length,
        translationGroups: countTranslations(accepted),
    }
}

const summary = {
    all: summarize(rows),
    byLanguage: Object.fromEntries(Object.keys(GROUPS).map(language => [language, summarize(rows.filter(row => row.language === language))])),
}
const output = {
    status: 'completed',
    startedAt,
    completedAt: new Date().toISOString(),
    environment: {
        runtime: `Node ${process.version}`,
        platform: process.platform,
        architecture: process.arch,
        model: 'LiquidAI/LFM2.5-1.2B-Instruct-ONNX',
        dtype: 'q4',
        device: 'cpu',
        note: 'CPU q4 substitute validation, NOT the browser WebGPU q4f16 lfm-test.html run. All sentences and translations below are actual output of this run. Sampling is stochastic; reruns are not bit-reproducible.',
    },
    modelLoadMs,
    groups: GROUPS,
    settings: {
        maxSentenceAttempts: MAX_RETRIES + 1,
        sentenceSampling: { do_sample: true, temperature: [0.55, 0.55, 0.55, 0.75, 0.75, 0.75], top_p: 0.9, top_k: 40, max_new_tokens: 56 },
        translationSampling: { do_sample: false, max_new_tokens: 96 },
    },
    hardGate: 'One occurrence of one recognized form of the target lemma; 8–15 words; one complete sentence; basic clues; no common English leak in French; no other target word from the same group; no group-ambiguous surface; conservative abstract-framing blocklist enabled. French forms come from the on-demand Kaikki form index. Dictionary expressions are optional and never checked. This is not a grammar classifier.',
    translationTargets: TRANSLATION_TARGETS,
    summary,
    rows,
}
await writeFile('docs/lfm-bilingual-cpu-validation.json', JSON.stringify(output, null, 2) + '\n', 'utf8')
console.log('SUMMARY', JSON.stringify(summary, null, 2))

import { compactFrenchPrompt } from './prompts/frenchDictionary.ts'
import { lookupFrenchWord } from './dictionary'
import { findFrenchFormMatches } from './forms'
import { buildFrenchDictionaryPrompt, type FrenchDictionaryPrompt } from './prompts/frenchDictionary'
import { buildTestSentencePrompt, buildTranslationPrompt } from './prompts/testPrompts'
import { checkGeneratedSentence, cleanGeneratedSentence, otherTargetWords } from './sentenceCheck'
import { checkGeneratedTranslation, type TranslationTarget } from './translationCheck'

const select = (id: string) => document.querySelector<HTMLSelectElement>('#' + id)!
const source = select('source')
const lang = select('lang')
const translationSelect = select('translation')
const words = document.querySelector('textarea')!
const statusLine = document.querySelector('output')!
const results = document.querySelector('pre')!
const controls = document.querySelectorAll('button,textarea,select')
const log = (s: string) => { results.textContent += s + '\n' }
const MAX_RETRIES = 5
let active = false

lang.onchange = () => {
    words.value = lang.value === 'fr' ? words.defaultValue :
        'ambition, curiosity, determination, generosity, independence, creativity, confidence, wisdom'
}

const files = ['config.json', 'tokenizer.json', 'tokenizer_config.json', 'onnx/model_q4f16.onnx', 'onnx/model_q4f16.onnx_data']

interface GroundedPrompt {
    prompt: FrenchDictionaryPrompt | null
    lookupMs: number
    error?: string
}

async function promptFromDictionary(word: string, avoidWords: readonly string[]): Promise<GroundedPrompt> {
    const before = performance.now()
    try {
        const result = await lookupFrenchWord(word)
        const prompt = buildFrenchDictionaryPrompt(word, result, { avoidWords })
        return { prompt, lookupMs: performance.now() - before }
    } catch (error) {
        return { prompt: null, lookupMs: performance.now() - before, error: String(error) }
    }
}

async function run(probe: boolean) {
    if (active) return
    active = true
    controls.forEach(c => c.setAttribute('disabled', ''))
    results.textContent = statusLine.textContent = ''
    const ms = source.value === 'ms'
    const qwen = source.value.startsWith('qwen')
    const split = source.value === 'qwen4' ? 2 : source.value !== 'qwen'
    const repo = source.value === 'qwen17' ? 'huggingworld/Qwen3-1.7B' : source.value === 'qwen4' ? 'onnx-community/Qwen3-4B-ONNX' : source.value === 'lfm12' ? 'LiquidAI/LFM2.5-1.2B-Instruct-ONNX' : qwen ? 'onnx-community/Qwen3-0.6B-ONNX' : (ms ? 'onnx-community' : 'LiquidAI') + '/LFM2.5-350M-ONNX'
    const host = ms ? 'https://modelscope.cn/models/' : 'https://huggingface.co/'
    const revision = ms ? 'master' : 'main'
    const base = host + repo + '/resolve/' + revision + '/'
    try {
        if (probe) {
            for (const file of split === 2 ? [...files, 'onnx/model_q4f16.onnx_data_1'] : !split ? files.slice(0, -1) : files) {
                try {
                    const r = await fetch(base + file, { headers: { Range: 'bytes=0-63' }, signal: AbortSignal.timeout(15000) })
                    const type = r.headers.get('content-type') || ''
                    await r.body?.cancel()
                    log(file + ' · ' + r.status + ' ' + type + (!r.ok || type.includes('html') ? ' ⚠' : ''))
                } catch (e) { log(file + ' · ' + String(e)) }
            }
            return
        }
        const targets = [...new Set(words.value.split(/[,，;；\n]/).map(w => w.trim()).filter(Boolean))]
        if (!targets.length || targets.length > 8) throw Error('请输入 1 至 8 个词')
        const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<{ features: Set<string> } | null> } }).gpu
        if (!(await gpu?.requestAdapter())?.features.has('shader-f16')) throw Error('当前浏览器未提供 WebGPU FP16')
        statusLine.textContent = '加载推理引擎…'
        const { env, pipeline } = await import('@huggingface/transformers')
        env.remoteHost = host
        env.remotePathTemplate = '{model}/resolve/{revision}/'
        env.allowLocalModels = false
        const start = performance.now()
        const elapsed = (t: number) => ((performance.now() - t) / 1000).toFixed(2) + ' s'
        const model = await pipeline('text-generation', repo, {
            revision, dtype: 'q4f16', device: 'webgpu', use_external_data_format: split,
            progress_callback(e) { if (e.status === 'progress') statusLine.textContent = e.file + ' · ' + Math.round(e.loaded / 1048576) + ' MiB' }
        })
        try {
            log(repo + ' 模型加载 ' + elapsed(start))
            const t = performance.now()
            let passed = 0, attempts = 0, first = 0
            let dictionaryHits = 0, dictionaryMisses = 0, dictionaryErrors = 0, expressionHintWords = 0
            let lookupTotalMs = 0
            let translationAttempts = 0, translationPassed = 0, translationTotalMs = 0
            const french = lang.value === 'fr'
            const sourceLanguage = french ? 'fr' : 'en'
            const translationLanguage: TranslationTarget = translationSelect.value === 'en' ? 'en' : 'zh'
            const mode = select('instruction').value
            const useDictionary = french && mode === 'guided'
            for (const word of targets) {
                const before = performance.now()
                const avoidWords = otherTargetWords(word, targets)
                let dictionaryPrompt: FrenchDictionaryPrompt | null = null
                if (useDictionary) {
                    statusLine.textContent = word + ' · 查询本地词典…'
                    const grounded = await promptFromDictionary(word, avoidWords)
                    lookupTotalMs += grounded.lookupMs
                    dictionaryPrompt = grounded.prompt
                    if (dictionaryPrompt) {
                        dictionaryHits++
                        if (dictionaryPrompt.expressions.length) expressionHintWords++
                        log(word + ' · 词典命中：' + dictionaryPrompt.category
                            + (dictionaryPrompt.expressions.length ? ' · 重试可用搭配 ' + dictionaryPrompt.expressions.length + ' 个（可选）' : ' · 无搭配提示')
                            + (dictionaryPrompt.gloss ? ' · 含短释义' : '')
                            + ' · 查询 ' + grounded.lookupMs.toFixed(1) + ' ms')
                    } else if (grounded.error) {
                        dictionaryErrors++
                        log(word + ' · 词典加载失败，回退普通提示词 · ' + grounded.error)
                    } else {
                        dictionaryMisses++
                        log(word + ' · 词典未命中，回退普通提示词 · 查询 ' + grounded.lookupMs.toFixed(1) + ' ms')
                    }
                }
                for (let n = 0; n <= MAX_RETRIES; n++) {
                    attempts++
                    statusLine.textContent = word + ' · ' + (n + 1) + '/' + (MAX_RETRIES + 1)
                    const prompt = dictionaryPrompt ? compactFrenchPrompt(word, dictionaryPrompt, n) : buildTestSentencePrompt(sourceLanguage, word, avoidWords)
                    const out = await model([{ role: 'user', content: qwen ? prompt + '\n/no_think' : prompt }], {
                        max_new_tokens: 56, do_sample: true, temperature: n < 3 ? 0.55 : 0.75, top_p: 0.9, top_k: 40, return_full_text: false
                    })
                    const text = out.flat()[0].generated_text
                    const raw = typeof text === 'string' ? text : text[text.length - 1].content
                    if (typeof raw !== 'string') throw Error('Unexpected model output')
                    let formMatches: Awaited<ReturnType<typeof findFrenchFormMatches>>['matches'] | undefined
                    if (french) {
                        try {
                            const resolved = await findFrenchFormMatches(cleanGeneratedSentence(raw), word, targets)
                            if (resolved.matches.length) formMatches = resolved.matches
                        } catch (error) {
                            if (n === 0) log(word + ' · 词形库加载失败，回退字面目标词检查 · ' + String(error))
                        }
                    }
                    const checked = checkGeneratedSentence(raw, word, french, avoidWords, true, formMatches, french ? [5, 18] : undefined)
                    if (!checked.passed) {
                        if (n === MAX_RETRIES) log(word + ' · ' + elapsed(before) + ' · ⚠ 重试 ' + MAX_RETRIES + ' 次仍未通过，末次输出 ' + checked.sentence + ' [' + checked.reasons.join(', ') + ']')
                        continue
                    }
                    passed++
                    if (n === 0) first++
                    log(word + ' · ' + elapsed(before) + ' · ✓ 第 ' + (n + 1) + ' 次 ' + checked.sentence)
                    if (checked.matchedForm) log(word + ' → ' + checked.matchedForm + (checked.matchedFormLabel ? '（' + checked.matchedFormLabel + '）' : ''))
                    log(checked.blankSentence)
                    translationAttempts++
                    statusLine.textContent = word + ' · 翻译 ' + (translationLanguage === 'zh' ? '中文' : '英文') + '…'
                    const translationPrompt = buildTranslationPrompt(checked.sentence, sourceLanguage, translationLanguage)
                    const translationStarted = performance.now()
                    const translationOut = await model([{ role: 'user', content: qwen ? translationPrompt + '\n/no_think' : translationPrompt }], {
                        max_new_tokens: 96, do_sample: false, return_full_text: false
                    })
                    translationTotalMs += performance.now() - translationStarted
                    const translatedText = translationOut.flat()[0].generated_text
                    const translatedRaw = typeof translatedText === 'string' ? translatedText : translatedText[translatedText.length - 1].content
                    if (typeof translatedRaw !== 'string') throw Error('Unexpected translation output')
                    const translated = checkGeneratedTranslation(translatedRaw, checked.sentence, translationLanguage)
                    if (translated.passed) translationPassed++
                    log(word + ' · 翻译 [' + (translationLanguage === 'zh' ? '中文' : '英文') + '] '
                        + (translated.passed ? translated.translation : '⚠ ' + translated.reasons.join(', ') + ' · ' + translated.translation))
                    break
                }
            }

            if (useDictionary) {
                log('词典命中 ' + dictionaryHits + '/' + targets.length
                    + ' · 未命中 ' + dictionaryMisses
                    + ' · 加载失败 ' + dictionaryErrors
                    + ' · 带重试可用搭配 ' + expressionHintWords
                    + ' · 累计查询 ' + lookupTotalMs.toFixed(1) + ' ms（含首次按字母分片下载与解压）')
            }
            const pc = (value: number) => targets.length ? (value / targets.length * 100).toFixed(1) + '%' : '—'
            log('总耗时 ' + elapsed(t)
                + ' · 总尝试 ' + attempts
                + ' · 首次通过 ' + first + '/' + targets.length + ' (' + pc(first) + ')'
                + ' · 重试后通过 ' + (passed - first)
                + ' · 最终通过 ' + passed + '/' + targets.length + ' (' + pc(passed) + ')')
            log('翻译 [' + (translationLanguage === 'zh' ? '中文' : '英文') + '] · 调用 ' + translationAttempts
                + ' · 机械通过 ' + translationPassed + '/' + translationAttempts
                + ' · 翻译耗时 ' + (translationTotalMs / 1000).toFixed(2) + ' s'
                + '（只检查语言/重复，语义仍需人工判断）')
            log('搭配只是可选提示，不参与通过判断；其他动词可正常变位。“通过”只表示通过目标词与完整句等机械筛选，不能保证语法或语义正确，仍需人工判断。')
        } finally { await model.dispose() }
    } catch (e) { log(String(e)) } finally {
        active = false
        controls.forEach(c => c.removeAttribute('disabled'))
        statusLine.textContent = ''
    }
}
document.querySelector('#check')!.addEventListener('click', () => { void run(true) })
document.querySelector('#go')!.addEventListener('click', () => { void run(false) })

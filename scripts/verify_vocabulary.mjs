import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import {
    buildDefinitionMap, extractVocabularyEntries, formatVocabularyEntry, formatVocabularyEntries,
    parseVocabularyInput, vocabularyKey,
} from "../src/vocabulary.ts"
import {
    FrenchExampleIndex, rankExamplesByDefinition, tryTatoebaQuestion,
} from "../src/examples.ts"
import { FrenchFormIndex } from "../src/forms.ts"
import { frenchPrompt } from "../src/prompts/french.ts"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const examplesDir = resolve(root, "public/examples/fr")
const formsDir = resolve(root, "public/forms/fr")
let passed = 0
async function check(name, fn) { await fn(); passed++; console.log("PASS", name) }

function makeFetcher(counts = []) {
    const fetcher = async (input) => {
        const url = new URL(String(input))
        const name = decodeURIComponent(url.pathname.replace("/examples/fr/", ""))
        counts.push(name)
        return new Response(await readFile(resolve(examplesDir, name)), { status: 200 })
    }
    return fetcher
}

function makeFormsIndex() {
    return new FrenchFormIndex({
        baseUrl: "https://forms.test/forms/fr/",
        fetcher: async input => {
            const url = new URL(String(input))
            const name = decodeURIComponent(url.pathname.replace("/forms/fr/", ""))
            return new Response(await readFile(resolve(formsDir, name)), { status: 200 })
        },
        useCacheStorage: false,
    })
}

await check("手动输入解析并逐字保留释义", () => {
    const entries = parseVocabularyInput([
        "1. prendre : 拿，取；乘坐",
        "2) nager\t游泳；游",
        "3 - grève — 罢工",
        "4. courage 勇气",
        "5. mot=定义:仍完整",
        "prendre, nager, courage",
    ].join("\n"))
    assert.equal(entries.length, 5)
    assert.deepEqual(entries.map(entry => entry.word), ["prendre", "nager", "grève", "courage", "mot"])
    assert.equal(entries[0].definition, "拿，取；乘坐")
    assert.equal(entries[1].definition, "游泳；游")
    assert.equal(entries[2].definition, "罢工")
    assert.equal(entries[3].definition, "勇气")
    assert.equal(entries[4].definition, "定义:仍完整")
    assert.equal(entries[0].definition.includes("，"), true)
    const map = buildDefinitionMap(entries)
    assert.equal(map[vocabularyKey("Grève")], "罢工")
    assert.equal(parseVocabularyInput("réussir, dévouement\ncourage").length, 3)
    assert.equal(formatVocabularyEntry(entries[0]), "prendre : 拿，取；乘坐")
    assert.deepEqual(parseVocabularyInput(formatVocabularyEntries(entries)).map(e => [e.word, e.definition]), entries.map(e => [e.word, e.definition]))
    const phraseRoundTrip = parseVocabularyInput(formatVocabularyEntries([{ word: "prendre soin", definition: "照料" }]))
    assert.deepEqual(phraseRoundTrip, [{ word: "prendre soin", definition: "照料" }])
    assert.match(frenchPrompt("grève", false, "Simplified Chinese", "罢工；停产"), /罢工；停产/u)
    assert.doesNotMatch(frenchPrompt("grève", false, "Simplified Chinese"), /User-supplied meaning/u)
})

await check("PDF/OCR 文本解析保留词后释义、旧词表模式仍可用", () => {
    const entries = extractVocabularyEntries([
        "1. prendre : 拿，取",
        "2. nager\t游泳",
        "3. courage 勇气",
        "4. grève — 罢工",
        "5. prendre",
    ].join("\n"), false)
    assert.deepEqual(entries.map(e => e.word), ["prendre", "nager", "courage", "grève"])
    assert.equal(entries[0].definition, "拿，取")
    assert.equal(entries[1].definition, "游泳")
    assert.equal(entries[2].definition, "勇气")
    assert.equal(entries[3].definition, "罢工")
    const phrases = extractVocabularyEntries("1. prendre soin : 照料\n2. rendre compte : 说明", true)
    assert.deepEqual(phrases.map(e => e.word), ["prendre soin", "rendre compte"])
    assert.equal(phrases[0].definition, "照料")
    assert.deepEqual(extractVocabularyEntries("bonjour\nmerci\nbonjour", false).map(e => e.word), ["bonjour", "merci"])
})

await check("按首字母按需读取 10k 例句池，释义相近的例句优先", async () => {
    const loaded = []
    const index = new FrenchExampleIndex({
        baseUrl: "https://examples.test/examples/fr/", fetcher: makeFetcher(loaded), useCacheStorage: false,
    })
    const bouton = await index.lookup("bouton")
    assert.ok(bouton)
    assert.equal(bouton.examples.length, 10)
    assert.ok(loaded.includes("manifest.json") && loaded.includes("b.json.gz"))
    assert.ok(!loaded.includes("g.json.gz"))
    const buttonScore = rankExamplesByDefinition(bouton.examples, "按钮", ["bouton"])
    assert.ok(buttonScore[0].score > 0)
    assert.match(buttonScore[0].example.translations.cmn?.text ?? "", /按钮/u)

    const greve = await index.lookup("grève")
    assert.ok(greve)
    const shore = rankExamplesByDefinition(greve.examples, "shore", ["grève"])
    assert.ok(shore[0].score > 0)
    assert.match(shore[0].example.translations.eng.text, /shore/iu)
    const strike = rankExamplesByDefinition(greve.examples, "strike", ["grève"])
    assert.ok(strike[0].score > 0)
    assert.match(strike[0].example.translations.eng.text, /strike/iu)
    assert.ok(loaded.includes("g.json.gz"))
    assert.equal(await index.lookup("disponible"), null)
    assert.ok((await index.lookup("œuf"))?.examples.length)
    assert.ok(loaded.includes("d.json.gz"))
})

await check("释义筛选例句、缺中文时保留原始释义、无释义沿用词形识别", async () => {
    const index = new FrenchExampleIndex({
        baseUrl: "https://examples.test/examples/fr/", fetcher: makeFetcher(), useCacheStorage: false,
    })
    const formIndex = makeFormsIndex()
    const bouton = await tryTatoebaQuestion({
        word: "bouton", id: 1, definition: "按钮", translationLanguage: "zh", groupWords: ["bouton"], index, formIndex,
    })
    assert.ok(bouton)
    assert.equal(bouton.definition, "按钮")
    assert.match(bouton.translation ?? "", /按钮/u)
    assert.match(bouton.sentence, /_____/u)
    assert.equal(bouton.answer, "bouton")
    assert.equal(bouton.answerForm, "bouton")
    assert.ok(bouton.exampleId && bouton.exampleAttribution?.provider === "Tatoeba")
    assert.equal(bouton.exampleAttribution?.license, "CC BY 2.0 FR")

    const quatre = await tryTatoebaQuestion({
        word: "quatre", id: 2, definition: "四", translationLanguage: "zh", groupWords: ["quatre"], index, formIndex,
    })
    assert.ok(quatre)
    assert.equal(quatre.definition, "四")
    assert.equal(quatre.translation, undefined)
    assert.equal(quatre.answerForm, "quatre")
    assert.match(quatre.sentence, /_____/u)

    const prendre = await tryTatoebaQuestion({
        word: "prendre", id: 3, translationLanguage: "zh", groupWords: ["prendre"], index, formIndex,
    })
    assert.ok(prendre)
    assert.equal(prendre.definition, undefined)
    assert.equal(prendre.answerForm, "prendre")
    const inflected = await tryTatoebaQuestion({ word: "prendre", id: 5, translationLanguage: "zh", index: {lookup: async () => ({examples: (await index.lookup("prendre")).examples.slice(0, 1)})}, formIndex })
    assert.equal(inflected?.answerForm, "prend")
    assert.match(inflected.answerFormLabel ?? "", /indicatif présent/u)
    assert.equal((await tryTatoebaQuestion({ word: "not-a-real-word", id: 4, translationLanguage: "zh", index, formIndex })), null)
})


await check("拒绝无释义支持的歧义词形，保留原形与有证据的变形", async () => {
    const index = new FrenchExampleIndex({
        baseUrl: "https://examples.test/examples/fr/", fetcher: makeFetcher(), useCacheStorage: false,
    })
    const formIndex = makeFormsIndex()
    const definitions = { femme: "女人", poster: "邮寄", offrir: "赠送", griller: "烧烤", piger: "理解" }
    for (const [word, meaning] of Object.entries(definitions)) {
        for (const definition of [undefined, meaning]) {
            const q = await tryTatoebaQuestion({ word, definition, id: 1, translationLanguage: "zh",
                groupWords: Object.keys(definitions), index, formIndex })
            if (["griller", "piger"].includes(word)) assert.equal(q, null)
            else assert.equal(q?.answerForm.toLowerCase(), word)
        }
    }
    const example = { source: { text: "Elle poste une lettre à sa mère chaque lundi." },
        translations: { eng: { text: "She mails a letter to her mother every Monday." } } }
    const run = (definition, groupWords = ["poster"]) => tryTatoebaQuestion({
        word: "poster", definition, id: 2, translationLanguage: "en", groupWords,
        index: { lookup: async () => ({ examples: [example] }) }, formIndex,
    })
    assert.equal(await run("poste"), null)
    assert.equal((await run("mails"))?.answerForm, "poste")
    assert.equal(await run("mails", ["poster", "poste"]), null)
})

console.log(`${passed} 项词表/例句集成检查通过。`)

import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { createHash } from "node:crypto"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { gunzipSync } from "node:zlib"

import { formatVocabularyEntries, parseVocabularyInput, extractVocabularyEntries } from "../src/vocabulary.ts"
import { EnglishFormIndex, describeEnglishFormAnalyses } from "../src/englishForms.ts"
import { EnglishExampleIndex, tryEnglishTatoebaQuestion } from "../src/englishExamples.ts"
import { rankExamplesByDefinition } from "../src/examples.ts"
import { loadExamList, loadExamManifest } from "../src/examLists.ts"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const formsDir = resolve(root, "public/forms/en")
const examplesDir = resolve(root, "public/examples/en")
const listsDir = resolve(root, "public/wordlists")
let passed = 0
async function check(name, fn) { await fn(); passed++; console.log("PASS", name) }
function fetcherFor(dir, prefix) {
    return async input => {
        const url = new URL(String(input))
        const name = decodeURIComponent(url.pathname.replace(prefix, ""))
        return new Response(await readFile(resolve(dir, name)), { status: 200 })
    }
}
const forms = new EnglishFormIndex({ baseUrl: "https://forms.test/forms/en/", fetcher: fetcherFor(formsDir, "/forms/en/"), useCacheStorage: false })
const examples = new EnglishExampleIndex({ baseUrl: "https://examples.test/examples/en/", fetcher: fetcherFor(examplesDir, "/examples/en/"), useCacheStorage: false })

await check("英语词条识别词性缩写、音标和短语，且不污染释义", () => {
    const entries = parseVocabularyInput([
        "1. abandon /əˈbændən/ v. 放弃；抛弃",
        "2. run /rʌn/ v. 跑；经营",
        "3. give up /ɡɪv ʌp/ phr. 放弃",
        "4. look after /lʊk ˈɑːftə/ phr. 照顾",
        "5. contract n. /ˈkɒntrækt/ 合同",
        "6. take off phr. v. to leave the ground",
    ].join("\n"), "en")
    assert.deepEqual(entries.map(e => e.word), ["abandon", "run", "give up", "look after", "contract", "take off"])
    assert.equal(entries[0].partOfSpeech, "v.")
    assert.equal(entries[0].phonetic, "əˈbændən")
    assert.equal(entries[0].definition, "放弃；抛弃")
    assert.equal(entries[2].word, "give up")
    assert.equal(entries[2].partOfSpeech, "phr.")
    assert.equal(entries[3].definition, "照顾")
    assert.equal(entries[4].partOfSpeech, "n.")
    assert.equal(entries[5].definition, "to leave the ground")
    const roundTrip = parseVocabularyInput(formatVocabularyEntries(entries), "en")
    assert.deepEqual(roundTrip.map(e => [e.word, e.definition, e.phonetic, e.partOfSpeech]),
        entries.map(e => [e.word, e.definition, e.phonetic, e.partOfSpeech]))
    const ocr = extractVocabularyEntries("abandon v. 放弃\ngive up phr. 放弃\nlook after phr. 照顾", false, "en")
    assert.deepEqual(ocr.map(e => e.word), ["abandon", "give up", "look after"])
})

await check("英语不规则过去式、过去分词、复数、三单和比较级", async () => {
    const went = await forms.lookup("went")
    assert.ok(went?.analyses.some(a => a.lemma === "go" && a.features.includes("past")))
    assert.ok((await forms.lookup("gone"))?.analyses.some(a => a.lemma === "go" && a.features.includes("past.participle")))
    assert.ok((await forms.lookup("children"))?.analyses.some(a => a.lemma === "child" && a.features.includes("s-form")))
    assert.ok((await forms.lookup("studied"))?.analyses.some(a => a.lemma === "study" && a.features.includes("past.participle")))
    assert.ok((await forms.lookup("better"))?.analyses.some(a => a.lemma === "good" && a.features.includes("comparative")))
    const saw = await forms.findMatches("I saw him yesterday.", "see", ["see"])
    assert.equal(saw.matches.length, 1)
    assert.equal(saw.matches[0].text, "saw")
    assert.ok(saw.matches[0].competingLemmas.includes("saw"))
    assert.match(describeEnglishFormAnalyses(saw.matches[0].analyses), /past tense/u)
    const baseSaw = await forms.findMatches("I saw him yesterday.", "saw", ["see", "saw"])
    assert.ok(baseSaw.matches[0].analyses.some(a => a.features.includes("base")))
    assert.deepEqual(baseSaw.matches[0].ambiguousWithGroup, ["see"])
    const runs = await forms.findMatches("She runs every morning.", "run", ["run"])
    assert.ok(runs.matches[0].analyses.some(a => a.features.includes("3sg")))
})

await check("英语例句池优先中文译文，并可按释义选词义", async () => {
    const run = await examples.lookup("run")
    assert.ok(run)
    assert.equal(run.examples.length, 10)
    assert.ok(run.examples[0].translations.cmn)
    assert.ok(run.examples[1].translations.cmn)
    assert.ok(rankExamplesByDefinition(run.examples, "跑", ["run"])[0].score > 0)
    const left = await examples.lookup("left")
    assert.ok(left)
    const leftQuestion = await tryEnglishTatoebaQuestion({
        word: "left", id: 1, definition: "左", translationLanguage: "zh",
        groupWords: ["left"], index: examples, formIndex: forms,
    })
    assert.ok(leftQuestion)
    assert.match(leftQuestion.translation ?? "", /左/u)
    assert.equal(leftQuestion.definition, "左")
    assert.match(leftQuestion.sentence, /_____/u)
    assert.equal(leftQuestion.language, "en")
    assert.equal(leftQuestion.exampleAttribution?.provider, "Tatoeba")
    const study = await tryEnglishTatoebaQuestion({ word: "study", id: 2, translationLanguage: "zh", index: examples, formIndex: forms })
    assert.ok(study)
    assert.equal(study.definition, undefined)
})

await check("用户指定的义项和词性优先，不能用默认词义冒充", async () => {
    const select = (word, definition, partOfSpeech, index = examples) =>
        tryEnglishTatoebaQuestion({word, definition, partOfSpeech, id: 1, index, formIndex: forms, translationLanguage: "zh"})
    for (const [word, definition] of Object.entries({
        address: "处理；解决", charge: "收费", figure: "人物", issue: "发行", novel: "新颖的", bear: "忍受",
    })) assert.equal(await select(word, definition), null)
    const source = {text: "Write your name and address on this envelope.", id: 1}
    const index = {lookup: async () => ({ examples: [{source, translations:{cmn:{text:"写下你的姓名和地址。",id:2}}}] })}
    assert.equal(await select("address", "处理", "v.", index), null)
    assert.ok(await select("address", "地址", "n.", index))
    source.text = "Write the address on this envelope before you leave."
    assert.equal(await select("address", undefined, "v.", index), null)
    assert.ok(await select("address", undefined, "n.", index))
})

await check("内置高考/四级/六级/考研词库可加载并带原始释义与音标", async () => {
    const options = { baseUrl: "https://lists.test/wordlists/", fetcher: fetcherFor(listsDir, "/wordlists/") }
    const manifest = await loadExamManifest(options)
    assert.deepEqual(Object.keys(manifest.lists), ["gaokao", "cet4", "cet6", "kaoyan"])
    assert.equal(manifest.lists.gaokao.count, 3674)
    assert.equal(manifest.lists.cet4.count, 3837)
    assert.equal(manifest.lists.cet6.count, 5396)
    assert.equal(manifest.lists.kaoyan.count, 4801)
    for (const id of Object.keys(manifest.lists)) {
        const original = await loadExamList(id, options)
        const parsed = parseVocabularyInput(formatVocabularyEntries(original), "en")
        assert.deepEqual(parsed, original, id + " must survive the editable textarea")
    }
    const cet4 = await loadExamList("cet4", options)
    assert.equal(cet4.length, 3837)
    const abandon = cet4.find(e => e.word === "abandon")
    assert.ok(abandon?.definition?.includes("放弃"))
    assert.ok(abandon?.phonetic)
    const gaokao = await loadExamList("gaokao", options)
    assert.equal(gaokao.length, 3674)
    const kaoyan = await loadExamList("kaoyan", options)
    assert.equal(kaoyan.length, 4801)
    assert.ok(kaoyan.some(e => e.word === "academic"))
    const roundTrip = parseVocabularyInput(formatVocabularyEntries([abandon]), "en")[0]
    assert.equal(roundTrip.word, abandon.word)
    assert.equal(roundTrip.definition, abandon.definition)
    assert.equal(roundTrip.phonetic, abandon.phonetic)
})

await check("英语 Tatoeba 池 shard 哈希、规模、中文例句优先与发布字节一致", async () => {
    const manifest = JSON.parse(await readFile(resolve(examplesDir, "manifest.json"), "utf8"))
    assert.equal(manifest.version, "tatoeba-en-11068x10-2026-12-26")
    assert.equal(manifest.stats.targetWords, 11068)
    assert.equal(manifest.stats.storedExamples, 95823)
    assert.equal(manifest.stats.wordsWithAtLeastOneExample, 10911)
    assert.equal(manifest.stats.chineseExamples, 9387)
    assert.equal(manifest.stats.averageStoredExamplesPerWord, 8.658)
    let words = 0, stored = 0, chinese = 0, compressed = 0, uncompressed = 0
    for (const info of Object.values(manifest.shards)) {
        const bytes = await readFile(resolve(examplesDir, info.file))
        assert.equal(bytes.length, info.compressedBytes)
        assert.equal(createHash("sha256").update(bytes).digest("hex"), info.sha256)
        const raw = gunzipSync(bytes)
        assert.equal(raw.length, info.uncompressedBytes)
        compressed += bytes.length
        uncompressed += raw.length
        const doc = JSON.parse(raw.toString("utf8"))
        for (const entry of Object.values(doc.words)) {
            words++
            assert.ok(entry.examples.length <= 10)
            stored += entry.examples.length
            chinese += entry.examples.filter(example => example.translations.cmn).length
            for (const example of entry.examples) {
                assert.ok(example.source.id && example.source.text && example.source.url)
                if (example.translations.cmn) {
                    assert.ok(example.translations.cmn.text)
                    assert.ok(example.translations.cmn.author === null || typeof example.translations.cmn.author === "string")
                }
            }
        }
    }
    assert.equal(words, 11068)
    assert.equal(stored, 95823)
    assert.equal(chinese, 9387)
    assert.equal(compressed, manifest.sizes.shardCompressedBytes)
    assert.equal(uncompressed, manifest.sizes.shardUncompressedBytes)
    const report = JSON.parse(await readFile(resolve(root, "docs/english-examples-report.json"), "utf8"))
    assert.equal(report.published.totalBytes, 4658918)
})

console.log(`${passed} 项英语词形/例句/词库检查通过。`)

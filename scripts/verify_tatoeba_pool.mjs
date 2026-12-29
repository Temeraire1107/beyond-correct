import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const dir = join(root, 'public/examples/fr')
const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))
const report = JSON.parse(readFileSync(join(root, 'docs/tatoeba-pool-report.json'), 'utf8'))
let checks = 0
const ok = (message) => { checks++; console.log('PASS ' + message) }

assert.equal(manifest.version, 'tatoeba-fr-10000x10-2026-12-26')
assert.equal(manifest.schemaVersion, 1)
assert.equal(manifest.stats.targetWords, 10000)
assert.equal(manifest.stats.wordsWithAtLeastOneExample, 8738)
assert.equal(manifest.stats.storedExamples, 59095)
assert.equal(manifest.stats.englishExamples, 59095)
assert.equal(manifest.stats.chineseExamples, 6079)
ok('manifest 版本、10,000 词和示例计数')

const words = new Map()
const ranks = new Set()
let shardBytes = 0
let uncompressedBytes = 0
let examples = 0
let chineseExamples = 0
let checkedFiles = 0
for (const [letter, shardInfo] of Object.entries(manifest.shards)) {
    assert.equal(shardInfo.file, `${letter}.json.gz`)
    const compressed = readFileSync(join(dir, shardInfo.file))
    assert.equal(compressed.length, shardInfo.compressedBytes)
    assert.equal(createHash('sha256').update(compressed).digest('hex'), shardInfo.sha256)
    const raw = gunzipSync(compressed)
    assert.equal(raw.length, shardInfo.uncompressedBytes)
    shardBytes += compressed.length
    uncompressedBytes += raw.length
    checkedFiles++
    const doc = JSON.parse(raw.toString('utf8'))
    assert.equal(doc.version, manifest.version)
    assert.equal(Object.keys(doc.words).length, shardInfo.words)
    for (const [word, entry] of Object.entries(doc.words)) {
        assert.ok(!words.has(word), `duplicate word across shards: ${word}`)
        assert.ok(entry.examples.length <= 10, `${word}: more than 10 examples`)
        assert.equal(entry.pos, ['nom', 'verbe', 'adjectif'].includes(entry.pos) ? entry.pos : null)
        assert.ok(Number.isInteger(entry.rank) && entry.rank >= 1 && entry.rank <= 10000, `${word}: bad rank`)
        assert.ok(!ranks.has(entry.rank), `${word}: duplicate rank ${entry.rank}`)
        ranks.add(entry.rank)
        for (const example of entry.examples) {
            examples++
            assert.ok(example.source.id > 0 && example.source.text.length > 0)
            assert.equal(example.source.url, `https://tatoeba.org/en/sentences/show/${example.source.id}`)
            assert.ok(example.source.author === null || typeof example.source.author === 'string')
            assert.ok(Array.isArray(example.source.tags))
            assert.ok(example.translations.eng, `${word}: missing English translation`)
            for (const [lang, translation] of Object.entries(example.translations)) {
                assert.ok(['eng', 'cmn'].includes(lang))
                assert.ok(translation.id > 0 && translation.text.length > 0)
                assert.equal(translation.url, `https://tatoeba.org/en/sentences/show/${translation.id}`)
                assert.ok(translation.author === null || typeof translation.author === 'string')
            }
            if (example.translations.cmn) chineseExamples++
        }
        words.set(word, entry)
    }
}
assert.equal(checkedFiles, 25)
assert.equal(words.size, 10000)
assert.equal(ranks.size, 10000)
assert.equal(examples, 59095)
assert.equal(chineseExamples, 6079)
assert.equal(manifest.sizes.shardFiles, 25)
assert.equal(manifest.sizes.shardCompressedBytes, shardBytes)
assert.equal(manifest.sizes.shardUncompressedBytes, uncompressedBytes)
assert.equal(manifest.stats.storedExamples, examples)
assert.equal(manifest.stats.chineseExamples, chineseExamples)
assert.equal(manifest.stats.wordsWithAtLeastOneExample, [...words.values()].filter(entry => entry.examples.length > 0).length)
assert.equal(manifest.stats.wordsWithTenExamples, [...words.values()].filter(entry => entry.examples.length === 10).length)
assert.ok(manifest.stats.averageStoredExamplesPerWord === 5.91)
assert.ok(manifest.stats.averageCandidatesBeforeCapPerWord === 75.922)
ok('25 个分片 SHA-256、解压长度、10,000 个唯一词和顺序')

assert.ok(words.get('prendre')?.examples.length === 10)
assert.ok(words.get('quatre')?.examples.length === 10)
assert.ok(words.get('oeuf')?.examples.length === 10)
assert.ok(words.has('œuf') === false, 'ligature spelling should be matched through the oeuf lemma, not a separate entry')
assert.ok(words.get('courage')?.examples.length === 10)
assert.equal(words.get('dévouement')?.examples.length, 1)
assert.ok(words.get('prendre')?.examples.some(example => example.source.text.includes('prend')))
ok('关键样例、不变形容词/连字补充与选词边界')

const eval100 = manifest.coverage.eval100
assert.equal(eval100.words, 100)
assert.equal(eval100.inPack, 99)
assert.equal(eval100.withAtLeastOneCandidate, 99)
assert.equal(eval100.withStoredExample, 98)
assert.equal(eval100.details.length, 100)
assert.equal(eval100.details.filter(row => row.inPack).length, 99)
assert.equal(eval100.details.filter(row => row.storedExamples > 0).length, 98)
assert.equal(manifest.coverage.previousSampled32.withStoredExample, 32)
assert.equal(manifest.coverage.focus8.withStoredExample, 8)
assert.equal(report.manifest.stats.storedExamples, 59095)
assert.equal(report.eval100.metadata.kind, 'provided-original-or-supplied')
const original = readFileSync(join(root, 'docs/lfm-original-100-words.txt'), 'utf8').trim().split(/\s+/)
assert.deepEqual(eval100.details.map(row => row.word).sort(), original.sort())
const hasChinese = entry => entry?.examples.some(example => example.translations.cmn)
assert.equal([...words.values()].filter(hasChinese).length, 3160)
assert.equal(original.filter(word => hasChinese(words.get(word))).length, 67)
for (const row of eval100.details) assert.equal(row.storedExamples, words.get(row.word)?.examples.length ?? 0)
ok('100 词回归集（原始 LFM 清单）与旧测试集统计')

const manifestBytes = readFileSync(join(dir, 'manifest.json')).length
const attributionBytes = readFileSync(join(dir, 'ATTRIBUTION.md')).length
const totalPublishedBytes = shardBytes + manifestBytes + attributionBytes
assert.equal(manifestBytes, report.published.manifestBytes)
assert.equal(attributionBytes, report.published.attributionBytes)
assert.equal(totalPublishedBytes, report.published.totalBytes)
ok('实际发布字节数 = gzip 分片 + manifest + attribution')

console.log(`${checks} 项例句池检查通过；分片 ${shardBytes} B，总发布 ${totalPublishedBytes} B；${examples} 条示例。`)

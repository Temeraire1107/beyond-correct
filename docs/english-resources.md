# 英语学习资源：默认语言、导入解析、词形、例句池与内置考试词库

本轮同时处理了英语学习路径的六项工作。数据均从离线缓存构建，运行时没有调用翻译 API。ECDICT 与 Tatoeba 的许可/署名见各资源目录的 `ATTRIBUTION.md`。

## 1. 默认练习语言

`src/App.tsx` 的 `language` 初始值改为：

- 中文界面（`chinese === true`）：默认练习 **英语**。
- 英文界面或其他界面：默认练习 **法语**。

`chinese` 仍由 `src/language.ts` 根据 `navigator.language`（以及 URL 的 `?ui=zh/en` 预览参数）决定。用户手动切换语言后仍按用户选择运行。

## 2. 英语词条解析：词性缩写、音标和短语

`src/vocabulary.ts` 新增 `language: "en"` 解析分支；French 解析行为保持兼容。可识别：

```text
abandon /əˈbændən/ v. 放弃；抛弃
run /rʌn/ v. 跑；经营
give up /ɡɪv ʌp/ phr. 放弃
look after /lʊk ˈɑːftə/ phr. 照顾
contract n. /ˈkɒntrækt/ 合同
take off phr. v. to leave the ground
```

- 音标支持 `/.../` 与 `[...]` 形式，保存到 `VocabularyEntry.phonetic`（不含外围斜杠）。
- 词性缩写保存到 `VocabularyEntry.partOfSpeech`，支持 `n.`、`v.`、`vt.`、`vi.`、`adj.`、`adv.`、`prep.`、`pron.`、`conj.`、`num.`、`art.`、`aux.`、`int.`、`interj.`、`phr.`、`abbr.`、`det.`、`modal`、`pl.`、`sing.`、`a.`、`ad.`（有无点均可，大小写不敏感）。
- **短语**：带释义的英语行保留完整 `headword`，例如 `give up`、`look after`、`take off`；即使 OCR 的“按行保留短语”未勾选，带释义的英语短语也不会被截成第一个单词（纯词表行仍受复选框控制）。
- **原始释义不改写**：`/phonetic/` 和词性缩写只从词头剥离，释义仍保存为剩余原文；`formatVocabularyEntry()` 会把 `word /音标/ pos : definition` 写回，可继续手工编辑。
- 解析器是启发式的：没有分隔符且没有音标/词性/中文边界的任意英文释义版式无法可靠识别；OCR 有噪声，导入后应在词表中核对。

## 3. 英语词形库

源数据为 **ECDICT**（<https://github.com/skywind3000/ECDICT>，MIT；`.cache/ecdict.csv` 66,009,548 字节，SHA-256 `d1ecbdf9ee2b920afb6f430ca6b6bb9f559588cf0dff86e04bd255f9390843cc`）。

构建脚本 `scripts/build_english_resources.py` 解析 ECDICT `exchange`：

- `p` → 过去式；`d` → 过去分词；`i` → 现在分词/动名词；`3` → 第三人称单数；`s` → 复数/`-s` 形式；`r` → 比较级；`t` → 最高级。
- 同时使用正向 exchange（lemma → forms）和 `0:`/`1:` 反向记录（form → lemma），避免遗漏 `was/were`、`children`、`mice` 等补充形式。
- 为选中的词表添加 `base` 基础形式，保留 `saw`（see 的过去式 vs saw 原形）、`left`、`rose`、`found` 等同形竞争分析。

产物：`public/forms/en/`，26 个首字母 gzip 分片：**61,837 个 surface、63,168 个分析、37,442 个 lemma**；分片 gzip 426,753 字节，分片加 manifest/署名共 435,521 字节。运行时 `src/englishForms.ts` 按首字母加载、内存/Cache Storage 缓存，输出 `base/past/past.participle/pres.part/3sg/s-form/comparative/superlative` 特征。

已接入：

- 静态英语例句目标词词形定位（`src/englishExamples.ts`）。
- 模型生成英语句后的目标词识别（`src/ai.ts`）：`goes/went/gone/studied/children/better` 等可作为目标词形；`left`、`saw` 等有竞争 lemma 时，和法语一样要求释义证据或原形歧义保护。
- 英语生成提示词已改为允许一个正确屈折形式，不再要求 `borrow` 必须原样出现。

注意：2,329 个选中目标词在 ECDICT 中没有 `exchange` 记录（多为形容词、副词、派生词/短语相关词），它们至少有基础形式；例如规则比较级不会凭空生成。ECDICT 的 `s` 码有时同时用于动词的 `-s` 形式和名词复数，界面标签写作“plural / -s form”；需要精确 POS 时必须人工核对。

## 4. 英语 Tatoeba 例句池

产物：`public/examples/en/`，26 个 gzip 分片 + manifest + 署名。

**词表**：ECDICT 中 `frq` 排序前 10,000 个纯字母词 + 四类考试标签（gk/cet4/cet6/ky）的并集，共 **11,068 个词**。四类考试词全部包含在该池的目标词表内。

**选择规则**：

1. 英语源句 8–15 个空白分词，目标 lemma 只出现一次；源句及译文的明显负面标签过滤。
2. 只使用 Tatoeba 已经存在的 **English→Chinese (`cmn`) 直链**，不做机器翻译，不做多跳中转翻译。
3. 有中文译文的候选得 +100 分，优先进入每词最多 10 条；若某个词没有足够中文候选，再填入没有中文译文但满足词形条件的英语原句（提交时只显示原始释义）。
4. 之后按 OK/译文质量、`List 907`、长度等排序，固定种子稳定打散。

实际结果：

| 指标 | 数值 |
| --- | ---: |
| 目标词 | 11,068 |
| 有至少 1 条例句的词 | 10,911（98.58%） |
| 有 10 条例句的词 | 8,245（74.49%） |
| 打包例句 | 95,823 |
| 平均每词例句 | 8.658 |
| 有例句的词平均 | 8.782 |
| 截断前平均候选 | 543.081 条/词 |
| 截断前有中文译文的候选 | 170,587 |
| 打包例句中带中文译文 | 9,387（9.80%） |
| 至少有 1 条中文译文的词 | 6,025 |
| 英语—中文直链翻译对数 | 78,269 |
| 26 个分片 gzip 合计 | **4,648,791 字节** |
| 分片解压后 | 21,607,766 字节 |
| manifest + attribution + 分片 | **4,658,918 字节（约 4.66 MB）** |

`src/englishExamples.ts` 的 `EnglishExampleIndex` 复用按需分片加载器，`tryEnglishTatoebaQuestion()` 构造 `Question`（保留 Tatoeba 句子/译文作者、链接和 CC BY 2.0 FR）。中文界面默认使用纯例句模式（显式 model 参数除外）。该模式只按需加载数据，不要求 WebGPU 或 API，不加载模型。没有合适候选时列出跳过的词并从掌握率分母中扣除。资源加载失败可以重试。选择模型或 API 时，中文界面优先使用例句池，缺题再调用所选服务。英文界面选择纯例句也可练习英语，但不提供额外的英文解释。

## 5. 熟词僻义匹配

- 英文池在构建时优先中文译文，运行时 `rankExamplesByDefinition()` 用释义 token 与英文原句、已有中文译文重排候选。
- 中文释义现在会同时用**单字（排除高频虚字）+ 二元组**与中文译文比较；短释义如“跑”“左”也能命中“跑不起来”“左边”。此前只有二元组会漏掉单字释义。
- 排序先看释义分数，再看字面原形优先、无竞争 lemma 优先；有竞争的同形屈折（如 `saw` 对 see/saw）要求原文或译文里有释义证据，避免把熟词僻义误判成常用义。
- `src/ai.ts` 的模型生成路径也复用这套释义证据检查；字典/用户释义只作为义项提示，显示文本仍是用户原文。
- 自填的英语中文释义要求译文包含至少一个完整的中文义项。英文释义采用词面匹配。用户标注的词性会用于排除明显冲突的上下文。缺少译文、繁简差异或同义表达都可能导致漏选。未编辑的内置考试词典条目通常列出多个义项，仅参与排序；修改释义后按自填处理。
- 运行 npm.cmd run test:english 校验四套词表编辑往返，npm.cmd run test:pool 校验无模型批量出题、空组、批改、复测和固定种子 320 词样本。

## 6. 内置高考 / 四级 / 六级 / 考研词库

从 ECDICT 的 `tag` 字段筛选并压缩，运行在 `public/wordlists/`：

| 词库 | ECDICT tag | 词数 | gzip 字节 |
| --- | --- | ---: | ---: |
| 高考英语 | gk | 3,674 | 148,105 |
| 大学英语四级 | cet4 | 3,837 | 154,045 |
| 大学英语六级 | cet6 | 5,396 | 208,892 |
| 考研英语 | ky | 4,801 | 191,210 |

四个词库含 manifest/署名共 **704,842 字节**。每个词条包含 `word`、`phonetic`、`definition`（ECDICT 中文翻译，多行以 `；` 连接）；这是基于开源数据的整理版，不是考试机构的官方词表。`src/examLists.ts` 下载并按需解压；`App.tsx` 在英语练习模式下显示“内置词库”按钮，点击后把带音标和释义的词条填入词表，用户可继续修改。UI 显示词数分别为 3,674 / 3,837 / 5,396 / 4,801。

## 7. 复现、验证与文件

```powershell
py -X utf8 scripts/build_english_resources.py
py -X utf8 scripts/build_english_examples.py
npm.cmd run test:english
npm.cmd run test:vocabulary
npm.cmd run build
npm.cmd run lint
```

`npm.cmd run test:english` 覆盖：英语词性/音标/短语解析、不规则词形与同形竞争、中文释义重排与 `left` 的义项选择、四个考试词库加载、英语 Tatoeba 26 个分片的哈希/规模/中文例句/发布字节。

主要文件：

- [`src/vocabulary.ts`](../src/vocabulary.ts) — 英语词条解析与原始释义保留
- [`src/englishForms.ts`](../src/englishForms.ts) — 英语词形索引
- [`src/englishExamples.ts`](../src/englishExamples.ts) — 英语例句池、释义感知出题
- [`src/examLists.ts`](../src/examLists.ts) — 考试词库加载
- [`src/ai.ts`](../src/ai.ts) — 英语模型生成与词形校验接入
- [`public/forms/en/manifest.json`](../public/forms/en/manifest.json)
- [`public/examples/en/manifest.json`](../public/examples/en/manifest.json)
- [`public/wordlists/manifest.json`](../public/wordlists/manifest.json)
- [`docs/english-examples-report.json`](english-examples-report.json)
- [`docs/english-forms-report.json`](english-forms-report.json)
- [`docs/english-exam-report.json`](english-exam-report.json)

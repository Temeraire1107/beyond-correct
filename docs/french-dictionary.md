# 法语本地词典：数据核验、提取与测试页面接入

本文记录 Beyond Correct 第三阶段（仅接入 `lfm-test.html`，不改正式出题流程）的实现、实测数据和限制。所有覆盖率、体积和耗时均来自仓库内可复现的脚本；没有运行大模型的部分会明确标为未验证。

## 1. 数据源实际核验（2026-12-28）

### 1.1 Kaikki / Wiktextract（主要词典事实来源）

- 下载页：<https://kaikki.org/frwiktionary/rawdata.html>
- 原始文件：<https://kaikki.org/frwiktionary/raw-wiktextract-data.jsonl.gz>
- 页面记录：提取自 **2026-12-01** 的 frwiktionary dump，Kaikki 提取于 **2026-12-18**，使用 Wiktextract commit `859b68591078534f3e7b198e80e770f53e023709` 和 wikitextprocessor commit `76598f8b5db371f2b7c87d438dc20924c3118717`（完整值见 `manifest.json`）。
- 下载页标注未压缩 JSONL 约 **6.6 GB**，gzip **720.5 MB**；本次实际下载的 gzip 为 **755,477,046 字节**，SHA-256 为 `ae220d95994abb63b7d74746af3cf17533c1286ddb8e51dc743b699b3bc66951`。
- 文件含法语版维基词典里**所有语言**的词条，实际扫描得到 7,541,868 行；其中 `lang_code == "fr"` 为 **2,115,720** 行，不能直接把整个 JSONL 当法语词典。
- 结构并非固定 schema；以下字段在本次全量扫描中实际出现并被使用：
  - `word`、`lang_code`、`pos`、`tags`；
  - `forms[]` 的 `form` / `tags`；
  - `senses[].glosses[]`、`senses[].derived[]`；
  - 顶层 `derived[]`。
- 例：`courage` 的 `lang_code` 是 `fr`，名词记录的 `tags` 为 `["masculine"]`，`forms` 给出 `singular: courage`、`plural: courages`；`derived` 中有 `bon courage`、`perdre courage`、`prendre courage`、`s’armer de courage` 等。
- 重要限制：Wiktionary 的 `derived` 是“派生词/派生表达”列表，不是人工审核过的固定搭配库，也没有逐项词性标注。
  - 用户示例中的 `avoir du courage`、`faire preuve de courage` **不在**本次 Kaikki `courage` 的 `derived` 中；不会伪造。
  - `confiance` 的来源是 `faire confiance`，不是示例中较长的 `faire confiance à`。
  - `dévouement`、`gentillesse` 的这条来源记录中没有多词派生表达，因此没有生成搭配字段。
  - 这些表达先由 Kaikki 证明“存在”，再由 Lexique 词频辅助排序；不是保证母语者高频使用的搭配排名。

### 1.2 许可与署名

- [Wiktionnaire:Licence](https://fr.wiktionary.org/wiki/Wiktionnaire:Licence) 说明贡献按 **CC BY-SA 4.0** 发布；2023-06-07 前的贡献为 CC BY-SA 3.0。Kaikki 的许可段同时提到 **CC BY-SA 与 GFDL**。
- [Wiktextract 的 LICENSE](https://github.com/tatuylonen/wiktextract/blob/master/LICENSE) 是 **MIT**，但该代码许可不替代词典数据许可。
- 本项目派生的词典分片按 **CC BY-SA 4.0** 发布，署名和修改说明写入：
  - `public/dictionary/fr/ATTRIBUTION.md`（随站点发布）；
  - `public/dictionary/fr/manifest.json` 的 `attribution` / `source` / `rankingSource`；
  - 本文与最终回复。
- Lexique 4.15（<https://www.lexique.org/>，New、Pallier 等）为 **CC BY-SA 4.0**。本次使用其 `10_FreqMot` 列（316M 词语字幕语料），只对 Kaikki 已经列出的候选表达排序，不添加 Lexique 独有的词条、释义或搭配，也不发布词频数字。使用的 archive `Lexique415.zip` SHA-256 为 `4919964adc4e45ef17c93bdc816152bc8f0857e4c29654299b517e366fd93166`。

## 2. 提取规则与发布结构

脚本：`scripts/extract_french_dictionary.py`。逐行读取 gzip JSONL，不一次性载入或解压完整原始词典；原始文件只放在 `.cache/`（已在 `.gitignore` 忽略），不会进入 `public/` 或 `dist/`。

筛选规则：

1. 仅保留 `lang_code == "fr"`。
2. 排除 `form-of` / `alt-of`（包括 sense 级形式标记），不把动词变位、形容词屈折等当作词头。本次跳过 1,564,518 条形式记录，另有 147,989 条不在支持词性范围内。
3. 支持词性：`nom`、`verbe`、`adjectif`、`adverbe`、`interjection`、`pronom`、`préposition`、`déterminant`、`conjonction`、`article`、`particule`、`numéral`。排除专名、符号、词缀等。
4. 性别与单复数等数据只在来源 `tags` 或 `forms` 明确存在时写入；`forms` 的 `masculine` / `feminine`、`singular` / `plural` 分别转成 `gender`、`singular`、`plural`，形容词的性别/数形式汇总到 `agreement`。
5. 首条完整释义保留原句；**超过 80 字符的省略，不截成残句**。发布条目 402,730 条中的 271,387 条（67.39%）带短释义。
6. 表达只考虑**名词**条目的多词 `derived`：必须包含目标词的完整、唯一一次词元，允许撇号/空格规范化，排除单字母技术标记（如 `arbre B`）和过长项。最多保留 6 条；没有可靠候选就不写 `expressions`。动词/形容词不强制使用 `derived`，因为该列表没有词性标注，可能把动词的不定式名词用法、形容词的副词用法误交给小模型。
7. Lexique 仅用于对上述通过 Kaikki 筛选的候选排序：先偏好非残片起首、非单字母项，再以伴随实词的最低 `10_FreqMot` 等排序；`dévouement` 等没有候选的词仍为空。未传入 Lexique 时回退为按长度/来源顺序选，结果仍来自 Kaikki。
8. 所有输出先做 **Unicode NFC**。查询键再做大小写折叠、弯/直撇号折叠和空白折叠；法语重音与连字符不删除，避免把 `cote` / `côté` 合并。按首字母（NFD 去重音后 a–z，其余进 `_`）切成 27 个 gzip 分片。

数据字段：

| 字段 | 含义 |
| --- | --- |
| `pos` | 法语词性标签，如 `nom`、`verbe`、`adjectif` |
| `gender` | 仅名词；`masculin` / `féminin` / `masculin et féminin` |
| `singular` / `plural` | 仅名词；字符串数组，来自来源 `forms` 或明确的数标记 |
| `agreement` | 形容词按 `masculin`/`féminin`、`singulier`/`pluriel` 分组的形式数组 |
| `verb` | 动词原形由查询键本身表示；可用的 `auxiliary`（`avoir`/`être`）、`transitive`、`intransitive`、`pronominal`、`impersonal`、`reciprocal` |
| `expressions` | 名词的来源派生表达（最多 6 个），按 Lexique 辅助排序 |
| `gloss` | 完整且不超过 80 字符的首条简短释义 |

## 3. 实际体积与词典整体覆盖率

最终发布物（`public/dictionary/fr`）：

| 项目 | 字节数 | 说明 |
| --- | ---: | --- |
| 原始 Kaikki gzip | 755,477,046 | 仅开发阶段；不发布 |
| 27 个分片未压缩 JSON | 57,850,114 | 运行时不一次加载全部 |
| 27 个分片 gzip 合计 | **9,190,529** | 约 9.19 MB / 8.76 MiB |
| `manifest.json` | 7,589 | 版本、数据源、许可、分片表 |
| `ATTRIBUTION.md` | 2,603 | 署名与修改说明 |
| 发布合计 | **9,200,721** | 小于 10,000,000 字节 |

词条规模：**350,400 个查询键、402,730 条词条记录**。

| 词典整体覆盖率 | 数值 |
| --- | ---: |
| 名词条目带阴阳性 | 262,221 / 265,724（**98.68%**） |
| 名词条目带单数形式 | 224,534 / 265,724（**84.50%**） |
| 名词条目带复数形式 | 222,494 / 265,724（**83.73%**） |
| 形容词条目有配合形式 | 66,717 / 75,277（**88.63%**） |
| 动词条目有辅助动词信息 | 35,790 / 50,380（**71.04%**） |
| 动词条目有及物/不及物/代词式信息 | 39,562 / 50,380（**78.53%**） |
| 所有条目带多词表达 | 12,134 / 402,730（**3.01%**）；其中名词条目 4.57% |
| 所有条目带 ≤80 字符完整短释义 | 271,387 / 402,730（**67.39%**） |

## 4. TypeScript 查询与提示词

- `src/dictionary.ts`
  - `normalizeFrenchLookup()`：NFC、去首尾空白、折叠常见撇号、大小写折叠；**不去重音**。
  - `frenchDictionaryShardFor()`：按首字母分片；`É → e`、`Ç → c`、`œuvre → _`。
  - `FrenchDictionary` 先取 `manifest.json`，只取所需字母的 `.json.gz`；读取后在内存中保留 shard 和 pending Promise，同一字母并发查询只下载一次。
  - 使用 `DecompressionStream("gzip")` 解压；若静态服务器自动添加了 `Content-Encoding: gzip` 已把文件解码，则按 gzip magic bytes 自动兼容直接 JSON。
  - 若 `caches` 可用，把带内容版本查询参数的 shard 存入 Cache Storage；不缓存失败响应，也不把 manifest 永久放入 Cache Storage，以免发布更新后读旧版本。缓存失败不阻断查询。
  - 路径由 `document.baseURI` 解析，`dictionary/fr/` 相对路径支持 GitHub Pages 的 `/beyond-correct/` 子路径；`vite.config.ts` 已把 `lfm-test.html` 作为第二构建入口。
  - 返回 `null` 表示未命中；网络/格式错误抛出 `DictionaryLoadError`。测试页将两者都安全回退到普通提示词（错误额外记录）。
- `src/prompts/frenchDictionary.ts`
  - 只用命中的**第一条**词典记录，避免把不同同形词的类别、释义、搭配混在一起；返回空输入时回退。
  - 提示词为法语：`Mot`、`Catégorie`、可选的 `Sens`、至多 3 条 `Expressions utiles (facultatif)`，并要求 8–15 词、目标词恰好一次且原样保留、用可观察的具体行为/场景表现词义、同组其他目标词禁用、只输出完整句子。
  - 搭配只作为**可选提示**：明确允许不使用，也允许在采用时正常变位/配合其他动词和词；不会要求整条搭配原样出现。提示词另按词性提醒不要把名词当副词、形容词须修饰名词、目标动词须保持在完整句中作不定式。
  - 目标词使用调用者传入的原始拼写（只做 NFC/去空白），不改为查询键的小写形式。
  - 没有表达式时提示词不出现 `Expressions utiles`，改用该词性的语法提示；不会补造搭配。
- `src/prompts/testPrompts.ts`
  - 普通法语/英语提示词共享同一组具体行为要求：描述一个可观察场景（谁做什么、在哪里、涉及什么物品/结果），避免抽象定义、抽象套话，并附一条无目标词的具体场景示例。
  - 英语模式生成 `Target word: ...` 提示，给出相同要求；法语词典和普通模式都会附加 `N’utilise aucun de ces autres mots cibles...` / `Do not use any of these other target words...` 禁用行。
  - 翻译调用与出题分离：`buildTranslationPrompt(sentence, sourceLanguage, target)` 支持 FR→ZH、FR→EN、EN→ZH；EN→EN 按正式站约定生成更简单的英文释义，而不是原句复写。
- `src/translationCheck.ts`
  - 独立翻译调用只作轻量机械检查：非空、目标语言字形（中文/拉丁）、不与原句逐字相同、不出现明显“请翻译/不要解释”等指令回声。它**不评价翻译忠实度或自然度**。
- `src/sentenceCheck.ts`
  - 统一机械门槛：目标词按原文拼写出现且恰好一次（撇号字形视为等价）、8–15 词、单句且以句末标点结束、基本语境线索、法语模式不做常见英语泄漏、同组其他目标词不得出现。
  - `requireConcrete` 开启时用**保守的抽象模板黑名单**（如 `guide ses choix`、`se manifeste`、`s’exprime`、`représente`、`is important`、`guides his choices`）拒绝部分常见抽象定义并重试；它不是通用语法/语义分类器，未列出的抽象表达仍可能漏过。
  - **不接受也不检查搭配参数**；是否采用建议、搭配中的其他动词是否变位都不影响通过。函数注释明确写着它不能判断语法/语义。
- `src/lfm-test.ts` / `lfm-test.html`
  - `guided` 默认模式按词查询本地词典；没有词典数据时回退普通法语提示词。英语模式走普通英语提示词，仍会加入同组禁用词。保留 `fr`/`en`、现有模型选项和下载源检测。**默认测试模型恢复为 LFM2.5-1.2B**，Qwen3-1.7B 等仍可选择。
  - 最多首次 + 5 次重试；句子通过后再额外调用模型生成所选翻译/释义（中文或 English），翻译失败只记录，不改变句子通过计数。结果区会打印“搭配提示（可选）”、词典命中、查询毫秒、尝试次数、首次/最终通过率、翻译机械通过数，并明确声明“通过”不代表语法正确。

## 5. 自动化验证结果

运行：

```powershell
npm.cmd run test:dictionary
npm.cmd run test:forms
npm.cmd run report:dictionary
```

- `test:dictionary`：**13 组检查全部通过**。覆盖 NFC/大小写/撇号路由、所有 27 个分片的清单/字节/词条计数/表达唯一性和单字母过滤、八个指定词、`livre`/`pouvoir`/`beau`/`tour`/`souris`/`œuvre` 等多义词与特殊拼写、按需与并发查询、GitHub Pages `/beyond-correct/` 相对路径解析、Cache Storage 模拟第二实例命中、错误回退、提示词内容、同形词不混用、自然句/搭配变位门槛，以及新增的具体行为/抽象模板、同组禁用词、英法普通提示词与翻译门槛/指令回声回归测试。
- `docs/french-dictionary-evaluation.json` 是词典部分的确定性评估，不包含任何伪造的生成结果。
- 抽样方式：固定种子 `20261228`，从预先列出的常见词池中每个类别用 Mulberry32 + Fisher–Yates 抽 8 个（名词、动词、形容词、多义词），共 32 个；八词基准单独报告。词池与随机抽取结果都保存于评估 JSON。**这不是频次分层语料抽样，不能外推为任意输入 100% 命中**。

### 5.1 命中、词性、性别与搭配

| 评估集 | 命中 | 词性覆盖（命中词） | 名词条目有阴阳性 | 有来源表达的条目 | 有表达的词 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 用户指定 8 词 | 8/8（100%） | 8/8 | 10/10（100%） | 7/10 条 | 6/8（75%） |
| 分层随机 32 词 | 32/32（100%） | 32/32 | 28/28（100%） | 21/50 条 | 21/32（65.63%） |

八词中 `dévouement`、`gentillesse` 没有可靠多词表达；`courage` 的表达含 `bon courage`、`prendre courage`、`trouver le courage` 等。多义词同时保留了 `livre` 的阳性书与阴性货币、`pouvoir` 的动词与名词、`beau` 的形容词/名词/副词、`souris` 的阴性动物/形容词/阳性微笑等条目。

### 5.2 查询耗时（仅 Node 本地文件适配器）

环境：Windows，Node v26.15.1，经注入的进程中文件 fetcher 读取同一份公开分片；**不包含真实浏览器网络、GitHub Pages CDN 或磁盘冷启动**，因此不能当作线上首字节时间。

| 场景 | 中位数 | 均值 / 其他 |
| --- | ---: | --- |
| 共享实例首轮查询（40 个词，含 manifest、按字母加载及解压） | 7.228 ms/词 | 均值 24.125 ms；p95 109.442 ms；合计 964.995 ms |
| 共享实例已加载分片后再次查询 | 0.003 ms/词 | 均值 0.003 ms；p95 0.006 ms |
| 全新实例、只查 `responsabilité` 一次（5 次重复） | 29.642 ms | 范围 21.198–43.547 ms |

## 6. 模型生成与人工质量验证

> 6.2–6.3 是上一轮“取消强制搭配、可选提示”时的历史记录；当时尚未加入具体行为要求、同组禁用词和翻译验证。当前最新一轮的验证见第 9 节。

### 6.1 策略修订（根据使用反馈）

原先“只要给出了搭配就必须原样出现”的条件会把自然的 `a soudain montré une jalousie intense` 拒绝，也会迫使模型使用生硬表达。现已改为：

- **硬性机械检查**：目标词出现且恰好一次、保持原拼写（只允许首字母大小写和撇号字形差异）、8–15 词、单句且以句末标点结束、基本线索、法语模式排除常见英语泄漏。
- **辅助信息**：词性/类别、阴阳性、≤80 字符的首条释义、最多 3 条可选搭配/表达。提示词明确说这些是 `suggestions facultatives, pas une obligation`，模型可以不用，也可以正常变位/配合其中其他动词和词。
- **取消**搭配是否存在、是否原样出现的任何拒绝条件。`src/sentenceCheck.ts` 不再接收搭配参数；保留 `a pris patience` 这类其他动词已变位但仍含目标词一次的合法句。
- 机械门槛无法证明语法正确。例如反馈中的 “Une amie sourit gentillesse…” 仍可能通过同一个机械门槛；它需要语法/语义人工判断，不能把“通过”当成正确。新的实际输出里也再次出现了这种假阳性。

被替换的“强制搭配”实验原始结果保存在 `docs/lfm-cpu-validation-required-expression.json`，可供对照；当前结果文件是 `docs/lfm-cpu-validation.json`。

### 6.2 LFM2.5-1.2B CPU q4 替代验证（最新策略）

- 环境：Node v26.15.1、Windows、Transformers.js 4.3.2、`LiquidAI/LFM2.5-1.2B-Instruct-ONNX` 的 **`dtype: q4`、`device: cpu`**，**不是浏览器 WebGPU q4f16**。生成参数与测试页 LFM 路径一致：最多 6 次尝试；`do_sample: true`，`top_p: 0.9`，`top_k: 40`，前三次 `temperature: 0.55`、后三次 `0.75`，`max_new_tokens: 56`。
- 词集仍为 16 个：指定 8 词 + 种子 `20261228` 的 32 词样本中每类前 2 个（`jardin`、`neige`、`réussir`、`habiter`、`propre`、`clair`、`être`、`café`）。脚本为 `scripts/evaluate_lfm_cpu.mjs`（`npm.cmd run report:lfm-cpu`）。
- 缓存模型加载 17.325 秒；23 次实际生成合计 31.901 秒，单次中位数 1.417 秒、均值 1.387 秒（范围 0.962–2.318 秒）。

| 集合 | 首次通过 | 重试后新增通过 | 最终通过 | 总尝试 |
| --- | ---: | ---: | ---: | ---: |
| 指定 8 词 | 8/8（100%） | 0 | 8/8（100%） | 8 |
| 8 个补充词 | 5/8（62.50%） | 2 | 7/8（87.50%） | 15 |
| 合计 | 13/16（81.25%） | 2 | 15/16（93.75%） | 23 |

“最终通过”仍是机械门槛，**不是 15/16 的语法正确率**。这次的质量粗审为：

- 大约一半以上通过句基本自然；其中 `responsabilité`、`patience`、`gentillesse`、`confiance`、`courage`、`jardin`、`neige`、`réussir`、`propre` 等句较通顺，`dévouement` 也合语法但 `bénévole` 重复。
- **至少 3 条明显语法/语义问题却通过机械门槛**：`jalousie` 的 “quand on sent perdre sa place” 不合规范；`clair` 的 “Un client souri, son sourire est clair…” 中 `souri` 不成句；`être` 的 “Être tranquille, je me sens à moi-même…” 悬垂不定式且表达不自然。另有 `honnêteté`、`café` 等搭配生硬、语境弱的句子，不能算高质量。
- `habiter` 6 次全部把目标词变位成 `habite` / `s’habite`，违背“目标词必须仍是原形 `habiter`”这条硬要求，因此 0/6 是正确拒绝；不是搭配问题。
- 本轮的 `confiance` 用 “m’a fait confiance” 自然成句并通过，因为它不再被要求原样使用 `faire confiance`。

与旧的强制搭配策略不是同一次随机抽样，不能把通过率提升当作严格因果；但在强制策略旧记录为首次 5/16、最终 13/16、44 次尝试，而本次可选策略为首次 13/16、最终 15/16、23 次尝试。`confiance` 等人的表达自由度明显改善，但仍有明显语法假阳性。**当前仍不建议直接接入正式站；Qwen3-1.7B 的词典辅助验证见下一节。**

### 6.3 Qwen3-1.7B 词典辅助验证

- 上一轮曾把测试页默认模型设为 **Qwen3-1.7B**；本轮已按用户选择把测试页默认恢复为 **LFM2.5-1.2B**，正式网站默认模型始终不变。这次 Qwen 实际跑的是 `scripts/evaluate_qwen17_cpu.mjs`（`npm.cmd run report:qwen17-cpu`）：仓库为 `huggingworld/Qwen3-1.7B`、q4f16 权重、追加 `/no_think`、相同生成参数，但设备为 **CPU**，不是 WebGPU；原始结果在 `docs/qwen17-cpu-validation.json`（历史）。
- 仍是同样的 16 个词。缓存模型加载 19.054 秒；32 次生成合计 98.125 秒，单次中位数 3.181 秒、均值 3.066 秒（范围 1.727–4.318 秒）。

| 集合 | 首次通过 | 重试后新增通过 | 最终通过 | 总尝试 |
| --- | ---: | ---: | ---: | ---: |
| 指定 8 词 | 4/8（50.00%） | 4 | 8/8（100%） | 13 |
| 8 个补充词 | 5/8（62.50%） | 1 | 6/8（75.00%） | 19 |
| 合计 | 9/16（56.25%） | 5 | 14/16（87.50%） | 32 |

人工粗审：7 条左右较自然（`gentillesse`、`jalousie`、`honnêteté`、`courage`、`jardin`、`réussir`、`habiter` 等），但 **14 条门槛通过中仍有明显问题**：

- `dévouement`：“Le dévouement de la personne dans l'effort pour aider le groupe.” 只是名词短语，没有限定动词，不是完整句，却通过机械门槛。
- `patience`：“Il faut patience pour réussir le travail de la journée.” 缺少 `de la`，不合语法。
- 还有 `neige`（“une neige” 不自然）、`propre`（“voiture propre… marquée de traces d’eau” 语境矛盾）、`clair`（“Le matin clair…” 搭配生硬）、`confiance`（“a une confiance en son équipe” 不自然）等语义/搭配弱项。
- 被正确拒绝的词：`être` 6 次都写成 `suis`/`est` 等变位，完全没有保留目标原形 `être`；`café` 6 次都把目标词重复 2–3 次（例如同时用 `garçon de café`、`café fort` 和另一个 `café`），不符合“恰好一次”。

在这个小样本、单次随机抽样里，Qwen3-1.7B 没有表现出比 LFM2.5-1.2B 更低的最终机械通过率（14/16 对 15/16），粗审可用句也不更多，单次生成反而约慢一倍（3.18 秒对 1.42 秒）；不能据此断言两者总体优劣，但足以说明 **Qwen3-1.7B + 词典辅助已实际跑通，仍不能把机械通过或模型更大当成语法质量保证**。该数据作为历史对照保留；测试页当前默认已恢复为 LFM。

### 6.4 浏览器 WebGPU 页面验证状态

**未完成。** Computer Use 的应用授权请求超时未获允许，命令行无头 Chrome 又被当前 Windows 沙箱拒绝进程/通道创建；没有绕过该权限限制。因此 `lfm-test.html` 的真实浏览器 WebGPU 推理、模型下载、点击流程和持久 Cache Storage 行为未在桌面验证；只确认了生产构建、子路径产物和本地 preview 的 HTTP/文件内容。正式接站前必须在用户浏览器里复测。

## 7. 复现命令

```powershell
# 原始词典和 Lexique 归档仅在本地 .cache/ 保存，需自行从公开页面下载。
py -X utf8 scripts/extract_french_dictionary.py `
  --input .cache/frwiktionary-raw-wiktextract-data.jsonl.gz `
  --lexique .cache/Lexique415.zip `
  --output public/dictionary/fr `
  --report docs/french-dictionary-report.json `
  --verify-hash

npm.cmd run test:dictionary
npm.cmd run report:dictionary
# 可选：CPU q4 替代验证，需下载约 850 MB 模型
npm.cmd run report:lfm-cpu
# 可选：Qwen3-1.7B CPU q4f16 替代验证，需下载约 1.2 GB 模型
npm.cmd run report:qwen17-cpu
# 最新一轮：LFM 英法双语出题 + 中英文翻译验证（CPU q4）
npm.cmd run report:bilingual-cpu
npm.cmd run build
npm.cmd run lint
```

## 8. 已知限制

- 只发布法语词头（不含动词变位、屈折形等）；不保证覆盖用户输入的每一个派生/变位形式。
- 第一条词条记录的类别/短释义按来源顺序选取；没有词性/义项选择 UI。多义词可能不是用户想要的义项，这是当前阶段最大语义不确定性。
- 多词表达只在名词条目中启用，且依赖 `derived` 列表、目标词完整出现一次和多词过滤；不是完整搭配词典，也未经语言学家逐条审核。Lexique 频率只是辅词级排序，无法判断整个短语是否自然。
- 词典只含每条记录首条短释义（≤80 字符）；更详细、多个义项或较长释义需回到原始 Wiktionary，不能声称已经在线查询。
- 对原始词表的覆盖率是有限词典，不是一个经过频率分层的概率样本；模型生成后的语法/语义质量仍需独立语言评估。
- 浏览器实际 WebGPU 推理、真实线上延迟和 GitHub Pages 部署后的持久缓存表现不在这些 Node 结果中；部署未自动执行。

## 9. 具体行为、同组禁用词与双语/翻译验证（最新一轮）

### 9.1 本轮实现

- **具体行为**：法语词典提示词/普通提示词和英语提示词统一加入可观察场景要求：说明谁做了什么、在哪里、涉及什么物品或结果；禁止抽象定义和常见套话；并给出一条不含目标词的具体场景示例（她记下时间、把纸条贴在门上避免忘记约会）。
- **保守重试门槛**：`checkGeneratedSentence(..., requireConcrete=true)` 会在命中明显抽象模板时返回 `cadrage_abstrait` 并重试，例如 `guides ses choix`、`se manifeste`、`s’exprime`、`représente`、`is important`、`is essential`、`guides his choices`、`plays a role` 等。这不是语法分类器，未覆盖的抽象说法仍可能通过。
- **同组其他目标词**：每个词的提示词会列出同组其余 7 个目标词作为禁用词；`checkGeneratedSentence` 的第五个参数负责检测它们（大小写/NFC/撇号兼容，按完整词边界，不把子串算入），命中即返回 `autres_mots_cibles:...`。拼写正确但变位成另一个词的词形也不会被误当原词。
- **英法双语**：法语 `guided` 模式用词典提示词，英语模式用 `buildTestSentencePrompt('en', ...)`；两者都包含具体行为、同组禁用词、8–15 词等要求。`lfm-test.html` 默认模型已恢复为 **LFM2.5-1.2B-Instruct**。
- **中英文翻译**：句子通过后单独调用模型一次，选择 `<select id="translation">` 的 `zh` 或 `en`。FR→ZH/FR→EN/EN→ZH 是翻译；EN→EN 按正式站约定是“simpler English explanation”。翻译采用贪心解码，最多 96 个新 token。`checkGeneratedTranslation` 只检查脚本语言、非空、不与原句相同、是否出现翻译指令回声；语义忠实度仍需人工。

### 9.2 LFM2.5-1.2B CPU q4 双语实测

> 9.2–9.3 记录的是接入词形库之前的上一轮结果；此后 `docs/lfm-bilingual-cpu-validation.json` 已被 9.4 的最新回归覆盖。

脚本 `scripts/evaluate_bilingual_cpu.mjs`（`npm.cmd run report:bilingual-cpu`），原始记录在 `docs/lfm-bilingual-cpu-validation.json`。它是 **CPU q4 替代验证，不是浏览器 WebGPU q4f16**。模型缓存加载 17.075 秒。法语组为用户指定 8 词；英语组使用测试页默认 8 词：`ambition, curiosity, determination, generosity, independence, creativity, confidence, wisdom`。

| 语言/集合 | 首次通过 | 重试后新增 | 最终机械通过 | 句子尝试 | 同组禁用词拦截 | 翻译机械通过 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 法语 8 词 | 1/8（12.50%） | 5 | 6/8（75.00%） | 25 | 1 | 12/12（6 句 × 2 目标） |
| 英语 8 词 | 8/8（100%） | 0 | 8/8（100%） | 8 | 0 | 16/16（8 句 × 2 目标） |
| 合计 | 9/16（56.25%） | 5 | 14/16（87.50%） | 33 | 1 | 28/28（14 句 × 2 目标） |

- 句子生成 33 次合计 58.812 秒，单次中位数 1.787 秒、均值 1.782 秒、最大 2.788 秒。
- 翻译调用 28 次合计 25.519 秒，单次中位数 0.887 秒、均值 0.911 秒、最大 1.412 秒。
- 翻译机械通过分组：FR→ZH 6/6、FR→EN 6/6、EN→ZH 8/8、EN→EN（简化英文释义）8/8。
- 同组禁用词真实拦截了一例：`responsabilité` 的一次尝试生成 “Elle assumait la responsabilité avec précision et dévouement.”，被 `autres_mots_cibles:dévouement` 拒绝；最终 14 条通过句没有同组其他目标词。
- 法语 `responsabilité`、`gentillesse` 6 次均未进入最终通过，主要因为模型为了写具体行为把目标原词换成了 `obligations`、`aide` 等同义词；这属于目标词缺失的拒绝，不是搭配问题。

### 9.3 实际质量粗审

**具体行为目标只部分达成。**

- 英语 8 条通过句都给出了较具体的行为或场景（申请晋升、向老师提问、组织项目时间表、分享午餐、搬工作区、设计海报、项目演示、在走廊选路），本轮质量较好。
- 法语只有 6/8 通过，首次仅 1/8；模型频繁省略目标词，重试次数明显增加。通过句中 `patience`（等消息）、`jalousie`（注意到气氛中的紧张）等有一定行为场景，但 `confiance` 的 “Elle a senti la sécurité dans cette décision…” 搭配生硬，`courage` 的 “Le courage guide son chemin vers une décision claire.” 仍是抽象拟人，且未被黑名单命中。因此 **LFM2.5-1.2B 的法语具体行为表现仍不够稳定，不能把重试门槛通过视为达标**。

**翻译质量：英文源句明显好于法文源句。**

- EN→ZH 8 条、EN→EN 8 条本轮均较自然且保留了原意（例如 `ambition` 的“申请晋升”对应英文释义；`confidence` 的“信心大增”对应“more sure of herself”）。
- FR→ZH / FR→EN 各 6 条中，`dévouement`、`jalousie` 大体准确，`patience` 的中文“她耐心等待信息，非常耐心。”也明显重复；`honnêteté` 的中文“诚实地行动”生硬，英文 “She acts with honesty by checking every detail of her path.” 也不自然；`confiance` 的英文 “She felt the security in this decision…” 是照搬法语结构；`courage` 的 “The courage guides its way…” 不自然并延续了原句的抽象拟人。机械 28/28 通过 **不代表翻译语义质量 28/28**，按本次粗审法语源的 12 条翻译中至少 6 条需要人工改写。
- 之前一轮曾出现模型把翻译指令原样吐出的情况（“She maintained the meaning of the sentence, without adding any explanation or comment.”）；因此加入了翻译指令回声规则和回归测试。本轮最终输出未再出现该回声，但该规则仍不能代替人工语义评估。

结论：**英语出题本轮可继续作为轻量模型的优势场景；法语在“具体行为 + 目标原形 + 同组禁用词 + 忠实翻译”同时约束下仍不稳定。** 测试页已恢复 LFM 为默认，但正式站接入仍应等法语完成更大样本/人工复核；真实浏览器 WebGPU 仍未能桌面验证。

### 9.4 接入词形库后的最新双语回归

在 `findFrenchFormMatches` 接管法语目标词识别、提示词允许“一种正确变位/性数配合形式”后，重新运行了 `npm.cmd run report:bilingual-cpu`（同样为 CPU q4、单次随机抽样；输出已写回 `docs/lfm-bilingual-cpu-validation.json`）：

- 法语组：首次 1/8、最终 2/8；41 次句子尝试；被接受的是 `confiance`（`confiance` 原形）与 `courage`（`prenant courage` 分词形式），两者都由词形库识别并正确挖空。
- 英语组：首次/最终均为 8/8，共 8 次尝试；与上一轮一致。
- 合计：首次 9/16、最终 10/16；翻译 20/20 机械通过（2 条法语通过句 × 2 个方向 + 8 条英语通过句 × 2 个方向）。
- 6 个法语词失败的主因是模型按“具体行为”提示改写了词义，却省略了目标原形/变位（例如用 `obligations` 代替 `responsabilité`、用 `s’est engagée` 代替 `dévouement`），触发 `cible_0_fois`；并非词形库把变位误判为缺词。该轮没有组内歧义词命中。

这说明词形库的识别与挖空已进入真实出题循环，但 LFM2.5-1.2B 在“具体行为 + 允许变位”这组新提示下仍容易丢掉目标词；本轮数字不能与 9.2–9.3 直接作因果比较（抽样随机且提示词已变）。独立词形库本身的覆盖/歧义/体积验证不受此影响。

另一次针对 `prendre` 的 CPU q4 提示词 smoke（`scripts` 之外的本地脚本，原始结果在 `docs/french-forms-model-smoke.json`）6 次全部生成“Elle prend…”并都被 `findFrenchFormMatches` 识别为 `prendre → prend`（`verbe · indicatif présent 3e personne du singulier`）；6 次都只因为句长 5–7 词未过 8–15 词门槛。这验证了核心示例的识别/挖空链路，但不构成通过率数据。

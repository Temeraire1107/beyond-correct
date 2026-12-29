# 法语词形映射库：变位、性数配合、歧义与按需加载

本库独立于词典分片，数据仍来自本地缓存的 Kaikki/Wiktextract 原始 JSONL。它只保存“词形 → 原形/词性/特征码”的映射，不存释义、例句或完整原始表。

## 1. 数据源与提取

- 原始文件：`.cache/frwiktionary-raw-wiktextract-data.jsonl.gz`，755,477,046 字节，SHA-256 `ae220d95994abb63b7d74746af3cf17533c1286ddb8e51dc743b699b3bc66951`。
- 来源：[Kaikki frwiktionary rawdata](https://kaikki.org/frwiktionary/rawdata.html)，frwiktionary dump **2026-12-01**，Kaikki 提取 **2026-12-18**；法语数据许可为 **CC BY-SA 4.0 / GFDL**（Wiktextract 代码 MIT）。
- 提取脚本：[`scripts/extract_french_forms.py`](../scripts/extract_french_forms.py)。只流式读取，原始 JSONL 不复制到公开目录。
- 实际扫描：2,115,720 条 `lang_code == "fr"` 记录；1,564,518 条 `form-of`/`alt-of` 记录不作为词条表基础（其中 109,186 条过去分词 `form-of` 候选用于补充性数配合）。

提取规则：

1. 只保留单字原形（Unicode 字母/组合符，排除含空格、数字、分数符号和标点的短语/符号），类别为 `verbe`、`nom`、`adjectif`。这避免 “ne pas tenir debout” 这类多词动词短语给 `tiens`/`tenu` 等短词形制造大量噪声原形。最终基础词条为 189,530 个名词、31,523 个动词、67,142 个形容词（过滤后计数；共跳过 103,650 个多词/符号原形）。
2. 逐项读取词条 `forms[]`，调用 `extract_surface()`：
   - `je prends` / `tu prends` / `il/elle/on prend` → 去掉主语/`que` 标记，得到 `prends` / `prend`；
   - `que je prenne` / `qu’il/elle/on prenne` → `prenne`；
   - `en lisant` → `lisant`；
   - `j’ai pris`、`avoir pris`、`se prendre` 等去标记后仍多词的复合/短语形式**不**作为单个词形键。
3. `forms[].tags` 映射为特征码；`raw_tags` 解析 `2ᵉ personne du singulier`、`Masc. sing.` 等人称/性数线索。`forms` 中带主语的形式由主语推断人称和数（例如 `il/elle/on prend` → `3s`）。
4. 词条自身形式表之外，第二类来源是动词 `form-of` 页面的过去分词（`participe passé`）变体，例如 `prise → prendre` 的 `part.past.f.s`、`prises → prendre` 的 `part.past.f.p`。只接受与原形同为已收录动词的引用；其他 `form-of` 引用不会随意变成词形。
5. 不把无法从来源字段确认的缺失特征编造出来：例如未带主语/原始标签的祈使形式可能只标 `imp.pres` 而不标人称。

观测统计：2,034,205 次词条形式观测；加入 107,978 个过去分词补充特征码。词条自身 `forms` 有约 436 万项（含复合形式）；过滤后索引保留 1,455,423 个表面词形、1,672,628 个 `(原形, 词性)` 分析、2,254,377 个特征码。

## 2. 输出结构与压缩

输出目录：`public/forms/fr/`，按**表面词形的首字母**（NFD 去重音；非 a–z 进 `_`）分成 27 个 gzip 分片，另有 `manifest.json` 与 `ATTRIBUTION.md`。

一个分片的简化结构：

```json
{
  "schemaVersion": 1,
  "version": "kaikki-frwiktionary-2026-12-18-forms-v1",
  "forms": {
    "prend":  [["prendre", "v", ["ind.pres.3s"]]],
    "suis":   [["estre", "v", ["ind.pres.1s"]],
               ["suivre", "v", ["imp.pres", "ind.pres.1s", "ind.pres.2s"]],
               ["être", "v", ["ind.pres.1s"]]],
    "prise":  [["prendre", "v", ["part.past.f.s"]],
               ["pris", "a", ["adj.f.s"]],
               ["prise", "n", ["nom.f.s"]],
               ["priser", "v", ["imp.pres", "ind.pres.1s", "ind.pres.3s", "subj.pres.1s", "subj.pres.3s"]]]
  }
}
```

- `v/n/a` = `verbe/nom/adjectif`，客户端解码为可读字段。
- 特征码示例：`ind.pres.3s` = 直陈式现在时第三人称单数；`part.past.f.s` = 过去分词阴性单数；`adj.m.p` = 形容词阳性复数；`nom.f.p` = 名词阴性复数。
- 同一原形的所有特征码合并在一个数组里；同一表面词形的所有竞争原形/词性都保留，不做“取第一个”的静默消歧。

| 项目 | 数值 |
| --- | ---: |
| 词形键 | **1,455,423** |
| 词形—原形—词性分析组 | **1,672,628** |
| 特征码 | **2,254,377** |
| 有 >1 组分析的表面词形 | **152,732** |
| 有 >1 个不同原形的表面词形 | **125,615** |
| 单个词形最多分析组数 | 12 |
| 分片未压缩 JSON | 88,047,472 字节 |
| 27 个分片 gzip | **9,934,661 字节（约 9.93 MB）** |
| manifest + attribution | 13,985 字节 |
| 发布合计 | **9,948,646 字节（小于 10 MB）** |

特征分布（特征码数量）：直陈式 672,771、虚拟式 328,596、条件式 166,513、命令式 85,177、分词 164,236、不定式 28,068、副动词 28,077、名词 478,316、形容词 302,623。过去分词另有性数配合补充特征码。

## 3. 查询 API 与按需加载

实现：[`src/forms.ts`](../src/forms.ts)。

- `normalizeFrenchForm()`：NFC、小写、撇号字形折叠；不删重音。`frenchFormShardFor()`：`Été → e`、`œuvre → _`、`prend → p`。
- `FrenchFormIndex.lookup(surface)`：只取 `manifest.json` 与表面词形首字母分片；内存缓存 + Cache Storage，URL 带数据版本号防旧分片。返回全部分析，不用第一个原形覆盖歧义。
- `FrenchFormIndex.findMatches(sentence, lemma, groupLemmas?)`：
  1. 把句子切成 Unicode 字母/组合符 token（保留字符起止位置）；
  2. 只加载句子中出现的首字母分片；同一分片只请求一次；
  3. 在某词形的全部分析中筛出 `lemma` 等于目标原形的分析；同时保留其他候选原形；
  4. 如果同一练习组里另一个目标原形也是这个表面词形的合法原形，则标记 `ambiguousWithGroup`；
  5. 返回出现次数、词形文本、起止位置、目标分析和竞争原形列表。
- `describeFrenchFormFeature()` / `describeFrenchFormAnalyses()`：特征码转为法语可读说明，供测试页和“原形 → 句中词形”显示使用。

**按需示例**：`prendre` 的例句 “Elle prend le bus chaque matin pour aller au travail.” 不包含所有 27 个首字母分片，只加载句中 token 的首字母分片 `a,b,c,e,l,m,p,t`（8 个）；再次查询同一分片直接命中内存缓存。直接 `lookup("prend")` 只加载 `p.json.gz`。

**缓存**：Cache Storage 名称 `beyond-correct-french-forms-v1`；成功响应才写入；缓存写入失败不回退为错误。manifest 用 HTTP `no-cache`，不长期放入 Cache Storage，避免字典版本更新后拿到旧分片。

## 4. 歧义与性数配合例子

| 表面词形 | 词典实际返回的原形/分析（节选） | 说明 |
| --- | --- | --- |
| `prend` | `prendre / v / ind.pres.3s` | 用户目标 `prendre` 时唯一命中 |
| `suis` | `être / v / ind.pres.1s`；`suivre / v / ind.pres.1s, ind.pres.2s, imp.pres`；`estre / v / ind.pres.1s` | 多个原形共存，不强行选一个；目标 `suivre` 时按目标筛出它的分析 |
| `prise` | `prendre / v / part.past.f.s`；`pris / a / adj.f.s`；`prise / n / nom.f.s`；`priser / v / …` | 变位、形容词、名词同形；过去分词阴性单数来自 `form-of` |
| `prises` | `prendre / v / part.past.f.p` 等 | 阴性复数配合 |
| `fils` | `fil / n / nom.m.p`；`fils / n / nom.m.s,nom.m.p` 等 | 单复数同形与跨原形歧义 |
| `belle` | `beau / a / adj.f.s` 等 | 形容词阴性单数配合 |
| `ouverte` | `ouvrir / v / part.past.f.s`；`ouvert / a / adj.f.s` | 过去分词与形容词同形 |

`suis` 的同一表面词形同时可能是 `être` 和 `suivre` 的现在时第一人称单数；如果一组目标里同时有 `suivre` 和 `être`，`findMatches(..., ["suivre","être"])` 会标记 `ambiguousWithGroup: ["être"]`。如果组里只有 `suivre`，则选 `suivre` 的分析但仍报告 `competingLemmas`，供界面/报告提示。相同词形在同一原形下有多个特征时（例如 `prends` 的 1s、2s 和命令式），全部保留，不丢失语法信息。

## 5. 接入流程

### 5.1 测试页

- `src/lfm-test.ts` 在每次模型输出后用 `findFrenchFormMatches` 找目标原形的变体；命中时把匹配数组传给 `checkGeneratedSentence` 的 `formMatches` 参数，而不是要求原形逐字出现。
- 句子中的 `prend` 被挖成 `_____`；结果区显示 `prendre → prend（verbe · indicatif présent 3e personne du singulier）`。
- 目标原形、词性/释义/可选搭配仍是提示信息；`prendre` 的提示词现在允许“一个正确变位/配合形式”，不再强制 `Emploie le verbe à l’infinitif, sans le conjuguer`。
- 同组其他目标词的检测仍生效；歧义被标记时 `checkGeneratedSentence` 返回 `forme_ambiguë_dans_le_groupe` 并重试。

### 5.2 正式站

- `src/ai.ts` 的 `generateQuestion` 对法语调用 `findFrenchFormMatches`：
  - 将实际命中词形用起止位置替换为 `_____`；
  - 返回原 `answer`（仍是原形，用于下拉词库和批改）以及新增的 `answerForm`（句中词形）与 `answerFormLabel`；
  - 若命中多个变体或同组歧义，抛出错误让既有重试机制处理；词典服务失败时回退旧的精确原形匹配，不阻断已有流程。
- `src/quiz.ts` 的 `generateBatch` 把当前组 8 个词作为 `groupWords` 传给 `generateQuestion`，用于组内歧义检查。
- `src/components/Quiz.tsx`：词库下拉仍只显示 `question.answer` 原形；提交后显示 `正确答案：prendre → prend`，并展示“句中词形：prend · verbe · indicatif présent 3e personne du singulier”。
- `src/prompts/french.ts` 的提示已从“NEVER conjugate / exact spelling”改为“只使用目标原形的一种正确变位或性数配合形式”，否则模型不会自然产出 `prend` 这类例子。

### 5.3 边界与限制

- 只索引法语单词形式；多词复合时态、短语动词和缩写号开头的缩合词形不作为单键。`avait pris` 中只有 `pris` 是 `prendre` 的键；`avait` 属于 `avoir` 的键。因此挖空通常落在实义动词/分词上，而不是整个复合时态。
- 未做频率排序；同一词形可能保留罕见的古法语/地区原形（如 `estre`）和同拼写不同词性。目标原形已知时用目标筛选；组内同时出现多个合法原形时才拒绝。
- 词形表来源是 Wiktionary 的屈折表与 `form-of` 页，可能包含方言、古旧或非常规变体；库不做母语者级审核，也不保证覆盖所有复合/否定/缩合形式。
- 当前没在真实桌面 WebGPU 浏览器里做点击验证；词形/UI 逻辑通过 Node 自动测试与 TypeScript/Vite 构建验证。正式站接入后的真实模型效果仍需用户浏览器回归。

## 6. 验证与复现

```powershell
py -X utf8 scripts/extract_french_forms.py `
  --input .cache/frwiktionary-raw-wiktextract-data.jsonl.gz `
  --output public/forms/fr `
  --report docs/french-forms-report.json `
  --verify-hash

npm.cmd run test:forms
npm.cmd run test:dictionary
npm.cmd run build
npm.cmd run lint
```

`npm.cmd run test:forms`：8 组检查，覆盖 manifest/全部 27 分片完整性、体积 <10 MB、`prendre → prend` 例句、过去分词/阴性复数/形容词配合、`suis` 多原形与组内歧义、`fils`/`belle`/`ouverte` 等例子、按需分片、GitHub Pages 子路径和错误处理。详细原始统计在 [`docs/french-forms-report.json`](french-forms-report.json)。

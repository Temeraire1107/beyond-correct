# 单词、原始释义、PDF/图片输入与例句筛选

本轮把“单词表”升级为可带释义的 `VocabularyEntry`，并把 10,000 词 Tatoeba 例句池接入正式答题流程。全部在浏览器/本地完成，没有调用翻译 API；没有中文例句译文时不生成中文。

后续英语扩展（词性缩写/音标/短语解析、英语词形与例句池、高考/四级/六级/考研词库、中文界面默认英语）见 [`english-resources.md`](english-resources.md)。

## 1. 可编辑词表格式

`src/vocabulary.ts` 负责解析、格式化和去重。

- 纯词表仍兼容：每行一个词，或用逗号、分号分隔，例如 `réussir, dévouement`。
- 带释义：推荐每行 `word : definition`；也支持 Tab、`word — definition`、`word - definition`、`word = definition`，以及 `word 释义`（`word` 后直接跟中文，常见于 PDF/OCR）。
- 数字/项目符号前缀会自动删除，例如 `1. prendre : 拿，取`。
- 释义可以是中文、英文、法文或混合；**只去掉首尾空白，不翻译、不截断、不纠正拼写、不补全、不交给模型改写**。如果同一词重复出现，优先保留第一次提供的非空释义。
- 文本区显示时用 `word : definition`；用户可继续手动修改。

例如：

```text
prendre : 拿，取；乘坐
nager : 游泳
grève — 罢工；海滩（需要结合例句判断）
courage : 勇气
```

`src/App.tsx` 的输入框、字数统计、开始按钮和导入追加都改用它。`WordImport` 解析后会把整个词条（包括释义）追加到输入框，而不是只追加单词。

## 2. PDF、图片和手动输入

`src/components/WordImport.tsx` 继续使用现有 `public/recognize.html` 的浏览器端处理：

- PDF：先用 pdf.js 提取文本；没有可用文本或勾选“强制 PDF OCR”时渲染页面后交给 Tesseract。
- 图片：Tesseract OCR。语言为 `fra` 或 `eng`。
- 识别不会上传文件；识别引擎从网络加载。
- PDF 文本提取补充了同一行文本项之间的间距判断，避免 “word” 和释义列直接粘连。

识别文本经 `extractVocabularyEntries()` 解析：

```text
1. prendre : 拿，取          → prendre / 拿，取
2. nager	游泳               → nager / 游泳
3. courage 勇气               → courage / 勇气
4. grève — 罢工               → grève / 罢工
```

“按行保留短语”开启时，单词前的多个拉丁词会合并为短语（例如 `prendre soin`）；关闭时沿用旧的按词提取方式。PDF/OCR 的排版有噪声，界面会提示用户在下方核对、修改；解析器不能保证理解任意版式的词典。

## 3. 原始释义保留与模型提示

`Question.definition` 保存用户提供的原文，只用于显示和筛选，不会被模型输出覆盖。检索/生成时：

- 有释义：将原释义作为“词义提示”传给生成提示词（french prompt 和 English prompt），让模型使用这个义项，但不要求模型回写/改写释义。
- 显示：提交答案后先显示“你的原始释义：…”，内容始终是 `VocabularyEntry.definition` 原字符串。
- 释义没有经过翻译或清洗；如果用户写的是长段落，它是原文，不会被模型摘要。

## 4. 用释义辅助筛选例句

新增 `src/examples.ts`，按目标 lemma 的首字母读取 `public/examples/fr` 的 10,000 词例句分片（按需加载，不加载全库）。

当法语题有释义时，`rankExamplesByDefinition()` 对现有候选做确定性的轻量 lexical 重排：

- 中文词/短语取二元组，与例句已有的中文译文比较（没有中文译文时无法比较）。
- 拉丁词去重音/大小写、去掉常见虚词后，与英文译文及法语原句比较。
- 例句包含释义中的实词越早优先；同分保持例句池原顺序。
- 目标词本身会从释义 token 中排除，避免每条例句都因为引用了原词而获得匹配。

**重要限制**：这不是语义模型/向量匹配。例如中文释义“海滩”无法匹配只有英文 `shore` 的译文；这种情况下排序全为零，系统不会假装筛选成功，而是按下述词形规则选句，并仍然只显示用户原始释义。释义匹配是“优先排序/辅助筛选”，可减少多义词选错义项；它不保证每个同义表达都能命中。

## 5. 例句与无中文译文时的行为

正式法语出题顺序：

1. 先在本地 10,000 词 Tatoeba 池中按 lemma 查找例句（最多 10 条）。
2. 优先匹配用户释义。同分时先选原形，再选无歧义变形，最后才考虑有多个原形的变形。歧义变形必须在中英文译文中找到释义关键词，单靠法语原句重合无法通过。模型回退时也对其提供的译文做同样检查。
3. 跳过同组其他目标词出现的例句、词形有组内歧义的例句、同组已用过的句子。
4. 用 `findExampleTargetMatches()` 定位目标词形并按字符位置挖空；对词形索引缺失的原形（如 `quatre`）和 `œ/oe` 连字拼写使用原有的精确原形回退。
5. 若当前界面是中文（`navigator.language` 决定），只取 Tatoeba 已有的 `cmn` 译文；没有 `cmn` 时 `Question.translation` 为空。提交后只显示用户原始释义（如有），**不强行调用翻译 API 或本地模型生成中文**。
6. 如果池中没有该词、没有合格候选，或候选因词形校验失败，才回退到原有模型生成；本地 Qwen 模型也改为只在真正需要生成时才加载，因此纯 Tatoeba 组不会预加载模型。API 模式同理，能用例句池时不会产生 API 请求。

`Question` 新增字段：`translation?: string`（现在可为空）、`definition?: string`、`exampleId?: number`、`exampleAttribution?: ExampleAttribution`。`Quiz.tsx` 在提交后显示原始释义、可用的中文翻译或英文释义，以及逐句 Tatoeba 作者/链接/许可来源。

## 6. 验证

```powershell
npm.cmd run test:vocabulary
npm.cmd run test:forms
npm.cmd run test:examples
npm.cmd run build
npm.cmd run lint
```

`test:vocabulary` 的 4 组检查覆盖：

- 手动输入 `word : definition`、Tab、破折号、`word 中文` 和冒号在释义中的保留。
- OCR/PDF 文本解析、短语模式、去重及格式往返。
- 10k 例句池按需分片；`bouton`/“按钮”、`grève`/“shore”与“strike”的释义重排。
- `bouton` 缺省回退、`quatre` 无中文例句时只显示原始释义的结构、`prendre` 优先原形、只有变位时仍识别 `prend`，以及不存在的词返回 `null`。

仍没有在真实桌面浏览器里做点击回归；构建和 Node 单元测试通过，UI 的 OCR/WebGPU 路径需用户在浏览器复核。

## 原始 100 词回归

按 lfm-original-100-words.txt 原顺序每 8 词一组，不提供释义时，96 词可直接选句，其中 31 词选中的句子有中文译文。原形优先可能跳过有中文译文的变形句。disponible、dégueu、griller、piger 回退到模型。该测试只检查候选选择，不评价模型输出。

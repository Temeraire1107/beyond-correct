# Tatoeba 法语例句池 · 10,000 常用词

已构建并接入正式法语答题流程（定义筛选与缺中文处理见 [`vocabulary-definitions.md`](vocabulary-definitions.md)）。沿用 2026-12-26 的导出和每词最多 10 条的规则，未使用翻译 API。

## 1. 实际结果

| 指标 | 原版 | 扩充版 |
|---|---:|---:|
| 词表大小 | 5,000 | 10,000 |
| 至少有一条例句 | 4,847 | 8,738 |
| 满 10 条 | 3,543 | 4,208 |
| 带英文译文的记录 | 41,780 | 59,095 |
| 同时有中文译文的记录 | 5,148 | 6,079 |
| 有中文译文的词 | 2,489 | 3,160 |
| 不同法语原句 | 27,026 | 35,960 |

每词平均 5.91 条。1,262 个词没有合格例句。各句数的分布见报告 manifest.stats.examplesDistribution。

## 2. 实际压缩体积

25 个分片压缩后 5,183,686 字节，解压后 23,535,412 字节。加上清单与署名文件共 5,226,776 字节，增加 1,515,903 字节。

## 3. 选词与覆盖

### 10,000 个词的选取规则

1. Lexique 4.15 中 `4_Lemme` 为单个纯字母词、`12_FreqLemme` 按 lemma 取最大值，且词长至少 2 个字母。
2. 以 Kaikki 法语词典的**首条词条词性**为主词性，仅保留 `nom`、`verbe`、`adjectif`。
3. 该 lemma 在 `public/forms/fr` 中存在与主词性一致的屈折索引条目，且 Lexique 的 `5_Cgram` 含有 `NOM`/`VER`/`ADJ`。
4. 按 `12_FreqLemme` 降序、同频按字符串排序取前 10,000。

49,175 个合格词中，前一万词占合格词总频率的 98.41%，包含名词 5,570、动词 2,191、形容词 2,239。最后入选的词频为 1.26，下一词为 1.259。

默认使用 [LFM 原始 100 词](lfm-original-100-words.txt)。99 词入表，disponible 未入表，dégueu 在表内但没有合格例句。英文候选从 93 词、906 条增至 98 词、929 条。中文仍为 67 词、151 条。另按 [旧版重抽清单](tatoeba-100-holdout.json) 查询，有例句的词从 55 增至 90，旧文件中的统计只对应 5,000 词版本。之前的 32 词和 8 词均全部覆盖，dévouement 有 1 条。以上均未做题组过滤或逐句人工审核。

## 4. 例句选择与质量

构建脚本对 734,403 条法语原句、446,287 条法英链接做了一次扫描：

- 目标 lemma 通过 `public/forms/fr` 的所有屈折/配合形式匹配；补充 lemma 自身和 `œ/oe` 连字变体，避免不变形容词和连字拼写漏检。
- 硬条件：8–15 个空白分词；同一句中目标 lemma 的词形只出现一次；原句不是带保守负面标签的句子；**必须有一条干净的现成英文译文**（核心池以英法双语为准，不调用翻译 API）。
- 原句和英文/中文译文都剔除明显负面标签；`quote`、`proverb`、`by …` 等文学/引文标签不硬删，而是在排序中降权，所以少量引文仍可能进入候选不足的词。
- 排序优先：`OK` 标签（原句/译文）、非引文/非谚语、已有中文译文、`List 907`（经 CK 选用的英文列表）、不超过 12 词；同分用种子哈希稳定打散。只有 `OK` 才是明确的正面校对标签；大量无标签不等于已校对。
- 语言：每条示例必须有 1 条英文译文，中文**仅在 Tatoeba 已有时**加入，每种语言最多选一条最佳译文；共 5,148 条带中文，分布到 2,489 个词（49.78% 的词至少有一条中文，平均每有这个语言译文的词约 2.07 条）。没有机器翻译，也没有把英文机器译成中文。
- 没有做“同组其他目标词”全局过滤：这是独立按词查询的候选池，同一个法语句子可以为多个目标词复用（59,095 条打包示例来自 35,960 个唯一原句）。将来按题组抽题时需在运行时另加组内过滤。
- 句子仍是社区语料；标签稀疏，抽样发现过繁体中文和偏意译。没有人工母语审校前，不应视为 100% 经过校对。

## 5. 数据格式

`public/examples/fr/manifest.json` 记录版本、选词规则、来源文件字节数/SHA-256、统计、覆盖率和 25 个分片的哈希/大小。分片按 lemma 首字母（去重音后的 `a`–`z`）命名，例如 `p.json.gz`。

```json
{
  "version": "tatoeba-fr-10000x10-2026-12-26",
  "words": {
    "prendre": {
      "rank": 19,
      "pos": "verbe",
      "freqLemme": 1893.818,
      "examples": [
        {
          "source": {
            "id": 971952,
            "text": "Ça prend combien d'heures environ en voiture ?",
            "author": "NomadSoul",
            "url": "https://tatoeba.org/en/sentences/show/971952",
            "tags": []
          },
          "translations": {
            "eng": {
              "id": 961715,
              "text": "About how many hours does it take by car?",
              "author": "Eevee",
              "url": "https://tatoeba.org/en/sentences/show/961715",
              "tags": []
            },
            "cmn": {
              "id": 2390041,
              "text": "开车差不多需要几个小时？",
              "author": "sysko",
              "url": "https://tatoeba.org/en/sentences/show/2390041",
              "tags": ["OK"]
            }
          }
        }
      ]
    }
  }
}
```

（以上是 `prendre` 的第一条实际记录，节选显示。）

每条示例都带原句作者（导出无用户名时为 `null`）、句子 ID/URL、标签，以及译文的独立 ID/作者/URL/标签；`manifest.json` 有 URL 模板、源文件哈希和版本。

## 6. 许可与署名

- **Tatoeba 句子与译文**：CC BY 2.0 FR（<https://creativecommons.org/licenses/by/2.0/fr/>）；逐句保留作者、链接和标签，许可及修改说明见 `public/examples/fr/ATTRIBUTION.md`。CC BY 2.0 FR 允许商业使用和改编，但需署名并说明修改，不是匿名公共领域。
- **Lexique 4.15 选词/排序**：CC BY-SA 4.0；本池采用其词频排名，编译数据库按 CC BY-SA 4.0 发布，Tatoeba 原句与译文仍按各自的 CC BY 2.0 FR 许可。文档和 `ATTRIBUTION.md` 已包含 Lexique 文献署名。
- 原始 Tatoeba/Key 文件只放在被忽略的 `.cache/tatoeba/`；公开发布的是筛选后的 JSON gzip 分片、manifest 和署名文件。

## 7. 复现与测试

```powershell
# 需要 .cache/tatoeba 中的官方导出和 .cache/Lexique415.zip
py -X utf8 scripts/build_tatoeba_pool.py
npm.cmd run test:examples
```

脚本约 45 秒（本机）。输出：

- [`public/examples/fr/manifest.json`](../public/examples/fr/manifest.json)
- [`public/examples/fr/ATTRIBUTION.md`](../public/examples/fr/ATTRIBUTION.md)
- [`docs/tatoeba-pool-report.json`](tatoeba-pool-report.json)：完整统计、版本、哈希、逐词 eval100 明细
- [`docs/tatoeba-10000-words.json`](tatoeba-10000-words.json)：10,000 词的选择元数据
- [`docs/tatoeba-100-evaluation.json`](tatoeba-100-evaluation.json)：LFM 原始 100 词清单和逐词覆盖
- [`scripts/analyze_tatoeba.py`](../scripts/analyze_tatoeba.py)：更早的覆盖率可行性分析（未变）
- [`scripts/build_tatoeba_pool.py`](../scripts/build_tatoeba_pool.py)：本池构建脚本

`npm.cmd run test:examples` 检查 25 分片哈希/解压长度、10,000 个唯一词和 rank、每词最多 10 条、英文译文与作者/URL 字段、关键样例、100 词回归统计和实际字节总数。

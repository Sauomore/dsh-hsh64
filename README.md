# dsh-hsh64

[![GitHub stars](https://img.shields.io/github/stars/Sauomore/dsh-hsh64?style=social)](https://github.com/Sauomore/dsh-hsh64)
[![npm version](https://img.shields.io/npm/v/dsh-hsh64)](https://www.npmjs.com/package/dsh-hsh64)
[![license](https://img.shields.io/github/license/Sauomore/dsh-hsh64)](LICENSE)

**让溢出的上下文不再只能被摘要吞掉 —— 把长会话编码成本地可检索的 64 位码索引，AI 想读哪段，按需取回。**

`dsh-hsh64` 是一个 DeepSeek Harness 插件，它接管（或在保留官方机制的同时旁挂）上下文压缩，把即将被摘要替换的历史编码为 HSH-64 词级索引，并提供三阶段检索工具，让模型在需要时精确找回原文。

- **码不进上下文** — 索引只留在本地磁盘。实测一段 1.5 KB 中文原文编码后是 2.5 KB，进上下文会膨胀 1.63×，所以上下文里只放一句指针。
- **三阶段检索，每一步都便宜** — 先只回「词」（几十字节），再精确定位字符偏移，最后由模型自己定规则截取原文。避免一次把大段文本塞回上下文。
- **入库时做召回导向后处理** — 段内教师 top-K → 贪心比特翻转，把 SQL 裸码的召回从 0.35 拉到 0.80。
- **继承官方压缩后端** — 只覆盖 `summarize()` 一个钩子，阈值、保留比例、锁、溢出恢复全部原样继承，官方摘要与 HSH 索引可切换。

---

## 安装 / 更新

### 在 DeepSeek Harness 桌面版或网页版中安装

在 **Add plugin** 向导的搜索框中填写 `dsh-hsh64`，然后点击 **Install**：

### 使用 `dsh` CLI 安装

```sh
dsh plugin --profile desktop add dsh-hsh64
```

更新：

```sh
dsh plugin --profile desktop update dsh-hsh64@latest
```

然后重启 DSH 生效。

### 从源码安装（开发用）

```powershell
git clone git@github.com:Sauomore/dsh-hsh64.git
# 直接当作组合包安装（官方推荐方式）：
dsh plugin --profile desktop add ./dsh-hsh64
```

组合包的挂载由自带的 `cordis.patch.yml` 声明，`dsh plugin` 会自动把包名追加进
`dsh.profile.bundles`。改完代码重跑同一条 `add` 即可，不需要手动编辑 profile。

---

## 使用方法

四个工具，一条链路。模型按阶段调用，每一步在拿到结果前都不花大钱：

| 工具 | 作用 | 返回 |
| --- | --- | --- |
| `hsh_index` | 把一段文本编码并建索引 | 段 id、词数、字符数 |
| `hsh_search` | 语义检索：给 1..N 个查询变体，只回最相似的**词** | 词 + 汉明距离 + 64 位码 |
| `hsh_locate` | 拿 `hsh_search` 返回的**确切词**做精确码扫描 | 段 id + 字符偏移列表 |
| `hsh_extract` | **由模型自己指定截取规则**取原文 | 文本片段 + 起止偏移 |
| `hsh_clear` | 清除本会话索引 | 是否已清除 |
| `hsh_stats` | 查看索引现状：段、词数、字符数、磁盘占用 | 段列表 + 总字节 |

三个命令：

| 命令 | 作用 |
| --- | --- |
| `/hsh-encode` | 手动触发一次压缩（走官方 `compactNow`，附带入库） |
| `/hsh-mode` | 切换 `hsh`（摘要 + 索引）/ `summary`（仅官方摘要） |
| `/hsh-clear` | 清除本会话的本地索引（也可用 `hsh_clear` 工具） |

> 日常不需要敲斜杠命令：开关类设置在**设置面板**里改，动作类操作模型可直接调用
> `hsh_index` / `hsh_clear` / `hsh_stats`。命令只是给喜欢键盘的人留的入口。

### 一次典型调用长什么样

用户问：*「习近平总书记提到老字号传承发展面临挑战，具体说了什么？」*

```
1. hsh_search({ queries: ["继承", "传承", "老字号"], k: 10, n: 3 })
   → 传承 / 传承 / 老字号 / 传统 / 积淀 ...        （只有词，几十字节）

2. hsh_locate({ word: "传承" })
   → seg-a1b2c3d4	100                        （精确码命中的字符偏移）

3. hsh_extract({ segment: "seg-a1b2c3d4", start: 100, mode: "after", until: "。" })
   → 传承发展也面临挑战，怎么激发活力？这并不是简单地改头换面，
     要保留住真正的内涵，同时提升各方面的服务。
```

### 关于截取规则

`hsh_extract` 的规则完全由模型指定，插件只执行：

| 参数 | 含义 |
| --- | --- |
| `mode` | `after`（默认）／ `before` ／ `around` |
| `before` / `after` | 向前 / 向后包含多少字符 |
| `until` | 遇到该字面量即停（含该字面量），默认 `。` |
| `useRegex` | 把 `until` 当正则 |

> **默认分隔符只认「。」**，不把「？」「！」当句末 —— 否则「怎么激发活力？」会提前截断，拿不到完整句子。

---

## 工作原理

### 1. 编码

一段文本进来后：

```
jieba.posseg 分词 + 词性  →  feat 4 位（词性槽位映射，与 src/pos_map.rs 一致）
bge-large-zh-v1.5 嵌入    →  PCA-52 → ITQ 旋转 → 符号  →  sim 52 位
桶内哈希探测              →  abs 8 位（只保证唯一性，不参与检索）
                          ────────────────────────────────
                          64 位码 = feat(4) + sim(52) + abs(8)
```

**入库时额外跑一次段内后处理**：用段内教师 top-10 邻居做贪心比特翻转。这是召回的关键 —— 裸码 overlap@10 约 0.35，后处理后约 0.80。317 词的段约 0.2 秒。

### 2. 检索

查询侧只出裸码，与索引里的后处理码做**非对称汉明距离**。

`hsh_search` 的召回增强来自两处叠加：

- **N 个查询变体**（由模型给出）—— 长短语常常匹配不到东西，拆成短词才有命中
- **每次随机采样若干码位** —— 同一次查询重复 n 次，每次只看随机 40 位，结果取并集

两者相乘，把「至少命中一次」的概率推高。

### 3. 压缩后端

`lib/compaction.js` 继承官方 `BasicCompactionEngine`，只覆盖 `summarize()`：

```
官方 LLM 摘要  ← 保留（模型仍知道"大概有什么"）
     +
HSH 索引指针   ← 追加（告诉模型怎么精确取回）
     =
一条 user 消息（官方压缩的表层约定不变）
```

因此阈值、保留比例、锁、溢出恢复、区域事务全部继承，不需要重写。

---

## 侧边栏面板

插件注册了一个一级侧边栏面板 **「上下文管家」**，位置与「上下文洞察」同级，
用大白话说明每个设置是干什么的，不出现 HSH-64、汉明距离、码位、后处理这类术语。
面板里显示机制说明、当前配置（实时读取客户端 configForms 服务）与六个工具的用法。

前端是一个手写的客户端 bundle（lib/client.js），遵循客户端模块系统的 lazy-CJS
格式，exports.inject = ['slots']。configForms 是可选服务，用 ctx.get() 探测，
拿不到时面板显示默认值。

## 开关只有两档

设置里的「本插件」是一个二元开关，没有第三种含糊状态：

| 开关 | 含义 |
|---|---|
| **启用** | 本插件完全接管上下文压缩：压缩后把这段原文编码进本机索引，之后可用检索工具把原句找回来 |
| **关闭** | 交回官方压缩逻辑（官方算法、官方阈值），本插件不再建索引 |

切换**即时生效**（引擎常驻，关闭时直接透传官方实现），并且每次切换都会立刻按官方阈值检查一次：
达到阈值就马上压缩，避免「启用期间积压 → 关闭后想交回官方却漏掉这次压缩」导致上下文超限。

## 精排（可选）

指纹检索按 52 位码的汉明距离排序，只反映词级相似。开启精排后，用一个 CrossEncoder 对
「查询 × 原文片段」重新打分，把真正相关的排到前面。

- **精排模型目录**：填 CrossEncoder 模型文件夹（如 `bge-reranker-base` / `v2-m3`）
- 留空或目录无效时：检索退回指纹排序，面板给出橙色提示，不会中断
- 本插件**不内置**精排模型，需自备权重目录

## 语义模型的自动发现

「语义模型目录」留空时，插件会自动扫描并选用体积最大的可用模型，扫描位置：

1. `DSH_HSH64_MODEL_DIRS`（多个目录用 `;` 分隔）
2. `F:\hsh64_models`
3. `~/.dsh/hsh64/models`
4. `~/.cache/huggingface/hub`（兼容 `models--*/snapshots/*` 缓存布局）
5. 内置的已知路径

目录必须同时含 `config.json` 与真实权重（`.safetensors` / `.bin` / `.onnx`）才会被采纳。
启动后会把自动选中的路径写回设置，因此面板里看到的就是实际在用的模型。
无 CUDA 时自动退回 CPU。

## 工具与命令

| 工具 | 作用 |
|---|---|
| `hsh_index` | 把一段文本编码进本地索引 |
| `hsh_search` | 语义检索，只回候选词与距离 |
| `hsh_locate` | 用确切词定位全部出现位置 |
| `hsh_extract` | 按模型自定规则截取原文 |
| `hsh_clear` | 清空本会话索引 |
| `hsh_stats` | 段数、词数、磁盘占用 |
| `hsh_models` | 列出本机发现的语义模型与当前使用的那一个 |
| `hsh_diag` | 宿主侧诊断（设置通道、压缩后端、最近一次压缩尝试） |

命令：`/hsh-encode`、`/hsh-mode`、`/hsh-stats`、`/hsh-clear`

## 它是干什么的（给普通用户）

长对话聊到后面，前面的内容会被挤掉。这个插件把前文整理成**本机的一份目录**，
对话里只留一句提示；需要细节时，助手再按目录把原句找回来。

三步就能理解：

1. **整理** —— 把长文拆成词，做成本地目录，存在你的磁盘上，不进对话
2. **查找** —— 需要时先只看目录里的词，只回几个候选，成本很低
3. **取回** —— 确认相关后再按位置精确切出原句

面板里的设置也只用日常说法：

| 面板上的说法 | 实际字段 | 意思 |
|---|---|---|
| 工作方式 | `mode` | 完整模式会记录并建目录；仅摘要只保留官方摘要；关闭则完全不用 |
| 检索优化 | `postproc` | 开启找得更准但整理多花几秒；关闭更快但可能找不全 |
| 每次返回多少候选 | `defaultK` | 太少找不全，太多占对话空间，推荐 10 |
| 检索随机程度 | `sampleBits` | 高级项，一般不用动，40 是默认值 |

所有记录与编码缓存都保存在本机，不上传。

## 设置写入的前提：profile 条目

面板和插件页里的配置能改，前提是插件在 **profile 的 `cordis.patch.yml`** 里有一行显式条目。
这不是本插件特有的要求，而是设置服务的实现决定的 —— `dsh-settings` 的 `write()` 里：

```ts
const entry = this.ownerContext.configEditor.entries().find(row => row.options.id === ns)
if (entry === undefined) throw new Error(`No configurable plugin entry "${ns}"`)
```

`configEditor.entries()` 只认 profile 补丁文档里的行。插件如果只通过组合包的层
（`dsh.bundle.patch` 里的 `insert`）挂载，设置页写入会以
`settings/rejected: No configurable plugin entry` 失败。

安装后请在 `~/.dsh/profiles/<profile>/cordis.patch.yml` 追加：

```yaml
- id: hsh64
  name: dsh-hsh64
  config:
    mode: hsh
    postproc: true
    defaultN: 3
    defaultK: 10
    sampleBits: 40
```

`id` 必须与 `cordis.patch.yml` 里插件自己的行 id 一致（本插件是 `hsh64`），
它同时也是设置表单的命名空间键。

只有 **volatile** 字段会出现在表单里并可写：`mode`、`postproc`、`defaultN`、
`defaultK`、`sampleBits`。其余字段（嵌入模型、索引目录、词表、解释器路径）是普通字段，
改了需要重载插件，因此不进表单。

## 设置面板

插件声明了 schemastery 配置 schema，因此 DSH 的 **插件 / Plugins 设置页**会为它自动渲染表单，
不需要敲 `/hsh-mode`：

| 字段 | 作用 |
| --- | --- |
| `mode` | `hsh` 编码并建索引（推荐）／`summary` 只做官方摘要／`off` 不挂载压缩后端 |
| `embedModel` | `bge-large-zh-v1.5` 或 `bge-m3` |
| `indexDir` | 索引目录（相对工作区），默认 `.hsh` |
| `vocabPath` | 首次拟合编码器用的词表 |
| `codecPath` | 编码器缓存路径，留空用 `~/.dsh/hsh64/codec.npz` |
| `postproc` | 入库时是否做段内后处理（关掉更快、召回从 0.80 掉到 0.35） |
| `postprocPosK` / `postprocIters` | 后处理参数 |
| `defaultN` / `defaultK` | `hsh_search` 默认重复次数与返回词数 |
| `sampleBits` | 每次检索随机采样的码位数 |
| `debug` | 在 DSH 日志打印 hsh64 调试信息 |

> 本版 schemastery 无 volatile 支持，**改完设置需重载插件**（关闭再打开该插件）才生效。

按钮式操作（面板里直接点「立即编码」「清除索引」）需要浏览器侧构建产物，
DSH 的 tsdown 客户端预设未随 npm 发布，因此当前用**工具**替代：
让模型调用 `hsh_index` / `hsh_clear` / `hsh_stats` 即可。

## 配置

挂载时的 `cordis.patch.yml`：

| 字段 | 默认 | 含义 |
| --- | --- | --- |
| `mode` | `hsh` | `hsh` 编码入库；`summary` 仅官方摘要；`off` 不挂载压缩后端 |
| `embedModel` | `bge-large-zh-v1.5` | 嵌入模型（可切 `bge-m3`） |
| `indexDir` | `.hsh` | 索引根目录（相对工作区） |
| `postproc` | `true` | 入库时是否做段内后处理 |
| `postprocPosK` / `postprocIters` | `10` / `10` | 后处理参数 |
| `defaultN` / `defaultK` | `3` / `10` | `hsh_search` 默认 n / k |
| `sampleBits` | `40` | 每次检索随机采样的码位数 |

---

## 运行依赖

插件本身是纯 ESM JavaScript，但编码需要 Python 边车：

```
Python 3.11
torch · transformers · sentence-transformers · jieba · scikit-learn · numpy
```

还需要：

| 资源 | 默认路径 | 说明 |
| --- | --- | --- |
| 嵌入模型 | `F:\hsh64_models\bge-large-zh-v1.5` | 1024 维，需完整权重 |
| 编码器词表 | `F:\HSH_64_dev\data\natural_vocab_16000.txt` | 首次拟合 PCA/ITQ 用 |
| 编码器缓存 | `~/.dsh/hsh64/codec.npz` | 首次拟合约 20 秒，之后秒开 |

**换机器要改 `cordis.patch.yml` 的 `vocabPath` 与 `codecPath`。**

### 关于嵌入模型

`bge-small-zh-v1.5` 体积更小（512 维），但发布时本地缺权重且网络不可达，因此默认用 `bge-large-zh-v1.5`。
把 bge-small 权重放到 `F:\hsh64_models\bge-small-zh-v1.5\` 后改 `embedModel` 即可切换。

---

## 状态

| 能力 | 状态 |
| --- | --- |
| 编码链路（分词 → 嵌入 → 编码 → 后处理） | ✅ 已实测 |
| Python 边车 HTTP 端到端 | ✅ `python/test_sidecar.py` |
| 三阶段检索（词 → 偏移 → 截取） | ✅ 已实测，按句截取与预期逐字一致 |
| DSH 宿主集成（工具注册、命令、压缩钩子） | ⚠️ 尚未在运行中的宿主验证 |
| 设置面板（配置表单） | ✅ 已声明 Config schema，设置页自动渲染 |
| 设置面板（自定义按钮卡片） | ⬜ 需浏览器侧构建产物 |

### 已知限制

- `lib/compaction.js` 的 `extractText()` 对 `SummarizationInput` 的形状是防御式推断，**需要实测修正**；取不到文本时会自动退回纯官方摘要，不会破坏压缩流程。
- 自动压缩触发路径未实测。
- 索引随会话增长，需要手动 `/hsh-clear` 清理。

---

## 许可

MIT © Sauomore

# dsh-hsh64

**English** · [简体中文](#中文版)

> Keep a long conversation's history searchable after compaction. The original text stays
> on disk in a local index; only a one-line pointer stays in the conversation.
>
> **1.0.0.** Semantic search runs entirely in Node — no Python, no torch — from a 23 MB
> model. If you only want literal matching, the zero-dependency engine works with nothing
> installed at all.

[![NPM Version](https://img.shields.io/npm/v/dsh-hsh64?logo=npm&label=npm)](https://www.npmjs.com/package/dsh-hsh64)
[![NPM Downloads](https://img.shields.io/npm/d18m/dsh-hsh64?logo=npm&logoColor=red&label=downloads)](https://www.npmjs.com/package/dsh-hsh64)
[![GitHub stars](https://img.shields.io/github/stars/Sauomore/dsh-hsh64?style=social)](https://github.com/Sauomore/dsh-hsh64)
[![License](https://img.shields.io/npm/l/dsh-hsh64)](LICENSE)
[![dshfind](https://dshfind.com/api/badge/Sauomore/dsh-hsh64)](https://dshfind.com/en/plugins/Sauomore/dsh-hsh64?ref=badge)

**Keep what compaction throws away — a local context index plugin for DeepSeek Harness.**

**Listed in** — [dshfind](https://dshfind.com/en/plugins/Sauomore/dsh-hsh64) · Memory & Context.

When a long conversation grows past the context budget, earlier history is compacted into a
summary. The summary keeps the gist and loses the details: the exact wording, the numbers, the
original sentence are gone.

`dsh-hsh64` takes over compaction and, in the same pass, encodes the compacted original text into a
local index. **The conversation gains one line of pointer text (~60 characters); the original
stays on your disk.** When the agent needs detail, three tools walk back **by meaning**: search candidate words, locate the offset, extract the
sentence.

> A 1.5 KB Chinese passage becomes about 20 KB of `words.jsonl` on disk (112 bytes per word:
> the code, its hex form, and the character offsets). The 64-bit codes alone would be ~8 bytes
> per word. Either way the index never enters the conversation — the conversation gets a
> pointer, the index stays on disk.

---

## Two engines: semantic, or zero-dependency

The plugin can encode with either of two engines, and picks one automatically:

| | Semantic | Lightweight |
|---|---|---|
| Needs | Python 3.10+, 4 packages, a local embedding model (~2.4 GB) | **nothing** |
| First use | tens of seconds (model load) | instant |
| Literal recall | 100% | **100%** |
| Synonym recall | 75% | 0% |
| Encoding speed | ~20 s cold, ~40 ms per segment warm | **~2 ms per segment** |

Measured on a 3,700-character Chinese document with 8 synonym pairs
(`scripts/bench-engines-v2.mjs`). The lightweight engine hashes character n-grams into the same
64-bit layout, so "find the sentence that used this word" works with zero setup; it just does not
recognise synonyms. Install Python and a model and the plugin upgrades itself — segments already
indexed keep working and are marked with the engine that produced them.

### Three ways to run the semantic engine

| | Native (best) | ONNX via Python | torch |
|---|---|---|---|
| Needs Python | **no** | yes | yes |
| Runtime | `onnxruntime-node`, ~50 MB | `onnxruntime` + numpy/sklearn/jieba | torch stack, ~4.4 GB |
| Model | `bge-small-zh`, 91 MB *(23 MB int8)* | same | `bge-large-zh`, 2.4 GB |
| Cold start | 0.2 s | ~1 s + Python spawn | 20 s+ |
| Synonym recall | yes | yes | yes |

The native backend prefers an int8-quantised model when one is present
(`model-int8-all.onnx`). Dynamic quantization takes bge-small from 90.5 MB to 22.9 MB,
runs 1.85x faster on CPU, and left retrieval recall@10 unchanged in testing — see
`scripts/eval_quantization.py` and `scripts/bench_quantization.py`. Measured drift from
fp32 is 1.2 bits out of 52, so int8 and fp32 codes are separate code spaces and are
never mixed in one search.

The native backend runs the whole pipeline in Node: `Intl.Segmenter` for
segmentation, a pure-JS WordPiece tokenizer, `onnxruntime-node` for inference, and a
pure-JS port of the PCA/ITQ codec. Nothing is spawned, nothing is downloaded at
runtime, and a pre-fitted codec ships in `data/` so no Python is needed even once.

Semantic search is optional and installed separately, so that people who only want
literal matching do not pay for it:

| What | Size | Needed for |
|---|---|---|
| the plugin | **0.5 MB** | always |
| `onnxruntime-node` | ~300 MB on disk (one platform is ~65 MB of it) | semantic |
| the model | 23 MB (int8) | semantic |

```sh
# in your profile directory, next to the plugin
npm i onnxruntime-node

# then point the plugin at a directory containing model.onnx + tokenizer.json
python python/export_onnx.py --download BAAI/bge-small-zh-v1.5 --quantize
```

The model is looked up in `F:\hsh64_models`, `~/.dsh/hsh64/models`, or whatever
`DSH_HSH64_MODEL_DIRS` points at.

Codes from the three backends are not interchangeable — each backend is its own code
space and every segment records which one produced it. Search only compares segments
from the same backend and reports how many were skipped.

If you already have the Python path working and prefer it, set
`DSH_HSH64_BACKEND=onnx` (or `torch`) to stop the native backend from taking over.

```sh
/hsh-doctor                 # full environment report: what works, what is missing, what to do
/hsh-engine                 # show the current engine and why
/hsh-engine auto            # default: semantic when available, otherwise lightweight
/hsh-engine lexical         # force zero-dependency mode
/hsh-engine semantic        # force semantic (errors if the environment is missing)
```

## What it does

- **Takes over compaction** — the summary still comes from the official implementation, so its
  quality is unchanged. This plugin adds one step: encode the region, write it to the local index,
  append a one-line pointer.
- **One switch, two clear states** — *Enabled* means this plugin owns compaction; *Disabled* hands
  compaction back to the official implementation. Switching is immediate, and every switch runs one
  threshold check so leaving the plugin on after a long session cannot strand an over-budget context.
- **Three-stage retrieval** — `hsh_search` returns candidate words only (cheap), `hsh_locate` returns
  character offsets for an exact word, `hsh_extract` returns text under a rule you choose.
- **Sidebar panel** — “Context Keeper” lists conversations grouped by workspace and can compact any
  of them in place; settings changed there take effect immediately.
- **Optional reranking** — fingerprint retrieval only measures word-level similarity. Attach a
  CrossEncoder to rescore query × passage pairs when accuracy matters.
- **Semantic model discovery** — no hand-written paths: it scans common locations, picks a usable
  model, and shows you which one is in use.
- **Local only** — index and encoder cache live on your disk and are never uploaded. Clearing removes
  only this conversation's index.

---

## Install

### From the desktop or web app

Search for `dsh-hsh64` in the **Add plugin** wizard and click **Install**.

### With the `dsh` CLI

```sh
dsh plugin --profile desktop add dsh-hsh64
```

Update later:

```sh
dsh plugin --profile desktop update dsh-hsh64@latest
```

### From source

```sh
git clone git@github.com:Sauomore/dsh-hsh64.git
cd dsh-hsh64
npm install
dsh plugin --profile desktop add /absolute/path/to/dsh-hsh64
```

### One required step after installing

The settings page can only write configuration for a plugin that has an explicit row in the
**profile's** `cordis.patch.yml`. Append this to
`~/.dsh/profiles/desktop/cordis.patch.yml`:

```yaml
- id: hsh64
  name: dsh-hsh64
  config:
    mode: hsh
```

`id` must match the plugin's own row id (`hsh64`). This is not specific to this plugin — the settings
service resolves entries through the profile patch document only.

See [docs/getting-started.md](https://github.com/Sauomore/dsh-hsh64/blob/main/docs/getting-started.md) for the full walkthrough.

---

## Quick start

1. Install, then restart DeepSeek Harness.
2. Open **Context Keeper** in the left sidebar and confirm the plugin is **Enabled**.
3. Chat normally. When history grows past the threshold it is compacted and indexed automatically.
4. To try it now: press **Compact & index** on any row, or run `/hsh-encode`.
5. Ask about earlier content — the agent runs `hsh_search`, then `hsh_locate`, then `hsh_extract`.

---

## Documentation

| Document | Contents |
|---|---|
| [Getting started](https://github.com/Sauomore/dsh-hsh64/blob/main/docs/getting-started.md) | Install, profile row, first compaction, verifying it worked |
| [Configuration](https://github.com/Sauomore/dsh-hsh64/blob/main/docs/configuration.md) | Every setting, defaults, recommendations, model discovery, reranking |
| [Tools and commands](https://github.com/Sauomore/dsh-hsh64/blob/main/docs/tools.md) | All eight tools and four slash commands, with parameters and examples |
| [Architecture](https://github.com/Sauomore/dsh-hsh64/blob/main/docs/architecture.md) | Encoding, index layout, compaction takeover, sidecar protocol, data locations |
| [Troubleshooting](https://github.com/Sauomore/dsh-hsh64/blob/main/docs/troubleshooting.md) | Known errors and what actually causes them |

Chinese versions use the `*.zh.md` suffix, for example
[中文文档](https://github.com/Sauomore/dsh-hsh64/blob/main/docs/getting-started.zh.md).

---

## Requirements

- DeepSeek Harness 0.2.0 or newer
- Python 3.10+ with `numpy`, `scikit-learn`, `jieba`, `sentence-transformers`
- A local sentence-transformers embedding model (auto-discovered; see
  [Configuration](https://github.com/Sauomore/dsh-hsh64/blob/main/docs/configuration.md#semantic-model))

---

## License

MIT

---

---

# 中文版

[English](#dsh-hsh64) · **简体中文**

> 让长对话在被压缩之后仍然可检索。原文落在本机索引里，对话中只留一行指针。
>
> **1.0.0** —— 语义检索完全在 Node 里跑，不需要 Python、不需要 torch，模型 23 MB。
> 只想要字面检索的话，零依赖引擎什么都不用装就能用。

**让长对话压缩掉的内容还能找回来 —— DeepSeek Harness 的本地上下文索引插件。**

**已收录** —— [dshfind](https://dshfind.com/zh/plugins/Sauomore/dsh-hsh64) 的 Memory & Context 分类。

长对话聊到后面，早期内容会被压缩成一段摘要。摘要保住了大意，但细节没了：具体那句话怎么说的、
哪个数字、哪段原话，都取不回来了。

`dsh-hsh64` 接管上下文压缩，并在压缩的同时把被压缩的原文编码成本机的一份索引。
**对话里只多一行提示（约 60 字），原文留在你的磁盘上**；AI 需要细节时，用三个工具**按语义检索**：先搜候选词、
再定位位置、最后按规则截取，把原句一句一句取回来。

> 一段 1.5 KB 的中文原文，落盘的 `words.jsonl` 约 20 KB（每词 112 字节：码、十六进制串、
> 字符偏移）。如果只算 64 位码本身，每词约 8 字节。无论哪种算法，索引都**绝不进对话** ——
> 进对话的是指针，索引落盘。

---

## 两种编码引擎：语义，或零依赖

插件有两套编码引擎，自动选择：

| | 语义模式 | 轻量模式 |
|---|---|---|
| 需要 | Python 3.10+、4 个依赖包、本地嵌入模型（约 2.4 GB） | **什么都不需要** |
| 首次可用 | 几十秒（载入模型） | 立刻 |
| 字面召回 | 100% | **100%** |
| 同义词召回 | 75% | 0% |
| 编码速度 | 冷启约 20 秒，热态约 40 ms/段 | **约 2 ms/段** |

数据来自 3,700 字中文文档 + 8 组同义词对（`scripts/bench-engines-v2.mjs`）。轻量模式把字符
n-gram 哈希进同样的 64 位结构，所以「找出用过这个词的那句话」零配置就能用，只是不认同义词。
装好 Python 和模型后插件会自动升级 —— 已建立的索引照常可用，并标记着当初由哪个引擎编码。

### 语义引擎的三种跑法

| | 原生（首选） | ONNX（经 Python） | torch |
|---|---|---|---|
| 需要 Python | **不需要** | 需要 | 需要 |
| 运行时 | `onnxruntime-node`，约 50 MB | `onnxruntime` + numpy/sklearn/jieba | torch 全家桶，约 4.4 GB |
| 模型 | `bge-small-zh`，91 MB *(int8 23 MB)* | 同左 | `bge-large-zh`，2.4 GB |
| 冷启动 | 0.2 秒 | 约 1 秒 + 启动 Python | 20 秒以上 |
| 同义词召回 | 有 | 有 | 有 |

原生后端在模型目录里存在 int8 模型时优先用它（`model-int8-all.onnx`）。动态量化
把 bge-small 从 90.5 MB 压到 22.9 MB，CPU 上快 1.85 倍，实测检索 recall@10 不变
（见 `scripts/eval_quantization.py` 与 `scripts/bench_quantization.py`）。相对 fp32
的码漂移是 52 位里约 1.2 位，所以 int8 与 fp32 被视为两个码空间，检索时绝不混用。

原生后端把整条链路都放在 Node 里：`Intl.Segmenter` 分词、纯 JS 的 WordPiece
分词器、`onnxruntime-node` 推理、纯 JS 的 PCA/ITQ 编码器。不启动子进程、不在
运行时下载任何东西，编码器已预拟合放在 `data/` 里 —— 连一次 Python 都不需要。

语义检索是可选、单独安装的 —— 只想要字面检索的人不必为它付体积：

| 内容 | 体积 | 用途 |
|---|---|---|
| 插件本体 | **0.5 MB** | 必需 |
| `onnxruntime-node` | 磁盘约 300 MB（单平台约 65 MB） | 语义 |
| 模型 | 23 MB（int8） | 语义 |

```sh
# 在 profile 目录里（和插件同级）
npm i onnxruntime-node

# 再把插件指向一个含 model.onnx + tokenizer.json 的目录
python python/export_onnx.py --download BAAI/bge-small-zh-v1.5 --quantize
```

模型目录会自动在 `F:\hsh64_models`、`~/.dsh/hsh64/models` 或
`DSH_HSH64_MODEL_DIRS` 指定的位置查找。

三种后端产出的码不可互换 —— 各自是独立码空间，每段都会记录来源；检索只比对
同一后端的段，并说明跳过了多少段。

已有 Python 环境、想继续用它：设 `DSH_HSH64_BACKEND=onnx`（或 `torch`）
即可让原生后端不接管。

```sh
/hsh-doctor                 # 完整环境自检：哪些可用、缺什么、下一步做什么
/hsh-engine                 # 查看当前引擎与原因
/hsh-engine auto            # 默认：有语义就用语义，否则轻量
/hsh-engine lexical         # 强制零依赖模式
/hsh-engine semantic        # 强制语义（环境缺失会报错）
```

## 功能

- **接管上下文压缩** —— 摘要仍由官方逻辑生成（质量不变），本插件在之后多做一步：把这段原文写进
  本地索引，并附一行索引指针。
- **一个开关，两种明确状态** —— 「启用」= 插件接管压缩；「关闭」= 交回官方压缩。切换即时生效，
  且每次切换都会立刻按官方阈值检查一次，避免长对话关闭后漏掉一次压缩导致上下文超限。
- **三步取回** —— `hsh_search` 只回候选词（便宜）→ `hsh_locate` 定位字符偏移（精确）→
  `hsh_extract` 由 AI 自定规则截取原句。
- **侧边栏面板** —— 「上下文管家」按工作区分组列出对话，可直接对任意对话执行压缩、查占用；
  设置项改动即时生效。
- **可选精排** —— 指纹检索只反映词级相似；需要更准时可挂一个 CrossEncoder 对「查询 × 原文片段」
  重新打分。
- **语义模型自动发现** —— 不用手填路径：扫描常见目录并选用可用的最大模型，也支持自己指定。
- **数据全在本机** —— 索引与编码器缓存都在本地磁盘，不上传；清空只删本对话的索引。

---

## 安装

### 在 DeepSeek Harness 桌面版 / 网页版中安装

在 **Add plugin** 向导里搜索 `dsh-hsh64`，点击 **Install**。

### 使用 `dsh` CLI

```sh
dsh plugin --profile desktop add dsh-hsh64
```

更新：

```sh
dsh plugin --profile desktop update dsh-hsh64@latest
```

### 从源码安装（开发用）

```sh
git clone git@github.com:Sauomore/dsh-hsh64.git
cd dsh-hsh64
npm install
dsh plugin --profile desktop add /绝对路径/dsh-hsh64
```

### 安装后必须做的一步：注册 profile 条目

设置页能改配置，前提是插件在 **profile 的 `cordis.patch.yml`** 里有一行显式条目。在
`~/.dsh/profiles/desktop/cordis.patch.yml` 追加：

```yaml
- id: hsh64
  name: dsh-hsh64
  config:
    mode: hsh
```

`id` 必须与插件自己的行 id 一致（本插件是 `hsh64`）。这不是本插件的特殊要求，而是设置服务的
实现决定的：它只认得 profile 补丁文档里的行。

完整步骤见 [docs/getting-started.zh.md](https://github.com/Sauomore/dsh-hsh64/blob/main/docs/getting-started.zh.md)。

---

## 快速开始

1. 安装后重启 DeepSeek Harness。
2. 打开左侧边栏 **「上下文管家」**，确认插件处于 **启用**。
3. 正常对话。上下文变长后会按官方阈值自动压缩，并悄悄建立索引。
4. 想立刻试：点任一对话的 **「压缩并索引」**，或输入 `/hsh-encode`。
5. 之后问助手旧内容，它会先 `hsh_search` 找词、`hsh_locate` 定位、`hsh_extract` 取原句。

---

## 文档

| 文档 | 内容 |
|---|---|
| [快速开始](https://github.com/Sauomore/dsh-hsh64/blob/main/docs/getting-started.zh.md) | 安装、profile 条目、第一次压缩、如何确认生效 |
| [配置说明](https://github.com/Sauomore/dsh-hsh64/blob/main/docs/configuration.zh.md) | 每个设置项、默认值、建议、模型发现、精排 |
| [工具与命令](https://github.com/Sauomore/dsh-hsh64/blob/main/docs/tools.zh.md) | 八个工具与四个斜杠命令的参数和示例 |
| [工作原理](https://github.com/Sauomore/dsh-hsh64/blob/main/docs/architecture.zh.md) | 编码、索引布局、压缩接管、边车协议、数据位置 |
| [故障排查](https://github.com/Sauomore/dsh-hsh64/blob/main/docs/troubleshooting.zh.md) | 已知报错与真实原因 |

英文原文使用不带后缀的同名文件，例如 [English docs](https://github.com/Sauomore/dsh-hsh64/blob/main/docs/getting-started.md)。

---

## 运行要求

- DeepSeek Harness 0.2.0 或更新
- Python 3.10+，需要 `numpy`、`scikit-learn`、`jieba`、`sentence-transformers`
- 一个本地的 sentence-transformers 嵌入模型（自动发现，见
  [配置说明](https://github.com/Sauomore/dsh-hsh64/blob/main/docs/configuration.zh.md#语义模型)）

---

## 许可

MIT

---

<sub>↑ [English](#dsh-hsh64) · [回到顶部](#dsh-hsh64)</sub>

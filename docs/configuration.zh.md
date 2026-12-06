# 配置说明

**简体中文** · [English](configuration.md)

下面每一项都在插件的配置区里。标 **即时** 的字段改完立即生效，其余需要重载插件。

配置由设置服务保存在 profile 的 `cordis.patch.yml` 里的 `hsh64` 条目下。那个条目必须先存在，
否则任何写入都会被拒 —— 见[快速开始](getting-started.zh.md#3-补上-profile-条目)。

## 编码引擎

`engine`：`auto` / `semantic` / `lexical`，默认 `auto`。

| 取值 | 行为 |
|---|---|
| `auto` | 后台探测语义编码器，6 秒内就绪就用语义，否则本次用轻量；之后自动升级 |
| `semantic` | 强制语义；缺 Python 或模型时直接报错，不会静默降级 |
| `lexical` | 强制轻量：纯 JS、零依赖、约 2 ms/段，不认同义词 |

两种引擎产出的码不可直接比较，所以每段索引都会记录自己的引擎；检索时只比对同一引擎的段落，
并在结果里说明有多少段因引擎不同被跳过。实测（3,700 字中文 + 8 组同义词）：
轻量模式字面召回 100%、同义词召回 0%；语义模式字面 100%、同义词 75%。

### 量化模型

原生后端按这个顺序找模型：`model-int8-all.onnx`、`model-int8.onnx`、`model.onnx`。
有 int8 就优先用。

bge-small-zh 的动态量化结果：90.5 MB → 22.9 MB，CPU 快 1.85 倍，码漂移 52 位里约
1.2 位，检索 recall@10 不变。4 倍压缩主要来自把 embedding 表（`Gather`）也压上 ——
只压 `MatMul` 只有 1.7 倍，因为 embedding 表占了模型近一半。

int8 与 fp32 的码有细微差别，所以它们是两个码空间：每个段记录自己的模型变体，
检索绝不跨变体比较。

生成方法：`python python/export_onnx.py --model <目录> --quantize`。

### 原生后端

原生后端（`lib/native/`）把整条语义链路放进 Node：`Intl.Segmenter` 分词、
纯 JS 的 BERT WordPiece、`onnxruntime-node` 推理，以及纯 JS 的 PCA/ITQ 投影
（与 Python 实现逐位一致）。

可用时它优先于 Python 路径。需要可选依赖 `onnxruntime-node`，以及一个含
`model.onnx` 与 `tokenizer.json` 的模型目录。编码器预拟合在
`data/codec-bge-small-d512.json`，所以不需要 Python 来做引导。

原生、Python 语义、轻量三种引擎是独立码空间。每段记录自己的引擎，检索只在
同一码空间内比较。

### 语义后端

`DSH_HSH64_BACKEND` 决定嵌入向量怎么算：

| 取值 | 行为 |
|---|---|
| `auto`（默认） | 装了 `onnxruntime` 且模型目录里有 `model.onnx` 就用 ONNX，否则退回 torch |
| `onnx` | 强制 ONNX；不可用时直接报错，不静默降级 |
| `torch` | 强制 sentence-transformers |

ONNX 路只需要 `pip install onnxruntime` 和一个带 `model.onnx` 的模型目录
（见 `python/export_onnx.py`）。体积约为 torch 路的 1/40，启动不到一秒：
50 MB 运行时 + 91 MB 模型，对比 4.4 GB + 2.4 GB。

编码器缓存按嵌入维度分文件（`codec-d512.npz`、`codec-d1024.npz`），切换后端既不会
让另一份缓存失效，也不需要重新拟合。这一点很重要：编码器把 N 维嵌入投影到 52 位，
旧编码器配新模型的产物「看起来是合法的码」，但检索结果全是噪声。

## 取值与层级

配置按以下顺序合并（后者覆盖前者）：

1. 插件里声明的 schema 默认值
2. profile 的 `cordis.patch.yml` 中 `hsh64` 条目
3. home patch 与命令行覆盖

**会被更高层覆盖的写入，会被宿主按设计拒绝。** 如果你在命令行覆盖里固定了 `mode`，
在界面上改它就会被拒 —— 这是文档写明的行为，不是 bug。

## 总览

| 设置项 | 类型 | 默认值 | 即时 | 作用 |
|---|---|---|---|---|
| `mode` | `hsh` \| `off` | `hsh` | 是 | 谁接管压缩 |
| `postproc` | 布尔 | `true` | 是 | 入库时的段内码优化 |
| `postprocPosK` | 自然数 | `10` | 否 | 后处理使用的教师近邻数 |
| `postprocIters` | 自然数 | `10` | 否 | 贪心翻转轮数 |
| `defaultN` | 自然数 | `3` | 是 | 每个查询变体重复次数 |
| `defaultK` | 自然数 | `10` | 是 | 返回候选词数 |
| `sampleBits` | 自然数 | `40` | 是 | 从 52 位里采样多少位 |
| `rerank` | 布尔 | `false` | 是 | 启用 CrossEncoder 精排 |
| `rerankModel` | 字符串 | `""` | 是 | 精排模型目录 |
| `rerankTopM` | 自然数 | `5` | 是 | 精排后保留条数 |
| `embedModelPath` | 字符串 | `""` | 是 | 语义模型目录；留空自动发现 |
| `embedModel` | 枚举 | `bge-large-zh-v1.5` | 否 | 旧的模型名字段 |
| `indexDir` | 字符串 | `.hsh` | 否 | 索引根目录（相对宿主工作目录） |
| `vocabPath` | 字符串 | 内置默认 | 否 | 首次拟合编码器所用词表 |
| `codecPath` | 字符串 | `~/.dsh/hsh64/codec.npz` | 否 | 编码器缓存 |
| `pythonPath` | 字符串 | `""` | 否 | 指定解释器 |
| `debug` | 布尔 | `false` | 否 | 宿主调试日志 |

## 开关

只有两种状态，没有第三种含义：

**启用（`hsh`）** —— 本插件是压缩后端。压缩时先由官方实现生成摘要，然后把这段原文编码进本地
索引，并在摘要后附一行指针。

**关闭（`off`）** —— 摘要直接透传官方实现。引擎始终挂载，所以切换是即时的，但不写任何索引。

两个方向都会在写入设置后执行一次 `compactIfNeeded(pressure)`：如果上下文已经超过官方阈值，
就当场压缩并说明；否则报告未达阈值。

为什么必须这样：启用期间官方后端在 profile 里是停用的，如果把压缩交回去却不做阈值检查，
可能出现「没有任何后端在管」的超限状态。

## 检索质量

### `postproc`

入库时用段内最近邻优化每个词的码：教师 top-K 邻居，然后贪心翻转比特。52 位码下召回大约从
0.35 提升到 0.80，代价是每段多几秒。除非在批量索引极大文本且不在乎准确率，建议保持开启。

### `defaultK` 与 `defaultN`

`defaultK` 是 `hsh_search` 返回多少个候选词。太小答案可能不在列表里；太大会让助手为噪声付出
上下文代价。默认 10 比较合适。

`defaultN` 用新的随机位子集重复执行每个查询变体。重复次数越多召回越高，比较次数也越多。

### `sampleBits`

每次比较只用 52 位语义码里的随机子集，而不是全部，这样单点不匹配不会主导结果。默认 40。
值越小单次比较越随机、越依赖 `defaultN`；值越大越接近精确匹配。

## 精排

指纹检索衡量的是词级码之间的相似度；精排衡量的是**查询与原文片段**之间的相关性。更准，也更慢。

- `rerank` —— 是否启用该阶段
- `rerankModel` —— CrossEncoder 模型目录。插件**不内置**模型，需自备，例如
  `BAAI/bge-reranker-base` 或 `bge-reranker-v2-m3` 的本地副本
- `rerankTopM` —— 精排后保留多少条

降级是明确的，绝不静默：

| 情况 | 行为 |
|---|---|
| 开启精排但没填目录 | 退回指纹排序；检索结果带说明；面板显示警告 |
| 模型目录不存在 | 同样退回，提示里包含具体路径 |
| 模型加载失败 | 同样退回，提示里包含加载器错误 |

边车在首次使用时惰性加载模型，按解析后的真实路径缓存，并常驻内存。

## 语义模型

`embedModelPath` 指向一个 sentence-transformers 目录。留空则自动发现：

1. `DSH_HSH64_MODEL_DIRS` —— 额外根目录，用 `;` 分隔
2. `F:\hsh64_models`
3. `~/.dsh/hsh64/models`
4. `~/.cache/huggingface/hub`，含 `models--*/snapshots/*` 布局
5. 内置已知路径

目录必须同时含 `config.json` **与**真实权重（`.safetensors`、`.bin` 或 `.onnx`）才算可用。
候选中选**体积最大**的那个 —— 假设你本机上最大的模型就是最准的那个。

编码器就绪后，如果该设置原本为空，宿主会把解析出的路径**写回设置**，所以面板里显示的就是实际
在用的模型。`hsh_models` 可以随时打印同一份列表。

没有 CPU/GPU 开关：有 CUDA 就用，没有自动退回 CPU。

> 换嵌入模型会让已有索引失效。编码器（PCA + ITQ）是针对某个模型的向量空间拟合的，
> 另一个模型的码不可比。换模型后请清空索引并重新入库。

## 路径与进程

- `indexDir` —— 相对**宿主的**工作目录，不是你的项目目录。桌面版通常落在 profile 目录下
- `codecPath` —— 拟合好的编码器。首次拟合约 20 秒，之后复用
- `vocabPath` —— 只在第一次拟合编码器时使用
- `pythonPath` —— 留空则自动探测；探测选错时填绝对路径。最常见的原因是环境变量 `PYTHON`
  指向了 `pythonw.exe`

## 调试

`debug: true` 会输出宿主日志。结构化信息用 `hsh_diag`：它会报告设置通道是否可写、当前挂载的是
哪个压缩后端、以及最近一次摘要尝试做了什么（区域大小、是否写了索引、跳过原因）。

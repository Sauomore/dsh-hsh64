# 工作原理

**简体中文** · [English](architecture.md)

各部分怎么拼起来，以及每个选择为什么这么做。改这个插件、或遇到其它文档没解释的问题时看这篇。

## 组件

```text
┌─────────────────────── DeepSeek Harness 宿主（Node）──────────────────────┐
│                                                                           │
│  dsh-hsh64 宿主半侧（lib/index.js）                                        │
│    ├── 八个工具、四个命令                                                  │
│    ├── Config schema（volatile 字段可在设置里改）                          │
│    └── 压缩引擎挂载（lib/compaction.js）                                   │
│               │                                                           │
│               ├── Store（lib/store.js）──► .hsh/<会话>/<分段>/             │
│               └── Sidecar（lib/sidecar.js）── stdio ──┐                    │
│                                                        │                  │
│  浏览器半侧（lib/client.js）                            │                  │
│    └── 侧边栏面板：对话、设置、诊断                     │                  │
└────────────────────────────────────────────────────────┼──────────────────┘
                                                         │
                                          ┌──────────────▼──────────────┐
                                          │ Python 边车（server.py）    │
                                          │   hsh_codec.py              │
                                          │   ├── jieba 词性 → feat 位  │
                                          │   ├── sentence-transformers │
                                          │   ├── PCA + ITQ → 52 位     │
                                          │   └── 后处理翻转            │
                                          └─────────────────────────────┘
```

编码器跑在独立进程里，所以模型加载、CUDA 初始化或崩溃都不会卡住或杀死宿主。边车通过 stdio 传
按行分隔的 JSON，监听成功后打印一行 `READY <port>`，Node 侧读这一行拿端口。

## 64 位码

```text
 63      60 59                                 8 7        0
┌──────────┬────────────────────────────────────┬──────────┐
│ feat (4) │ sim (52)                           │ abs (8)  │
└──────────┴────────────────────────────────────┴──────────┘
```

- **feat（4 位）** —— 词性，经固定表映射（名词、动词、形容词、数词、量词、副词、介词…）。
  把不同语法角色的文放到不同高半字节，用很低成本区分同形不同义。
- **sim（52 位）** —— 语义指纹。句向量（bge-large-zh-v1.5 为 1024 维）经 PCA 降到 52 维，
  再经 ITQ 旋转、取符号。
- **abs（8 位）** —— 桶内消歧用的探测字节，**检索时不使用**。它按 `(桶, 词)` 分配并缓存，
  因此同一个词在段内每次出现都得到**同一个码** —— 早期版本按出现次数递增，导致同一个词产生
  不同的码，精确扫描静默失效。

## 入库编码

1. 用 jieba 切词，保留词性与字符偏移
2. 逐句编码，投影为 52 位
3. 后处理（可选）：对每个词取段内 `postprocPosK` 个最近邻作为教师，贪心翻转比特向教师集合靠拢。
  52 位 ITQ 码上实测召回 0.35 → 0.80，代价是大分段多几秒
4. 写 `words.jsonl` —— 每词一条：`w`、`flag`、`feat`、`start`、`end`、`simHex`、`codeHex`

## 查询

查询走同一个编码器，得到同样形状的 52 位码。比较是**非对称**的：查询用裸码，索引用后处理后的码。
距离是对 52 位语义比特里**随机子集**（`sampleBits`）的汉明距离，每个变体重复 `defaultN` 次，
取各组最优并在变体间合并。

随机子集是刻意的取舍：查询只是一个短词时，整 52 位比较过于脆弱；随机 40 位容忍几个错位比特，
代价是噪声，用重复次数把精度找回来。

## 压缩接管

`ctx.compaction` 每个上下文只接受一个实现。本插件继承官方 `BasicCompactionEngine`，只覆盖唯一的
受保护钩子：

```js
async summarize(input, agent, signal) {
  const base = await super.summarize(input, agent, signal)   // 官方摘要，原样保留
  if (mode !== 'hsh') return base                            // 关闭：直接透传
  const text = extractText(input)                            // 被遮蔽的区域
  if (text.length < 3000) return base                        // 区域太小，不值得建索引
  await sidecar.encodeSegment(text)
  await store.writeSegment(sessionId, segmentId, { text, words })
  base.summary.push({ type: 'text', text: pointer })         // 只加一行短指针
  return base
}
```

这段代码受两个约束塑造。

**只能有一个后端。** profile 停用了 `compaction-basic`，本引擎才能挂载。启用/关闭是在 `summarize`
内部判断，而不是挂载与卸载 —— 这正是开关能即时生效的原因。

**摘要必须更小。** 提交前官方实现会比较「加了框架的摘要」与「被遮蔽路由」的估算 token：

```js
if (framedSummaryTokenCount >= prepared.shadowedRouteTokenCount) throw
```

早期版本往摘要后追加了六行英文说明（约 300 token），在小区域上足以让这条校验失败并中断整次压缩。
现在指针只保留一行中文，且小于 3000 字符的区域完全不写索引。

## 索引布局

```text
.hsh/
  <会话 id>/
    <分段 id>/
      text.txt        原始段落，UTF-8
      words.jsonl     每词一条 JSON 记录
      manifest.json   分段元信息：词数、字符数、统计
```

会话 id 来自 agent 会话；`hsh_stats`、`hsh_clear` 只作用于当前会话，所以索引一个对话不会串到另一个。

磁盘开销约为原文的 14–17 倍（每词约 112 字节）。317 个词的段落会产生约 34 KB 的 `words.jsonl`，
因为每个词都带自己的字符偏移与十六进制码。

## 边车协议

| 端点 | 载荷 | 用途 |
|---|---|---|
| `GET /health` | — | 存活、模型名、编码器就绪状态 |
| `POST /codec_ensure` | `{path, vocab, model}` | 加载或拟合编码器；返回实际解析到的模型路径 |
| `POST /encode_segment` | `{text, pos_k, iters, postproc}` | 把段落编码成逐词码 |
| `POST /encode_queries` | `{queries}` | 编码查询变体 |
| `POST /rerank` | `{model, queries, passages}` | 精排打分；失败时返回 `ok:false` 与指导，而不是抛错 |
| `POST /models` | — | 列出发现的嵌入模型 |
| `POST /shutdown` | — | 退出 |

生命周期：首次使用时启动，用 `READY` 握手并设 90 秒超时；`READY` 之后在后台预热模型，所以第一次
工具调用不必等加载；插件销毁时停止边车。

故障处理是显式的：子进程除了 `exit` 还监听 `error`。可执行文件缺失时只会触发 `error`、
永远不会触发 `exit`，没有监听器时它就是一个未捕获异常，会杀死宿主进程 —— 开发期间确实发生过一次。

## 实测性能

| 操作 | 耗时 |
|---|---|
| 边车启动 | 约 350 ms |
| READY 握手 | 约 370 ms |
| 模型加载（首次） | 页缓存热 11 s，冷驱动最多 50 s |
| 分段编码（热） | 36–51 ms / 段 |
| 查询编码 | 约 21 ms |
| 编码器拟合（首次） | 约 20 s，之后缓存 |

64 位码本身每词约 8 字节，大致相当于中文原文的 UTF-8 体积；占空间的是 JSONL 外壳（十六进制串与偏移）。
无论哪种算法，索引都不进入对话。

## 值得知道的失败模式

| 现象 | 原因 |
|---|---|
| `No configurable plugin entry` | profile 补丁里没有该条目，或模块导出的 `Config` 不可达 |
| 设置写入被拒 | 字段未声明为 volatile，或被更高层级固定 |
| `could not produce a smaller summary` | 摘要 ≥ 被遮蔽内容，通常发生在很短的区域 |
| 压缩执行了但没索引 | `ctx.compaction` 由别的后端持有 |
| 面板对话列表为空 | 远程命名空间未注入，或在注入完成前就解析了 |
| 第一次工具调用时宿主崩溃 | 子进程 `error` 事件没有监听器 |

# dsh-hsh64

把 DSH 的**上下文溢出部分**编码成**本地 HSH-64 码索引**（码不进上下文），并提供三阶段检索工具，让 AI 按需把原文取回来。

> 状态：核心链路已实测（编码器 + 边车 + 检索 + 截取），**Node 侧与 DSH 的集成尚未验证**（未安装、未重启）。
> 设置面板（Q25B）尚未实现。

## 为什么码不进上下文

实测：一段 1,556 字节的中文原文 → 317 个词 → 码 2,536 字节，**体积 1.63×**。
摘要式压缩把上下文变短；码式索引若塞进上下文反而更长。所以码只落盘，上下文里只留一句指针。

## 三个阶段

```
hsh_search(queries[], k, n)   语义检索，只回【词】+ 汉明距离（不含位置）
hsh_locate(word)              用该词的确切 64 位码做精确扫描 → (段, 字符偏移)
hsh_extract(segment, start, mode, before, after, until, useRegex)
                              截取规则完全由 AI 指定；默认在「。」处截断
```

设计要点：
- `hsh_search` 的 N 个查询变体（AI 提供）+ 每次随机采样 `sampleBits` 个码位，结果取并集（“A+C”），用来把「至少命中一次」的概率推高。
- `hsh_locate` 只做**精确**码匹配：AI 拿到的是检索返回的确切词，所以这就是它要的词。
- `hsh_extract` 默认分隔符是**「。」**，不把「？」「！」当句末——这是实测踩过的坑。

## 编码

`python/hsh_codec.py`：
1. `jieba.posseg` 分词 + 词性 → `feat` 4 位（与 `src/pos_map.rs` 槽位一致）
2. `bge-large-zh-v1.5` → PCA-52 → ITQ 旋转 → 符号 → `sim` 52 位
3. `abs` 8 位只用于桶内唯一性，不参与检索
4. **入库时做段内后处理**：段内教师 top-10 → 贪心翻转（裸码 0.35 → 后处理 0.80）

嵌入模型 `bge-small` 权重本地缺失且网络 TLS 被封，当前默认 `bge-large-zh-v1.5`；
放入 `F:\hsh64_models\bge-small-zh-v1.5\model.safetensors` 后改 `embedModel` 即可切换。

## 边车

Node 用子进程启动 `python/server.py --port 0`，从 stdout 的 `READY <port>` 拿端口。

```bash
python python/server.py --port 0            # 交互调试
python python/test_sidecar.py               # 端到端测试
```

编码器首次在 16k 词表上拟合约 20s，缓存到 `~/.dsh/hsh64/codec.npz`；之后读缓存秒开。
单段编码约 15ms/词（46 词 0.7s），查询编码约 40ms/次。

## 安装（尚未执行）

```powershell
Copy-Item -Recurse F:\Cabinet-BNN\plugins\dsh-hsh64 C:\Users\Admin\.dsh\external\dsh-hsh64
# profile/package.json 的 dependencies 加：
#   "@dsh-external/dsh-hsh64": "link:C:/Users/Admin/.dsh/external/dsh-hsh64"
# 重启 DSH
```

## 配置（cordis.patch.yml）

| 字段 | 默认 | 含义 |
|---|---|---|
| `mode` | `hsh` | `hsh` 编码入库；`summary` 只做官方摘要；`off` 不挂载压缩后端 |
| `embedModel` | `bge-large-zh-v1.5` | 嵌入模型 |
| `indexDir` | `.hsh` | 索引根目录（相对工作区） |
| `postproc` | `true` | 段内后处理 |
| `defaultN` / `defaultK` | 3 / 10 | `hsh_search` 默认 n / k |
| `sampleBits` | 40 | 每次检索随机采样的码位数 |

## 已知未完成

- Node 侧与 DSH 集成未验证（未安装重启）
- `compaction.js` 里 `extractText()` 对 `SummarizationInput` 形状是防御式推断，需实测修正
- 设置面板（Q25B）未实现，当前切换靠 `/hsh-mode` 与配置
- 自动压缩触发路径未实测

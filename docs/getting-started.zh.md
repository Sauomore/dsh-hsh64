# 快速开始

**简体中文** · [English](getting-started.md)

本指南从零到「可以检索的索引」。大约十分钟，其中大部分时间在等第一次模型加载。

## 1. 运行要求

| 要求 | 说明 |
|---|---|
| DeepSeek Harness | 0.2.0 或更新 |
| Python | 3.10+；插件会自动探测解释器，见下文 |
| Python 包 | `numpy`、`scikit-learn`、`jieba`、`sentence-transformers` |
| 嵌入模型 | 一个本地 sentence-transformers 目录；留空设置则自动发现 |

编码器跑在**独立的 Python 进程**（边车）里，不在宿主进程内。Python 按以下顺序探测：

1. 设置项 `pythonPath`
2. 环境变量 `DSH_HSH64_PYTHON`
3. 环境变量 `PYTHON`
4. `python`、`python3`、`py`

绝对路径必须真实存在且能跑通 `import sys`；裸名字同样要能跑通。全部候选都失败时，
插件会列出尝试过的每个候选，而不是让宿主崩溃。

## 2. 安装

以下任选其一，Add plugin 向导最不容易出错。

```sh
# Add plugin 向导：搜索 dsh-hsh64，点 Install

# 或用 CLI
dsh plugin --profile desktop add dsh-hsh64

# 或从源码
git clone git@github.com:Sauomore/dsh-hsh64.git
cd dsh-hsh64 && npm install
dsh plugin --profile desktop add /绝对路径/dsh-hsh64
```

## 3. 补上 profile 条目

**这一步不要跳过。** 设置服务只能为 profile 补丁文档里存在的条目写入配置，
这是「设置保存被拒」最常见的原因。

在 `~/.dsh/profiles/desktop/cordis.patch.yml` 追加：

```yaml
- id: hsh64
  name: dsh-hsh64
  config:
    mode: hsh
```

- `id` 必须等于插件自己的行 id：`hsh64`
- 同一个 id 也是设置表单的命名空间键
- 只有 **volatile** 字段在界面上可改：`mode`、`postproc`、`defaultN`、`defaultK`、
  `sampleBits`、`rerank`、`rerankModel`、`rerankTopM`、`embedModelPath`；其余字段改了需要重载

重启前先确认文件能被解析：

```sh
python -c "import yaml,io;print(len(yaml.safe_load(io.open('$HOME/.dsh/profiles/desktop/cordis.patch.yml',encoding='utf-8'))))"
```

## 4. 让插件接管压缩

本插件是一个压缩后端。官方后端和本插件不能同时挂载 —— 一个上下文只有一个 `ctx.compaction`。
停用官方后端，让本插件接管：

```yaml
- id: compaction-basic
  name: "@deepseek-ai/dsh-compaction-basic"
  disabled: true
```

如果你不想停用它，插件仍能正常工作，但它永远不会成为后端，因此压缩不会写任何索引。
这种情况插件会明确说明，而不是假装成功。

## 5. 重启

重启 DeepSeek Harness（不是刷新页面）：宿主需要重新读取 profile 并加载插件的新代码。

## 6. 第一次压缩

三种方式任选：

- **面板** —— 打开「上下文管家」，选一个对话，点 **「压缩并索引」**
- **命令** —— 在当前对话输入 `/hsh-encode`
- **自动** —— 继续聊；历史超过官方阈值时压缩会自动执行，索引作为其中一步写入

手动执行成功时会报告本会话现在共有几段。如果只做了摘要（压缩后端是别人），提示会说明这一点，
并给出需要改的 profile 配置。

## 7. 确认生效

```text
/hsh-stats          → 段数、词数、字符数、磁盘占用
```

让助手执行 `hsh_models` 确认当前在用哪个嵌入模型：

```text
hsh_models
  本机发现 3 个语义模型，当前使用：F:\models\bge-large-zh-v1.5
  2483 MB   bge-large-zh-v1.5    F:\models\bge-large-zh-v1.5
  ...
```

如果不想等压缩就想做一次往返测试，可以让助手用 `hsh_index` 索引一段文字，再搜其中的词。

## 文件写在哪

| 内容 | 默认位置 | 设置项 |
|---|---|---|
| 索引分段 | `<宿主工作目录>/.hsh/<会话>/<分段>/` | `indexDir` |
| 编码器缓存 | `~/.dsh/hsh64/codec.npz` | `codecPath` |
| 边车进程 | 按需启动，每个插件实例一个 | — |

每个分段目录包含 `text.txt`（原文）、`words.jsonl`（每词一条：位置、64 位码）、`manifest.json`。

## 关闭与卸载

- 只想停止建索引、保留官方压缩：把开关设为 **关闭**。插件仍加载，摘要直接透传官方实现，
  不写索引。
- 想完全不压缩：`mode: off` 且官方后端被停用，等于没有任何后端，长对话可能超限。面板会提示。
- 卸载：`dsh plugin --profile desktop remove dsh-hsh64`，然后按需删除 `.hsh` 目录。

## 下一步

- [配置说明](configuration.zh.md) —— 每个设置项的作用
- [工具与命令](tools.zh.md) —— 检索流程的细节
- [故障排查](troubleshooting.zh.md) —— 写入或压缩被拒时怎么办

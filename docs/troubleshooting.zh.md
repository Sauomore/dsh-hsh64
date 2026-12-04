# 故障排查

**简体中文** · [English](troubleshooting.md)

下面每一条都是这个插件在开发过程中**真实出现过**的故障，并给出最后被证实的原因 ——
而不是当初看起来最像的那个。

## 先取证，再猜

| 想知道 | 用什么 |
|---|---|
| 设置通道是否可写 | `hsh_diag` |
| 当前是哪个压缩后端 | `hsh_diag` → `compactionIsOurs` |
| 最近一次摘要有没有写索引 | `hsh_diag` → `lastCompaction` |
| 索引里到底有没有东西 | `/hsh-stats` |
| 用的哪个嵌入模型、从哪来的 | `hsh_models` |
| 面板认为出了什么问题 | 高级设置 → 诊断行 |

---

## 安装与加载

### 插件完全不出现

按顺序检查：

1. 包是否装上了：`ls ~/.dsh/profiles/desktop/node_modules/dsh-hsh64`
2. profile 的 `dsh.profile.bundles` 里是否有它
3. profile 补丁里是否有 `hsh64` 条目
4. **重启宿主**（不是刷新页面）

### 工具能用，但侧边栏没有入口

宿主半侧加载了，浏览器半侧没有。检查 `package.json` 两半都在：

```jsonc
{
  "exports": { ".": "./lib/index.js", "./client": "./lib/client.js" },
  "dsh": { "client": { "platform": "web", "inject": [] } }
}
```

如果配置齐全却仍不加载，通常是语法问题：跑 `node --check lib/client.js`。
**畸形的客户端 bundle 会静默失败** —— 宿主照常工作，只有面板消失。

### `Cannot find package '@deepseek-ai/...'`

插件的 peer 依赖由宿主提供。如果 profile 的 `node_modules` 里装进过旧副本，Node 可能解析到它。
删掉 profile 里多余的 `@deepseek-ai/*` 目录后重装。

---

## 设置

### `[settings/rejected] No configurable plugin entry "hsh64"`

同一句话有两个成因。

**A. profile 里没有这一行。** 设置服务通过 `configEditor.entries()` 解析条目，找不到就抛。
补上：

```yaml
- id: hsh64
  name: dsh-hsh64
  config:
    mode: hsh
```

**B. 模块的 `Config` 没进运行期。** 有 `export default` 的模块会丢掉命名导出：
加载器优先取 default，于是 `runtime.Config` 为 `undefined`，设置表单没有 schema。
用 `hsh_diag` 确认：

```json
{ "hasConfigSchema": false }   // 有问题
{ "hasConfigSchema": true }    // 正常
```

修法：只用命名导出 `name`、`inject`、`apply`、`Config`。

### 设置能看见，但每次保存都被拒

没有声明为 **volatile** 的字段根本不会进入设置 schema，自然没有可写字段。声明方式：

```js
defaultK: Schema.natural().default(10).volatile()
```

运行期 volatile 字段是 `Volatile<T>` 引用而不是普通值，读的时候要用兼容两者的辅助函数：

```js
function live(ref, fallback) {
  if (ref && typeof ref.get === 'function') return ref.get() ?? fallback
  return ref ?? fallback
}
```

拿引用和字符串比较（`cfg.mode === 'summary'`）永远是 false，而且不会报错。

### 字段是 volatile，保存还是被拒

值被更高优先级的层固定了（home patch 或命令行覆盖）。设置服务会拒绝「会被覆盖的写入」。
要么从覆盖层里去掉，要么接受该字段由 UI 之外管理。

---

## 压缩

### 压缩执行了，但 `hsh_stats` 是空的

`ctx.compaction` 由别的后端持有。用 `hsh_diag` 确认：

```json
{ "compactionMounted": true, "compactionIsOurs": false }
```

在 profile 里停用官方后端：

```yaml
- id: compaction-basic
  name: "@deepseek-ai/dsh-compaction-basic"
  disabled: true
```

然后重启。如果 `compactionIsOurs` 仍是 false，说明还有别的插件提供该服务，检查插件列表。

### `manual compaction could not produce a smaller summary`

官方实现要求「加了框架的摘要」必须比被遮蔽内容更小。两种触发方式：

- **区域太短。** 压缩一个刚开的对话没有意义：摘要比它替换掉的内容还长。请在真有历史的对话里操作。
- **指针太长。** 早期版本往摘要后追加了约 300 token 的说明，足以让这条校验失败。
  追加内容保持一句话。

小于 3000 字符的区域会被直接跳过，也是同一个原因。

### 压缩从不自动触发

自动压缩需要压力。对话很短时什么都不发生，这是对的。想确认链路是否正常，用 `/hsh-encode` 强制一次。

---

## 模型与编码器

### `找不到可用的嵌入模型`

扫描位置上没有合格目录。每个候选目录必须同时含 `config.json` **与**权重文件。指定一个好目录：

1. 先跑 `hsh_models` 看发现了什么
2. 把 `embedModelPath` 设成列表里的某个目录
3. 或设置 `DSH_HSH64_MODEL_DIRS` 后重启

常见原因：目录里只有 tokenizer；权重还在下载（`.incomplete`）；HuggingFace 缓存条目还没落盘。

### 第一次调用要 10–50 秒

嵌入模型正在加载。`READY` 之后边车会在后台预热，所以只有在插件启动后几秒内就调用工具才会吃到这个
延迟。之后的调用是几十毫秒。

### 解释器选错 / `spawn ... ENOENT`

探测只信任真实可执行的解释器，但环境变量仍可能指向奇怪的东西 —— 例如 `PYTHON` 被设成
`pythonw.exe`。把 `pythonPath` 设成明确的解释器路径，或取消 `PYTHON`。

另外：可执行文件不存在以前会**杀掉整个宿主** —— 这种情况子进程只触发 `error`、不触发 `exit`，
没有监听器就是未捕获异常。边车已加上监听；如果你 fork 这段代码，请保留它。

---

## 精排

### 开了精排但结果没变化

看检索输出末尾的说明，有三种状态：

| 输出 | 含义 |
|---|---|
| `已精排，保留前 N 条` | 正常工作 |
| `精排未生效：未配置精排模型…` | `rerankModel` 为空 |
| `精排未生效：精排模型目录不存在…` | 路径不对 |

降级从不静默；如果连说明都没有，那是 `rerank` 本身没打开。

---

## 面板

### 对话列表为空

远程命名空间（`remote.session`、`remote.commands`）通过可选注入获取。三种可能：

1. **解析太早。** 面板挂载后会轮询约十一秒。仍然为空说明命名空间一直没到。
2. **命名空间名字。** 有些构建暴露 `remote.session`，有些只有 `remote` —— 解析器会试四条路径并
   记录哪条失败。
3. **权限。** 非 owner 客户端可能整个被过滤掉。

高级设置的诊断行会打印注入结果与解析候选。

### 标题都是工作区名

会话标题来自投影流，不来自列表调用。如果每行都显示文件夹名，说明投影没有返回标题，
于是兜底链条（持久标题 → 项目名 → 会话 id）生效了。这只是显示问题，操作仍然作用在正确的会话上。

---

## 更新

### `EPERM: operation not permitted, rename ... dsh-hsh64`

Windows 上，只要还有进程从该目录里运行，目录就无法被改名 —— 通常是边车：
`python ...\dsh-hsh64\python\server.py`。停掉宿主（或结束那个 Python 进程）后重试更新。
如果目录已被失败的更新删掉，再执行一次安装即可，包管理器会重建。

### 更新后旧索引搜不到东西

码依赖编码器。如果编码器被换了模型重新拟合，或旧版本写过消歧字节不稳定的码，请清空重建：

```text
/hsh-clear
/hsh-encode
```

改动 `embedModelPath` 之后出现这种情况是预期行为。

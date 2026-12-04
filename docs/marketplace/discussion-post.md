# 官方讨论区发帖稿（Show Your Plugins!）

**目标位置**：`deepseek-ai/deepseek-harness` → Discussions → **Show Your Plugins!**

**直达链接（选分类后粘贴标题与正文）**：
<https://github.com/deepseek-ai/deepseek-harness/discussions/new?category=show-your-plugins>

> 说明：细粒度 token（`github_pat_`）拿不到该组织仓库的写权限，API 无法代发；
> 公开仓库允许有读权限的用户在网页上创建讨论。下面的标题与正文可直接复制粘贴。

---

## 标题

```
dsh-hsh64 — keep compacted history searchable by meaning (local 64-bit word index)
```

## 正文

````markdown
**What it does**

When a long conversation is compacted, the original text is gone — only the summary survives. `dsh-hsh64` takes over the compaction backend and, in the same pass, encodes the shadowed region into a local index. The summary gains one short pointer line; the text stays on your disk.

Retrieval is deliberately staged so the agent never pays for text it does not need:

1. `hsh_search` — returns candidate **words** with Hamming distances. No text, no offsets.
2. `hsh_locate` — takes one exact word, returns every character offset where it occurs.
3. `hsh_extract` — returns text around an offset under a rule the caller chooses (default stop: `。`).

```text
hsh_search  {"queries": ["继承", "传承", "传统"]}
  传承   seg-a  d=3  1907aa15ac44002a
hsh_locate  {"word": "传承", "segment": "seg-a"}
  seg-a  100
hsh_extract {"segment": "seg-a", "start": 100, "mode": "after"}
  传承发展也面临挑战，怎么激发活力？这并不是简单地改头换面，
  要保留住真正的内涵，同时提升各方面的服务。
```

**How the index works**

- A word's 64-bit code is `4 bits part-of-speech + 52 bits semantic + 8 bits disambiguation`.
- The 52 semantic bits come from a local sentence-transformer, reduced by PCA to 52 dims, rotated by ITQ, then signed.
- Ingest optionally postprocesses each word against its nearest neighbours in the same segment (recall 0.35 → 0.80 on 52-bit codes).
- Queries are compared asymmetrically over a random subset of the semantic bits, repeated and merged.

Encoding runs in a separate Python process, so a model load or a crash cannot stall the host. Codes cost about 1.6× the UTF-8 size of the source text — which is exactly why they never enter the conversation.

**How it differs from what already exists**

Two plugins already cover "compact, then get the elided content back", so the difference is worth stating rather than leaving implied:

| | retrieval unit | how you find it | summary |
|---|---|---|---|
| `dsh-compaction-vcc` | compiled text | **seq pointer** | replaces the LLM summary |
| `dsh-fish-jiyu` | tiered blocks | **seq or keyword** | replaces it with fact lines |
| `dsh-hsh64` | the shadowed original | **by meaning** — the query word does not have to appear in the passage | keeps the official LLM summary |

In one line: the others keep a pointer to the text; this one makes the text findable by meaning.

**Also included**

- Sidebar panel: conversations grouped by workspace with real titles, compact or inspect storage per conversation; settings apply immediately.
- Commands: `/hsh-encode`, `/hsh-stats`, `/hsh-clear`, `/hsh-mode`.
- Two-state switch: *Enabled* = this plugin owns compaction and indexes; *Disabled* = hands compaction back to the official implementation. Switching is immediate and always runs one threshold check.
- Optional reranking with a CrossEncoder (bring your own model; degrades to fingerprint order with an explicit message when none is configured).
- Semantic model auto-discovery: scans `DSH_HSH64_MODEL_DIRS`, `F:\hsh64_models`, `~/.dsh/hsh64/models` and the HuggingFace cache, accepts only directories with `config.json` plus real weights, and picks the largest.

**Install**

```sh
dsh plugin --profile desktop add dsh-hsh64
```

Then add one row to the profile's `cordis.patch.yml` — the settings service only writes configuration for entries it can find in the profile patch:

```yaml
- id: hsh64
  name: dsh-hsh64
  config:
    mode: hsh
```

Details and troubleshooting: [docs](https://github.com/Sauomore/dsh-hsh64/tree/main/docs)

**Requirements and honest limitations**

- Python 3.10+ with `numpy`, `scikit-learn`, `jieba`, `sentence-transformers`; a local embedding model.
- First use loads the model (10–20 s), then it stays resident.
- Regions under 3000 characters are not indexed — too small to be worth it, and the pointer can break the official "summary must be smaller" check.
- Changing the embedding model invalidates existing codes; re-index after switching.
- The official `compaction-basic` backend must be disabled for this plugin to own compaction; the README explains the one-line profile change.

MIT · [GitHub](https://github.com/Sauomore/dsh-hsh64) · [npm](https://www.npmjs.com/package/dsh-hsh64) · [dshfind](https://dshfind.com/en/plugins/Sauomore/dsh-hsh64)
````

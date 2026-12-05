# Tools and commands

[简体中文](tools.zh.md) · **English**

Eight tools for the agent, four slash commands for you.

## The retrieval workflow

Retrieval is deliberately split into three stages so the agent never pays for text it does not need.
The index never enters the conversation; only the stage results do.

```text
              cheap            precise             on demand
query ──► hsh_search ──► hsh_locate ──► hsh_extract
          (words only)    (offsets)      (the sentence)
```

1. **`hsh_search`** returns candidate *words* with distances. No text, no positions.
2. **`hsh_locate`** takes one exact word and returns every character offset where it occurs.
3. **`hsh_extract`** reads text around an offset under a rule the caller chooses.

A typical exchange:

```text
hsh_search  {"queries": ["继承", "传承", "传统"], "k": 10}
  传承   seg-a  d=3  1907aa15ac44002a
  老字号 seg-a  d=4  01ffcd8702ebfd2a
  ...

hsh_locate  {"word": "传承", "segment": "seg-a"}
  seg-a  100

hsh_extract {"segment": "seg-a", "start": 100, "mode": "after", "until": "。"}
  传承发展也面临挑战，怎么激发活力？这并不是简单地改头换面，
  要保留住真正的内涵，同时提升各方面的服务。
```

---

## Tools

### `hsh_index`

Encode a block of text into the session's index.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `text` | string | yes | The text to index, verbatim |
| `label` | string | no | Human label for the segment, e.g. `early-chat` |

Returns the segment id, word count and character count. The text itself is stored on disk next to the
codes; nothing is added to the conversation.

Segments are cheap: 100 words takes about 50 ms with postprocessing on. Use it when the user asks to
index something, or before searching content that is not indexed yet.

### `hsh_search`

Stage 1. Return the most similar indexed **words**.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `queries` | string[] | yes | Query variants |
| `k` | number | no | Candidate words to return (default `defaultK`) |
| `n` | number | no | Repetitions per variant (default `defaultN`) |
| `segment` | string | no | Restrict to one segment |

Each result carries `word`, `segmentId`, `codeHex`, `dist` and the `query` variant that matched. An
optional `note` explains a degraded run, for example reranking that fell back.

**Query variants matter.** One long phrase usually matches nothing because the index stores words. Pass
several short variants instead:

```jsonc
{"queries": ["非物质文化遗产", "遗产", "非遗", "传承"]}   // good
{"queries": ["如何保护和传承非物质文化遗产"]}              // usually empty
```

### `hsh_locate`

Stage 2. Find every occurrence of one exact word.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `word` | string | yes | Exact string as returned by `hsh_search` |
| `segment` | string | no | Restrict to one segment |

Matching uses the word plus its 52-bit semantic code: the code is the fingerprint, the string rules out
collisions. Returns `hits` with `segmentId`, `start`, `end` and a `count`.

### `hsh_extract`

Stage 3. Read text around a located offset. The extraction rule is entirely the caller's.

| Parameter | Type | Required | Description |
|---|---|---|---|
| `segment` | string | yes | Segment id from `hsh_locate` |
| `start` | number | yes | Character offset from `hsh_locate` |
| `mode` | `after` \| `before` \| `around` | no | Direction (default `after`) |
| `before` | number | no | Characters before the offset, `around` mode |
| `after` | number | no | Characters after the offset (default 300) |
| `until` | string | no | Stop at the first occurrence, inclusive. Default `。` |
| `useRegex` | boolean | no | Treat `until` as a regular expression |

**The default delimiter is the Chinese full stop `。` only.** It deliberately does not treat `？` or `！`
as sentence ends: a passage like `传承发展也面临挑战，怎么激发活力？这并不是简单地改头换面……` is one
thought, and splitting at the question mark loses it. Pass `until: "[。！？]"` with `useRegex: true` if
you really do want to stop at any sentence mark.

### `hsh_stats`

Segment ids, word counts, character counts and total disk usage for this session.

### `hsh_clear`

Delete this session's index. Conversation history is untouched.

### `hsh_doctor`

Read-only environment report: which engine is active and why, whether Python and its packages
are present, whether a semantic model was found, whether the profile registers the plugin,
whether compaction was taken over, how large the session index is, and the next concrete step.
Use it before suggesting any fix. Also available as the `/hsh-doctor` slash command and as a
button in the panel.

### `hsh_models`

List embedding models discovered on this machine, with approximate size, path, and which one is in
use. Use it when the user asks which model is being used, or after a model path fails to load.

### `hsh_diag`

Host-side diagnosis of the settings channel: whether the settings and config editor services are
mounted, whether this plugin has an entry with a resolvable `Config` schema, the shape and ids of
`settings.describe()`, which compaction backend is mounted, and what the last summarisation attempt
did. Reach for it when a settings write is rejected or a compaction did not index.

---

## Slash commands

| Command | Effect |
|---|---|
| `/hsh-encode` | Compact now and index the region. Reports the segment count afterwards, or explains that another backend owns compaction |
| `/hsh-stats` | Print segment count, words, characters and disk usage |
| `/hsh-clear` | Clear this session's index |
| `/hsh-mode hsh\|off` | Switch ownership and immediately run one threshold check |

`/hsh-mode` output distinguishes the two outcomes explicitly:

```text
已启用：本插件接管压缩；已达阈值，已立刻压缩一次
已关闭：交回官方压缩；未达阈值，暂不压缩
```

Slash commands can only be dispatched from the composer. The sidebar panel therefore copies the
command line to the clipboard for manual pasting, except for per-conversation actions, which it runs
through the command channel directly.

---

### `/hsh-engine`

Switch the encoding engine: `/hsh-engine auto|semantic|lexical`. Without an argument it prints the
effective engine, the semantic encoder state, and the reason (for example "no Python interpreter
found").

**Semantic** mode needs Python 3.10+ and a local embedding model; **lightweight** mode is pure JS,
zero dependencies, and takes milliseconds — it matches literal and near-identical wording but not
synonyms. `auto` upgrades to semantic as soon as it becomes available.

## The panel

**Context Keeper** in the left sidebar:

- **Conversations** — grouped by workspace with real titles; each row offers **Compact & index** and
  **Storage used**
- **Common actions** — copy any of the three commands
- **Settings** — switch, retrieval optimisation, candidate count, reranking
- **Advanced** — sampling width, semantic model directory, index location, diagnostics

Settings changed in the panel apply immediately; no reload needed.

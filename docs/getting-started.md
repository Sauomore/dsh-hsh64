# Getting started

[简体中文](getting-started.zh.md) · **English**

This guide takes you from zero to a working index you can query. Budget about ten minutes, most of
it waiting for the first model load.

## 1. Requirements

| Requirement | Notes |
|---|---|
| DeepSeek Harness | 0.2.0 or newer |
| Python | 3.10+; the plugin probes for an interpreter, see below |
| Python packages | `numpy`, `scikit-learn`, `jieba`, `sentence-transformers` |
| Embedding model | A local sentence-transformers directory; auto-discovered if you leave the setting empty |

The plugin runs its encoder in a **separate Python process** (the "sidecar"), not inside the host.
Python is located by probing, in this order:

1. the `pythonPath` setting, if set
2. `DSH_HSH64_PYTHON`
3. `PYTHON`
4. `python`, `python3`, `py`

An absolute path must exist and must actually run `import sys`; a bare name must do the same. If all
candidates fail, the plugin reports every candidate it tried instead of crashing the host.

## 2. Install

Any one of these. The Add plugin wizard is the least error-prone.

```sh
# Add plugin wizard: search dsh-hsh64, click Install

# or the CLI
dsh plugin --profile desktop add dsh-hsh64

# or from source
git clone git@github.com:Sauomore/dsh-hsh64.git
cd dsh-hsh64 && npm install
dsh plugin --profile desktop add /absolute/path/to/dsh-hsh64
```

## 3. Add the profile row

**Do not skip this step.** The settings service can only write configuration for an entry that exists
in the profile patch document. This is the single most common reason settings appear to be rejected.

Append to `~/.dsh/profiles/desktop/cordis.patch.yml`:

```yaml
- id: hsh64
  name: dsh-hsh64
  config:
    mode: hsh
```

- `id` must equal the plugin's own row id: `hsh64`.
- The same id is the settings namespace key.
- Only **volatile** fields become editable in the UI: `mode`, `postproc`, `defaultN`, `defaultK`,
  `sampleBits`, `rerank`, `rerankModel`, `rerankTopM`, `embedModelPath`. Other fields need a reload.

Verify the file parses before restarting:

```sh
python -c "import yaml,io;print(len(yaml.safe_load(io.open('$HOME/.dsh/profiles/desktop/cordis.patch.yml',encoding='utf-8'))))"
```

## 4. Let the plugin own compaction

This plugin is a compaction backend. The official backend and this one cannot both be mounted — one
context has exactly one `ctx.compaction`. Disable the official one so this plugin can take over:

```yaml
- id: compaction-basic
  name: "@deepseek-ai/dsh-compaction-basic"
  disabled: true
```

If you would rather not disable it, the plugin still works, but it will never be the backend, so
compaction will not write any index. It reports that explicitly instead of pretending to succeed.

## 5. Restart

Restart DeepSeek Harness (not just a page refresh): the host has to re-read the profile and load the
plugin's new code.

## 6. First compaction

Three ways, pick one:

- **Panel** — open **Context Keeper**, find a conversation, press **Compact & index**.
- **Command** — type `/hsh-encode` in the current conversation.
- **Automatic** — keep chatting; when history passes the official threshold, compaction runs and the
  index is written as part of it.

A successful manual run reports how many segments the session now has. A run that only summarized
(someone else owns compaction) says so, and names the profile change needed.

## 7. Verify

```text
/hsh-stats          → segment count, words, characters, disk usage
```

Ask the agent to run `hsh_models` to confirm which embedding model is in use:

```text
hsh_models
  Discovered 3 semantic models, in use: F:\models\bge-large-zh-v1.5
  2483 MB   bge-large-zh-v1.5    F:\models\bge-large-zh-v1.5
  ...
```

If you want a round-trip test without waiting for compaction, ask the agent to index a paragraph with
`hsh_index`, then search for a word from it.

## Where files go

| Item | Default location | Setting |
|---|---|---|
| Index segments | `<host working dir>/.hsh/<session>/<segment>/` | `indexDir` |
| Encoder cache | `~/.dsh/hsh64/codec.npz` | `codecPath` |
| Sidecar | spawned on demand, one process per plugin instance | — |

Index files are `text.txt` (the original passage), `words.jsonl` (one record per word: position,
64-bit code) and `manifest.json`.

## Disabling and uninstalling

- To stop indexing but keep official compaction: set the switch to **Disabled**. The plugin stays
  loaded, passes summarization straight through to the official implementation, and writes no index.
- To stop compaction entirely: `mode: off` with the official backend disabled means nothing compacts
  at all. Long conversations can then overflow. The panel warns about this.
- To remove: `dsh plugin --profile desktop remove dsh-hsh64`, then delete the `.hsh` directory if you
  do not want to keep the index.

## Next

- [Configuration](configuration.md) — every setting and what it changes
- [Tools and commands](tools.md) — the retrieval workflow in detail
- [Troubleshooting](troubleshooting.md) — when a write or a compaction is refused

# Troubleshooting

[简体中文](troubleshooting.zh.md) · **English**

Every entry here is a failure this plugin has actually produced during development, with the cause that
turned out to be real rather than the one that seemed plausible.

## First, collect facts

Before guessing, get evidence:

| Question | Command |
|---|---|
| Is the plugin's settings channel writable? | `hsh_diag` |
| Which compaction backend is live? | `hsh_diag` → `compactionIsOurs` |
| Did the last summarisation attempt index? | `hsh_diag` → `lastCompaction` |
| Is anything indexed at all? | `/hsh-stats` |
| Which embedding model loaded, from where? | `hsh_models` |
| What does the panel think is wrong? | 高级设置 → diagnostics row |

---

## Installation and loading

### The plugin does not appear at all

Check, in order:

1. The package is installed: `ls ~/.dsh/profiles/desktop/node_modules/dsh-hsh64`
2. The profile lists it in `dsh.profile.bundles`
3. The profile patch has the `hsh64` row
4. Restart the host, not just the page

### The sidebar entry is missing but tools work

The host half loaded and the browser half did not. Verify `package.json` has both halves:

```jsonc
{
  "exports": { ".": "./lib/index.js", "./client": "./lib/client.js" },
  "dsh": { "client": { "platform": "web", "inject": [] } }
}
```

If the bundle is present and still does not load, it is usually syntax: run `node --check lib/client.js`.
A malformed client bundle fails silently — the host keeps working and only the panel disappears.

### `Cannot find package '@deepseek-ai/...'`

The plugin's peer dependencies are provided by the host. If an old copy was installed into
`profile/node_modules`, Node may resolve that instead. Remove any stray `@deepseek-ai/*` directories
from the profile and reinstall.

---

## Settings

### `[settings/rejected] No configurable plugin entry "hsh64"`

Two causes produce this identical message.

**A. The profile row is missing.** The settings service resolves entries through
`configEditor.entries()` and throws for anything it does not find there. Add the row:

```yaml
- id: hsh64
  name: dsh-hsh64
  config:
    mode: hsh
```

**B. The module's `Config` never reached the runtime.** A module with an `export default` loses its
named exports: the loader prefers the default export, so `runtime.Config` is `undefined` and the
settings form has no schema. Check with `hsh_diag`:

```json
{ "hasConfigSchema": false }   // bad
{ "hasConfigSchema": true }    // good
```

Fix by exporting named only: `name`, `inject`, `apply`, `Config`.

### A setting is visible but every save is refused

Fields that are not declared **volatile** never enter the settings schema, so there is nothing to
write. Volatile fields are declared like this:

```js
defaultK: Schema.natural().default(10).volatile()
```

At runtime a volatile field is a `Volatile<T>` reference, not a plain value — read it through a helper
that handles both:

```js
function live(ref, fallback) {
  if (ref && typeof ref.get === 'function') return ref.get() ?? fallback
  return ref ?? fallback
}
```

Comparing a reference against a literal (`cfg.mode === 'summary'`) is always false and fails silently.

### A save is refused even though the field is volatile

The value is pinned by a higher-priority layer (home patch or a command-line overlay). The settings
service refuses writes that would be overridden. Remove it from the overlay, or accept that this field
is managed outside the UI.

---

## Compaction

### Compaction succeeds but `hsh_stats` is empty

Another backend owns `ctx.compaction`. Confirm with `hsh_diag`:

```json
{ "compactionMounted": true, "compactionIsOurs": false }
```

Disable the official backend in the profile:

```yaml
- id: compaction-basic
  name: "@deepseek-ai/dsh-compaction-basic"
  disabled: true
```

Then restart. If `compactionIsOurs` is still false, something else provides the service — check the
plugin list for another compaction backend.

### `manual compaction could not produce a smaller summary`

The official implementation requires the framed summary to be smaller than the shadowed content. Two
ways to hit it:

- **The region is short.** Compacting a fresh conversation is meaningless; the summary is longer than
  what it replaces. Use a conversation with real history.
- **The pointer is long.** An early version appended ~300 tokens of instructions to the summary, which
  was enough to fail the check. Keep the appended line to one sentence.

Regions under 3000 characters are skipped by design for the same reason.

### Compaction never triggers automatically

Automatic compaction needs pressure. If the conversation is short, nothing happens and that is
correct. Force one with `/hsh-encode` to confirm the path works.

---

## Model and encoder

### `找不到可用的嵌入模型` / `No usable embedding model`

Nothing qualified at the scanned locations. Each candidate directory must contain `config.json` **and**
a weight file. Point the plugin at a good one:

1. Run `hsh_models` to see what was discovered
2. Set `embedModelPath` to a directory from that list
3. Or set `DSH_HSH64_MODEL_DIRS` and restart

Common causes: the directory holds only a tokenizer, the weights are still downloading (`.incomplete`),
or a HuggingFace cache entry that has not been materialised.

### First call takes 10–50 seconds

The embedding model is loading. After `READY` the sidecar warms it in the background, so the penalty
only lands if a tool is called within a few seconds of plugin start. Subsequent calls are tens of
milliseconds.

### Wrong interpreter / `spawn ... ENOENT`

The probe trusts real executables only, but environment variables can still point at something odd —
`PYTHON` is sometimes set to `pythonw.exe`, which exists but cannot be spawned usefully in this
context. Set `pythonPath` to an explicit interpreter, or unset `PYTHON`.

Note that a missing executable used to kill the whole host: a child process emits only `error` in that
case, and without a listener it becomes an uncaught exception. The sidecar attaches one; if you fork
this code, keep it.

---

## Reranking

### Rerank is on but results look unchanged

Check the note on the search output. Three states are possible:

| Output | Meaning |
|---|---|
| `已精排，保留前 N 条` | Working |
| `精排未生效：未配置精排模型…` | `rerankModel` is empty |
| `精排未生效：精排模型目录不存在…` | Path is wrong |

Nothing degrades silently; if you see no note at all, `rerank` itself is off.

---

## Panel

### Conversation list is empty

The remote namespaces (`remote.session`, `remote.commands`) are reached through optional injection.
Three things can go wrong:

1. **Resolved too early.** The panel polls for about eleven seconds after mount. If it is still empty,
   the namespace never arrived.
2. **Namespace name.** Some builds expose `remote.session`, others only `remote` — the resolver tries
   four paths and records which failed.
3. **No permission.** A non-owner client may be filtered out of the list entirely.

The 高级设置 diagnostics row prints the injection results and the resolver candidates.

### Titles are repeated workspace names

Session titles come from projections, not from the list call. If every row shows the folder name, the
projection returned no title and the fallback (durable title → project basename → session id) fired.
This is cosmetic; the actions still target the right session.

---

## Updating

### `EPERM: operation not permitted, rename ... dsh-hsh64`

On Windows the plugin directory cannot be renamed while a process runs from inside it — usually the
sidecar: `python ...\dsh-hsh64\python\server.py`. Stop the host (or kill that Python process), then run
the update again. If the directory was already deleted by a failed update, run the install again; the
package manager recreates it.

### Existing index returns nothing after an update

Codes depend on the encoder. If the encoder was refitted against a different model, or an old version
wrote codes with unstable disambiguation bytes, clear and re-index:

```text
/hsh-clear
/hsh-encode
```

This is expected after changing `embedModelPath`.

# Changelog

## 1.0.5

**Compatibility fix for DSH 0.3.0.** `@deepseek-ai/dsh-commands` no longer exports the
`./brand` subpath, so loading this plugin on 0.3.0 failed with
`ERR_PACKAGE_PATH_NOT_EXPORTED` and the whole plugin stayed unloaded.

`CommandDefinitionId` is still exported from the package root
(`packages/interaction/commands/src/index.ts` re-exports it from `brand.ts`), while older
0.2.x releases only exposed `./brand`. The plugin now resolves either shape at load time:

- `lib/index.js`: dynamic `import('@deepseek-ai/dsh-commands')`, falling back to an identity
  function when the host does not export it (the branded value is a type-level concept; the
  runtime export is literally `return id`)

Checked the rest of the plugin's `@deepseek-ai/*` imports against the installed
0.3.0-rc.1 exports: `dsh-tools` and `dsh-compaction-basic` are still fine.

## 1.0.4

**Security fix.** Segment ids were joined into file paths without validation, so a segment
id containing `..` or an absolute path could read outside the session's index directory.
Reported by @polang233 in `polang233/dsh-plugin-index#1021`.

The `segment` argument to `hsh_extract` is chosen by the model, not by the user. A prompt
injection inside indexed text was therefore enough to point extraction at another path —
reading another conversation's shadowed original, or any reachable `<dir>/text.txt`. The
write side had the same shape: `hsh_index`'s `label` went straight into a directory name.

- `lib/store.js`: `assertSafeId()` rejects path separators, control characters including
  NUL, drive prefixes, `.`/`..`, trailing dots or spaces, and ids over 128 chars. It
  deliberately does **not** reject non-ASCII: indexes already on disk contain ids like
  `news-传承-mx88q38j`, and the first version of this fix used an ASCII whitelist, which made
  those segments unreadable while `loadAll` skipped them silently - a quieter failure than
  the bug itself. Found by loading the real index in the running profile, not by the tests.
- `lib/store.js`: `childPath()` resolves the result and requires it to stay inside the
  session directory (defence in depth, in case the character rules are ever relaxed).
- `lib/store.js`: `loadSegment()` now requires a `manifest.json` whose `sessionId` and
  `segmentId` match the request. A segment id from another session is rejected even if it
  exists on disk.
- `lib/index.js`: `hsh_index` strips anything outside the safe charset from `label` before
  building the segment id.
- `lib/index.js`: `hsh_extract` turns a rejected segment into an actionable message
  ("run hsh_search then hsh_locate first") instead of leaking a raw ENOENT.

New suite `scripts/verify-path-safety.mjs`, 47 assertions: dot segments, absolute paths,
both separators, drive prefixes, NUL, trailing dot or space, empty and 200-char ids,
cross-session reads, forged manifests, missing manifests, and the write side - plus 7
assertions that non-ASCII ids still load, because getting that wrong is how this fix first
shipped broken. Wired into `verify:all` and `prepublishOnly`.

Checked against the real index in the running profile as well: 5 segments across 2 sessions,
including the two Chinese-id segments the first attempt had hidden, all load.

Total assertions: 163 → 210.

## 1.0.3

The settings panel was seven rows in implementation order. Reorganised around what people
actually change.

- **Four groups instead of one list.** 插件行为 / 编码引擎 / 检索质量 / 精排 — each with a
  one-line note about what the group decides, so a setting did not have to be understood in
  isolation.
- **Rerank settings only appear when rerank is on.** The model directory and the keep-count
  are two rows that do nothing until the switch above them is flipped; showing them
  permanently made the panel look longer than it is.
- **No more layout jitter.** The "保存中" indicator used to appear and disappear inside the
  control column, shifting every row sideways on each save. It now occupies a fixed 52 px
  slot whether or not it is showing.
- **The model-directory field no longer eats the row.** It was 420 px wide with the label
  squeezed beside it; capped at 280 px.
- **Diagnostics are folded away.** The remote-injection log and probe dump used to render
  inline in the advanced section, where it read as a warning to anyone not debugging. Now
  behind a collapsed "诊断信息" toggle.

No behaviour changes: same settings, same keys, same save path. 163 assertions still pass.

## 1.0.2

Visual identity, because a plugin with no image reads like a script.

- **Logo** (`docs/logo.svg`): the icon shape from the sketch — one bar over two cells —
  filled with three gradients and a gloss layer. Holds up on light and dark backgrounds
  and stays legible down to 22 px.
- **Header image** (`docs/social-preview.png`, 2560x1280 @2x): it explains rather than
  decorates — the three retrieval steps on the left, a fingerprint index on the right, an
  example of the one-line pointer that actually stays in the conversation, and the three
  engines with their costs. Built as HTML and rendered headless, so it can be regenerated
  when the numbers change.
- **README top** now follows the shape other plugin repos use: header image, title,
  language switch, then npm version / downloads / stars / license / dshfind badges.
- Images stay out of the npm package (the README references `raw.githubusercontent`), so
  the install stays 0.5 MB.

No behaviour changes.

## 1.0.1

Installing the plugin was pulling 315 MB of things nobody asked for.

Measured in a clean directory with `npm i dsh-hsh64`: 315 MB total, of which 293 MB was
`onnxruntime-node` (declared as an optional dependency, and npm installs those by
default), 12 MB was `@node-rs/jieba` (declared during an experiment and never imported
anywhere), and the rest was peer dependencies that the host already provides.

`npm i dsh-hsh64` is now **0.5 MB** and takes 1.5 seconds. Three changes:

- `onnxruntime-node` is no longer an optional dependency. Semantic search is opt-in: run
  `npm i onnxruntime-node` in the profile directory. Somebody who only wants literal
  matching never pays 300 MB for it.
- `@node-rs/jieba` is gone. The native engine uses `Intl.Segmenter`; nothing imported it.
- The `@deepseek-ai/*` peer dependencies are marked optional, so npm stops trying to
  install host-provided packages from the registry.

When the runtime is missing, the backend now says so with the command to fix it instead of
just "not available".

Verified on the clean install: the 0.5 MB copy encodes and queries with the zero-dependency
engine, reports the missing runtime gracefully rather than throwing at load time, ships the
pre-fitted codec, and every module imports.

## 1.0.0

The first release where the plugin works for everyone, out of the box.

### What it does

Long conversations lose their early history to compaction. This plugin encodes the
shadowed text into a local 64-bit word index on disk and leaves one pointer line in the
conversation. Retrieval happens in three steps — search returns candidate words, locate
returns character offsets, extract returns the original sentences — so nothing large ever
re-enters the context.

### Three engines, picked automatically

| Engine | Needs | Literal | Synonyms |
|---|---|---|---|
| Native (ONNX in Node) | `onnxruntime-node` + a 23 MB model | yes | yes |
| Python (ONNX or torch) | Python 3.10+, packages, model | yes | yes |
| Lightweight | nothing at all | yes | no |

The lightweight engine hashes character n-grams into the same 64-bit layout, so the index
format, search, locate and extract are shared. Each segment records the engine that
produced it and search never compares across engines.

### Highlights

- **Zero-dependency mode.** Install the plugin and literal search works immediately.
- **Semantic search without Python or torch.** `lib/native/` reimplements the whole
  pipeline in Node: `Intl.Segmenter` segmentation, a pure-JS BERT WordPiece tokenizer,
  `onnxruntime-node` inference, and a pure-JS PCA/ITQ projection. Verified bit-identical to
  the Python implementation (30 words bare and post-processed, 20 tokenizer cases).
- **23 MB model.** Dynamic int8 quantization of bge-small takes 90.5 MB to 22.9 MB, runs
  1.85x faster on CPU, and leaves retrieval recall@10 unchanged.
- **`/hsh-doctor`** reports what works, what is missing, and the next concrete step.
- **Code spaces.** Engines and model variants produce different codes; segments are tagged
  and never mixed.

### Fixed

- `/hsh-clear` used a hardcoded session id, so it reported success while leaving the real
  index on disk.
- Codec caches were a single file, so switching models projected embeddings through the
  wrong basis — codes looked valid and retrieved nothing. Now keyed by dimension.
- Config construction crashed the whole module when `schemastery` lacked `volatile()`.
- `greedy_flip_optimize` relied on numpy's unstable sort, which cannot be reproduced
  outside numpy; both sides now sort stably.
- The doctor suggested installing things that were already working.

### Verification

208 assertions. Where a claim is checkable against an independent implementation, it is
checked against one rather than eyeballed:

| Suite | Assertions | What it covers |
|---|---|---|
| codec | 22 | 64-bit layout, stable absolute bytes |
| engine | 22 | engine selection, graceful degradation |
| e2e | 9 | store → search → locate → extract |
| doctor | 10 | report content in broken and working environments |
| native | 27 | backend assembly, Encoder integration |
| codespace | 11 | engine + model-variant separation |
| native math | 11 | PCA/ITQ **bit-identical** to the Python implementation |
| tokenizer | 20 | token ids **identical** to HuggingFace, incl. emoji and truncation |
| native e2e | 16 | full Node pipeline vs Python reference |
| installed copy | 15 | the copy in `node_modules`, not the repository |
| sidecar integration | 16 | real Python sidecar, real model, real retrieval |
| host smoke | 29 | real host package versions, `apply()` registers all tools |

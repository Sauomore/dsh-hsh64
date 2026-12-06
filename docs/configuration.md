# Configuration

[简体中文](configuration.zh.md) · **English**

Every setting below lives in the plugin's config section. Fields marked **volatile** apply
immediately; the rest need a plugin reload.

Configuration is stored by the settings service in the profile's `cordis.patch.yml`, under the
`hsh64` entry. That entry must exist before anything can be written — see
[Getting started](getting-started.md#3-add-the-profile-row).

## Encoding engine

`engine`: `auto` / `semantic` / `lexical`, default `auto`.

| Value | Behaviour |
|---|---|
| `auto` | Probe the semantic encoder in the background; use it if ready within 6 s, otherwise use the lightweight engine for this call and upgrade later |
| `semantic` | Force semantic; a missing Python or model is an error, never a silent downgrade |
| `lexical` | Force the zero-dependency engine: pure JS, ~2 ms per segment, no synonym matching |

Codes from the two engines are not comparable, so every segment records the engine that produced it;
search only compares segments from the same engine and reports how many were skipped. Measured on a
3,700-character Chinese document with 8 synonym pairs: lightweight reaches 100% literal recall and 0%
synonym recall; semantic reaches 100% literal and 75% synonym.

### Quantised models

The native backend looks for models in this order: `model-int8-all.onnx`,
`model-int8.onnx`, `model.onnx`. Prefer int8 when available.

Dynamic quantization on bge-small-zh: 90.5 MB -> 22.9 MB, 1.85x faster on CPU, drift of
1.2 bits out of 52, retrieval recall@10 unchanged. The 4x comes from also quantising the
embedding table (`Gather`); quantising `MatMul` alone only reaches 1.7x, because the
embedding table is nearly half the model.

Since int8 and fp32 codes differ slightly, they are separate code spaces: a segment
records its model variant and search never compares across variants.

To produce one: `python python/export_onnx.py --model <dir> --quantize`.

### Native backend

The native backend (`lib/native/`) runs the whole semantic pipeline inside Node:
`Intl.Segmenter` for segmentation, a pure-JS BERT WordPiece tokenizer,
`onnxruntime-node` for inference, and a pure-JS port of the PCA/ITQ projection that
is bit-identical to the Python implementation.

It takes precedence over the Python path when available. Requirements: the optional
dependency `onnxruntime-node` plus a model directory containing `model.onnx` and
`tokenizer.json`. A pre-fitted codec ships in `data/codec-bge-small-d512.json`, so no
Python is needed to bootstrap.

Native, Python-semantic and lightweight engines are separate code spaces. Segments
record their engine and search only compares within one space.

### Semantic backend

`DSH_HSH64_BACKEND` chooses how embeddings are produced:

| Value | Behaviour |
|---|---|
| `auto` (default) | Use ONNX when `onnxruntime` is importable and a model directory has `model.onnx`; otherwise fall back to torch |
| `onnx` | Require ONNX; fails loudly instead of silently degrading |
| `torch` | Require sentence-transformers |

The ONNX path needs `pip install onnxruntime` plus `model.onnx` in the model directory
(see `python/export_onnx.py`). It is roughly 40x smaller than the torch path and starts
in under a second: 50 MB of runtime + a 91 MB model, against 4.4 GB + 2.4 GB.

Codec caches are keyed by embedding dimension (`codec-d512.npz`, `codec-d1024.npz`), so
switching backends neither invalidates the other cache nor forces a refit. This matters
because the codec projects N-dimensional embeddings down to 52 bits - an old codec used
with a different model would produce codes that look valid and search nothing.

## Persistence and layers

Values resolve in this order (later wins):

1. schema defaults declared in the plugin
2. the profile's `cordis.patch.yml` entry for `hsh64`
3. home patch and command-line overlays

A settings write that a higher layer would override is refused by design. If you keep `mode` in a
command-line overlay, editing it in the UI will be rejected — that is the documented behaviour, not a
bug.

## Overview

| Setting | Type | Default | Volatile | Purpose |
|---|---|---|---|---|
| `mode` | `hsh` \| `off` | `hsh` | yes | Who owns compaction |
| `postproc` | boolean | `true` | yes | In-segment code optimisation at ingest |
| `postprocPosK` | natural | `10` | no | Teacher neighbours used by postproc |
| `postprocIters` | natural | `10` | no | Greedy flip rounds |
| `defaultN` | natural | `3` | yes | Repeat count per query variant |
| `defaultK` | natural | `10` | yes | Candidate words returned |
| `sampleBits` | natural | `40` | yes | Bits sampled from the 52-bit code |
| `rerank` | boolean | `false` | yes | Enable CrossEncoder reranking |
| `rerankModel` | string | `""` | yes | Reranker directory |
| `rerankTopM` | natural | `5` | yes | Results kept after reranking |
| `embedModelPath` | string | `""` | yes | Embedding model directory; empty = discover |
| `embedModel` | enum | `bge-large-zh-v1.5` | no | Legacy model name |
| `indexDir` | string | `.hsh` | no | Index root, relative to host cwd |
| `vocabPath` | string | provider default | no | Vocabulary used to fit the codec |
| `codecPath` | string | `~/.dsh/hsh64/codec.npz` | no | Encoder cache |
| `pythonPath` | string | `""` | no | Interpreter override |
| `debug` | boolean | `false` | no | Verbose host logging |

## The switch

Two states, no third meaning:

**Enabled (`hsh`)** — this plugin is the compaction backend. Compaction summarises through the
official implementation, then encodes the compacted region into the local index and appends a pointer
line to the summary.

**Disabled (`off`)** — summarisation passes straight through to the official implementation. The
engine stays mounted, so the switch is immediate, but nothing is indexed.

Both directions run one `compactIfNeeded(pressure)` after the value is persisted. If the context is
already past the official threshold, it compacts immediately and says so; otherwise it reports that
no compaction was needed.

Why this matters: while enabled, the official backend is disabled in the profile, so handing
compaction back without a threshold check could leave an over-budget context with no compaction at
all.

## Retrieval quality

### `postproc`

At ingest, each word's code is optimised against its nearest neighbours inside the segment: teacher
top-K neighbours, then greedy bit flips. Recall goes from roughly 0.35 to 0.80 for 52-bit codes at the
cost of a few extra seconds per segment. Leave it on unless you are indexing enormous volumes and
accuracy does not matter.

### `defaultK` and `defaultN`

`defaultK` is how many candidate words `hsh_search` returns. Too small and the answer is not in the
list; too large and the agent pays context for noise. 10 is a good default.

`defaultN` repeats each query variant with a fresh random bit subset. More repetitions raise recall
at the cost of more comparisons.

### `sampleBits`

Each comparison uses a random subset of the 52 semantic bits rather than all of them, so a single
miss does not dominate. 40 is the default. Lower values are noisier per comparison and rely more on
`defaultN`; higher values approach exact matching.

## Reranking

Fingerprint retrieval measures similarity between word-level codes. A reranker measures the query
against the **original passage**. It is more accurate and slower.

- `rerank` — turn the stage on.
- `rerankModel` — directory of a CrossEncoder model. Nothing is bundled; supply your own, for example
  a local copy of `BAAI/bge-reranker-base` or `bge-reranker-v2-m3`.
- `rerankTopM` — how many results survive reranking.

Degradation is explicit, never silent:

| Situation | Behaviour |
|---|---|
| `rerank` on, no model path | Falls back to fingerprint order; search output carries a note; the panel shows a warning |
| Model directory missing | Same fallback, message names the path |
| Model fails to load | Same fallback, message carries the loader error |

The sidecar loads the model lazily on first use, caches it per resolved path, and keeps it resident.

## Semantic model

`embedModelPath` points at a sentence-transformers directory. Leave it empty and the plugin
discovers one:

1. `DSH_HSH64_MODEL_DIRS` — extra roots, separated by `;` (or the platform path separator)
2. `F:\hsh64_models`
3. `~/.dsh/hsh64/models`
4. `~/.cache/huggingface/hub`, including `models--*/snapshots/*`
5. the built-in known paths

A directory qualifies only if it contains `config.json` **and** real weights (`.safetensors`, `.bin`
or `.onnx`). Among the candidates the **largest** is chosen, on the assumption that the largest local
model is the most accurate one you already have.

After the codec is ready, if the setting was empty, the host writes the resolved path back into
settings so the field shows what is actually in use. `hsh_models` prints the same list on demand.

There is no CPU/GPU switch: CUDA is used when available and the plugin falls back to CPU otherwise.

> Changing the embedding model invalidates existing indexes. The codec (PCA + ITQ) is fitted against
> one model's vector space, so codes from another model are not comparable. Clear the index and
> re-index after switching.

## Paths and process

- `indexDir` — relative to the host's working directory, not your project directory. On a desktop
  install this is usually the profile directory.
- `codecPath` — the fitted encoder. Fitting takes about 20 seconds the first time and is then reused.
- `vocabPath` — vocabulary used only when fitting the codec for the first time.
- `pythonPath` — leave empty to probe; set it to the absolute path of an interpreter when the probe
  picks the wrong one (a common cause is `PYTHON` pointing at `pythonw.exe`).

## Debugging

`debug: true` adds host log lines. For a structured view, ask the agent to run `hsh_diag`, which
reports whether the settings channel is writable, which compaction backend is mounted, and what the
last summarisation attempt did — including the region size and whether it indexed.

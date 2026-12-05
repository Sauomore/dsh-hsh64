# Architecture

[简体中文](architecture.zh.md) · **English**

How the parts fit, and why each choice was made. Read this if you are modifying the plugin or
debugging something the other documents do not explain.

## Components

```text
┌─────────────────────── DeepSeek Harness host (Node) ───────────────────────┐
│                                                                            │
│  dsh-hsh64 host half (lib/index.js)                                        │
│    ├── eight tools, four commands                                          │
│    ├── Config schema (volatile fields editable through settings)           │
│    └── compaction engine mount (lib/compaction.js)                         │
│               │                                                            │
│               ├── Store (lib/store.js) ──► .hsh/<session>/<segment>/       │
│               └── Sidecar (lib/sidecar.js) ── stdio ──┐                    │
│                                                        │                   │
│  browser half (lib/client.js)                          │                   │
│    └── sidebar panel: conversations, settings, diag    │                   │
└────────────────────────────────────────────────────────┼───────────────────┘
                                                         │
                                          ┌──────────────▼──────────────┐
                                          │ Python sidecar (server.py)  │
                                          │   hsh_codec.py              │
                                          │   ├── jieba POS → feat bits │
                                          │   ├── sentence-transformers │
                                          │   ├── PCA + ITQ → 52 bits   │
                                          │   └── postprocess flips     │
                                          └─────────────────────────────┘
```

The encoder runs in its own process so a model load, a CUDA initialisation or a crash cannot stall or
kill the host. The sidecar speaks newline-delimited JSON over stdio and prints a single `READY <port>`
line when listening; the Node side reads that line to learn the port.

## The 64-bit code

```text
 63      60 59                                 8 7        0
┌──────────┬────────────────────────────────────┬──────────┐
│ feat (4) │ sim (52)                           │ abs (8)  │
└──────────┴────────────────────────────────────┴──────────┘
```

- **feat (4 bits)** — part of speech, mapped through a fixed table (noun, verb, adjective, numeral,
  quantifier, adverb, preposition, …). Encode words of different grammatical roles into different high
  nibbles, which separates `的` from `的` in a different sense cheaply.
- **sim (52 bits)** — the semantic fingerprint. A sentence-embedding vector (1024 dims for
  bge-large-zh-v1.5) is reduced by PCA to 52 dims, rotated by ITQ, then signed.
- **abs (8 bits)** — a probe byte for disambiguation inside a bucket. It is **not** used during
  retrieval. Assignment is per `(bucket, word)` and cached, so every occurrence of a word in a segment
  gets the same code — the first version incremented it per occurrence, which made the same word
  produce different codes and silently broke exact scan.

## Encoding at ingest

1. Split with jieba, keeping POS tags and character offsets.
2. Embed each sentence, project to 52 bits.
3. Postprocess (optional): for each word, take its `postprocPosK` nearest neighbours inside the same
   segment, then greedily flip bits to move the word closer to the teacher set. Recall measured
   0.35 → 0.80 over 52-bit ITQ codes; cost is a few seconds per large segment.
4. Write `words.jsonl` — one record per word: `w`, `flag`, `feat`, `start`, `end`, `simHex`, `codeHex`.

## Querying

Queries go through the same encoder, giving the same 52-bit shape. Comparison is **asymmetric**: the
query uses its bare code, the index uses postprocessed codes. Distance is Hamming over a **random
subset** of `sampleBits` of the 52 semantic bits, repeated `defaultN` times per variant, with the best
score kept and results merged across variants.

Random subsets are a deliberate trade: a full 52-bit comparison is brittle when the query is a single
short word, while a random 40-bit comparison tolerates a few wrong bits at the cost of some noise, and
repetition recovers precision.

## Compaction takeover

`ctx.compaction` accepts exactly one implementation per context. This plugin subclasses the official
`BasicCompactionEngine` and overrides the single protected hook:

```js
async summarize(input, agent, signal) {
  const base = await super.summarize(input, agent, signal)   // official summary, unchanged
  if (mode !== 'hsh') return base                            // disabled: pass through
  const text = extractText(input)                            // the shadowed region
  if (text.length < 3000) return base                        // too small to be worth indexing
  await sidecar.encodeSegment(text)
  await store.writeSegment(sessionId, segmentId, { text, words })
  base.summary.push({ type: 'text', text: pointer })         // one short line
  return base
}
```

Two constraints shape this code.

**One backend.** The profile disables `compaction-basic` so this engine can mount. Whether the plugin
is enabled or disabled is decided inside `summarize`, not by mounting and unmounting — that is what
makes the switch instant.

**The summary must be smaller.** Before commit, the official implementation compares estimated tokens
of the framed summary against the shadowed route:

```js
if (framedSummaryTokenCount >= prepared.shadowedRouteTokenCount) throw
```

An early version appended six lines of English instructions (~300 tokens) to the summary, which was
enough to fail this check on small regions and abort the whole compaction. The pointer is now one
short Chinese line, and regions under 3000 characters are skipped entirely.

## Index layout

```text
.hsh/
  <session-id>/
    <segment-id>/
      text.txt        the original passage, UTF-8
      words.jsonl     one JSON record per word
      manifest.json   segment metadata: word count, char count, stats
```

The session id comes from the agent session; `hsh_stats` and `hsh_clear` operate on the current
session only, so indexing one conversation never leaks into another.

Disk cost is roughly 14–17× the source text (about 112 bytes per word). A 317-word passage produces
about 34 KB of `words.jsonl`,
because each word carries its own offsets and hex codes.

## Sidecar protocol

| Endpoint | Payload | Purpose |
|---|---|---|
| `GET /health` | — | Liveness, model name, codec readiness |
| `POST /codec_ensure` | `{path, vocab, model}` | Load or fit the codec; returns the resolved model path |
| `POST /encode_segment` | `{text, pos_k, iters, postproc}` | Encode a passage into per-word codes |
| `POST /encode_queries` | `{queries}` | Encode query variants |
| `POST /rerank` | `{model, queries, passages}` | Rerank passages; returns `ok:false` with guidance instead of throwing |
| `POST /models` | — | List discovered embedding models |
| `POST /shutdown` | — | Terminate |

Lifecycle: spawned on first use, `READY`-gated with a 90-second timeout, warmed in the background
after `READY` so the first tool call does not wait for a model load, and stopped when the plugin is
disposed.

Failure handling is explicit: an `error` listener is attached to the child as well as `exit`. A
missing executable emits only `error` and never `exit`; without a listener that becomes an uncaught
exception and kills the host process — which is exactly what happened once during development.

## Measured behaviour

| Operation | Time |
|---|---|
| Sidecar start | ~350 ms |
| Ready handshake | ~370 ms |
| Model load (first ever) | 11 s warm page cache, up to 50 s cold |
| Segment encode, warm | 36–51 ms per segment |
| Query encode | ~21 ms |
| Codec fit (first time) | ~20 s, then cached |

The 64-bit codes themselves cost about 8 bytes per word — roughly the UTF-8 size of a Chinese source.
The JSONL wrapper (hex strings and character offsets) is what dominates disk usage; that is still
exactly why the index never enters the conversation.

## Failure modes worth knowing

| Symptom | Cause |
|---|---|
| `No configurable plugin entry` | Entry absent from the profile patch, or `Config` not reachable from the module |
| Settings writes rejected | Fields were not declared volatile, or a higher layer pins the value |
| `could not produce a smaller summary` | Summary ≥ shadowed content; usually a very short region |
| Compaction runs but no index | Another backend owns `ctx.compaction` |
| Empty conversation list in the panel | Remote namespace not injected, or resolved before injection settled |
| Host crash on first tool call | Child process `error` event with no listener |

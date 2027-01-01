# lid.js — the language-ID worker (tinylid WASM wrapper)

[src/lid.js](../../src/lid.js) · 26 lines · worker-side classic script · Blob body
`threads.js + lid.js` · the archify component **lid**

**Job.** Run the spoken-language identifier `tinylid` in its own worker and WASM
instance: on `init`, load the tinylid model, read its language list and reply `ready`;
on `predict`, run tinylid on a 16 kHz clip and return the probability vector for all
classes. The page-side client (thresholds, speech filter, verdicts) lives in
[language.js](language.md).

**At a glance**

| | |
|---|---|
| Loaded as | prefix `threads.js` + this file as a Blob worker (created and owned by `language.lidBoot()`) |
| Messages handled | `init`, `predict` |
| Replies | `ready {langs, threads}`, `probs {id, probs}` |
| Globals | `ex` (WASM exports), `h` (tinylid model handle), `n` (number of languages) |
| Prelude used | `instantiate(m, "tinyasr")`, `mem()`, `str(p)`, `H`, `MEM` |
| Code-analysis | no findings; `lid.js` has no import edges (worker-side text) |

**Code-analysis context.** 26 lines and no import edges (worker text); no findings.

## Archify view

> **Language-ID worker — lid.js · tinylid**
> “Language-ID worker built from threads.js + lid.js. init instantiates the tinyasr WASM
> runtime, loads the tinylid model, and returns the language list and thread count.
> predict runs tinylid_predict or the parallel variant on a 16 kHz clip and returns {id,
> probs}. (src/lid.js:1-26)”

Archify connections: `language → lid` **engineWorker -> predict** · `lid → language`
ready / probs · `lid → helper` **spawn helpers too**.

## `init` branch

[lid.js:5-16](../../src/lid.js#L5-L16):

```js
ex = await instantiate(m, "tinyasr");          // threads.js — same wasm builds as recognition
const b = new Uint8Array(m.model), p = ex.tinylid_alloc(b.length);
mem().set(b, p);
h = ex.tinylid_load(p, b.length); ex.tinylid_dealloc(p, b.length);
if (H) ex.tinylid_set_parallel_for(h, ex.tinyasr_web_parallel_for(), 0, H + 1);
n = ex.tinylid_num_languages(h);
const langs = [];
for (let i = 0; i < n; i++) langs.push(str(ex.tinylid_language(h, i)));
postMessage({ type: "ready", langs, threads: H + 1 });
```

1. `instantiate(m, "tinyasr")` uses the same prelude (and the same `wasm`/`mt`/`threads`
   values from `language.lidBoot`) and creates **this worker's own** instance and
   possible helper pool. `H` is then this engine's helper count.
2. The model bytes (`m.model` — `/models/tinylid.bin`, already gunzipped by the page) are
   copied to WASM memory with `tinylid_alloc`; `tinylid_load(p, b.length)` returns the
   tinylid handle `h`; the buffer is freed. (The return of `tinylid_load` is not checked
   for 0 here.)
3. If threaded (`H > 0`) it registers the same parallel-for function for tinylid:
   `tinylid_set_parallel_for(h, ex.tinyasr_web_parallel_for(), 0, H + 1)`.
4. `n = tinylid_num_languages(h)`; for each index `i`, `tinylid_language(h, i)` returns a
   C string pointer, read with `str(...)` (from `threads.js`) to a language code.
5. Posts `{type:"ready", langs, threads: H + 1}`. `langs[i]` is the language of
   probability index `i`; `threads` is informational (the page only uses `langs`).

## `predict` branch

[lid.js:17-25](../../src/lid.js#L17-L25):

```js
const a = ex.tinylid_alloc(m.x.length * 4), o = ex.tinylid_alloc(n * 4);
new Float32Array(MEM.buffer, a, m.x.length).set(m.x);
const predict = H ? ex.tinylid_predict_parallel : ex.tinylid_predict;
const rc = predict(h, a, m.x.length, 16000, 0, o);
const probs = new Float32Array(MEM.buffer, o, n).slice();
ex.tinylid_dealloc(a, m.x.length * 4); ex.tinylid_dealloc(o, n * 4);
postMessage({ type: "probs", id: m.id, probs: rc === 0 ? probs : null });
```

- Input: `m.x` — a `Float32Array` of 16 kHz mono samples (it was transferred from the
  page; `language.detect` sends a fresh `sp.slice(0, sec * 16000)`).
- Allocates `len*4` bytes for the input and `n*4` bytes for the output vector; copies the
  input through a `Float32Array` view on `MEM.buffer`.
- Chooses `tinylid_predict_parallel` when `H > 0`, otherwise `tinylid_predict`; calls it
  as `predict(h, inputPtr, sampleCount, 16000, 0, outputPtr)`.
- Copies the output probabilities with `.slice()` (a new `Float32Array` not tied to WASM
  memory), deallocates both buffers, and posts
  `{type:"probs", id: m.id, probs: rc === 0 ? probs : null}`.
- `id` is the request number from `language.detect`; the page resolves the matching
  `lidWait[id]`.

## The tinylid WASM API used here

| call | used for |
|---|---|
| `tinylid_alloc(n)` / `tinylid_dealloc(p, n)` | allocate/free in WASM memory (separate namespace from `tinyasr_alloc`, same module memory) |
| `tinylid_load(ptr, len)` | load the tinylid model → handle `h` |
| `tinylid_set_parallel_for(h, ex.tinyasr_web_parallel_for(), 0, H + 1)` | enable the threaded path when `H > 0` |
| `tinylid_num_languages(h)` | number of classes `n` |
| `tinylid_language(h, i)` | C string pointer for the language name / class at index `i` |
| `tinylid_predict(h, samplesPtr, len, 16000, 0, outPtr)` | single-threaded prediction |
| `tinylid_predict_parallel(h, samplesPtr, len, 16000, 0, outPtr)` | threaded prediction (same signature) |

Both `tinyasr` and `tinylid` functions are in the same `tinyasr*.wasm` module
([threads.js](threads.md) instantiates it); the file comment says tinylid is "in
tinyasr's WebAssembly, its own instance and helpers here".

## Message flow

```mermaid
sequenceDiagram
    participant L as language.js (page)
    participant LW as lid.js (worker)

    L->>LW: init {wasm, model, mt, threads, helper}
    LW->>LW: instantiate → tinylid_load → languages
    LW-->>L: ready {langs, threads}
    L->>LW: predict {id, x}  (x.buffer transferred)
    LW->>LW: tinylid_predict[_parallel]
    LW-->>L: probs {id, probs}  (or probs: null on rc ≠ 0)
    Note over L: build sorted top list, sure = p ≥ minP && lang ≠ other
```

## Edge cases

- If `instantiate` fails, the async `onmessage` throws; there is no `try/catch` in
  `lid.js`, so the worker reports an uncaught error and `lidBoot`'s promise may reject on
  a broken worker — `app.js` only warns. The page then gets no `ready`/`probs` and
  `detect()` returns `null`.
- `tinylid_load` returning 0 is not checked here; the subsequent calls would fail or
  return zero probabilities.
- `probs` is `null` if `rc !== 0`; `language.detect` maps that to `null`.
- The reply's `threads` field is unused by the page.
- Requests are answered in order (one `onmessage` at a time) and are matched to the
  page's promises by `id`.

## Line map

| Lines | What |
|---|---|
| [1-3](../../src/lid.js#L1-L3) | comment: protocol, 16 kHz mono input |
| [4](../../src/lid.js#L4) | `ex`, `h`, `n` |
| [5-26](../../src/lid.js#L5-L26) | `onmessage` — `init` and `predict` |
| [7-16](../../src/lid.js#L7-L16) | `init`: instantiate, alloc, `tinylid_load`, threads, languages → `ready` |
| [17-25](../../src/lid.js#L17-L25) | `predict`: alloc, copy input, predict, copy result, dealloc → `probs` |

Related: [language.md](language.md) (the client), [threads.md](threads.md) (prelude),
[helper.md](helper.md) (helpers), [worker.md](worker.md) (the recognition counterpart),
[architecture.md §5](../architecture.md#5-language-auto-detection).

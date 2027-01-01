# worker.js — the recognition worker (tinyasr WASM wrapper)

[src/worker.js](../../src/worker.js) · 84 lines · worker-side classic script · Blob body
`threads.js + worker.js` · the archify component **rec**

**Job.** Run the tinyasr speech recognizer: receive the initialised WASM instance and its
buffers from the page, load a model file and the VAD (and optional tinypar) into WASM
memory, keep one active recognition session pointer, push 16 kHz PCM into it, and post
the events JSON back. The library owns all the session logic (streaming pass, re-decodes,
Silero VAD, end of turn) — this file "only moves bytes and JSON" (its comment).

**At a glance**

| | |
|---|---|
| Loaded as | prefix `threads.js` + this file, as a Blob worker (see [worker-client.md](worker-client.md)) |
| Message types handled | `init`, `model`, `start`, `replay`, `audio`, `stop` |
| Replies | `ready`, `loaded`, `events` (optionally with `reset: true`), `stopped`, `error` |
| Globals | `x` (WASM exports), `models` (`file → tinyasr_models` pointer), `BEAM = 1`, `S` (session pointer, 0 = none), `M` (current-model pointer), `vad`, `para` |
| Prelude globals used | `mem()`, `str(p)`, `H`, `MEM`, `instantiate(m, "tinyasr")` |
| Code-analysis signal | `onmessage` at line 53: cyclomatic complexity 15, 32 lines — info-level (`COMP-4a0457c8424b`) |

**Code-analysis context.** 84 lines and no import edges (worker text); the only finding is the info-level `onmessage` complexity signal above.

## Archify view

> **Recognition worker — worker.js · tinyasr**
> “Recognition worker built from threads.js + worker.js. It holds a Models pointer per
> file and one session pointer. init/model/start/replay/audio/stop marshal PCM through
> withPcm(), push it with tinyasr_session_push(), and stop calls
> tinyasr_session_finish() then posts events as JSON. Threaded WASM needs m.mt, threads
> > 1 and cross-origin isolation. (src/worker.js:1-84; src/threads.js:15-52)”

Archify connections: `bridge → rec` **Blob worker + messages** · `rec → helper` **spawn
threads − 1** · `rec → app` **ready / loaded / events**.

## State

| variable | meaning |
|---|---|
| `x` | the WASM exports object, set once by `init` (`x = await instantiate(m, "tinyasr")`) |
| `models` | `{}` — one loaded-model pointer per **file** (`models[file] = m`); loaded models are never freed |
| `BEAM` | `1` — beam width of the full-context pass (comment: the library default is 4; 1 is greedy, beam 4 is ~20 % slower in wasm) |
| `S` | the active session pointer; `0` = none |
| `M` | the model pointer the next `newSession` uses (set by `start` and `replay`) |
| `vad`, `para` | `Uint8Array` copies of the VAD / optional tinypar bytes, set by `init` |

## Memory helpers

- `put(b)` ([worker.js:8](../../src/worker.js#L8)) — `p = x.tinyasr_alloc(b.length)`,
  `mem().set(b, p)`, returns `[p, b.length]` (a pointer/length pair).
- `cstr(s)` ([worker.js:9](../../src/worker.js#L9)) — `put(TextEncoder().encode(s + "\0"))`
  — a NUL-terminated C string in WASM memory.
- `free([p, n])` ([worker.js:10](../../src/worker.js#L10)) — `x.tinyasr_dealloc(p, n)`.
- `withPcm(a, f)` ([worker.js:11-15](../../src/worker.js#L11-L15)) — allocate
  `a.length * 4` bytes, write the `Float32Array` through
  `new Float32Array(MEM.buffer, p, a.length).set(a)`, call `f(p)` inside `try`, and
  deallocate in `finally`. This is how every chunk is copied into WASM memory.
- `str(p)` (from `threads.js`) — read a NUL-terminated C string from WASM memory. Every
  JSON reply is `JSON.parse(str(ptr))`.

## `load(file, buf)` — model + VAD (+ para + threads)

[worker.js:18-32](../../src/worker.js#L18-L32):

1. `if (models[file]) return;` — loading the same file twice is a no-op.
2. `const a = put(new Uint8Array(buf)), v = put(vad), err = x.tinyasr_alloc(256);`
3. `const m = x.tinyasr_load(a[0], a[1], v[0], v[1], err, 256);`
   — model bytes + VAD bytes + a 256-byte error buffer.
4. `free(a); free(v);` read `e = str(err)`; deallocate `err`. If `!m` →
   `throw new Error(e || "could not load " + file)`.
5. If `para` exists: `put(para)`, a new 256-byte error buffer,
   `x.tinyasr_set_para(m, pb[0], pb[1], pe, 256)`, free both. (The return code is not
   checked; missing tinypar was already tolerated at boot.)
6. If `H` (threads present):
   `x.tinyasr_set_parallel_for(m, x.tinyasr_web_parallel_for(), 0, H + 1)`.
7. `models[file] = m;`

The `model` message branch times this with `performance.now()` and replies
`{type:"loaded", file: m.file, ms}`.

## `create`, `newSession`, `stop`

[worker.js:34-51](../../src/worker.js#L34-L51):

```js
function create(make, lang) {
    const l = cstr(lang || ""), err = x.tinyasr_alloc(512);
    mem()[err] = 0;
    const p = make(l[0], err, 512), e = str(err);
    free(l); x.tinyasr_dealloc(err, 512);
    if (!p) throw new Error(e || "could not start recognition");
    return p;
}
const newSession = lang => create((l, err, n) =>
    x.tinyasr_session_new(M, l, x.tinyasr_clock(), BEAM, 0, err, n), lang);
```

- `newSession(lang)` creates a session on the model pointer `M`, with the language string
  as a C string, `x.tinyasr_clock()`, `BEAM` and a 512-byte error buffer. `0` → throw
  the WASM error text (or "could not start recognition"). "A session takes exactly one
  language … without one, or with several, the library returns NULL and says why"
  (comment).

```js
function stop() {
    if (!S) return;
    postMessage({ type: "events", ev: JSON.parse(str(x.tinyasr_session_finish(S))) });
    x.tinyasr_session_free(S); S = 0;
}
```

`stop()` posts the **final** events for the active session, frees it, clears `S`. It
does not touch `M` or the models.

## Message branches

`onmessage = async ev => { try { … } catch (err) { postMessage({type:"error", text: String(err && err.stack || err)}); } }`
([worker.js:53-84](../../src/worker.js#L53-L84)). Order inside the handler is message
order from the page.

| `m.type` | what it does | reply |
|---|---|---|
| `init` | `vad = new Uint8Array(m.vad)`; `para = m.para ? new Uint8Array(m.para) : null`; `x = await instantiate(m, "tinyasr")` | `{type:"ready", threads: H + 1}` |
| `model` | timed `load(m.file, m.buf)` | `{type:"loaded", file, ms}` |
| `start` | `stop()` (flushes/free a previous session if any), `M = models[m.file]`, `S = newSession(m.lang)` | — (none) |
| `replay` | frees the old session **without events**, `M = models[m.file]`, `S = newSession(m.lang)`, pushes all chunks collecting the events, posts them with `reset: true`; then `if (m.finish) stop()` | `{type:"events", reset:true, ev}` and, when finishing, final `events` |
| `audio` | if `S`: `withPcm(m.x, p => x.tinyasr_session_push(S, p, m.x.length))` → parse JSON → post it | `{type:"events", ev}` |
| `stop` | `stop()` | final `{type:"events", ev}`, then `{type:"stopped"}` |

Details:

- **`start` has no acknowledgement.** The page starts sending `audio` right after
  posting `start`; both messages are delivered in order.
- **`audio` when no session** (`S === 0`) is silently ignored.
- **`replay`** ([worker.js:69-77](../../src/worker.js#L69-L77)):

  ```js
  if (S) { x.tinyasr_session_free(S); S = 0; }
  M = models[m.file];
  S = newSession(m.lang);
  const ev = [];
  for (const c of m.chunks)
      ev.push(...JSON.parse(str(withPcm(c, p => x.tinyasr_session_push(S, p, c.length)))));
  postMessage({ type: "events", reset: true, ev });
  if (m.finish) stop();
  ```

  The old session's events are deliberately not posted. The new session hears the whole
  recording (`chunks`, structured-cloned copies) in one synchronous loop and the page
  gets one message with `reset: true`, which tells [transcript.js](transcript.md) to
  clear the current paragraph in place before applying the collected events. With
  `finish: true` (a switch decided at Stop) `stop()` immediately posts the final events
  and frees the session.
- **`stop`** is idempotent: `stop()` returns immediately when `S` is 0; `stopped` is still
  posted. `app.js` ignores `stopped`.
- **Errors** from any branch (bad message, WASM throw, missing model pointer, …) are
  caught once for the whole handler and turned into
  `{type:"error", text: <stack or string>}`; the app shows `status("Error: " + text)`.

## The tinyasr WASM API used here

The calls (and how they are invoked) — all exported from `x`, the instantiated module:

| call | used for |
|---|---|
| `tinyasr_alloc(n)` / `tinyasr_dealloc(p, n)` | allocate/free bytes in WASM memory |
| `tinyasr_load(modelPtr, modelLen, vadPtr, vadLen, errPtr, errCap)` | load a model and the VAD; returns a model pointer (0 = error) |
| `tinyasr_set_para(m, paraPtr, paraLen, errPtr, errCap)` | attach the optional tinypar data |
| `tinyasr_set_parallel_for(m, x.tinyasr_web_parallel_for(), 0, H + 1)` | give the model the threading callback when `H > 0` |
| `tinyasr_session_new(M, langCStr, x.tinyasr_clock(), BEAM, 0, errPtr, errCap)` | create a session in one language |
| `tinyasr_session_push(S, pcmPtr, sampleCount)` | feed 16 kHz `Float32Array` samples, returns a JSON string pointer |
| `tinyasr_session_finish(S)` | final events JSON string pointer |
| `tinyasr_session_free(S)` | free a session |
| `tinyasr_clock()` | passed to `tinyasr_session_new` |
| `tinyasr_web_parallel_for()` | passed to `tinyasr_set_parallel_for` |
| `tinyasr_web_task(task, ctx, i)` | the per-task entry called by `threads.js` (`runTask`) |

The four WASM builds export the same tinyasr-family functions; only the threaded
(`-mt`) builds additionally import `env.memory`, `env.now`, `env.parallel_for` and export
`tinyasr_web_task`, `__stack_pointer`, `__tls_size`, `__wasm_init_tls`, etc. (An export
inventory of the four `.wasm` files was used to confirm these names.)

## Events

The worker forwards tinyasr's JSON events unchanged; the page's
[transcript.js](transcript.md) consumes:

- `{type:"partial", open:[…], tail:[…]}`
- `{type:"commit", words:[…]}`
- `{type:"replace", words:[…]}`

and the worker-added `reset: true` on the message after a replay. The messages posted
are `{type:"events", ev: [...]}`. One `audio` push posts one `events` message (the
library returns the events of that push); `stop()` posts the final events message.
See [architecture.md §7.5](../architecture.md#75-transcript-events).

## Lifecycle summary

```mermaid
sequenceDiagram
    participant P as page (app.js / session.js)
    participant W as worker.js

    P->>W: init {wasm, vad, para, mt, threads, helper}
    W->>W: instantiate(m, "tinyasr")
    W-->>P: ready {threads: H + 1}
    P->>W: model {file, buf}
    W->>W: load(file, buf) → models[file]
    W-->>P: loaded {file, ms}
    P->>W: start {file, lang}
    W->>W: stop() old session, S = newSession(lang)
    P->>W: audio {x}
    W-->>P: events {ev}
    P->>W: replay {file, lang, chunks, finish}
    W-->>P: events {ev, reset: true}
    P->>W: stop
    W-->>P: events {ev} (finish)
    W-->>P: stopped
```

## Edge cases

- Loading the same file a second time is ignored by `load` (the `models[file]` early
  return), but a `loaded` reply is still posted by the branch.
- A `start` while a session exists first calls `stop()`, which posts the old session's
  final events before starting the new one.
- A `replay` frees the old session without calling `stop()`, so no stale events are
  posted.
- `withPcm` deallocates the PCM buffer in a `finally` even if `tinyasr_session_push`
  throws.
- `stop()` sets `S = 0` after freeing; a second `audio` is ignored
  (`if (S)`).
- There is no explicit session-start reply; callers rely on message ordering.
- `error` text is the whole `err.stack` when available.

## Line map

| Lines | What |
|---|---|
| [1-2](../../src/worker.js#L1-L2) | module comment (library owns the session logic; this moves bytes and JSON) |
| [4-7](../../src/worker.js#L4-L7) | `x`, `models`, `BEAM = 1`, `S`, `M` |
| [8-15](../../src/worker.js#L8-L15) | `put`, `cstr`, `free`, `withPcm` |
| [16](../../src/worker.js#L16) | `vad`, `para` |
| [18-32](../../src/worker.js#L18-L32) | `load(file, buf)` — alloc, `tinyasr_load`, para, parallel_for |
| [34-45](../../src/worker.js#L34-L45) | `create(make, lang)` and `newSession` |
| [47-51](../../src/worker.js#L47-L51) | `stop()` — finish events, free, clear S |
| [53-84](../../src/worker.js#L53-L84) | `onmessage` — all six branches + catch → `error` |
| [56-60](../../src/worker.js#L56-L60) | `init` branch → `ready` |
| [61-64](../../src/worker.js#L61-L64) | `model` branch → `loaded` |
| [65-68](../../src/worker.js#L65-L68) | `start` branch |
| [69-77](../../src/worker.js#L69-L77) | `replay` branch |
| [78-79](../../src/worker.js#L78-L79) | `audio` branch |
| [80-82](../../src/worker.js#L80-L82) | `stop` branch → `stopped` |

Related: [threads.md](threads.md) (prelude, memory, `instantiate`), [helper.md](helper.md)
(threads), [lid.md](lid.md) (the other tinyasr wrapper), [session.md](session.md) (who
sends what), [architecture.md §7](../architecture.md#7-worker-message-protocol).

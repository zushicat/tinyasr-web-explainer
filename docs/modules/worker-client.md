# worker-client.js — thread count, worker sources, Blob workers, postWorker

[src/worker-client.js](../../src/worker-client.js) · 32 lines · DOM-free page module ·
the archify component called **bridge**

**Job.** Page-side worker plumbing: decide how many threads the page may use, fetch and
validate the right WASM build, fetch the worker source text, splice a worker body into a
`Blob` worker, and hold the recognition worker handle that `postWorker` writes to.
The language-ID worker reuses everything except the handle.

**At a glance**

| | |
|---|---|
| Imports | none |
| Exports | `threads`, `pick`, `loadWorkerSources`, `engineWorker`, `setWorker`, `postWorker` |
| Imported by | `app.js`, `session.js`, `language.js`, `models.js` (fan-in 4, the highest) |
| Module-level state | `workerSrcs` (cached promise of source text), `worker` (the recognition `Worker`, initially `null`) |

**Code-analysis context.** 32 lines, fan-in 4 (the highest), fan-out 0; no findings.

## Archify view

> **Worker bridge — worker-client.js**
> “Worker plumbing. threads is min(4, hardwareConcurrency) only when crossOriginIsolated
> and SharedArrayBuffer exist, else 1. pick() validates a relaxed WASM build then falls
> back. loadWorkerSources() fetches threads/worker/helper/lid source text; engineWorker()
> builds a Blob worker from threads.js + one worker body. setWorker()/postWorker() hold
> the recognition handle. (src/worker-client.js:4-32)”

Archify connections: `app → bridge` Boot recognition worker · `session → bridge` **post
audio / start / replay** · `language → bridge` load sources + WASM · `models → bridge`
post model bytes · `bridge → rec` **Blob worker + messages** · `bridge → assets` fetch
WASM + JS source.

## `threads` — the thread decision

[worker-client.js:4](../../src/worker-client.js#L4):

```js
export const threads = self.crossOriginIsolated && typeof SharedArrayBuffer === "function"
    ? Math.min(4, navigator.hardwareConcurrency || 1)
    : 1;
```

- Only **both** `self.crossOriginIsolated` and a `SharedArrayBuffer` constructor allow
  more than one thread.
- The cap is 4 — one main worker thread plus up to three helpers.
- It is a `const` evaluated when the module first loads: if isolation is gained later
  (by the service-worker reload) the *reloaded* page computes the new value. No code
  changes it at runtime.
- Consumers: `app.js` (threads passed in `init`, and `threads > 1` gates the `-mt`
  download), `language.js` (`lidBoot`: `threads > 1 ? pick("tinyasr-mt")…` and `init`).

See [architecture.md §8.1](../architecture.md#81-the-thread-gate).

## Fetch helpers

`get(f)` (private, line 5) — `fetch(f)` → if `!r.ok` throw `Error(\`${f}: ${r.status}\`)`
→ `r.arrayBuffer()`.

`pick(name)` (line 7) — the relaxed-SIMD-first WASM chooser:

```js
export const pick = name => get(name + "-relaxed.wasm")
    .catch(() => null)
    .then(b => b && WebAssembly.validate(b) ? b : get(name + ".wasm"));
```

- Tries `<name>-relaxed.wasm`; a failed fetch becomes `null`.
- Validates the bytes with `WebAssembly.validate`; if valid they are used (the comment
  says "the same results, faster"); otherwise it fetches `<name>.wasm` (which rejects
  the promise if that fails too).
- Called with `"tinyasr"` and `"tinyasr-mt"` — both by `app.boot()` and again by
  `language.lidBoot()` (two separate fetches per build; the browser cache may absorb the
  second).

## `loadWorkerSources()` — worker code as text

[worker-client.js:10-18](../../src/worker-client.js#L10-L18):

```js
let workerSrcs = null;
export function loadWorkerSources() {
    workerSrcs ??= Promise.all(["threads", "worker", "helper", "lid"].map(async n => {
        const r = await fetch(`./src/${n}.js`);
        if (!r.ok) throw new Error(`src/${n}.js: ${r.status}`);
        return r.text();
    })).then(([threads, worker, helper, lid]) => ({ threads, worker, helper, lid }));
    return workerSrcs;
}
```

- Fetches the **text** of `src/threads.js`, `src/worker.js`, `src/helper.js`, `src/lid.js`
  from `./src/` (relative to the page) and resolves to `{threads, worker, helper, lid}`.
- The promise is cached in `workerSrcs` with `??=`; every later caller (app boot,
  `lidBoot`) gets the same promise. On a rejection the rejected promise stays cached (no
  retry) — but a failed fetch would also fail boot.
- The four names are hard-coded. Adding a new worker-side source means adding it here.
- These files are never loaded as page modules: the comment says "(worker code is text:
  it must not run as a page script)".

## `engineWorker(s, extra)` — make a Blob worker

[worker-client.js:20-28](../../src/worker-client.js#L20-L28):

```js
export function engineWorker(s, extra) {
    const src = URL.createObjectURL(new Blob([s.threads, "\n", extra], { type: "text/javascript" }));
    const w = new Worker(src);
    const release = () => URL.revokeObjectURL(src);
    w.addEventListener("message", release, { once: true });
    w.addEventListener("error", release, { once: true });
    return w;
}
```

- `s` is the `loadWorkerSources()` object; `extra` is the body text — `s.worker` for the
  recognition worker or `s.lid` for the language-ID worker.
- The Blob is **`threads.js` + newline + body**: `threads.js` is a prelude and the body
  uses its globals. The Blob URL is revoked after the worker's first `message` or
  `error` event (`{once: true}`); the comment notes WebKit still needs the blob after
  the `Worker` constructor returns, hence the delayed release.
- The caller sets `onmessage`; `engineWorker` itself does not receive messages. For
  recognition `app.js` sets `w.onmessage = onWorker`; for lid `language.js` sets its own
  message handler.

## The recognition worker handle

[worker-client.js:30-32](../../src/worker-client.js#L30-L32):

```js
let worker = null;
export function setWorker(w) { worker = w; }
export function postWorker(message, transfer = []) { worker.postMessage(message, transfer); }
```

- `setWorker(w)` is called once by `app.boot()` right after creating the recognition
  worker, **before** the first `postWorker(init)`. Any import of `worker-client.js` shares
  this one module instance and therefore the same handle.
- `postWorker` is the only sender used by `app.js`, `session.js` and `models.js`
  (audio, start, replay, stop, model bytes, init). It posts directly; there is no queue.
  The lid worker is **not** behind this handle — `language.js` posts to its own `lid`
  variable.

## Who uses what

| Consumer | Uses |
|---|---|
| `app.js` | `threads` (init, mt gate), `pick`, `loadWorkerSources`, `engineWorker`, `setWorker`, `postWorker` |
| `session.js` | `postWorker` (start, audio, replay, stop) |
| `language.js` | `threads`, `pick`, `loadWorkerSources`, `engineWorker` (its own lid worker) |
| `models.js` | `postWorker` (`model` messages) |

## Edge cases

- `threads` is fixed for the lifetime of the page module instance (see above).
- `loadWorkerSources()` caches one promise; concurrent calls are free.
- `pick()` returns an `ArrayBuffer`; a plain build is requested only when the relaxed
  fetch failed or its bytes did not validate.
- `postWorker` before `setWorker` would throw on `null.postMessage`; the boot order
  (`setWorker(w)` then `postWorker(init)`) avoids that.
- `get`/`pick` reject with `Error("<file>: <status>")` when a non-ok response arrives.
- `engineWorker` revokes its Blob URL on first message/error — after that the URL is not
  needed again.

## Line map

| Lines | What |
|---|---|
| [1-2](../../src/worker-client.js#L1-L2) | module comment |
| [4](../../src/worker-client.js#L4) | `threads` — the COI + SharedArrayBuffer gate, cap 4 |
| [5](../../src/worker-client.js#L5) | `get(f)` — fetch + status check + arrayBuffer |
| [7](../../src/worker-client.js#L7) | `pick(name)` — relaxed → validate → plain fallback |
| [10-18](../../src/worker-client.js#L10-L18) | `loadWorkerSources()` — cached source text of threads/worker/helper/lid |
| [20-28](../../src/worker-client.js#L20-L28) | `engineWorker(s, extra)` — Blob(threads + body) → Worker, URL release |
| [30-32](../../src/worker-client.js#L30-L32) | `worker` handle, `setWorker(w)`, `postWorker(message, transfer = [])` |

Related: [threads.md](threads.md) (the prelude the Blob starts with),
[helper.md](helper.md), [worker.md](worker.md), [architecture.md §2.1](../architecture.md#21-static-imports-the-code-analysis-module-graph)
and [§8](../architecture.md#8-cross-origin-isolation-and-threads).

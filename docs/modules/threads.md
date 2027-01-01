# threads.js — worker prelude: memory helpers, threading, `parallel_for`

[src/threads.js](../../src/threads.js) · 53 lines · worker-side prelude (classic script, no
imports/exports) · prepended to **both** `worker.js` and `lid.js` by
[worker-client.js](worker-client.md#engineworkers-extra--make-a-blob-worker)

**Job.** Give each engine's main worker the shared pieces it needs: `mem()` / `str(p)`
views over WASM memory, `instantiate(m, name)` to create the threaded (shared-memory)
or single-threaded WASM instance with its `helper.js` workers, and `parallel_for(n, task,
ctx)` — the JS function the threaded WASM calls for a parallel step. Each Blob worker has
its own copy of these globals, so each engine has its own memory, helper set and control
array.

**At a glance**

| | |
|---|---|
| Loaded as | text prefixed before the body: `threads.js + "\n" + worker.js` (recognition) or `threads.js + "\n" + lid.js` (language ID) |
| Imports / exports | none — the wrappers use the globals (`mem`, `str`, `instantiate`, `H`, `MEM`, …) |
| Globals (mutable) | `MEM` (`WebAssembly.Memory`), `H` (helper count), `ctl` (shared control `Int32Array`), `runTask` (the `*_web_task` export) |
| Functions | `mem()`, `str(p)`, `parallel_for(n, task, ctx)`, `instantiate(m, name)` |
| Constant | `SPIN = 2000` |

**Code-analysis context.** 53 lines and no import edges (it is text, not an imported module); no findings.

## Archify view

Archify has **no component of its own** for `threads.js`; its role is described in the
three summary cards and in the worker components:

- "Recognition and language ID each get a Blob worker; **threads.js is prepended to both
  bodies.** … worker.js and lid.js each instantiate tinyasr WASM; helper.js supplies
  their extra threads."
- "Wiring is runtime text — … Each Blob is threads.js plus one worker body; helper.js
  is loaded as text inside the worker. …"
- The `rec` detail: "Threaded WASM needs m.mt, threads > 1 and cross-origin isolation."
  The `bridge` detail: `loadWorkerSources()` "fetches threads/worker/helper/lid source
  text".

Because it is loaded as text, the code-analysis import graph shows `threads.js` with
fan-in 0 / fan-out 0 (a disconnected module, as for all worker-side files). It is still
called directly by name from both worker bodies (`mem`, `str`, `H`, `instantiate`).

## Globals

| name | kind | what |
|---|---|---|
| `MEM` | `WebAssembly.Memory` | the engine's memory: shared in threaded mode, the module's exported memory in single-threaded mode |
| `H` | number | number of helper threads (0 in single-threaded mode); thread count reported = `H + 1` |
| `ctl` | `Int32Array` | 16 int32 slots over a 64-byte `SharedArrayBuffer`; the main/helper protocol (table below) |
| `runTask` | function | `ex["tinyasr_web_task"]` — called as `runTask(task, ctx, i)` |
| `mem()` | function | `new Uint8Array(MEM.buffer)` — a fresh view each call (the buffer may change after memory growth) |
| `str(p)` | function | null if `p` is falsy; scans bytes while non-zero, decodes with `TextDecoder` into a string (reads WASM C strings) |
| `SPIN` | const 2000 | iterations to busy-wait before sleeping in `Atomics.wait(…, 1 ms)` |
| `parallel_for(n, task, ctx)` | function | the step coordinator, described below |
| `instantiate(m, name)` | async function | creates the WASM instance, helpers and thread registration; `name` is `"tinyasr"` for both engines |

`m` is the worker's `init` message: it carries `wasm` (plain build), `mt` (threaded build
or `null`), `threads`, and `helper` (the text of `helper.js`).

## `instantiate(m, name)`

[threads.js:13-53](../../src/threads.js#L13-L53). `now = () => performance.now() / 1000`
is the import supplied to the instance.

**Threaded branch** — only when
`m.mt && m.threads > 1 && self.crossOriginIsolated && typeof SharedArrayBuffer === "function"`:

1. `MEM = new WebAssembly.Memory({ initial: 1024, maximum: 16384, shared: true })` —
   1024 pages × 64 KiB = 64 MiB initial, 1 GiB maximum.
2. `ctl = new Int32Array(new SharedArrayBuffer(64))` — 16 int32 slots.
3. `const mod = new WebAssembly.Module(m.mt);`
   `const ex = new WebAssembly.Instance(mod, { env: { memory: MEM, now, parallel_for } }).exports;`
   — the threaded build's imports are `env.memory` (the shared memory), `env.now` and
   `env.parallel_for` (the JS function below). `runTask = ex[name + "_web_task"]`; if
   that export does not exist → `throw new Error("not a threaded build")`.
4. `const STACK = 1 << 20` (1 MiB), `alloc = ex[name + "_alloc"]`. Build a Blob URL from
   `m.helper` (the `helper.js` text). For `k = 1 … m.threads − 1` (i.e. `threads − 1`
   workers): `new Worker(src)` and post
   `{mod, name, memory: MEM, ctl, top: alloc(STACK) + STACK, tls: alloc(ex.__tls_size.value), spin: SPIN}`.
   Each helper replies `"up"`; the promise resolves when all `threads − 1` helpers did.
   A 10 s timeout rejects with `"helper startup timed out"`; worker `error` /
   `messageerror` also reject.
5. On success: `H = helpers.length`; clear the helpers' handlers; return `ex`.

**Failure of the threaded attempt** — `catch`: `helpers.forEach(w => w.terminate())`,
`runTask = null`, `console.warn(name + ": using one thread", err)`; falls through to the
single-threaded branch. `finally`: clear the timeout and revoke the helper Blob URL.

**Single-threaded branch**:

```js
const ex = new WebAssembly.Instance(new WebAssembly.Module(m.wasm), { env: { now } }).exports;
MEM = ex.memory;
return ex;
```

`H` stays 0. The condition may be false because `threads === 1` (no `mt` was even
fetched), because isolation/`SharedArrayBuffer` disappeared, or because the threaded
attempt threw (`"not a threaded build"`, helper timeout, …).

After `instantiate`, the wrapper that called it registers the parallel callback when
`H > 0`:

- `worker.js` on model load: `x.tinyasr_set_parallel_for(m, x.tinyasr_web_parallel_for(), 0, H + 1)`
- `lid.js` on tinylid load: `ex.tinylid_set_parallel_for(h, ex.tinyasr_web_parallel_for(), 0, H + 1)`

### Helper handshake (helper.js, for context)

A helper receives the shared `WebAssembly.Module` object, its own stack top and TLS
block; it instantiates the same module over the same memory (imports `memory`, `now`,
and a `parallel_for` that throws "nested parallel step"), sets
`e.__stack_pointer.value = top`, calls `e.__wasm_init_tls(tls)`, posts `"up"`, and enters
its Atomics loop. Full detail: [helper.md](helper.md). The wrappers report thread count
`H + 1` in their `ready` replies ([worker.js:60](../../src/worker.js#L60),
[lid.js:16](../../src/lid.js#L16)).

## The control array and `parallel_for(n, task, ctx)`

`ctl` layout (`new Int32Array(new SharedArrayBuffer(64))`, 16 slots, 0–5 used):

| index | name | written by | meaning |
|---:|---|---|---|
| 0 | step | main | monotonic step counter; `Atomics.add(ctl,0,1)` then `Atomics.notify(ctl,0)` wakes helpers |
| 1 | n | main | task count for this step |
| 2 | next | main + helpers | next task index claimed with `Atomics.add(ctl,2,1)` |
| 3 | done | helpers | helpers finished this step; main waits for `H` |
| 4 | task | main | task identifier from the WASM runtime (passed to `runTask`) |
| 5 | ctx | main | context pointer from the WASM runtime |

[threads.js:6-12](../../src/threads.js#L6-L12):

```js
function parallel_for(n, task, ctx) {
    ctl[1] = n; ctl[4] = task; ctl[5] = ctx; Atomics.store(ctl, 2, 0); Atomics.store(ctl, 3, 0);
    Atomics.add(ctl, 0, 1); Atomics.notify(ctl, 0);
    for (; ;) { const i = Atomics.add(ctl, 2, 1); if (i >= n) break; runTask(task, ctx, i); }
    // every helper reports once per step (all of them started before the first): ctx is not used after this returns
    for (let k = 0, done; (done = Atomics.load(ctl, 3)) < H; k++) if (k > SPIN) Atomics.wait(ctl, 3, done, 1);
}
```

- The main thread publishes `n`, `task`, `ctx`, resets `next` and `done`, then increments
  the step and notifies the helpers waiting on `ctl[0]`.
- **Everybody takes part**: the main thread also claims indices from `ctl[2]` with
  `Atomics.add(ctl,2,1)` (which returns the previous value) until `i >= n`, and calls
  `runTask(task, ctx, i)` for each claimed index.
- Helpers do the same in their loop after waking (see [helper.md](helper.md)).
- The main thread then waits until `ctl[3] == H` — spin for `SPIN = 2000` iterations,
  then `Atomics.wait(ctl, 3, done, 1)` (up to 1 ms per call) until all helpers report.
- "every helper reports once per step (all of them started before the first): ctx is not
  used after this returns" — the wait guarantees the WASM context is not reused while a
  helper is still working.

```mermaid
sequenceDiagram
    participant M as main worker thread
    participant C as ctl (shared Int32Array)
    participant H as helper.js threads

    M->>C: ctl[1]=n, ctl[4]=task, ctl[5]=ctx, ctl[2]=ctl[3]=0
    M->>C: Atomics.add(ctl,0,1) then Atomics.notify(ctl,0)
    H->>C: spin / Atomics.wait(ctl,0,seen), read n, task, ctx
    loop until claimed index i >= n
        M->>C: i = Atomics.add(ctl,2,1)
        H->>C: i = Atomics.add(ctl,2,1)
        Note over M,H: runTask(task, ctx, i) = tinyasr_web_task
    end
    H->>C: Atomics.add(ctl,3,1) then Atomics.notify(ctl,3)
    M->>C: wait until ctl[3] == H (spin, then Atomics.wait 1 ms)
    Note over M: parallel_for returns into WASM
```

`runTask` is `ex.tinyasr_web_task`, the export the WASM runtime uses for one task of a
parallel step; `task` and `ctx` are values the runtime supplies to `parallel_for` (which
the WASM build imports as `env.parallel_for`). The recognition and lid workers each
have an independent copy of `MEM`, `H`, `ctl`, `runTask` because `threads.js` is
evaluated separately in each Blob worker.

## Edge cases

- If the threaded branch is skipped or fails, the plain `m.wasm` instance runs with its
  own exported memory and `H = 0`; `tinyasr_set_parallel_for` is not called (wrappers
  guard with `if (H)`).
- `instantiate` can only be called once per worker in practice: it overwrites the
  module globals (`MEM`, `ctl`, `runTask`, `H`).
- `MEM.buffer` may be replaced when memory grows; `mem()` creates a new view each call,
  and `worker.js` addresses memory through `MEM.buffer` to make `Float32Array` views.
- Helper startup is bounded by the 10 s timeout; helpers are terminated on failure but
  not on success (they live as long as the page).
- `str(p)` returns `null` for a null pointer; `JSON.parse(null)` would fail, so callers
  only parse non-null pointers from successful calls.

## Line map

| Lines | What |
|---|---|
| [1-2](../../src/threads.js#L1-L2) | comment + `MEM`, `H`, `ctl`, `runTask` declarations |
| [3](../../src/threads.js#L3) | `mem()` — `Uint8Array(MEM.buffer)` |
| [4](../../src/threads.js#L4) | `str(p)` — read a NUL-terminated WASM C string |
| [5](../../src/threads.js#L5) | `SPIN = 2000` |
| [6-12](../../src/threads.js#L6-L12) | `parallel_for(n, task, ctx)` |
| [13-53](../../src/threads.js#L13-L53) | `instantiate(m, name)` |
| [15](../../src/threads.js#L15) | threaded-branch condition (mt, threads > 1, COI, SAB) |
| [19-24](../../src/threads.js#L19-L24) | shared memory, `ctl`, module, imports, `runTask` |
| [25-37](../../src/threads.js#L25-L37) | stack/TLS allocation, helper Blob workers, handshake, 10 s timeout |
| [38-40](../../src/threads.js#L38-L40) | `H = helpers.length`, detach handlers, return exports |
| [41-48](../../src/threads.js#L41-L48) | catch → terminate helpers, warn, fallback; finally revoke blob/timeout |
| [50-52](../../src/threads.js#L50-L52) | single-threaded `new WebAssembly.Instance(m.wasm, {env:{now}})`, `MEM = ex.memory` |

Related: [worker-client.md](worker-client.md) (how `threads.js` gets prepended),
[helper.md](helper.md) (the other side of the Atomics loop), [worker.md](worker.md) and
[lid.md](lid.md) (callers), [architecture.md §8](../architecture.md#8-cross-origin-isolation-and-threads).

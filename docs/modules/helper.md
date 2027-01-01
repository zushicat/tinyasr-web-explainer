# helper.js — the helper-thread event loop

[src/helper.js](../../src/helper.js) · 16 lines · worker-side classic script · spawned as
its own Blob worker by [threads.js](threads.md#instantiatem-name) · the archify
component **helper**

**Job.** One helper thread of an engine (recognition or language ID). `threads.js`
spawns `threads − 1` of these workers inside `instantiate()`. Each one instantiates the
same shared-memory WASM module, sets up its own stack and thread-local storage, announces
itself with `"up"`, and then loops: wait for the next `parallel_for` step on `ctl[0]`,
claim task indices from `ctl[2]`, run `tinyasr_web_task(task, ctx, i)` for each, and
report completion on `ctl[3]`.

**At a glance**

| | |
|---|---|
| Loaded as | its own Blob worker from the `helper` source text (`new Blob([m.helper])`) |
| Not included | `threads.js` is **not** prepended here — `helper.js` is a complete standalone worker body |
| Receives once | `{mod, name, memory, ctl, top, tls, spin}` from the main worker |
| Sends once | `"up"` (handshake) |
| Does not reply per task | it only bumps the shared counters; the main thread collects |
| Instances | up to `threads − 1` (≤ 3) per engine; one set for recognition, one for lid |

**Code-analysis context.** 16 lines and no import edges (worker text); no findings.

## Archify view

> **Helper threads — helper.js · Atomics**
> “One helper per extra thread, built from helper.js. Each instantiates the shared WASM
> module on shared memory, restores stack and TLS, then loops on Atomics: ctl[0] is the
> step, ctl[2] the task index, ctl[3] the done counter. It runs &lt;name&gt;_web_task;
> threads.js parallel_for() coordinates. (src/helper.js:1-16; src/threads.js:6-53)”

Archify connections: `rec → helper` **spawn threads − 1** · `lid → helper` **spawn helpers
too**.

## The message it receives

`threads.instantiate` posts exactly this object to each helper
([threads.js:35](../../src/threads.js#L35)):

| field | meaning |
|---|---|
| `mod` | the `WebAssembly.Module` built from the `-mt` build (shareable via structured clone) |
| `name` | `"tinyasr"` — used to find `e[name + "_web_task"]` |
| `memory` | the shared `WebAssembly.Memory` (`MEM` of the main worker) |
| `ctl` | the shared control `Int32Array` (16 int32 slots on a 64-byte `SharedArrayBuffer`) |
| `top` | stack top for this helper: `alloc(STACK) + STACK`, `STACK = 1 MiB` |
| `tls` | thread-local storage block: `alloc(ex.__tls_size.value)` |
| `spin` | busy-wait iterations before sleeping (`SPIN = 2000`) |

## Startup (inside `onmessage`)

[helper.js:3-8](../../src/helper.js#L3-L8):

```js
const e = new WebAssembly.Instance(w.mod, { env: {
    memory: w.memory, now: () => performance.now() / 1000,
    parallel_for: () => { throw new Error("nested parallel step"); }
} }).exports;
e.__stack_pointer.value = w.top; e.__wasm_init_tls(w.tls);
postMessage("up");
const ctl = w.ctl, runTask = e[w.name + "_web_task"]; let seen = 0;
```

- The helper instantiates the shared module over the same shared memory with imports
  `memory`, `now` and a `parallel_for` that throws ("nested parallel step": a helper does
  not start its own parallel step).
- It points the WASM stack pointer at its own stack region and initialises TLS from the
  allocated block.
- `postMessage("up")` resolves the main worker's handshake (the main worker waits for all
  `threads − 1` "up" messages, 10 s timeout).
- `runTask` is `e.tinyasr_web_task`; `seen` tracks the last step number this helper saw.

## The loop

[helper.js:9-15](../../src/helper.js#L9-L15):

```js
for (; ;) {
    for (let k = 0; Atomics.load(ctl, 0) === seen; k++)
        if (k > w.spin) Atomics.wait(ctl, 0, seen);
    seen = Atomics.load(ctl, 0);
    const n = ctl[1], task = ctl[4], ctx = ctl[5];
    for (; ;) { const i = Atomics.add(ctl, 2, 1); if (i >= n) break; runTask(task, ctx, i); }
    Atomics.add(ctl, 3, 1); Atomics.notify(ctl, 3);
}
```

1. **Wait for a new step.** It reads `ctl[0]` in a spin loop up to `w.spin` (2000)
   iterations, then blocks in `Atomics.wait(ctl, 0, seen)` — the main thread's
   `Atomics.add` + `Atomics.notify` on `ctl[0]` wakes it. (If `ctl[0]` already differs
   from `seen`, the spin exits immediately.)
2. **Read the step's inputs:** `n = ctl[1]` (task count), `task = ctl[4]`, `ctx = ctl[5]`.
3. **Claim and run tasks.** `Atomics.add(ctl, 2, 1)` returns the previous value and
   increments — every participant (main and helpers) gets disjoint indices
   `0, 1, …, n−1`; for each `i < n` call `runTask(task, ctx, i)`
   (`tinyasr_web_task`).
4. **Report done.** `Atomics.add(ctl, 3, 1)` increments the done counter and
   `Atomics.notify(ctl, 3)` wakes the main thread, which is waiting for `ctl[3] === H`.
5. Loop forever.

The main-side counterpart (`parallel_for`) is in
[threads.md](threads.md#the-control-array-and-parallel_forn-task-ctx); the
[control-array table](threads.md#the-control-array-and-parallel_forn-task-ctx) lists all
six slots. In short: `ctl[0]` step, `ctl[1]` n, `ctl[2]` next task, `ctl[3]` helpers done,
`ctl[4]` task, `ctl[5]` ctx.

```mermaid
flowchart LR
    WAIT["spin on ctl[0] up to spin times<br/>then Atomics.wait(ctl,0,seen)"] --> NEW{"ctl[0] changed?"}
    NEW -- no --> WAIT
    NEW -- yes --> READ["seen = ctl[0]<br/>n=ctl[1] · task=ctl[4] · ctx=ctl[5]"]
    READ --> CLAIM["i = Atomics.add(ctl,2,1)"]
    CLAIM --> MORE{"i < n?"}
    MORE -- yes --> RUN["runTask(task, ctx, i)<br/>= tinyasr_web_task"] --> CLAIM
    MORE -- no --> DONE["Atomics.add(ctl,3,1); Atomics.notify(ctl,3)"]
    DONE --> WAIT
```

## Notes and edges

- Helper workers are **never terminated on success** (only in the threaded-start failure
  path of `instantiate`); they live as long as their main worker/page.
- There is no message after `"up"`: all coordination is via the shared `ctl` array.
- A helper that is late for a step is not skipped by design: the main thread waits for
  all `H` completions before returning from `parallel_for`.
- The helper does not check that `e[w.name + "_web_task"]` exists; if it were missing the
  helper would throw inside its loop after the handshake.
- The injected imports have no `memory` variations: the shared memory object is the one
  created by the main worker (initial 64 MiB, max 1 GiB).
- Each helper is a separate JS global scope; `ctl` / `memory` are references received
  via structured clone, which is what makes them shared.
- The `name` is `"tinyasr"` for both engines (the module exports both tinyasr and
  tinylid functions).

## Line map

| Lines | What |
|---|---|
| [1-2](../../src/helper.js#L1-L2) | comment: a helper thread of either engine on shared memory, stack, TLS |
| [3-16](../../src/helper.js#L3-L16) | `onmessage` |
| [5](../../src/helper.js#L5) | instantiate `w.mod` with shared memory, `now`, nested-`parallel_for` throw |
| [6](../../src/helper.js#L6) | stack pointer `w.top`, `__wasm_init_tls(w.tls)` |
| [7](../../src/helper.js#L7) | `postMessage("up")` handshake |
| [8-15](../../src/helper.js#L8-L15) | `ctl`, `runTask`, wait for step, claim, run, report done |

Related: [threads.md](threads.md) (spawner, `ctl` layout, `parallel_for`),
[worker.md](worker.md) and [lid.md](lid.md) (the engines whose `*_web_task` they run),
[architecture.md §8.3-8.4](../architecture.md#83-shared-memory-wasm-instantiate).

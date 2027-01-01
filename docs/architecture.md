# Detailed explainer — how tinyasr on device works

Scope: `index.html`, `sw.js`, and the eleven JavaScript files under `src/`. This is the
long-form companion to the [README](../README.md); every file also has its own
[module explainer](README.md#the-explainer-set). Line references point at the source as it
is in this checkout.

**The short version.** A static page (`index.html`) loads one ES module (`src/app.js`).
`app.js` is the only module that touches the DOM: it owns the six element IDs used by the
app, starts two Blob-URL Web Workers (recognition and language ID), and paints whatever
the other modules return. The functional page modules are DOM-free: `session.js` is the
recording state machine, `language.js` the language preference and tinylid client,
`models.js` the model downloader, `transcript.js` the transcript state, `audio.js` the
microphone capture (an AudioWorklet resampler), and `worker-client.js` the worker plumbing.
Inside the workers, `threads.js` is a prelude that gives each engine wasm-memory helpers,
optional shared-memory threading (with `helper.js` workers) and `parallel_for`; `worker.js`
wraps the tinyasr recognition API; `lid.js` wraps tinylid. `sw.js` is not an app feature:
it adds COOP/COEP headers so `SharedArrayBuffer` and WASM threads are available on static
hosts.

## 1. What the code is

- **A static site.** No bundler, framework, package manifest, or server code. The browser
  loads `index.html`; everything else is fetched from the same origin. The only HTML
  script tag is `<script type="module" src="./src/app.js">` at
  [index.html:9](../index.html#L9).
- **ES modules on the page, plain scripts in the workers.** Only the page modules use
  `import`/`export`. The worker scripts (`worker.js`, `lid.js`, `helper.js`) are classic
  scripts; `worker-client.js` fetches their source text and `threads.js` later spawns the
  helper workers from the helper text.
- **Two WASM engines.** Both recognition (`tinyasr`) and spoken-language ID (`tinylid`)
  live in the same `tinyasr*.wasm` builds and are used through their respective exported
  C-style functions. The builds are looked up at the repository root:
  `tinyasr.wasm`, `tinyasr-mt.wasm`, `tinyasr-relaxed.wasm`, `tinyasr-mt-relaxed.wasm`.
  Models and auxiliary data live under `/models/`.
- **Everything stays on the device.** The microphone is read through Web Audio; audio
  samples only travel through `postMessage` to the local recognition worker.

The page copy ([index.html:173-190](../index.html#L173-L190)) says it is a "Simplified
explainer version of tinyasr on device", links the original project
(`github.com/dkaraush/tinyasr`), and currently contains a placeholder link
(`github.com/zushicat/xxxx`). The language note says "Auto-detected languages: English and
German."

## 2. Module map

### 2.1 Static imports (the code-analysis module graph)

The per-file archify code analysis found **12 modules and 13 import edges**, all in `src/`
(plus `sw.js` as an isolated module). Every import is an eager, static JS import:

```mermaid
flowchart LR
  app["app.js"] --> workerclient["worker-client.js"]
  app --> models["models.js"]
  app --> language["language.js"]
  app --> transcript["transcript.js"]
  app --> session["session.js"]
  session --> models
  session --> language
  session --> transcript
  session --> audio["audio.js"]
  session --> workerclient
  language --> models
  language --> workerclient
  models --> workerclient
```

Reading it:

- `app.js` has five outgoing imports and no incoming imports — it is the entry module.
- `worker-client.js` is the most imported module (fan-in 4): `app`, `session`,
  `language` and `models` all use it. `models.js` has fan-in 3, `language.js` and
  `transcript.js` fan-in 2, `session.js` and `audio.js` fan-in 1.
- Leaf modules with no imports: `audio.js`, `transcript.js`, `worker-client.js`.
- The graph is acyclic (the code analysis reported no `coupling/cycle` findings).

| Module | LOC | fan-in | fan-out | imported by |
|---|---:|---:|---:|---|
| [app.js](modules/app.md) | 121 | 0 | 5 | — (entry) |
| [session.js](modules/session.md) | 137 | 1 | 5 | app |
| [language.js](modules/language.md) | 98 | 2 | 2 | app, session |
| [models.js](modules/models.md) | 91 | 3 | 1 | app, session, language |
| [transcript.js](modules/transcript.md) | 37 | 2 | 0 | app, session |
| [audio.js](modules/audio.md) | 23 | 1 | 0 | session |
| [worker-client.js](modules/worker-client.md) | 32 | 4 | 0 | app, session, language, models |
| [threads.js](modules/threads.md) | 53 | 0 | 0 | — (fetched as text) |
| [worker.js](modules/worker.md) | 84 | 0 | 0 | — (fetched as text) |
| [lid.js](modules/lid.md) | 26 | 0 | 0 | — (fetched as text) |
| [helper.js](modules/helper.md) | 16 | 0 | 0 | — (fetched as text) |
| [sw.js](modules/sw.md) | 16 | 0 | 0 | — (registered at runtime) |

The last five rows show the limits of an import-only graph: for the code analysis they
are isolated because they are not imported by any ES module. They are still wired in at
runtime:

| Runtime link | Made by | Code |
|---|---|---|
| `index.html` → `app.js` | `<script type="module">` | [index.html:9](../index.html#L9) |
| page → worker source text | `loadWorkerSources()` fetches `src/{threads,worker,helper,lid}.js` once and caches the promise | [worker-client.js:10-18](../src/worker-client.js#L10-L18) |
| text → recognition worker | `engineWorker(sources, sources.worker)` → `new Blob([threads + worker])` → `new Worker` | [worker-client.js:20-28](../src/worker-client.js#L20-L28), [app.js:72-75](../src/app.js#L72-L75) |
| text → language-ID worker | `engineWorker(sources, sources.lid)` → Blob worker | [language.js:33-47](../src/language.js#L33-L47) |
| text → helper workers | inside the worker: `new Blob([m.helper])` → `new Worker` per extra thread | [threads.js:26-36](../src/threads.js#L26-L36) |
| page → service worker | `navigator.serviceWorker.register("sw.js")` when not isolated | [app.js:114-120](../src/app.js#L114-L120) |
| page and workers → WASM/models | `fetch` of `/tinyasr*.wasm` and `/models/*` | [worker-client.js:5-7](../src/worker-client.js#L5-L7), [models.js:10-40](../src/models.js#L10-L40) |

### 2.2 Archify's component view

The archify architecture analysis has **12 components, 22 connections, 3 narrative cards
and 2 boundary regions** (`blob_workers` wraps `lid`, `helper`, `rec`; `sw_context` wraps
`sw`). Its component IDs map to files like this:

| Archify id | Label | File | Explainer |
|---|---|---|---|
| `app` | Page controller | `src/app.js` | [app.md](modules/app.md) |
| `session` | Recording session | `src/session.js` | [session.md](modules/session.md) |
| `language` | Language client | `src/language.js` | [language.md](modules/language.md) |
| `models` | Model loader | `src/models.js` | [models.md](modules/models.md) |
| `transcript` | Transcript state | `src/transcript.js` | [transcript.md](modules/transcript.md) |
| `audio` | Microphone capture | `src/audio.js` | [audio.md](modules/audio.md) |
| `bridge` | Worker bridge | `src/worker-client.js` | [worker-client.md](modules/worker-client.md) |
| `sw` | Service worker | `sw.js` | [sw.md](modules/sw.md) |
| `lid` | Language-ID worker | `src/lid.js` | [lid.md](modules/lid.md) |
| `helper` | Helper threads | `src/helper.js` | [helper.md](modules/helper.md) |
| `rec` | Recognition worker | `src/worker.js` | [worker.md](modules/worker.md) |
| `assets` | Static assets | `/tinyasr*.wasm`, `/models/*` | [§9](#9-model-and-asset-loading) |

Archify's 22 connections, grouped by source:

- **app**: → session "Record / Clear" · → language "lidBoot() at startup" · → transcript
  "Paint view snapshots" · → bridge "Boot recognition worker" · → sw "Register if not
  isolated" (dashed).
- **session**: → audio "openMic(raw) -> 40 ms chunks" · → language "verdict() on speech
  steps" · → models "getModel(lang)" · → transcript "paragraph anchors" · → bridge
  "post audio / start / replay".
- **language**: → lid "engineWorker -> predict" · → models "tinylid.bin + allowlist" ·
  → bridge "load sources + WASM".
- **lid**: → language "ready / probs" · → helper "spawn helpers too".
- **models**: → assets "fetch .gz -> plain fallback" · → bridge "post model bytes".
- **bridge**: → rec "Blob worker + messages" · → assets "fetch WASM + JS source".
- **rec**: → helper "spawn threads − 1" · → app "ready / loaded / events".
- **sw**: → assets "COOP / COEP headers".

Note one omission: `app.js` statically imports `models.js` (and calls `getModel("en", …)`),
but there is no `app → models` connection in the archify graph. The code-analysis import
graph shows that edge (`src/app.js:2 → src/models.js`). Also, `index.html` itself is not a
component: the architecture analysis references it only inside the `app` detail ("Entry ES
module loaded by index.html (line 9)").

The three archify summary cards describe the main ideas:

> **One page thread, two engines** — app.js is the only DOM module; other page modules
> return values or call ui callbacks. Recognition and language ID each get a Blob worker;
> threads.js is prepended to both bodies. worker.js and lid.js each instantiate tinyasr
> WASM; helper.js supplies their extra threads.
>
> **Thread gate** — threads > 1 only when crossOriginIsolated and SharedArrayBuffer exist;
> otherwise threads is 1. app.js registers sw.js on a secure, non-isolated page and
> reloads once to let it claim the page. sw.js adds COOP/COEP to every non-opaque
> response. If isolation still fails, WASM runs single-threaded.
>
> **Wiring is runtime text** — worker-client.js fetches thread/worker/helper/lid source
> text and builds Blob workers. Each Blob is threads.js plus one worker body; helper.js
> is loaded as text inside the worker. The recognition Worker lives behind
> setWorker/postWorker; language.js keeps its own lid handle.

### 2.3 Runtime contexts

There are more execution contexts than files. Each context has its own JavaScript globals:

| Context | Created by | Code that runs there | Lifetime |
|---|---|---|---|
| Page thread | the browser, from `index.html` | the seven page ES modules | the tab |
| Audio worklet | `new AudioWorkletNode(ctx, "p")` in `audio.js` | inline `class P extends AudioWorkletProcessor` source | one per `openMic()` call (microphone open) |
| Recognition worker | `engineWorker(s, s.worker)` in `app.boot()` | `threads.js` + `worker.js` | one per page |
| Recognition helpers | `threads.js` `instantiate()` | `helper.js`, one per extra thread | same as the recognition worker |
| Language-ID worker | `lidBoot()` → `engineWorker(s, s.lid)` | `threads.js` + `lid.js` | one per page |
| Language-ID helpers | `threads.js` `instantiate()` inside it | `helper.js`, one per extra thread | same as the lid worker |
| Service worker | `navigator.serviceWorker.register("sw.js")` | `sw.js` | browser-managed worker |

Key consequences:

- **The two engines do not share memory.** `threads.js` is evaluated separately inside
  each Blob worker, so `MEM`, `H`, `ctl`, `runTask` are separate per engine. Recognition
  and tinylid therefore run concurrently (and each has its own helper set).
- **Page modules share one module instance and one global scope.** For example, the
  `worker` handle in `worker-client.js` is set once (`setWorker`) and used by `postWorker`
  from `session.js`, `models.js` and `app.js`.
- **The AudioWorklet has its own scope** (no `window`, no page globals) and only talks to
  the page through `port.postMessage`.
- **The service worker never touches app state.** It only wraps responses.

### 2.4 Page modules vs functional modules

Of the seven page modules only `app.js` reads or writes the DOM (verified by searching
the other files for `document`, `innerHTML`, `textContent`, `classList` and friends):

- `app.js` owns the element lookups, event listeners, rendering and status text.
- `session.js`, `language.js`, `models.js`, `transcript.js`, `audio.js` and
  `worker-client.js` are **DOM-free**. They take inputs as arguments and return values or
  call callbacks that the caller supplies:
  - `session.onRecordClick(ui)`, and the `ui` object `app.js` builds (`status`, `mic`,
    `lid`, `transcript`, `model`);
  - `getModel(lang, report)` with a `report({lang, phase, ...})` callback;
  - everything else returns data (`transcriptView()`, `verdict()`, `loadWorkerSources()` …).
- "DOM-free" is not "browser-API-free": these modules do own their non-DOM browser APIs —
  `navigator.mediaDevices` and `AudioContext` (audio), `localStorage` and
  `navigator.language` (language), `navigator.hardwareConcurrency` (worker-client).
- `index.html` has no JavaScript of its own; its element IDs are the HTML↔JS contract
  (see [index-html.md](modules/index-html.md#element-ids-the-contract)).

## 3. Boot: from opening the page to "Ready"

```mermaid
sequenceDiagram
    autonumber
    participant HTML as index.html
    participant APP as app.js (page)
    participant REC as recognition worker
    participant LID as lid worker
    participant SW as sw.js

    HTML->>APP: script type="module" src="./src/app.js"
    Note over APP: static imports load session, audio, transcript,<br/>language, models, worker-client
    APP->>APP: module top-level runs (ui, handlers, first render, SW check)
    APP->>LID: lidBoot() not awaited — own Blob worker + init
    APP->>APP: Promise.all: worker source text, tinyasr wasm, vad, para, mt
    APP->>REC: engineWorker(threads.js + worker.js) → new Worker
    APP->>REC: init {wasm, vad, para, mt, threads, helper}
    REC->>REC: instantiate wasm, start helpers, post ready
    REC-->>APP: ready {threads: H + 1}
    APP->>APP: enable #mic and #clear, ui "Loading the English model…"
    APP->>REC: getModel("en") → model {file, buf}
    REC-->>APP: loaded {file, ms}
    APP->>APP: modelLoaded(file) resolves getModel, hide #dl
    Note over APP: "Ready (N threads). English model loaded — press Record to start."
```

(The service-worker path and the lid path are asynchronous and not strictly ordered with
the rest; the numbers are the sequence of the main recognition path.)

**1. HTML first, module second.** A module script in `<head>` is deferred by default: the
browser parses the whole document first, then evaluates the module graph. That is why
`app.js` may call `getElementById` (and bind listeners) at top level. See
[index.html:9](../index.html#L9) and [index-html.md](modules/index-html.md#script-position-and-why-it-works).

**2. Static imports and top-level values (before `boot()` runs).** Evaluating `app.js`
first evaluates its imports. `worker-client.js` computes the module-level `const threads`
while it loads (see [§8.1](#81-the-thread-gate)) — this is why changing isolation needs a
page reload. Then `app.js` top-level code runs, in source order:

- DOM helpers `$`, `status`, `esc` ([app.js:11-13](../src/app.js#L11-L13));
- the transcript renderer's three `<span>`s and scroll listener
  ([app.js:18-30](../src/app.js#L18-L30));
- `showModel()` ([app.js:35-42](../src/app.js#L35-L42)), the `ui` object
  ([app.js:47-58](../src/app.js#L47-L58)) and the function declarations;
- the `#clear` and `#mic` click handlers, and the initial `renderTranscript(transcriptView())`
  ([app.js:105-107](../src/app.js#L105-L107));
- the service-worker registration block ([app.js:114-120](../src/app.js#L114-L120));
- the final statement: `boot().catch(err => status("Failed to start: " + err.message))`
  ([app.js:121](../src/app.js#L121)).

**3. `boot()` starts two independent things.**
[lidBoot().catch(err => console.warn("tinylid:", err))](../src/app.js#L64) is *not*
awaited: tinylid runs in its own worker and booting it does not block recognition. Then
one `Promise.all` loads the recognition inputs
([app.js:65-71](../src/app.js#L65-L71)):

| Item | Loader | If it fails |
|---|---|---|
| worker source text | `loadWorkerSources()` → text of `threads`, `worker`, `helper`, `lid` | rejects boot |
| tinyasr WASM (`tinyasr`) | `pick("tinyasr")` → try `-relaxed.wasm`, validate, else plain | rejects boot |
| Silero VAD | `fetchModelFile(BASE + "silero_vad.onnx")` → arrayBuffer → `gunzip` | rejects boot |
| tinypar (optional `para` data) | `fetchModelFile(BASE + "tinypar.tpar")` → arrayBuffer → `gunzip` → `.catch(() => null)` | **optional**, becomes `null` |
| threaded WASM (`tinyasr-mt`) | only when `threads > 1`: `pick("tinyasr-mt").catch(() => null)` | optional, becomes `null` |

`fetchModelFile` tries `<name>.gz` first and falls back to `<name>`; `gunzip` delegates
decompression to the browser (`DecompressionStream("gzip")`) only when the bytes start
with the gzip magic `1f 8b` ([models.js:25-40](../src/models.js#L25-L40)).

**4. Recognition worker created and initialised.**
`engineWorker(s, s.worker)` concatenates `threads.js` + `worker.js` into a Blob URL and
returns a `Worker` ([worker-client.js:20-28](../src/worker-client.js#L20-L28)).
`app.js` then sets `w.onmessage = onWorker`, stores the handle with `setWorker(w)` and
posts `{type:"init", wasm, vad, para, mt, threads, helper: s.helper}`. The transfer list is
`[wasm, vad, para?, mt?]` — those buffers move to the worker instead of being copied
([app.js:72-75](../src/app.js#L72-L75)). Inside the worker the `init` branch converts
`vad` and `para` to `Uint8Array`, awaits `instantiate(m, "tinyasr")`, and replies
`{type:"ready", threads: H + 1}` ([worker.js:56-60](../src/worker.js#L56-L60)). If threaded
mode is on, that is also where helpers are started (§8).

**5. On `ready`: enable, then preload English.** `onWorker` enables `#mic` and `#clear`,
sets a base status (`Ready` or `Ready (N threads).`) and starts
`getModel("en", ui.model)` **without awaiting** the promise inside the handler
([app.js:83-91](../src/app.js#L83-L91)). Once the download, gunzip, `postWorker` and worker
load complete, `loaded` comes back; `modelLoaded(m.file)` resolves the promise and `#dl` is
hidden ([app.js:92-94](../src/app.js#L92-L94)). The success/failure status update is
guarded by `if (!isRecording())` so a late boot message cannot overwrite a recording's
"Listening…" status. The English model is always the one preloaded, even if the remembered
language is German; German is fetched on demand.

**6. The language-ID worker boots in parallel.** `lidBoot()` loads the same worker source
texts and `tinyasr` WASM, plus `/models/tinylid.bin` and (if `threads > 1`)
`tinyasr-mt`, creates `engineWorker(s, s.lid)`, and on `ready` stores the list of language
names ([language.js:33-48](../src/language.js#L33-L48)). Its `ready` reply also carries
`threads`, which the page does not use. Until the lid worker is ready, `detect()` returns
`null`; language checks then simply give no verdict, and recognition continues.

**7. The service-worker registration happens on the side.** The block at
[app.js:114-120](../src/app.js#L114-L120) runs when the page is **not** already
cross-origin isolated but is a secure context with `navigator.serviceWorker`: it registers
`sw.js`, waits for `navigator.serviceWorker.ready`, and reloads the page once (tracked in
`sessionStorage` under `tinyasr.coi`). The next load has the COOP/COEP headers from the
service worker and `threads` can become greater than 1. Section [§8](#8-cross-origin-isolation-and-threads)
has the details.

## 4. The recording pipeline

One click on `#mic` calls `onRecordClick(ui)`; because the same button is both Record and
Stop, the function's first check is `if (recording) { stopMic(ui); return; }`
([session.js:17-18](../src/session.js#L17-L18)). The button text, `on` class and
`disabled` state are only changed through `ui.mic(...)`.

### 4.1 Start

```mermaid
sequenceDiagram
    autonumber
    actor U as user
    participant A as app.js (ui)
    participant S as session.js
    participant M as models.js
    participant AU as audio.js + AudioWorklet
    participant W as recognition worker
    participant T as transcript.js

    U->>A: click #mic
    A->>S: onRecordClick(ui)
    S->>S: busy(ui, true) → ui.mic({disabled: true})
    S->>M: getModel(lastLang(), ui.model)
    M-->>S: model loaded (download happens here if needed)
    S->>T: ui.transcript(newParagraph())
    S->>AU: openMic(true, onChunk)
    AU-->>S: 16 kHz Float32Array chunks arrive via onChunk
    S->>W: start {file, lang}
    S->>A: ui.mic(Stop, on), ui.status("Listening… …")
    loop every chunk
        S->>S: recAudio.push(x.slice()) then autoStep(rec, ui)
        S->>W: audio {x} (transfer x.buffer)
        W-->>A: events {ev}
        A->>T: applyEvents(m) → transcriptView()
        A->>A: renderTranscript(view)
    end
```

In code ([session.js:17-53](../src/session.js#L17-L53)):

1. `startLang = lastLang()` (saved preference → browser language → `"en"`; see
   [language.md](modules/language.md#the-language-preference)). If that model is not loaded
   yet the page says "Downloading the model…", then `await getModel(startLang, ui.model)`
   blocks the start until the worker has the model.
2. `recAudio = []` — the recording's audio buffer. `ui.transcript(newParagraph())` returns
   the view of the new paragraph and `app.js` paints it. `rec.para = currentParagraph()`
   stores a reference to that paragraph's word array (this anchor matters for replay).
3. `const rec = { lang, file, step: 0, busy: false, done: false, para }` is the recording
   state (later also `confirmed` and `cleared`). `const { stream, ctx } = await
   openMic(true, onChunk)` opens the microphone with browser processing disabled (the
   model was trained on raw audio).
4. Only after the mic is open: `postWorker({type:"start", file: M.file, lang: startLang})`,
   then `recording = { stream, ctx, rec }`, then `ui.mic({disabled:false, text:"■ Stop",
   on:true})` and `ui.status("Listening… (English, detecting the language)")`.
5. Any error in the `try` (microphone permission, model download, openMic, …) lands in the
   `catch`: the button is re-enabled and the status is set to `"Microphone: " + err.message`
   ([session.js:52](../src/session.js#L52)).

### 4.2 Audio chunks in, events out

**Capture.** `audio.js` puts the microphone stream through an inline AudioWorklet. The
worklet resamples from the device rate to 16 kHz with a 3-tap average (when downsampling
by at least 2×) and linear interpolation, then posts a `Float32Array` once it has at
least 640 samples (40 ms at 16 kHz) ([audio.js:9-15](../src/audio.js#L9-L15)). Details in
[audio.md](modules/audio.md).

**`onChunk` (session.js).** For every chunk ([session.js:28-46](../src/session.js#L28-L46)):

- it tracks `peak` (max absolute sample) and `heard` (sample count) to detect a dead
  microphone; after 2 s of near-zero audio it reopens the mic once with browser
  processing enabled and, if it is still silent, writes a diagnostic status. (See
  [session.md](modules/session.md#silence-fallback).)
- `recAudio.push(x.slice())` keeps a copy of the audio (language checks and replays need
  the whole recording), **then** `postWorker({type:"audio", x}, [x.buffer])` transfers the
  original buffer to the worker. After the transfer `x.buffer` is detached, so the copy
  has to happen first.
- `autoStep(rec, ui)` (below) may start a language check.

**Recognition worker.** `audio` is handled at [worker.js:78-79](../src/worker.js#L78-L79):
`withPcm(x, p => x.tinyasr_session_push(S, p, x.length))` copies the samples into wasm
memory as `Float32Array`, calls `tinyasr_session_push`, and deallocates afterwards. The
call returns a pointer to a JSON string; `str(ptr)` reads it and `JSON.parse` turns it
into events, which are posted as `{type:"events", ev}` — once per audio chunk (the call
returns the events for the pushed samples). `withPcm` is at
[worker.js:11-15](../src/worker.js#L11-L15).

**Painting.** `app.js`'s `onWorker` handles `events` with
`renderTranscript(applyEvents(m))` ([app.js:97-99](../src/app.js#L97-L99)). `applyEvents`
updates transcript state and returns a plain-text snapshot; `renderTranscript` puts it
into three `<span>`s in `#out` and keeps the view scrolled to the bottom unless the user
scrolled up ([app.js:18-30](../src/app.js#L18-L30)). No HTML from the transcript is
interpreted: the snapshot is written with `textContent`. The transcript data model is
section [§6](#6-the-transcript-model); rendering is in [app.md](modules/app.md#rendering-the-transcript).

### 4.3 Stop and Clear

**Stop** ([session.js:129-137](../src/session.js#L129-L137)): `stopMic(ui)` takes the
current `recording`, sets it to `null`, marks `rec.done = true`, closes the microphone
(`closeMic`: stop all tracks, `ctx.close()`), kicks off `finalCheck(rec, ui)` **asynchronously**
unless the recording was cleared, posts `{type:"stop"}` and resets the button/status
(`ui.mic({disabled:false, text:"● Record", on:false}); ui.status("Stopped.")`).

The worker's `stop` branch calls `stop()` ([worker.js:47-51](../src/worker.js#L47-L51)):
if a session exists, it posts the final events from `tinyasr_session_finish(S)`, frees
the session (`tinyasr_session_free`) and clears `S`; then it replies `{type:"stopped"}`,
which `app.js` does not handle. The final events are delivered through the same `events`
branch and painted the same way.

`finalCheck` is still in flight after all this; it may decide the language was different
and call `switchTo` with `finish: true`, which makes the worker replay in the new language
and finish again (§5.3). That is why the status can change from "Stopped." to
`Done: … (detected …)` a moment later.

**Clear** ([app.js:105](../src/app.js#L105), [session.js:15](../src/session.js#L15),
[transcript.js:23-25](../src/transcript.js#L23-L25)): the `#clear` click calls
`markCleared()` first — if a recording is active, `rec.cleared = true` — then
`clearTranscript()` resets the transcript state and returns an empty view that
`app.js` paints (the placeholder appears). After a clear, `finalCheck` is skipped on Stop
(`if (r.rec && !r.rec.cleared)`) and `switchTo` refuses to apply a pending language switch
(`rec.cleared` is one of its guards). The microphone keeps recording if it was recording:
new words after Clear can appear in the transcript.

### 4.4 Recording state at a glance

`session.js` keeps one module-level `recording`: `null` or `{stream, ctx, rec}`.
`rec` is the per-recording record:

| field | set in | meaning |
|---|---|---|
| `lang`, `file` | `onRecordClick` | current language code and its model file (`MODELS[lang].file`) |
| `step` | `autoStep` | index into `LID_AT`; advanced when a check got a verdict (not `undefined`) |
| `busy` | `autoStep` | a verdict request is in flight; only one language check at a time |
| `done` | `stopMic` | the recording stopped (late async work checks this) |
| `para` | `onRecordClick` | the paragraph word array this recording writes into |
| `confirmed` | `autoStep` (before `switchTo`) | a sure verdict has already confirmed a language (raises the bar for later switches) |
| `cleared` | `markCleared` | the user pressed Clear during this recording; no final check, no switch |

`recAudio` (module-level array), `peak`, `heard`, `raw` (closure variables in
`onRecordClick`), and the app's `follow` flag are the other pieces of live state around a
recording. The `recording?.rec === rec` comparisons guard async callbacks against a newer
recording.

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Starting: Record click
    Starting --> Idle: error (model, microphone)
    Starting --> Recording: start posted, recording object set
    Recording --> Recording: chunk → recAudio + audio message → events
    Recording --> Recording: autoStep → verdict → switchTo → replay
    Recording --> Idle: Stop click — stopMic
    note right of Idle
        after Stop, finalCheck may still run asynchronously
        and, if the language changed, send replay with finish: true
    end note
```

## 5. Language auto-detection

The app only auto-selects **English** or **German**; the allowlist is the set of keys of
`MODELS` (`canAuto = l => Object.hasOwn(MODELS, l)`). tinylid itself is a 60-class
language identifier in the tinyasr WASM (code comment: "v14, 2026-11-23") and still
classifies all its classes; `verdict` uses the overall top-1 language and its confidence,
so the thresholds stay calibrated. Only a top language that is in the allowlist can be
used for switching ([language.js:6-20](../src/language.js#L6-L20)).

### 5.1 The speech-only filter

tinylid must not see pauses or room noise. `speechOnly(a)` ([language.js:65-82](../src/language.js#L65-L82)):

- splits the 16 kHz samples into 30 ms frames (`hop = 480`), computes
  `10·log10(mean square + 1e-12)` for each frame;
- takes the 10th percentile of the frame energies as the noise floor (`floor`), and
  `thr = max(floor + 12, -55)` (12 dB above the floor, at least −55 dBFS);
- marks frames above the threshold, plus `pad = round(0.2 s / 0.03 s) = 7` frames on each
  side (200 ms of context), and concatenates the kept frames in order;
- returns a new `Float32Array` of speech (or an empty subarray if there is not a single
  30 ms frame).

### 5.2 The check schedule (`LID_AT`) and a verdict

`LID_AT` ([language.js:12](../src/language.js#L12)) is
`[[1, 0.85], [2, 0.75], [5, 0.6], [10, 0.6], [20, 0.6]]` — pairs of
`[seconds of speech, minimum probability]`:

| step | speech heard | minimum top-1 probability to count as "sure" |
|---:|---:|---:|
| 0 | 1 s | 0.85 |
| 1 | 2 s | 0.75 |
| 2 | 5 s | 0.60 |
| 3 | 10 s | 0.60 |
| 4 | 20 s | 0.60 |

`verdict(x, sec, minP)` ([language.js:85-91](../src/language.js#L85-L91)) is the pure
client-side rule:

1. `sp = speechOnly(x)`. If `sp.length < sec * 16000`, return **`undefined`** — not enough
   speech yet; the step is *not* consumed and will be tried again on the next chunk.
2. `detect(sp.slice(0, sec * 16000))` sends exactly `sec` seconds of speech to the lid
   worker (a copy — the buffer is transferred). It returns `null` when the lid worker is
   not ready/answers `null`, or `{lang, p, top}` where `top` is *all* languages sorted by
   probability.
3. `r.sure = r.p >= minP && r.lang !== "other"`. The return value is that object (or
   `null`).

`autoStep(rec, ui)` ([session.js:59-84](../src/session.js#L59-L84)) is called from
`onChunk` on every audio chunk and gates on, in order: `rec.busy`, `rec.done`,
`rec.step >= LID_AT.length`; the raw sample count (`n >= sec*16000`, a coarse gate before
`speechOnly` runs); then sets `rec.busy = true`, concatenates all of `recAudio` into one
`Float32Array`, and calls `verdict(x, sec, minP)`.

```mermaid
flowchart TD
    A["audio chunk → autoStep(rec, ui)"] --> B{"busy / done / all steps used?"}
    B -- yes --> Z["return"]
    B -- no --> C{"raw samples ≥ sec × 16000?"}
    C -- no --> Z
    C -- yes --> D["verdict(x, sec, minP)"]
    D --> E{"enough speech after speechOnly?"}
    E -- "no (undefined)" --> Z2["step not advanced; retry next chunk"]
    E -- "yes" --> F["lid worker: tinylid on first sec s of speech"]
    F --> N{"r === null?"}
    N -- yes --> Z4["step advanced, return"]
    N -- no --> G["ui.lid(lidText(r, sec, minP)) — top 5 in #lid"]
    G --> H{"sure? p ≥ minP and lang ≠ other"}
    H -- no --> Z
    H -- yes --> I{"lang in MODELS allowlist en / de?"}
    I -- no --> Z3["status: sounds like X, staying with current language"]
    I -- yes --> J{"lang equals rec.lang?"}
    J -- yes --> K["rec.confirmed = true · saveLang · status detected"]
    J -- no --> L{"rec.confirmed and p below 0.8?"}
    L -- yes --> Z
    L -- no --> M["saveLang · rec.confirmed = true · switchTo(rec, r, ui)"]
```

After the promise settles, `rec.busy = false`; if the result is not `undefined` the step
index advances (`rec.step++`) regardless of whether the verdict was "sure". That makes the
schedule "1, 2, 5, 10, 20 s of speech"; a verdict that dismissed a language does not get
retried at the same step. (The comment above `autoStep` mentions only "1, 2 and 5 s"; the
constant has five entries.)

The extra gate at [session.js:80](../src/session.js#L80) — once `rec.confirmed` is true,
only a probability of at least 0.8 can switch — is described in the source as preventing
"ru/uk flip-flop": after a sure verdict, a later, only mildly sure verdict for another
language should not bounce the session back and forth. `saveLang(lang)` writes
`localStorage["tinyasr.lang"]`; `lastLang()` chooses where the next recording starts.

### 5.3 Switching language: `switchTo` and `replay`

`switchTo(rec, r, ui, sure = true)` ([session.js:113-124](../src/session.js#L113-L124)):

1. status: `Listening… switching to <Language> (NN%)` plus `, downloading its model` when
   `isLoaded` is false (only while the recording is live). `await getModel(r.lang, ui.model)`.
   If the model cannot load → status `Could not load the <language> model: …` and return;
   the old language and session stay in place.
2. Three guards abandon the switch if something newer happened meanwhile: a different
   recording is now active, the recording was cleared, or the recording is done and the
   current paragraph is no longer `rec.para` (a new recording started a new paragraph).
3. `rec.lang = r.lang; rec.file = M.file`. `live = recording?.rec === rec`.
4. `postWorker({type:"replay", file: rec.file, lang: r.lang, chunks: recAudio.map(c => c.slice()), finish: !live})`.
   The chunks are *copies* (structured-cloned), not transferred. `finish` is true when the
   switch happens after Stop (the `finalCheck` case), false during live recording.
5. Status becomes `Listening… <Language> (detected, NN%)` when live, or
   `Done: <Language> (detected, NN%)` when not. With `sure = false` (the
   "likeliest, not sure" path from `finalCheck`) the parenthetical reads
   `likeliest, not sure`.

Worker side ([worker.js:69-77](../src/worker.js#L69-L77)): `replay` frees the old session
**without posting its events**, sets `M = models[m.file]`, creates a new session in
`m.lang`, pushes every chunk with `tinyasr_session_push` collecting all events into one
array, and posts `{type:"events", reset:true, ev}`. `reset:true` tells the transcript to
clear the current paragraph in place before applying those events (see §6). Then
`if (m.finish) stop()` posts the final events and frees the session. The whole replay is
synchronous inside one message handler, so no live chunk can interleave.

### 5.4 The final check at Stop

`finalCheck(rec, ui)` ([session.js:89-108](../src/session.js#L89-L108)) runs only when the
language was not already confirmed (`rec.confirmed`) and there is audio. It counts
`sec = speechOnly(x).length / 16000` and gives up outside **0.5 s … 30 s** ("long
recordings: the checks while recording decided (or the language stays)"). Then:

- `r = await verdict(x, sec, 0.6)`; `null` → return; `undefined` is not expected here
  because `sec` came from `speechOnly`.
- shows `ui.lid(lidText(r, sec, 0.6))`;
- **sure** (`r.sure`): if `canAuto(r.lang)` → `saveLang(r.lang)`; if it differs from
  `rec.lang` → `switchTo(rec, r, ui)`.
- **not sure**: `t = likeliest(r)` → the highest-ranked language in `r.top` that is in the
  allowlist and has probability at least 0.1 ([language.js:93](../src/language.js#L93)).
  If `t.p >= LID_MOVE` (0.4) and `t.lang !== rec.lang`, it calls
  `switchTo(rec, t, ui, false)`. `LID_MOVE`'s comment says that on 949 unsure clips the
  top language was right 15–34% below that probability and 51–55% above it. This path
  does **not** call `saveLang` — the uncertain guess is used for this recording only.

The `#lid` line shows tinylid's last answer: top 5 languages with percentages, the
seconds of speech, and — when the result was not sure — `(not sure: needs NN%)`
(`lidText`, [language.js:95-98](../src/language.js#L95-L98)).

### 5.5 The language preference

- `savedLang()` reads `localStorage["tinyasr.lang"]`; only a language that `canAuto`
  accepts is returned (otherwise `null`). Both read and write are inside `try/catch`
  (storage may be unavailable).
- `lastLang()` is the saved language, else the first two letters of `navigator.language`
  if that is in the allowlist, else `"en"` ([language.js:18-28](../src/language.js#L18-L28)).
- `saveLang(l)` stores it. It is called when a sure verdict confirms the current
  language (autoStep), just before a switch (autoStep), and for a sure finalCheck verdict.
  An unsure "likeliest" switch at Stop is not remembered.
- The **English model is always preloaded at boot** (`app.js:87`); the remembered
  language only decides where the *next recording* starts.

## 6. The transcript model

`transcript.js` is a small, DOM-free state machine. Its whole state is three arrays
([transcript.js:2](../src/transcript.js#L2)):

- `paras` — an array of paragraph word arrays. There is always at least one paragraph
  (`[[]]` initially). Paragraphs are separated by blank lines when rendered.
- `openW` — the "open" (live) words from the latest `partial` event.
- `tail` — the tentative tail words from the latest `partial` event.

A **word** is an object from the JSON that tinyasr returns. `transcript.js` reads only
`text` and `join`: `text` is the string shown (it can be `"\n"` or `"\n\n"`), and `join:
true` suppresses the space that would otherwise be inserted before the word (the comment
calls this for Khmer syllables). Words from all events are kept in array order.

### 6.1 Events → state

`applyEvents(m)` ([transcript.js:27-37](../src/transcript.js#L27-L37)) consumes an
`events` message:

| message / event | effect on state |
|---|---|
| `m.reset === true` (present on `replay` replies) | clears the **last paragraph's array in place** (`paras[last].length = 0`), then `openW = []`, `tail = []`; the following events of the same message refill it |
| `{type:"commit", words}` | `paras[last].push(...words)`; `openW = []`, `tail = []` |
| `{type:"replace", words}` | replaces the whole current paragraph's words (`splice(0, len, ...words)`); clears `openW`, `tail` |
| `{type:"partial", open, tail}` | sets `openW` and `tail` to the new arrays |

Clearing the paragraph **in place** is deliberate: `session.js` stored
`rec.para = currentParagraph()` at record start and later tests
`currentParagraph() !== rec.para` to detect that a newer recording (new paragraph) began;
`switchTo` also lets a finished recording's re-decode only happen while the paragraph is
still its own. Replacing the array on reset would break that anchor.

### 6.2 The view

`transcriptView()` ([transcript.js:11-19](../src/transcript.js#L11-L19)) returns a
four-field plain-text snapshot:

| field | content |
|---|---|
| `empty` | `true` iff there are no frozen, open or tail words (the caller shows the placeholder) |
| `frozen` | all paragraph words as text, non-empty paragraphs joined with `"\n\n"` |
| `open` | the open words as text, with a leading space when there is frozen text and `openW[0].join` is false |
| `tail` | the tail words as text, with a leading space when there is frozen or open text and `tail[0].join` is false |

`spans(ws)` ([transcript.js:4-9](../src/transcript.js#L4-L9)) is the word-to-text rule: a
newline word is emitted as its text alone, and every other word after the first gets a
leading space unless it has `join`. The view is plain text: `app.js` sets `textContent`
on its three `<span>`s, so no transcript content is ever parsed as HTML.

The API around the state is tiny:

- `newParagraph()` — pushes a fresh `[]` only if the last paragraph has words, and
  returns the view. Called when a recording starts.
- `currentParagraph()` — returns the last paragraph **array reference** (used for `rec.para`).
- `clearTranscript()` — resets `paras = [[]]`, `openW = []`, `tail = []` and returns the
  empty view. Called only by the `#clear` handler in `app.js`, after `markCleared()`.
- `applyEvents(m)` — returns the new view.

A worked example of the view (not actual output): with
`paras = [[{text:"hello"}, {text:"world"}]]`, `openW = [{text:"how"}, {text:"are"}]` and
`tail = [{text:"you"}]`, the view is frozen `"hello world"`, open `" how are"`, tail
`" you"` — concatenated `"hello world how are you"`.

## 7. Worker message protocol

All communication is `postMessage` with structured-cloneable objects; arrays that are
listed in a transfer list are moved, not copied. The page's recognition worker is reached
through `postWorker(message, transfer)` ([worker-client.js:32](../src/worker-client.js#L32)),
which posts to the handle set by `setWorker`. The lid worker has its own handle inside
`language.js`.

### 7.1 Page → recognition worker

| `type` | payload | transfer | when |
|---|---|---|---|
| `init` | `{wasm, vad, para, mt, threads, helper}` | `wasm, vad, para?, mt?` | `app.boot()` once ([app.js:75](../src/app.js#L75)) |
| `model` | `{file, buf}` | `buf` | `models.getModel` after gunzip ([models.js:83](../src/models.js#L83)) |
| `start` | `{file, lang}` | — | recording starts ([session.js:48](../src/session.js#L48)) |
| `replay` | `{file, lang, chunks, finish}` | — (chunks are copies via `slice()`) | a language switch ([session.js:121](../src/session.js#L121)) |
| `audio` | `{x}` (`Float32Array`) | `x.buffer` | every chunk ([session.js:44](../src/session.js#L44)) |
| `stop` | `{}` | — | Stop ([session.js:134](../src/session.js#L134)) |

### 7.2 Recognition worker → page

| `type` | payload | when | `onWorker` in app.js |
|---|---|---|---|
| `ready` | `{threads: H+1}` | after `init` finished instantiating | enables `#mic`/`#clear`, status, starts English `getModel` |
| `loaded` | `{file, ms}` | after `model` loaded (`ms` is informational) | `modelLoaded(file)`; hides `#dl` |
| `events` | `{ev}` — or `{ev, reset: true}` after `replay` | after `audio` (`session_push`), `replay`, `stop` (`session_finish`) | `renderTranscript(applyEvents(m))` |
| `stopped` | `{}` | after `stop` | ignored (no branch) |
| `error` | `{text}` | any exception in the worker's `onmessage` | `status("Error: " + text)` |

The worker's inbound branch table is at [worker.js:53-84](../src/worker.js#L53-L84):
`start` first calls `stop()` (which may post the previous session's final events), then
`M = models[m.file]; S = newSession(m.lang)`; `audio` does nothing when `S` is 0;
`stop` calls `stop()` then posts `stopped`; `init` awaits `instantiate(...)`; `model`
calls `load(file, buf)`; errors are caught around the whole handler and posted as
`error` with `String(err && err.stack || err)`.

### 7.3 Page → language-ID worker

Created and owned by `language.js` (`lidBoot`, `detect`):

| `type` | payload | transfer | meaning |
|---|---|---|---|
| `init` | `{wasm, model, mt, threads, helper}` | `wasm, model, mt?` | once from `lidBoot()` ([language.js:47](../src/language.js#L47)) |
| `predict` | `{id, x}` | `x.buffer` | one clip; `id` is an incrementing request number ([language.js:60](../src/language.js#L60)) |

### 7.4 Language-ID worker → page

| `type` | payload | when |
|---|---|---|
| `ready` | `{langs, threads}` | after `init`; `langs[i]` is the language name of index `i` ([lid.js:13-16](../src/lid.js#L13-L16)) |
| `probs` | `{id, probs}` — `Float32Array` of `n` probabilities, or `null` if the predict return code was not 0 | per `predict` ([lid.js:24](../src/lid.js#L24)) |

`language.js`'s `onmessage` stores `lidLangs = m.langs` on `ready` and resolves
`lidWait[m.id](m.probs)` on `probs` ([language.js:42-46](../src/language.js#L42-L46)).
`detect` then builds the sorted `{lang, p}` list from `probs` and `lidLangs`; all classes
are kept because the allowlist may rank anywhere.

### 7.5 Transcript events

The events themselves are JSON that tinyasr's `tinyasr_session_push` /
`tinyasr_session_finish` return through the WASM boundary; the worker only parses and
forwards them. The shapes consumed by `transcript.js` are:

```json
{
  "ev": [
    { "type": "partial", "open": [ { "text": "…" } ], "tail": [ { "text": "…" } ] },
    { "type": "commit",  "words": [ { "text": "…" } ] },
    { "type": "replace", "words": [ { "text": "…" } ] }
  ]
}
```

Only `type` and the listed fields are read on the page. The wrapper adds `reset: true` to
the message (not to an event) for `replay` replies. The same event array applies to a
`finish` reply; there is no separate "final" event type.

## 8. Cross-origin isolation and threads

### 8.1 The thread gate

More than one thread needs shared memory. The page-side decision is a single
module-level constant ([worker-client.js:4](../src/worker-client.js#L4)):

```js
export const threads = self.crossOriginIsolated && typeof SharedArrayBuffer === "function"
    ? Math.min(4, navigator.hardwareConcurrency || 1)
    : 1;
```

So threads are allowed only when the page is **cross-origin isolated** and
`SharedArrayBuffer` exists. The cap is 4 (1 main + up to 3 helpers). In our runtime check
`navigator.hardwareConcurrency` was 14, so `threads` was 4 and the worker reported
`ready {threads: 4}`.

Because `threads` is evaluated once when `worker-client.js` first loads, a change of
isolation only takes effect after a reload — which is exactly what the service-worker
path arranges. `threads` is then passed through `init`; `app.js` also uses it to decide
whether to fetch the `-mt` WASM build at all
(`threads > 1 ? pick("tinyasr-mt").catch(() => null) : null`).

Inside the worker, `instantiate` re-checks everything
([threads.js:15](../src/threads.js#L15)):
`m.mt && m.threads > 1 && self.crossOriginIsolated && typeof SharedArrayBuffer === "function"`.
If any condition fails it takes the single-threaded branch with the plain `m.wasm`.

### 8.2 The service worker: adding COOP / COEP

A static host (the comment names GitHub Pages) cannot set response headers, and
`python -m http.server` does not send them either. Cross-origin isolation needs
`Cross-Origin-Opener-Policy: same-origin` plus `Cross-Origin-Embedder-Policy:
require-corp` on the document. `sw.js` ([sw.js:3-16](../sw.js#L3-L16)):

- `install` → `self.skipWaiting()` (new worker activates without waiting for old clients);
- `activate` → `ev.waitUntil(self.clients.claim())` (it takes control of existing pages);
- `fetch` → for every request: skip the request and leave the browser default if
  `r.cache === "only-if-cached"` and the mode is not same-origin (that combination is
  invalid for `fetch()`); otherwise `ev.respondWith(fetch(r).then(res => …))`;
  - an opaque response (`res.status === 0`) is returned unchanged (its headers cannot be
    read);
  - otherwise the code copies the headers with `new Headers(res.headers)` and sets
    `Cross-Origin-Opener-Policy: same-origin`,
    `Cross-Origin-Embedder-Policy: require-corp`,
    `Cross-Origin-Resource-Policy: cross-origin`;
  - returns `new Response(res.body, {status, statusText, headers: h})`, streaming the
    original body.

The service worker **does not cache anything** — despite its name its job is header
injection. No `caches` API is used.

Registration is driven from `app.js` ([app.js:114-120](../src/app.js#L114-L120)):

```js
if (!self.crossOriginIsolated && window.isSecureContext && "serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").then(() => navigator.serviceWorker.ready).then(() => {
        let tried = false;
        try { tried = sessionStorage.getItem("tinyasr.coi") === "1"; sessionStorage.setItem("tinyasr.coi", "1"); } catch { }
        if (!tried) location.reload();
    }).catch(err => console.warn("sw.js:", err));
}
```

- Only a secure context (https or localhost) without isolation and with Service Worker
  support registers. On localhost the app is secure; on plain http elsewhere it is not.
- After `navigator.serviceWorker.ready` the flag `tinyasr.coi` in `sessionStorage` makes
  the reload happen at most once: first time `tried` is false → flag set → `location.reload()`;
  later loads have `tried === true` → no reload. If the flag cannot be written
  (`sessionStorage` throws), `tried` stays false and each load would reload again — the
  guard depends on session storage working.
- A failed registration only warns: the app continues **single-threaded**.

```mermaid
sequenceDiagram
    participant T as tab (page)
    participant SW as sw.js
    T->>T: module eval — not isolated yet: threads = 1
    T->>SW: navigator.serviceWorker.register("sw.js")
    SW->>SW: install → skipWaiting then activate → clients.claim
    T->>T: await navigator.serviceWorker.ready
    alt sessionStorage tinyasr.coi is not "1"
        T->>T: set it to "1" then location.reload()
    end
    T->>SW: next page load: every fetch goes through the fetch handler
    SW-->>T: response + COOP same-origin + COEP require-corp + CORP cross-origin
    Note over T: crossOriginIsolated true → threads = min(4, hardwareConcurrency)
```

Runtime check: after the page was loaded, `self.crossOriginIsolated` was `true`, the
service worker script URL was `http://127.0.0.1:3099/sw.js`, and a `page.fetch("/src/app.js")`
response carried `cross-origin-opener-policy: same-origin`,
`cross-origin-embedder-policy: require-corp` and
`cross-origin-resource-policy: cross-origin`.

### 8.3 Shared-memory WASM: `instantiate`

`threads.js` is the prelude of both worker bodies; it is not an ES module. Its globals
are `MEM` (the `WebAssembly.Memory`), `H` (helper count), `ctl` (the shared control
`Int32Array`), `runTask`, plus the helpers `mem()`, `str(p)`, `parallel_for(n, task, ctx)`
and `instantiate(m, name)`.

`instantiate(m, name)` ([threads.js:13-53](../src/threads.js#L13-L53)) with `name =
"tinyasr"`:

**Threaded branch** (all conditions from §8.1 true):

1. `MEM = new WebAssembly.Memory({ initial: 1024, maximum: 16384, shared: true })` — 1024
   pages of 64 KiB = 64 MiB initial, 16384 pages = 1 GiB maximum.
2. `ctl = new Int32Array(new SharedArrayBuffer(64))` — 16 32-bit slots (used: 0–5, see
   table).
3. `new WebAssembly.Module(m.mt)` and `new WebAssembly.Instance(mod, { env: { memory: MEM,
   now, parallel_for } })`. The threaded build's imports are exactly `env.memory` (shared),
   `env.now` (the clock, `performance.now()/1000`) and `env.parallel_for` (the JS function
   below). `runTask = ex["tinyasr_web_task"]`; if it is missing → `"not a threaded build"`
   → error → single-thread fallback.
4. `alloc = ex.tinyasr_alloc`, `STACK = 1 << 20` (1 MiB). Blob URL for the `m.helper`
   source (the text of `helper.js`). For `k = 1 … m.threads − 1`: spawn a `Worker(src)`
   and send it `{mod, name, memory: MEM, ctl, top: alloc(STACK) + STACK, tls:
   alloc(ex.__tls_size.value), spin: SPIN}`. Each worker replies `"up"` (handshake); a
   10 s timeout rejects with `"helper startup timed out"`.
5. On success `H = helpers.length` (= `threads − 1`), detach the handlers, return the
   exports. Report thread count `H + 1`.

**Single-threaded branch** (fallback):

```js
const ex = new WebAssembly.Instance(new WebAssembly.Module(m.wasm), { env: { now } }).exports;
MEM = ex.memory;
return ex;
```

`H` stays 0 (so wrappers skip `set_parallel_for`), `MEM` is the module's own exported
memory. The threaded attempt, if it was tried and failed, terminates every helper, sets
`runTask = null`, warns `console.warn(name + ": using one thread", err)`, and falls
through to this branch. The `finally` clears the timeout and revokes the helper blob URL.

After `instantiate`, each wrapper registers threading with its engine:
`x.tinyasr_set_parallel_for(m, x.tinyasr_web_parallel_for(), 0, H + 1)` when loading a
model ([worker.js:30](../src/worker.js#L30)) and
`ex.tinylid_set_parallel_for(h, ex.tinyasr_web_parallel_for(), 0, H + 1)` when loading
tinylid ([lid.js:12](../src/lid.js#L12)).

**Helper worker (`helper.js`)** ([helper.js:3-16](../src/helper.js#L3-L16)): receives the
shared `WebAssembly.Module`, `memory`, `ctl`, its stack top, a TLS block and the spin
count. It instantiates the same module on the shared memory with `imports { memory, now,
parallel_for: () => { throw new Error("nested parallel step") } }`, sets
`e.__stack_pointer.value = top`, calls `e.__wasm_init_tls(tls)`, posts `"up"`, then
loops on Atomics. (A helper cannot start a nested parallel step itself.)

### 8.4 The shared control array and `parallel_for`

`ctl[0..5]` is the complete protocol between the main worker thread and its helpers:

| index | name | written by | meaning |
|---:|---|---|---|
| 0 | step | main | monotonically increasing step counter; `Atomics.add(ctl,0,1)` + `Atomics.notify(ctl,0)` wakes helpers |
| 1 | n | main | number of tasks in this parallel step |
| 2 | next | main + helpers | task index claim, `Atomics.add(ctl,2,1)` |
| 3 | done | helpers | number of helpers that finished this step; main waits for `H` |
| 4 | task | main | task identifier supplied by the WASM runtime (first argument of `runTask`) |
| 5 | ctx | main | context pointer supplied by the WASM runtime (second argument) |

`parallel_for(n, task, ctx)` ([threads.js:6-12](../src/threads.js#L6-L12)) is the JS
function imported into the WASM module as `env.parallel_for`:

```js
ctl[1] = n; ctl[4] = task; ctl[5] = ctx;
Atomics.store(ctl, 2, 0); Atomics.store(ctl, 3, 0);
Atomics.add(ctl, 0, 1); Atomics.notify(ctl, 0);       // wake helpers for a new step
for (;;) {                                            // main thread takes part too
    const i = Atomics.add(ctl, 2, 1); if (i >= n) break;
    runTask(task, ctx, i);                           // ex.tinyasr_web_task
}
for (let k = 0, done; (done = Atomics.load(ctl, 3)) < H; k++)
    if (k > SPIN) Atomics.wait(ctl, 3, done, 1);       // after SPIN spins, sleep up to 1 ms
```

Helpers run the mirror loop: `Atomics.load(ctl,0)` until `ctl[0]` differs from the last
step they saw (spin `SPIN = 2000` iterations, then `Atomics.wait(ctl, 0, seen)`), read
`n`, `task`, `ctx`, claim indices through `Atomics.add(ctl, 2, 1)` and call
`runTask(task, ctx, i)` until `i >= n`, then `Atomics.add(ctl, 3, 1); Atomics.notify(ctl, 3)`.
The comment in `parallel_for` notes that every helper reports once per step and that
`ctx` must not be used after `parallel_for` returns.

```mermaid
sequenceDiagram
    participant M as main worker thread
    participant C as ctl — shared Int32Array
    participant H as helper.js threads

    M->>C: ctl[1]=n, ctl[4]=task, ctl[5]=ctx, reset ctl[2], ctl[3]
    M->>C: Atomics.add(ctl,0,1) then Atomics.notify(ctl,0)
    H->>C: spin, then Atomics.wait on ctl[0], read n, task, ctx
    loop until task index i >= n
        M->>C: i = Atomics.add(ctl,2,1)
        H->>C: i = Atomics.add(ctl,2,1)
        Note over M,H: runTask(task, ctx, i) = tinyasr_web_task
    end
    H->>C: Atomics.add(ctl,3,1) then Atomics.notify(ctl,3)
    M->>C: wait for ctl[3] == H (spin first, then Atomics.wait 1 ms)
    Note over M: parallel_for returns into WASM
```

Each engine has its own helpers: the engine's main worker spawns them and hands them
`ctl` and `memory` by structured clone, so the main thread and its helpers share those
two objects even though each worker has its own JS global scope. `MEM`/`H`/`ctl`/
`runTask` in each engine's copy of `threads.js` belong only to that engine: the
recognition worker and the lid worker run two independent thread pools, concurrently.

## 9. Model and asset loading

### 9.1 The assets

| Asset (served path) | Served size | Loaded by | When / notes |
|---|---:|---|---|
| `tinyasr-relaxed.wasm` | 881,201 B | `pick("tinyasr")` | startup; tried first, `WebAssembly.validate` accepts → used |
| `tinyasr.wasm` | 885,977 B | `pick("tinyasr")` fallback | if the relaxed build is unavailable or fails validation |
| `tinyasr-mt-relaxed.wasm` | 935,138 B | `pick("tinyasr-mt")` | startup, only when `threads > 1`; tried first |
| `tinyasr-mt.wasm` | 940,066 B | `pick("tinyasr-mt")` fallback | same |
| `models/silero_vad.onnx.gz` | 1,936,861 B | `boot()` → `fetchModelFile` → `gunzip` | startup (VAD data passed to `init`) |
| `models/tinypar.tpar.gz` | 714,848 B | `boot()` → optional → `null` on failure | startup; attached to models via `tinyasr_set_para` when present |
| `models/tinylid.bin.gz` | 3,878,012 B | `lidBoot()` → `fetchModelFile` → `gunzip` | language-ID worker startup |
| `models/en-ru-uk.tzf.gz` | 33,400,935 B | `getModel("en")` | after recognition worker is `ready` (boot); the English model |
| `models/fr-de.tzf.gz` | 32,274,593 B | `getModel("de")` | first switch to German, or when German was last remembered; German shares this bundle with French |
| `src/threads.js`, `worker.js`, `helper.js`, `lid.js` | text | `loadWorkerSources()` | startup; cached promise of source strings |

The WASM builds are fetched twice in a page session: once by `boot()` and once by
`lidBoot()` (both call `pick("tinyasr")` and, if threaded, `pick("tinyasr-mt")`); the
browser cache may absorb the second fetch. In the runtime check the resource timings
showed both the relaxed and the `-mt-relaxed` builds fetched twice. `pick` tries the
`-relaxed` name first, validates the returned bytes with `WebAssembly.validate`, and
falls back to the plain name when the request fails or validation returns false
([worker-client.js:7](../src/worker-client.js#L7)). The relaxed-SIMD comment says "the
same results, faster".

### 9.2 The model catalog

`models.js` ([models.js:10-20](../src/models.js#L10-L20)):

```js
export const BASE = "/models/";
export const MODELS = {
    en: { file: "en-ru-uk.tzf", mb: 33.4 },
    de: { file: "fr-de.tzf", mb: 32.3 },
};
export const canAuto = l => Object.hasOwn(MODELS, l);
```

- `BASE` is absolute (`/models/`), so the site must be served from the domain root.
- `file` is also the key the worker and the load bookkeeping use
  (`models` pointer map in `worker.js`, `loaded`/`loading` maps in `models.js`).
- `mb` is only a fallback total for the progress bar if the response has no
  `Content-Length`; the UI formats `got/total` itself.
- The keys are the allowlist: `canAuto` is what limits auto-detection to English and
  German in `language.js` and `session.js`.
- `langName(l)` uses `Intl.DisplayNames(["en"], {type:"language"})` and falls back to the
  code itself ([models.js:42-45](../src/models.js#L42-L45)).

### 9.3 `getModel` — download, gunzip, load, resolve

```mermaid
stateDiagram-v2
    [*] --> Unloaded
    Unloaded --> Downloading: getModel(lang)
    Downloading --> Loading: stream done → gunzip → postWorker model
    Downloading --> Unloaded: error → delete loading[file] → fail promise
    Loading --> Loaded: worker "loaded" → modelLoaded(file) → done()
    Loaded --> Loaded: getModel resolves immediately
```

`getModel(lang, report)` ([models.js:65-91](../src/models.js#L65-L91)) is the only public
loader:

1. `loaded[file]` → return `Promise.resolve()`.
2. `loading[file]` exists → return the existing promise (`loading[file].p`) — concurrent
   callers share one download and the first caller's `report` callback produces the
   progress messages.
3. Otherwise create `p` with `done`/`fail` closures, store `loading[file] = {p, done}`,
   and start an async block:
   - `report({lang, phase:"start"})`;
   - `fetchModelFile(BASE + M.file)` → `fetch(name + ".gz")`, if not ok `fetch(name)`
     (throws `${name}: ${status} ${statusText}` if that fails too);
   - `total = +content-length || M.mb * 1e6`; read the body with a reader and report
     `{phase:"downloading", got, total}` after every piece (including an initial one);
   - `report({phase:"loading"})`, `gunzip(arrayBuffer)`, `postWorker({type:"model", file,
     buf}, [buf])` (the buffer is transferred);
   - on any error: `report({phase:"error", message})`, `delete loading[file]` (a later
     attempt can retry) and `fail(err)` (the current waiters get the rejection).

The promise resolves only when `app.js`'s `onWorker` receives the worker's `loaded` reply
and calls `modelLoaded(file)` ([models.js:52-54](../src/models.js#L52-L54)):

```js
export function modelLoaded(file) { loaded[file] = true; loading[file].done(); }
```

`loading[file]` is kept after success; subsequent calls are short-circuited by
`loaded[file]`. `isLoaded(lang)` is `!!loaded[MODELS[lang].file]`
([models.js:59](../src/models.js#L59)) — it tells the session whether to show
"Downloading the model…".

`gunzip(buf)` ([models.js:36-40](../src/models.js#L36-L40)): if the first two bytes are not
`1f 8b`, the buffer is returned as-is (a plain file, or one the server already
decompressed via `Content-Encoding`); otherwise it is piped through
`new DecompressionStream("gzip")` wrapped in a `Response` and read back as an
`ArrayBuffer`.

**The three report consumers.**

- `app.js` `showModel(m)` ([app.js:35-42](../src/app.js#L35-L42)): `start` → show `#dl`;
  `downloading` → text with `<progress value max>` and MB counters; `loading` → "Loading
  the … model…"; `error` → "Could not download `<BASE + file>`: message". `loaded` hides
  `#dl` in `onWorker`.
- `session.js` `getModel(startLang, ui.model)` before a recording starts; the language
  switch also passes `ui.model`.
- `language.js` `lidBoot` does not use `getModel`; it fetches `tinylid.bin.gz` itself
  (via `fetchModelFile` + `gunzip`) and posts it to its own worker.

### 9.4 VAD, tinypar and tinylid payloads

- The **VAD** (`silero_vad.onnx`) is fetched at boot, gunzipped to an `ArrayBuffer`, sent
  in `init` and moved to the worker. `worker.js` stores it as `vad = new Uint8Array(m.vad)`
  and passes both pointer and length to `tinyasr_load(...)`; the library owns the
  session logic that uses it (the `worker.js` header comment says streaming pass,
  re-decodes, Silero VAD and end-of-turn are all in the library).
- **tinypar** (`tinypar.tpar`) is optional: `boot()` catches any fetch/decode failure and
  passes `para: null`; `load()` calls `tinyasr_set_para(m, …)` only when present.
- **tinylid** (`tinylid.bin`) goes to the lid worker only, which allocates its own copy
  and calls `tinylid_load(p, length)`.

## 10. Error handling and edge cases

| Situation | What happens | Where |
|---|---|---|
| Any exception while `boot()` awaits its files | `status("Failed to start: …")`; the buttons stay disabled | [app.js:121](../src/app.js#L121) |
| `lidBoot` rejects (fetch/worker init) | `console.warn("tinylid:", err)`; recognition and recording continue. Until it is ready `detect()` returns `null`, `verdict()` returns `null` when it has enough speech (and `undefined` before) → autoStep still advances the step after a `null` verdict | [app.js:64](../src/app.js#L64), [language.js:51](../src/language.js#L51), [language.js:85-91](../src/language.js#L85-L91) |
| Service worker registration fails | `console.warn("sw.js:", err)`; app stays single-threaded | [app.js:119](../src/app.js#L119) |
| `sessionStorage` throws during the reload flag | `tried` stays false → reload on each load (the one-shot guard needs storage) | [app.js:117-118](../src/app.js#L117-L118) |
| Helper fails to start or times out (10 s) | all helpers terminated, `console.warn(name + ": using one thread")`, falls back to plain `m.wasm` | [threads.js:41-49](../src/threads.js#L41-L49) |
| Threaded WASM has no `*_web_task` export | `throw new Error("not a threaded build")` → same fallback | [threads.js:24](../src/threads.js#L24) |
| Model fetch, stream or gunzip fails | `report({phase:"error"})`; `loading[file]` is deleted; promise rejects. Boot path status: "Could not load the English model: …" (only while not recording); switch path status: "Could not load the `<Language>` model: …" and the old language/session stay | [models.js:84-88](../src/models.js#L84-L88), [app.js:89-90](../src/app.js#L89-L90), [session.js:116-117](../src/session.js#L116-L117) |
| `getModel` rejected at record start | caught by the same `catch` as microphone errors: `busy(false)` and status `"Microphone: " + err.message` (the prefix is used for every start error) | [session.js:52](../src/session.js#L52) |
| Microphone permission / `openMic` fails | same `catch`; button re-enabled; "Microphone: …" | [session.js:52](../src/session.js#L52) |
| Microphone is silent for 2 s (`peak < 0.001`) | first time: reopen `openMic(false, onChunk)` (browser echo cancellation, noise suppression, gain control enabled) and keep recording. If still silent after another 2 s: one status line with the track label, sample rate and peak (dBFS or "exactly 0") | [session.js:31-43](../src/session.js#L31-L43) |
| Worker handler throws (bad message, wasm error) | caught; `postMessage({type:"error", text: stack})`; `app.js` sets `status("Error: " + text)` | [worker.js:83](../src/worker.js#L83), [app.js:95-96](../src/app.js#L95-L96) |
| `tinyasr_load` returns 0 or `tinyasr_session_new` returns 0 | throws the error string from the wasm error buffer (or "could not load …" / "could not start recognition") → ends as the `error` message above | [worker.js:24](../src/worker.js#L24), [worker.js:43](../src/worker.js#L43) |
| `tinylid_predict*` returns a non-zero code | lid.js posts `probs: null`; `detect` resolves `null`; the check counts as not sure | [lid.js:24](../src/lid.js#L24), [language.js:55](../src/language.js#L55) |
| A language switch arrives after a newer recording started / after Clear / after the paragraph moved on | `switchTo` returns without posting `replay` | [session.js:118](../src/session.js#L118) |
| A model download during a switch fails | status message; `rec.lang`/`rec.file` unchanged; the old session keeps receiving audio. `saveLang(r.lang)` was already called before `switchTo`, so the remembered language may already point at the new one for the *next* recording | [session.js:81](../src/session.js#L81), [session.js:82](../src/session.js#L82) |
| Clear during a recording | marked cleared; at Stop `finalCheck` is skipped and a pending switch is dropped; recording continues and new words still arrive | [session.js:15](../src/session.js#L15), [session.js:133](../src/session.js#L133) |
| A lid worker that never answers a `predict` | `lidWait[id]` stays pending; there is no timeout; the awaiting `autoStep`/`finalCheck` promise simply never settles | [language.js:53-61](../src/language.js#L53-L61) |
| Audio arrives when no session exists (`S === 0`) | ignored silently | [worker.js:79](../src/worker.js#L79) |

## 11. What the analyses said

**Archify architecture analysis** (`.archify/architecture-tinyasr-code-structure-20270101-134024/`):
12 components, 22 connections, 3 narrative cards, 2 boundary regions
(`blob_workers` = `lid`, `helper`, `rec`; `sw_context` = `sw`). It was delivered as
`tinyasr-code-structure.html` (932,304 bytes) with status `current`; the finalize gates
passed and it has no diagnostics. Its 3 cards are quoted in [§2.2](#22-archifys-component-view).
The component details and connection labels are quoted in the module explainers.

**Archify code analysis** (`.archify/code-analysis-tinyasr-20270101-132300-perfile/`):
- 12 analysed files (11 in `src/` + `sw.js`), 0 parse errors, 0 errors, 0 warnings,
  **2 info findings** — the verdict is `signals-only`:
  - `COMP-3939ab324270`: `autoStep` in `src/session.js:59` has cyclomatic complexity 15
    (26 lines). "a maintenance signal, not a defect";
  - `COMP-4a0457c8424b`: `onmessage` in `src/worker.js:53` has cyclomatic complexity 15
    (32 lines), same wording.
- 12 modules, 13 import edges, no import cycle and no coupling findings. Reading-order
  hotspots by `loc * (1 + log2(1 + fanIn))`: `session` (137 lines, fan-in 1, fan-out 5),
  `models` (91, fan-in 3, fan-out 1), `language` (98, 2, 2), `app` (121, 0, 5),
  `worker-client` (32, 4, 0). The report calls this a bounded reading order, not an
  importance ranking.
- `sw.js` and the worker-side scripts are analysed in the code analysis but have no
  import edges; `index.html` is not part of the code analysis.

**What this explainer adds from reading the source.** The code-analysis graph does not
see the runtime text links (Blob workers, service-worker registration, `fetch` of the
worker sources), the message protocol, the shared-memory control array, the audio
worklet, the transcript data model, the language-check schedule, or the fact that the
HTML has no script of its own. Those are the parts of sections [§3](#3-boot-from-opening-the-page-to-ready)–[§9](#9-model-and-asset-loading);
the module explainers carry the line-level details.

**Cross-checks and small discrepancies.**
- All line ranges quoted by the archify component details match the current files.
- `sw.js:2` says "index.html registers it": registration is actually at
  [app.js:114-120](../src/app.js#L114-L120); `index.html` has no service-worker code.
- `session.js:56` says the checks happen "at 1, 2 and 5 s of speech": `LID_AT` has five
  entries, including 10 and 20 s ([language.js:12](../src/language.js#L12)).
- Archify has no `app → models` connection although `app.js` imports `models.js`; the
  code-analysis import graph has that edge. `index.html` is absent from the archify
  component list (only named in the `app` detail).
- The archify `app` detail lists `#out`, `#dl`, `#lid`, `#status` and the `#mic/#clear`
  controls as the DOM surface; the actual JS never references `#langnote` (its text is
  static) and uses `#clear` only for its click and disabled state.

**Runtime check** (ego-browser, <http://127.0.0.1:3099/>, 2027-01-01):
`self.crossOriginIsolated === true`; `navigator.serviceWorker.controller.scriptURL ===
"http://127.0.0.1:3099/sw.js"`; `navigator.hardwareConcurrency === 14`;
`navigator.language === "en-US"`; status text
`"Ready (4 threads). English model loaded — press Record to start."`; `#mic` and `#clear`
enabled, `#dl` and `#lid` hidden. Loaded resources included `tinyasr-relaxed.wasm` and
`tinyasr-mt-relaxed.wasm` (twice each, recognition + lid), `models/silero_vad.onnx.gz`,
`models/tinypar.tpar.gz`, `models/tinylid.bin.gz` and `models/en-ru-uk.tzf.gz`; the
service-worker-wrapped response for `/src/app.js` carried the three COOP/COEP/CORP
headers. These are observations of one run.

## 12. Invariants and conventions to preserve

1. **Only `app.js` touches the DOM.** No other file in `src/` uses `document`,
   `innerHTML`, `textContent`, `classList`, etc. Functional modules return values or call
   the `ui`/`report` callbacks they were given. If you add a module, keep the DOM in
   `app.js` (or an explicit callback object it passes in).
2. **The HTML ↔ JS contract is the six IDs**: `status`, `out`, `dl`, `mic`, `clear`,
   `lid`. `index.html` also has `langnote`, but its text is static and no JS reads it.
3. **Worker files are classic scripts, not modules.** `threads.js` must be prepended to
   `worker.js` and `lid.js`; those bodies rely on its globals (`mem`, `str`, `instantiate`,
   `H`, `MEM`, …) and must not contain `import`/`export`. `helper.js` is a standalone body.
   `loadWorkerSources()` hard-codes the four names; add a new source there if you add one.
4. **The transcript paragraph array is anchored.** `rec.para` is the array returned by
   `currentParagraph()`; `applyEvents` with `reset: true` must mutate that array in place
   (`length = 0`) and not replace it. Otherwise `switchTo`'s "paragraph is still mine"
   guard and the final re-decode break.
5. **Copy before you transfer.** `recAudio.push(x.slice())` happens before
   `postWorker({type:"audio", x}, [x.buffer])`; replay passes `recAudio.map(c => c.slice())`.
   A transferred `ArrayBuffer` is detached on the page. Likewise `init` and `model` move
   their buffers to the worker.
6. **`threads` is a load-time constant.** It depends on `crossOriginIsolated` and
   `SharedArrayBuffer` at module evaluation. Changing isolation only takes effect after a
   reload; the service-worker path does exactly one reload per tab session.
7. **Each engine's `threads.js` globals are private.** A Blob worker has its own global
   scope; the recognition and lid workers each have their own `MEM`, `H`, `ctl` and
   helper set. Do not assume one shared memory between the engines.
8. **Guard async callbacks with the recording identity.** Stale work compares
   `recording?.rec === rec` (or the `rec.cleared` / `rec.done` / `rec.para` checks in
   `switchTo`); `recording` is set to `null` before the stop work runs.
9. **The allowlist is `MODELS`.** `canAuto` → `Object.hasOwn(MODELS, l)`; only those keys
   may be chosen by auto-detection, become a saved preference, or be started. The
   thresholds in `LID_AT`, `LID_MOVE` and the 0.8 re-confirm gate are calibrated
   (see the comments); don't change them casually.
10. **Only `modelLoaded` resolves a model load.** `getModel` resolves when the app calls
    `modelLoaded(file)` on the worker's `loaded`; `loading[file]` must exist at that
    point. Errors delete `loading[file]` so a retry is possible.
11. **`worker-client` holds the single recognition worker handle.** `setWorker(w)` must
    run before any `postWorker(...)`; `boot()` does this before sending `init`.

## 13. Glossary

| Term | Meaning here |
|---|---|
| **tinyasr** | The speech-recognition library compiled to WebAssembly in this repo (`tinyasr*.wasm`); its JS wrapper is [worker.js](modules/worker.md). |
| **tinylid** | The spoken-language-ID model in the same WASM build (`tinylid_*` exports); its wrapper is [lid.js](modules/lid.md). |
| **VAD** | Voice-activity detection model (`silero_vad.onnx`); passed to `tinyasr_load`. |
| **tinypar** | Optional auxiliary data file (`tinypar.tpar`), attached with `tinyasr_set_para`; absence is tolerated. |
| **WASM** | WebAssembly; here the engine binaries fetched from the repo root. `-relaxed` = relaxed-SIMD build, `-mt` = threaded build. |
| **Blob worker** | A `Worker` created from a `Blob` URL. The worker's source text is fetched at runtime and its URL is revoked after the first message/error. |
| **worker-client / bridge** | `src/worker-client.js`; in archify's diagram the "Worker bridge". |
| **AudioWorklet** | Web Audio thread that runs `audio.js`'s inline resampler class `P`; posts 16 kHz chunks. |
| **`rec`** | The per-recording record in `session.js` (`{lang, file, step, busy, done, para, …}`); in archify also the id of the recognition worker. |
| **paragraph** | One array in `paras`; a recording starts a new one; paragraphs are separated by a blank line. |
| **word** | A `{text, join?}` object as returned by tinyasr; `join` suppresses the separating space. |
| **frozen / open / tail** | `transcriptView()` fields: committed paragraph text, the live words, and the tentative tail shown in the muted `.tail` span. |
| **partial / commit / replace** | The three event types `applyEvents` handles; `partial` sets `open`/`tail`, the other two append or replace words in the current paragraph. |
| **`reset`** | Flag `worker.js` adds to `events` after `replay`; clears the current paragraph in place before applying the events. |
| **verdict** | `verdict(x, sec, minP)` result: `undefined` (not enough speech), `null` (no answer) or `{lang, p, top, sure}`. |
| **sure / confident** | `r.p >= minP && r.lang !== "other"`; `rec.confirmed` additionally marks that a sure verdict has already fixed a language (later switches need `p >= 0.8`). |
| **`LID_AT` / `LID_MOVE`** | Detection schedule `[[1,.85],[2,.75],[5,.6],[10,.6],[20,.6]]` and the 0.4 threshold for accepting an unsure "likeliest" answer at Stop. |
| **`speechOnly`** | Energy-based filter that keeps frames 12 dB above the noise floor (at least −55 dBFS) plus 200 ms of context. |
| **COI / COOP / COEP / CORP** | Cross-origin isolation and the three response headers `sw.js` sets (`same-origin`, `require-corp`, `cross-origin`). |
| **COOP/COEP reload flag** | `sessionStorage["tinyasr.coi"]`, set to `"1"` so the service-worker reload happens once per tab session. |
| **SharedArrayBuffer / `ctl`** | The shared memory type that enables threads; `ctl` is the 16-slot `Int32Array` used by `parallel_for` to coordinate the main worker and helpers. |
| **helper thread** | A Worker running `helper.js`; one per extra thread (`threads − 1`), shares its engine's memory and control array. |
| **`SPIN`** | 2000 iterations of busy-wait before blocking in `Atomics.wait` (the main thread's wait uses a 1 ms timeout; a helper waits on `ctl[0]` until notified). |
| **beam** | Search width passed to `tinyasr_session_new`; `BEAM = 1` (greedy; the comment says the library default is 4 and beam 4 is ~20 % slower in wasm). |
| **model / session pointer** | WASM-side handles: `M` (models map `file → pointer`) and `S` (the one active session pointer) in `worker.js`. |

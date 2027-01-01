# tinyasr-web-explainer
Simplified and modularized version of the original tinyasr web version with the purpose of being an explainer.

This version:
- is based on the original tinyasr web version: https://github.com/dkaraush/tinyasr
- is restricted to the language detection of english and german on purpose.

Test the published demo web app using this code: [https://zushicat.github.io/tinyasr-web-explainer/](https://zushicat.github.io/tinyasr-web-explainer/)

You can browser the interactive code architecture analysis made with Archify as well: [tinyasr-code-structure.html](https://zushicat.github.io/tinyasr-web-explainer/docs/archify/tinyasr-code-structure.html)

![tinyasr-code-structure.html](/docs/archify/analysis-page.png)

#
**tinyasr on device** is a static, browser-only speech recognizer. You press **Record**, the
page captures the microphone, runs the [tinyasr](https://github.com/dkaraush/tinyasr)
speech-recognition engine as WebAssembly in a Web Worker, and writes the transcript into
the page. Audio never leaves the device. English and German are auto-detected with
`tinylid`; the English recognizer model is loaded when the page opens, German is
downloaded the first time it is needed.

There is no build step and no server code: `index.html`, `sw.js`, the ES modules in
`src/`, four `.wasm` builds and the compressed assets under `models/` are served as plain
static files (`python -m http.server 3099`, then <http://127.0.0.1:3099/>).

This file is the **high-level overview**. The detailed explainer is
[docs/architecture.md](docs/architecture.md); one explainer per file lives under
[docs/modules/](docs/modules/), indexed in [docs/README.md](docs/README.md).

## The code in one picture

```mermaid
flowchart TB
  subgraph PAGE["Page thread — index.html loads src/app.js as its only module script"]
    direction TB
    app["app.js<br/>page controller · the only DOM module"]
    session["session.js<br/>recording state machine"]
    audio["audio.js<br/>microphone → 16 kHz chunks"]
    language["language.js<br/>language preference · tinylid client"]
    transcript["transcript.js<br/>transcript state"]
    models["models.js<br/>model catalog · downloads"]
    bridge["worker-client.js<br/>thread count · Blob workers · postWorker"]
  end

  subgraph REC["Recognition worker — Blob of threads.js + worker.js"]
    worker["worker.js<br/>tinyasr WASM · models · sessions"]
  end

  subgraph LID["Language-ID worker — Blob of threads.js + lid.js"]
    lid["lid.js<br/>tinylid WASM"]
  end

  helpers["helper.js threads<br/>threads − 1 per engine"]
  sw["sw.js<br/>adds COOP / COEP headers"]
  assets[("static assets<br/>*.wasm · models/*")]

  app --> session
  app --> language
  app --> transcript
  app --> bridge
  app --> models
  session --> audio
  session --> language
  session --> models
  session --> transcript
  session --> bridge
  language --> models
  language --> bridge
  models --> bridge
  bridge --> worker
  bridge --> lid
  worker --> helpers
  lid --> helpers
  app -. "register and reload once" .-> sw
  sw -. "adds headers" .-> assets
  bridge --> assets
  models --> assets
```

Arrows between the page modules are static `import`s. Everything else is a runtime
link: `Worker`, `postMessage`, `register` or `fetch` of the worker text, WASM and models.
`helper.js` is spawned by `threads.js` inside each engine, `threads.js` is prepended to
both worker bodies, and `sw.js` is registered by `app.js` — see
[Architecture §2](docs/architecture.md#2-module-map).

## How a recording flows

1. **Load.** `index.html` is static markup and CSS with one `<script type="module"
   src="./src/app.js">` ([index.html:9](index.html#L9)). ES imports pull in the six other
   page modules. `app.js` calls `boot()`, which starts the language-ID worker in the
   background (`lidBoot()`, failures only warn) and, in parallel, fetches the four worker
   source files, the tinyasr WASM build, the Silero VAD model, the optional tinypar data
   and (when threaded mode is allowed) the multithreaded WASM build.
2. **Boot the recognition worker.** `worker-client.js` splices `threads.js` + `worker.js`
   into a `Blob` URL and creates a `Worker`. `app.js` sends one `init` message with the
   downloaded buffers and awaits the worker's `ready` reply. Buttons enable, and the
   English model download starts (`getModel("en", ui.model)`).
3. **Record.** `app.js` calls `session.onRecordClick(ui)`. `session.js` makes sure the
   last-used language's model is loaded, starts a new transcript paragraph, opens the
   microphone and posts `start` (model file + language) to the recognition worker.
   `audio.js` installs an inline `AudioWorklet` that resamples the device rate to 16 kHz
   mono and emits ~40 ms `Float32Array` chunks.
4. **Chunk → transcript.** Every chunk goes two ways: a copy is kept in `recAudio` on the
   page (language checks need the recording so far) and the chunk is transferred to the
   worker. There `tinyasr_session_push()` returns JSON events (`partial`, `commit`,
   `replace`), which `app.js` feeds to `transcript.js`; the resulting plain-text snapshot
   is painted into `#out` by `app.js`.
5. **Language checks.** After 1, 2, 5, 10 and 20 s of *speech* (pauses are filtered out)
   `language.js` asks the tinylid worker for the top language. A sure English/German
   verdict different from the current language downloads that model if needed and sends
   `replay`: the worker drops the old session silently, creates one in the new language and
   re-hears the whole recording so far. At Stop a final check may do the same.
6. **Stop / Clear.** Stop calls `finalCheck`, posts `stop` to the worker (`finish` → final
   events → session freed) and resets the button. Clear wipes the transcript state and
   marks an ongoing recording as cleared, so its final language check is skipped.

The detailed walkthrough, diagrams and message protocol are in
[docs/architecture.md](docs/architecture.md#4-the-recording-pipeline).

## The files

| File | Lines | What it is | Explainer |
|---|---:|---|---|
| [index.html](index.html) | 194 | Static page shell: markup, CSS, element IDs, the single module script | [index-html.md](docs/modules/index-html.md) |
| [sw.js](sw.js) | 16 | Service worker: adds COOP / COEP / CORP headers for cross-origin isolation | [sw.md](docs/modules/sw.md) |
| [src/app.js](src/app.js) | 121 | Entry module; owns all DOM; boots workers; wires UI and events | [app.md](docs/modules/app.md) |
| [src/session.js](src/session.js) | 137 | DOM-free recording state machine: start, chunks, language checks, switch, stop | [session.md](docs/modules/session.md) |
| [src/audio.js](src/audio.js) | 23 | `getUserMedia` + inline AudioWorklet → 16 kHz mono chunks | [audio.md](docs/modules/audio.md) |
| [src/transcript.js](src/transcript.js) | 37 | DOM-free transcript state: paragraphs, open words, tail; plain-text views | [transcript.md](docs/modules/transcript.md) |
| [src/models.js](src/models.js) | 91 | Model catalog, fetch / gunzip, progress, deduplicated load bookkeeping | [models.md](docs/modules/models.md) |
| [src/language.js](src/language.js) | 98 | Language preference + tinylid client, speech filter, verdict schedule | [language.md](docs/modules/language.md) |
| [src/worker-client.js](src/worker-client.js) | 32 | Thread count, WASM pick, worker source text → Blob workers, `postWorker` | [worker-client.md](docs/modules/worker-client.md) |
| [src/threads.js](src/threads.js) | 53 | Worker-side prelude: memory helpers, threaded WASM instantiation, `parallel_for` | [threads.md](docs/modules/threads.md) |
| [src/worker.js](src/worker.js) | 84 | Recognition worker: tinyasr WASM wrapper (models, sessions, events) | [worker.md](docs/modules/worker.md) |
| [src/lid.js](src/lid.js) | 26 | Language-ID worker: tinylid WASM wrapper | [lid.md](docs/modules/lid.md) |
| [src/helper.js](src/helper.js) | 16 | Helper-thread loop (Atomics) shared by both engines | [helper.md](docs/modules/helper.md) |

Line counts are the displayed line count of each file (the code-analysis `loc`).
A good first read is `app.js` → `session.js` → `worker.js` → `threads.js`; the
[docs index](docs/README.md#reading-paths) suggests other reading paths.

## Ideas that shape the code

- **One DOM owner.** `app.js` is the only module that reads or writes the DOM. All other
  page modules are functional: they take parameters, keep state, return values, or call
  the small `ui` callback object that `app.js` passes in (`status`, `mic`, `lid`,
  `transcript`, `model`). They still use browser APIs they own (`navigator.mediaDevices`,
  `localStorage`, `navigator.language`), just never the DOM. See
  [app.md — The `ui` surface](docs/modules/app.md#the-ui-surface).
- **Worker code is text, not modules.** Only the page uses ES `import`. `worker.js` and
  `lid.js` are classic scripts with no imports; they rely on globals from `threads.js`,
  which `worker-client.js` prepends as text before creating a `Blob` worker. `helper.js`
  is a standalone Blob worker body spawned by `threads.js`; `sw.js` is registered as a
  service worker script. `loadWorkerSources()` fetches the text once and caches the promise.
- **Two engines, two workers.** Recognition (`worker.js`) and language ID (`lid.js`) each
  get their own worker, their own tinyasr WASM instance and their own memory, so live
  recognition and language checks can run concurrently. Each engine may spawn
  `threads − 1` `helper.js` workers that share its memory.
- **A thread gate.** Threads need `crossOriginIsolated` and `SharedArrayBuffer`. The page
  computes `threads = min(4, hardwareConcurrency)` when both exist, otherwise `1`. A
  static host cannot send COOP/COEP headers, so `sw.js` adds them to every response; the
  first non-isolated visit registers it and reloads once. If isolation still fails, the
  engine falls back to plain single-threaded WASM.
- **Lazy, deduplicated model loading.** `models.js` maps `en` → `en-ru-uk.tzf` and `de` →
  `fr-de.tzf`. One promise per file is shared by concurrent callers, progress is reported
  through a callback, bytes are transferred to the worker, and `modelLoaded(file)` resolves
  the promise once the worker confirms the load.
- **Transcript state is plain arrays; views are plain strings.** `transcript.js` returns
  `{ empty, frozen, open, tail }` text snapshots. `app.js` paints them into three `<span>`s
  (so only the tentative tail needs a different style) and never injects transcript HTML.

## Where to read next

- [docs/README.md](docs/README.md) — map of all explainers, reading paths, conventions.
- [docs/architecture.md](docs/architecture.md) — the detailed explainer: runtime contexts,
  startup and recording flows, language detection, transcript model, message protocol,
  threading, model loading, error handling, design invariants, glossary.
- [docs/modules/](docs/modules/) — one explainer per file (table above).

## Sources, method, and a caveat or two

This explainer combines three views:

1. **The archify architecture analysis** — `.archify/architecture-tinyasr-code-structure-20270101-134024/`
   (`tinyasr-code-structure.html`, `candidate.json`): 12 components, 22 connections,
   3 summary cards and 2 boundary regions. Its component details are quoted in each
   module explainer under "Archify view".
2. **The archify code analysis** — `.archify/code-analysis-tinyasr-20270101-132300-perfile/analysis/`:
   12 analysed files, 13 import edges, 0 errors, 0 warnings, 2 info-level complexity
   signals (`autoStep` in `session.js` and `onmessage` in `worker.js`, cyclomatic
   complexity 15 each — "a maintenance signal, not a defect").
3. **A direct read of every file** plus a runtime check of the running app
   (<http://127.0.0.1:3099/>): `crossOriginIsolated === true`, a service worker controlling
   the page, `navigator.hardwareConcurrency === 14` → 4 threads, "Ready (4 threads). English
   model loaded — press Record to start.", and the relaxed + multithreaded WASM builds
   fetched for both engines. Details are in
   [Architecture §11](docs/architecture.md#11-what-the-analyses-said).

Line references use the files as they are in this checkout (for example
[src/app.js:63-76](src/app.js#L63-L76)). The WebAssembly binaries themselves are treated as
a library; this explainer covers the JavaScript wrapper and only the WASM entry points the
wrapper calls. Two small documentation drifts are called out where they matter: the comment
in `sw.js` says `index.html` registers it (registration is in `app.js:114-120`), and the
comment above `autoStep` mentions only the 1, 2 and 5 s checks while `LID_AT` also schedules
10 and 20 s.

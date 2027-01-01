# tinyasr on device — documentation index

This folder is the explainer set for the tinyasr static web app (`index.html`, `sw.js`,
the ES modules in `src/`). It is written from three inputs: the archify architecture
analysis in `.archify/architecture-tinyasr-code-structure-20270101-134024/`, the archify
code analysis in `.archify/code-analysis-tinyasr-20270101-132300-perfile/`, and a direct
line-by-line read of the source (checked against the running app in a browser).

The high-level overview lives in the [repository README](../README.md).

## The explainer set

| Document | What it covers |
|---|---|
| [architecture.md](architecture.md) | **Detailed explainer.** Runtime contexts, the module map, boot, the recording pipeline, language auto-detection, the transcript model, the worker message protocol, cross-origin isolation and threading, model loading, failure handling, invariants, glossary. |
| [modules/index-html.md](modules/index-html.md) | `index.html` — the page shell, its element IDs, CSS and the single module script. |
| [modules/sw.md](modules/sw.md) | `sw.js` — the service worker that adds COOP / COEP / CORP headers. |
| [modules/app.md](modules/app.md) | `src/app.js` — page controller; the only DOM module; boot and wiring. |
| [modules/session.md](modules/session.md) | `src/session.js` — recording state machine, language checks, switch, stop. |
| [modules/audio.md](modules/audio.md) | `src/audio.js` — microphone capture and the inline 16 kHz resampling AudioWorklet. |
| [modules/transcript.md](modules/transcript.md) | `src/transcript.js` — transcript paragraphs, open/tail words, plain-text views, event application. |
| [modules/models.md](modules/models.md) | `src/models.js` — model catalog, download, gunzip, progress, load bookkeeping. |
| [modules/language.md](modules/language.md) | `src/language.js` — language preference, tinylid client, speech filter, verdict thresholds. |
| [modules/worker-client.md](modules/worker-client.md) | `src/worker-client.js` — thread count, WASM pick, worker sources → Blob workers, `postWorker`. |
| [modules/threads.md](modules/threads.md) | `src/threads.js` — worker prelude: memory helpers, threaded instantiation, `parallel_for`. |
| [modules/worker.md](modules/worker.md) | `src/worker.js` — recognition worker: models, sessions, tinyasr WASM calls, events. |
| [modules/lid.md](modules/lid.md) | `src/lid.js` — language-ID worker: tinylid WASM calls. |
| [modules/helper.md](modules/helper.md) | `src/helper.js` — the helper-thread event loop used by both engines. |

Thirteen files are documented: `index.html`, `sw.js` and the eleven `*.js` files in
`src/`. The archify architecture diagram has 12 components (it treats the worker-side
helpers and the static assets as components, but has no separate `index.html` node); the
archify code analysis covers 12 JS files (everything except the HTML). Those are the only
differences in coverage.

## Reading paths

- **First time here →** [README](../README.md) (one picture) → [architecture.md](architecture.md)
  (all flows) → the module pages for the files you will touch.
- **Follow one recording →** [app.js](modules/app.md) → [session.js](modules/session.md) →
  [audio.js](modules/audio.md) → [worker.js](modules/worker.md) →
  [transcript.js](modules/transcript.md) → back to [app.js](modules/app.md).
- **Follow language switching →** [session.js](modules/session.md)
  ([`autoStep`, `finalCheck`, `switchTo`](modules/session.md#autostep--finalcheck--switchto))
  → [language.js](modules/language.md) (thresholds, `speechOnly`, `verdict`) →
  [lid.js](modules/lid.md) (the worker) → [worker.js](modules/worker.md) (`replay`).
- **Follow threads and hosting →** [worker-client.js](modules/worker-client.md) →
  [threads.js](modules/threads.md) → [helper.js](modules/helper.md) →
  [sw.js](modules/sw.md) → [app.js](modules/app.md) (registration / reload).
- **Just want the data shapes →** [architecture.md §7](architecture.md#7-worker-message-protocol)
  (messages and events), [architecture.md §6](architecture.md#6-the-transcript-model)
  (transcript state).

The module pages are short where the file is short (`helper.js` is 16 lines) and long
where the file is dense (`worker.js`, `session.js`, `language.js`).

## Conventions

- **Source links.** A reference such as
  [src/session.js:59-84](../src/session.js#L59-L84) is a relative link that works on
  GitHub/GitLab-style renderers and in editors that follow `#L` anchors. All links are
  relative to the file containing them.
- **"Archify view" blocks** quote the component `detail` from the architecture analysis
  (`candidate.json`) verbatim, so you can see the existing analysis next to this one. The
  "connections" lists are the archify graph edges that touch that component. The archify
  names sometimes differ from file names: `bridge` = `worker-client.js`, `rec` = `worker.js`,
  `lid` = `lid.js`, `helper` = `helper.js`, `assets` = the static files. `app`, `session`,
  `language`, `models`, `transcript`, `audio`, `sw` keep their names.
- **"Code-analysis" facts** (line counts, fan-in/fan-out, findings) come from the per-file
  code analysis (`module-graph.json`, `overview.json`). The only two findings are info-level
  `complexity/function` signals, mentioned in [session.md](modules/session.md) and
  [worker.md](modules/worker.md).
- **Diagrams** are Mermaid fenced blocks (` ```mermaid `). They are written to render on
  GitHub and in Mermaid-aware Markdown viewers; if your viewer does not support Mermaid,
  the surrounding text says the same thing.
- **Code references** name the symbol and the lines in the form `file:start-end` (line
  numbers are 1-based, as in an editor).
- **"Runtime check" facts** (the section of that name in
  [architecture.md](architecture.md#11-what-the-analyses-said)) were observed in the
  running app at <http://127.0.0.1:3099/>; everything else is from the static source.

## Sources

| Source | Location | What was taken from it |
|---|---|---|
| Archify architecture analysis | [tinyasr-code-structure.html](../.archify/architecture-tinyasr-code-structure-20270101-134024/tinyasr-code-structure.html) (rendered), [candidate.json](../.archify/architecture-tinyasr-code-structure-20270101-134024/candidate.json) (specification) | Component inventory, labels, one-line details, 22 connections, 3 summary cards, 2 boundaries |
| Archify code analysis (per-file) | `.archify/code-analysis-tinyasr-20270101-132300-perfile/analysis/` — `overview.json`, `module-graph.json`, `findings.json`, `raw-facts.json` | 12 modules, 13 import edges, fan-in/fan-out, functions and line numbers, 2 info findings |
| Archify code analysis (grouped) | `.archify/code-analysis-tinyasr-20270101-132300/analysis/` | Same facts with `src` and `sw` grouped; not used for the module graph |
| Source files | `index.html`, `sw.js`, `src/*.js` | Line-by-line analysis (the authoritative source) |
| Runtime check | <http://127.0.0.1:3099/> via ego-browser | COI, service-worker control, thread count, loaded resources, status text |

The line numbers and quotes reflect the checked-out files at the time of writing
(2027-01-01). If code changes, re-read the referenced range.

## Status of the analyses

- Archify architecture analysis: delivered and validated (`delivery.json`, status
  `current`); 12 components, 22 connections, 3 cards, 0 validation diagnostics.
- Archify code analysis: `signals-only`; **0 errors, 0 warnings, 2 info** findings (both
  `complexity/function`, complexity 15): `autoStep` in `src/session.js:59` and `onmessage`
  in `src/worker.js:53`. There are no import cycles and no coupling findings in the module
  graph (12 modules / 13 edges, all in `src`).

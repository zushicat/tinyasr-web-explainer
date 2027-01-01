# app.js — page controller (owns the DOM)

[src/app.js](../../src/app.js) · 121 lines · page ES module · loaded by [index.html:9](../../index.html#L9)

**Job.** `app.js` is the entry module and the only module that reads or writes the DOM.
It boots the recognition worker and the language-ID client, implements all rendering
(`#out`, `#dl`, `#lid`, `#status`, `#mic`, `#clear`), and gives the DOM-free page modules
the callbacks they need through the small `ui` object.

**At a glance**

| | |
|---|---|
| Imports | `worker-client.js`: `threads, pick, loadWorkerSources, engineWorker, setWorker, postWorker` · `models.js`: `BASE, MODELS, fetchModelFile, gunzip, getModel, modelLoaded, langName` · `language.js`: `lidBoot` · `transcript.js`: `applyEvents, clearTranscript, transcriptView` · `session.js`: `onRecordClick, isRecording, markCleared` |
| Exports | `$`, `status`, `esc` — DOM helpers, documented "for app.js only" (no other page module imports them) |
| DOM ids read | `#mic`, `#clear`, `#status`, `#lid`, `#dl`, `#out` (not `#langnote`) |
| Called from | `index.html` (module script); then event handlers and worker messages |
| Module-level state | `frozenEl`, `openEl`, `tailEl` (three `<span>`s), `follow` (auto-scroll flag), the `ui` object |

**Code-analysis context.** 121 lines, fan-in 0, fan-out 5 (the entry); no findings.

## Archify view

> **Page controller — app.js · owns all DOM**
> “Entry ES module loaded by index.html (line 9). app.js owns all DOM writes: #out, #dl,
> #lid, #status and the #mic/#clear controls. boot() starts lidBoot best-effort, loads
> worker sources, tinyasr WASM, VAD and optional para/mt, then creates the recognition
> worker and sends init. The ui object is the callback surface session.js uses.
> (src/app.js:8-58,63-76,105-121)”

Archify connections touching `app`:

- `app → session` — **Record / Clear** (emphasis)
- `app → language` — lidBoot() at startup
- `app → transcript` — **Paint view snapshots** (emphasis)
- `app → bridge` — Boot recognition worker
- `app → sw` — Register if not isolated (dashed)
- `rec → app` — **ready / loaded / events** (emphasis)

(The archify graph has no `app → models` connection, although `app.js` imports
`models.js`; the code-analysis import graph lists it at `src/app.js:2`.)

## Code in source order

Everything at top level runs once, after the static imports have been evaluated and the
document has been parsed (module scripts are deferred by default — see
[index-html.md](index-html.md#script-position-and-why-it-works)):

| Lines | What |
|---|---|
| [1-5](../../src/app.js#L1-L5) | static imports |
| [11-13](../../src/app.js#L11-L13) | DOM helpers `$`, `status`, `esc` |
| [18-30](../../src/app.js#L18-L30) | transcript rendering: three spans, `renderTranscript`, scroll listener |
| [35-42](../../src/app.js#L35-L42) | `showModel` — the `#dl` download line |
| [47-58](../../src/app.js#L47-L58) | the `ui` callback object |
| [63-76](../../src/app.js#L63-L76) | `boot()` |
| [81-100](../../src/app.js#L81-L100) | `onWorker(ev)` — the recognition worker's message handler |
| [105-107](../../src/app.js#L105-L107) | `#clear` / `#mic` click handlers, first transcript paint |
| [114-120](../../src/app.js#L114-L120) | service-worker registration / one-time reload |
| [121](../../src/app.js#L121) | `boot().catch(err => status("Failed to start: " + err.message))` |

### DOM helpers

```js
export const $ = id => document.getElementById(id);
export const status = s => $("status").textContent = s;
export const esc = s => String(s).replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
```

- `$` is used for all element lookups (called at top level, after parsing).
- `status(s)` writes `#status` with `textContent` (no HTML).
- `esc` escapes `&`, `<`, `>` and is used only on values put into the `innerHTML` of
  `#dl` by `showModel`; transcript text never goes through `innerHTML`.

### Rendering the transcript

`renderTranscript(view)` ([app.js:21-29](../../src/app.js#L21-L29)) paints a snapshot from
[transcript.js](transcript.md):

- Three long-lived spans exist from module evaluation:
  `frozenEl`, `openEl`, and `tailEl` (which gets `class="tail"`, the muted style).
  They are created in [app.js:18-19](../../src/app.js#L18-L19).
- If `view.empty`, `#out.innerHTML` is replaced by the placeholder
  `<span class="empty">Transcript appears here. Press Record to start.</span>` and the
  function returns.
- Otherwise, if `#out` no longer contains `frozenEl` (e.g. after the placeholder replaced
  the children), `out.innerHTML = ""` and the three spans are appended again. Then
  `frozenEl.textContent = view.frozen`, `openEl.textContent = view.open`,
  `tailEl.textContent = view.tail`.
- **Auto-follow:** when the `follow` flag is true, `out.scrollTop = out.scrollHeight`
  after each paint. The scroll listener
  ([app.js:30](../../src/app.js#L30)) recomputes it:
  `follow = scrollTop + clientHeight >= scrollHeight - 40`. Scrolling up by more than
  about 40 px stops the auto-scroll; scrolling back to the bottom re-enables it.

The snapshot is plain text; it is never parsed as HTML. The empty-state placeholder is a
constant string (and is the only HTML written into `#out`). See
[transcript.md](transcript.md) for the meaning of frozen/open/tail.

### The model download line — `showModel(m)`

`showModel` ([app.js:35-42](../../src/app.js#L35-L42)) is the `report` callback passed to
`getModel(...)`; it renders the `#dl` div from the model loader's phase objects:

| `m.phase` | What `#dl` becomes |
|---|---|
| `"start"` | `dl.hidden = false` (the div is unhidden; its content is replaced by the next phase) |
| `"downloading"` | `Downloading the <Language> model… <progress value="got" max="total or 1"></progress> got.X / total.X MB` |
| `"loading"` | `Loading the <Language> model…` |
| `"error"` | `Could not download <BASE + MODELS[m.lang].file>: <escaped message>` |

`m.lang` goes through `langName` (and `esc`); `m.message` goes through `esc`. The
"loaded" phase is not rendered here: when the worker replies `loaded`, `onWorker` hides
`#dl` ([app.js:92-94](../../src/app.js#L92-L94)). `#dl` starts `hidden` in the HTML and is
`position: sticky; top: 0` in the CSS, so it stays visible while it is shown.

### The `ui` surface

`ui` ([app.js:47-58](../../src/app.js#L47-L58)) is the whole view interface that the
functional modules see. `session.js` receives it as the `ui` parameter; `app.js` also
passes `ui.model` to `getModel`.

| method | argument | what `app.js` does | who calls it |
|---|---|---|---|
| `ui.status(s)` | string | `status(s)` → `#status.textContent` | `session.js` (start/stop/listening/errors), `app.js`'s own boot/worker handlers |
| `ui.mic(s)` | object with optional `disabled`, `text`, `on` | sets `#mic.disabled`, `.textContent`, toggles class `on` | `session.js` (`busy`, start, stop) |
| `ui.lid(text)` | string | unhides `#lid` and sets its `textContent` | `session.js` after a verdict |
| `ui.transcript(view)` | transcript snapshot | `renderTranscript(view)` | `session.js` on a new paragraph |
| `ui.model(m)` | model report object | `showModel(m)` | `getModel` report callback (from session and from `app.js`'s own English preload) |

Only those fields are used. The `ui` object itself is not exported; it is passed to
`onRecordClick(ui)` and forwarded through session code, so the "view" never imports the
DOM module.

### `boot()`

[app.js:63-76](../../src/app.js#L63-L76):

1. `lidBoot().catch(err => console.warn("tinylid:", err))` — fire-and-forget; the lid
   worker has its own boot path and its failure must not block recognition.
2. `const [s, wasm, vad, para, mt] = await Promise.all([...])` with five loaders:

   | loader | result |
   |---|---|
   | `loadWorkerSources()` | `{threads, worker, helper, lid}` source text |
   | `pick("tinyasr")` | the non-threaded recognition/lid WASM bytes (relaxed if valid) |
   | `fetchModelFile(BASE + "silero_vad.onnx").then(r => r.arrayBuffer()).then(gunzip)` | VAD bytes |
   | `fetchModelFile(BASE + "tinypar.tpar").then(r => r.arrayBuffer()).then(gunzip).catch(() => null)` | tinypar bytes or `null` |
   | `threads > 1 ? pick("tinyasr-mt").catch(() => null) : null` | threaded WASM bytes (only when threads are usable) or `null` |

3. `const w = engineWorker(s, s.worker)` → `threads.js` + `worker.js` as a Blob worker;
   then `w.onmessage = onWorker`, `setWorker(w)` (the shared handle that
   `postWorker` uses), and
   `postWorker({ type: "init", wasm, vad, para, mt, threads, helper: s.helper }, [wasm, vad].concat(para ? [para] : []).concat(mt ? [mt] : []))`.
   The transferred buffers leave the page; `helper` (source text) and the numbers are
   cloned.

The `boot().catch(...)` at line 121 turns any rejection into `status("Failed to start: " + err.message)`.
There is no retry button; reloading the page repeats boot.

### `onWorker(ev)` — worker message handler

[app.js:81-100](../../src/app.js#L81-L100), branch by `m.type`:

| message | what the handler does |
|---|---|
| `ready` | enables `#mic` and `#clear`; builds `info` = `Ready.` or `Ready (N threads).`; `status(info + " Loading the English model…")`; calls `getModel("en", ui.model)`. On success, **if `!isRecording()`**, `status(info + " English model loaded — press Record to start.")`; on failure, **if `!isRecording()`**, `status(info + " Could not load the English model: " + err.message)`. |
| `loaded` | `modelLoaded(m.file)` (resolves the pending `getModel` promise) and `$("dl").hidden = true`. |
| `error` | `status("Error: " + m.text)`. |
| `events` | `renderTranscript(applyEvents(m))` — apply the events to the transcript state and paint the returned view. |

There is no branch for `stopped` and no default branch, so the `stopped` reply is
ignored. The `isRecording()` guard (imported from `session.js`) keeps a late English-load
message from overwriting a session's "Listening…" status. The English preload always
targets `"en"`, independent of the remembered language.

### Event wiring and first paint

[app.js:105-107](../../src/app.js#L105-L107):

```js
$("clear").onclick = () => { markCleared(); renderTranscript(clearTranscript()); };
renderTranscript(transcriptView());
$("mic").onclick = () => onRecordClick(ui);
```

- **Record / Stop** — the same `#mic` button; `onRecordClick(ui)` checks whether a
  recording exists and either stops it or starts a new one. The button text/class changes
  only through `ui.mic`.
- **Clear** — first `markCleared()` (sets `recording.rec.cleared = true` when a recording
  is active → skips the final language check at Stop and blocks a pending switch), then
  `clearTranscript()` resets the transcript and returns the empty view to paint.
- **Initial paint** — `transcriptView()` for a fresh state has `empty: true`, so the
  placeholder "Transcript appears here. Press Record to start." appears before any
  recording.

### Service-worker registration

[app.js:114-120](../../src/app.js#L114-L120) — the only place `sw.js` is registered:

```js
if (!self.crossOriginIsolated && window.isSecureContext && "serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").then(() => navigator.serviceWorker.ready).then(() => {
        let tried = false;
        try { tried = sessionStorage.getItem("tinyasr.coi") === "1"; sessionStorage.setItem("tinyasr.coi", "1"); } catch { }
        if (!tried) location.reload();
    }).catch(err => console.warn("sw.js:", err));
}
```

- Only runs on a secure, **not yet isolated** page with Service Worker support. On a page
  that already has the headers (a service worker is controlling it) the block is skipped.
- After the registration is ready it sets `sessionStorage["tinyasr.coi"] = "1"` and, if
  the flag was not already `"1"`, reloads once. The reload is what makes the module-level
  `threads` constant in `worker-client.js` recompute with
  `crossOriginIsolated === true`.
- If storage throws, `tried` stays `false` and the page would reload each time; if
  registration fails, a warning is printed and the app continues single-threaded.

The full mechanism, headers and threading are in
[architecture.md §8](../architecture.md#8-cross-origin-isolation-and-threads).

### Loading and failure behavior

- `boot()` is started once at the bottom of the file; its rejection becomes a status line.
- `lidBoot` failures only `console.warn`; language checks then get `null`/`undefined`
  answers from `language.js` and recognition works.
- Any worker exception arrives as `{type:"error", text}` and is shown as
  `status("Error: " + text)`.
- There are no timers or polling loops in this module; all work is event or promise driven.

## Symbols and line map

| Lines | Symbol | Purpose |
|---|---|---|
| [11-13](../../src/app.js#L11-L13) | `$`, `status`, `esc` | DOM lookup, `#status` write, HTML escape |
| [18-19](../../src/app.js#L18-L19) | `frozenEl`, `openEl`, `tailEl` | long-lived spans for the transcript (tail gets class `tail`) |
| [21-29](../../src/app.js#L21-L29) | `renderTranscript(view)` | empty placeholder or fill the three spans; auto-scroll |
| [30](../../src/app.js#L30) | scroll listener | maintains `follow` (40 px threshold) |
| [35-42](../../src/app.js#L35-L42) | `showModel(m)` | `#dl` progress / loading / error markup |
| [47-58](../../src/app.js#L47-L58) | `ui` | `status`, `mic`, `lid`, `transcript`, `model` callback surface |
| [63-76](../../src/app.js#L63-L76) | `boot()` | start lid, load inputs, make recognition worker, send `init` |
| [81-100](../../src/app.js#L81-L100) | `onWorker(ev)` | `ready` / `loaded` / `error` / `events` handling |
| [105-107](../../src/app.js#L105-L107) | click handlers, first paint | `#clear`, `#mic`, `renderTranscript(transcriptView())` |
| [114-120](../../src/app.js#L114-L120) | service-worker block | register, await ready, reload once |
| [121](../../src/app.js#L121) | boot call | `boot().catch(...)` |

Related: [session.md](session.md) (the `ui` consumer), [worker-client.md](worker-client.md)
(`engineWorker`, `postWorker`), [models.md](models.md) (`getModel`, `modelLoaded`),
[transcript.md](transcript.md) (the views), [sw.md](sw.md) (what is registered).

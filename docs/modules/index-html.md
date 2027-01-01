# index.html — the page shell

[index.html](../../index.html) · 194 lines · static HTML + CSS + one module script tag

**Job.** The whole visible page: markup, all CSS (including the dark scheme), the element
IDs that `app.js` drives, and the single `<script type="module" src="./src/app.js">`.
There is no inline JavaScript, no framework and no service-worker registration here.

> **Archify coverage note.** `index.html` is not a component in the archify architecture
> diagram and is not part of the archify code analysis (12 JS files). The architecture
> analysis references it inside the `app` detail: "Entry ES module loaded by index.html
> (line 9)". Everything in this page comes from reading the file itself.

## Document structure

```
<!doctype html>
<html lang="en">
<head>
  meta charset, meta viewport, <title>tinyasr on device</title>
  <script type="module" src="./src/app.js"></script>      (line 9)
  <style> … 11-168 … </style>
</head>
<body>
  <main>
    <h1>Simplified explainer version of tinyasr on device</h1>
    <div class="sub"> … description, two links … </div>
    <div class="bar">
      <button id="mic" class="primary" disabled>● Record</button>
      <button id="clear" disabled>Clear</button>
      <span class="langnote" id="langnote">Auto-detected languages: English and German.</span>
    </div>
    <div id="dl" hidden></div>
    <div id="status">Loading…</div>
    <div id="lid" hidden></div>
    <div id="out"><span class="empty">Transcript appears here. Press Record to start.</span></div>
  </main>
</body>
</html>
```

([index.html:171-191](../../index.html#L171-L191); the repeated "This version on github"
and "Origignal tinasr repo on github" copy and the placeholder `xxxx` URL are in
[index.html:174-181](../../index.html#L174-L181).)

## Element IDs: the contract

These IDs are the entire interface between the HTML and [app.js](app.md). `app.js` looks
them up by id; no other page module touches them.

| id | element | initial state in the HTML | who / how it is used |
|---|---|---|---|
| `mic` | `<button class="primary">` | `disabled`, text `● Record` | `app.js`: `$("mic").onclick = () => onRecordClick(ui)`; `ui.mic(...)` sets `disabled`, `textContent` (`● Record` / `■ Stop`) and toggles class `on`; enabled on the worker's `ready` |
| `clear` | `<button>` | `disabled` | click → `markCleared(); renderTranscript(clearTranscript());`; enabled on `ready` |
| `langnote` | `<span class="langnote">` | text "Auto-detected languages: English and German." | static; **no JavaScript references it** |
| `dl` | `<div hidden>` | hidden | model download / loading / error line rendered by `showModel`; unhidden on phase `start`, hidden on `loaded` |
| `status` | `<div>` | text `Loading…` | `status(s)` → `textContent`; state line ("Ready …", "Listening…", errors) |
| `lid` | `<div hidden>` | hidden | `ui.lid(text)` → unhide + `textContent`; tinylid's last top-5 line |
| `out` | `<div>` | contains `<span class="empty">` placeholder | transcript box; `renderTranscript(view)` replaces it with three `<span>`s (`frozenEl`, `openEl`, `tailEl`) or the placeholder |

`app.js` uses exactly the ids in the table (verified by grepping the module for
`getElementById` / `$(`); `#langnote` is included in the HTML for the user, not for the
code.

## Script position and why it works

[index.html:9](../../index.html#L9):

```html
<script type="module" src="./src/app.js"></script>
```

- It is the **only** script in the file and sits in `<head>`.
- Module scripts are deferred by default: the browser parses the whole document first and
  then evaluates the module graph. That is why `app.js` can call
  `document.getElementById` and add listeners at top level
  ([app.js:30](../../src/app.js#L30), [app.js:105-107](../../src/app.js#L105-L107))
  without a `DOMContentLoaded` wrapper.
- The path is relative (`./src/app.js`); static `import`s inside it pull
  `session.js`, `audio.js`, `transcript.js`, `language.js`, `models.js` and
  `worker-client.js` from `src/` (see [architecture.md §2.1](../architecture.md#21-static-imports-the-code-analysis-module-graph)).
- `sw.js` is **not** referenced here — registration happens in `app.js:114-120` when the
  page is secure and not yet isolated.

## CSS — what matters to the JS

All styling lives in the `<style>` block ([index.html:11-168](../../index.html#L11-L168)):

- **Custom properties on `:root`** (`--bg`, `--surface`, `--text`, `--muted`, `--faint`,
  `--line`, `--accent`, `--live`) with a `@media (prefers-color-scheme: dark)`
  alternative ([index.html:23-34](../../index.html#L23-L34)). The accent is the blue
  primary button; `--live` is the red "recording" state.
- **Layout:** `body` 15px system font; `main` max-width 860px, centred; `.bar` is a
  flex row with wrapping; button base style + `.primary` (accent filled); `button.on`
  (the live recording button, filled with `--live`); `button:disabled` (opacity .5).
  `app.js` toggles `on` via `ui.mic({on: …})` and the `disabled` attribute.
- **`#dl`** has `position: sticky; top: 0; z-index: 5` and a surface background — the
  model download line stays visible while scrolling. The `<progress>` element inside it
  is sized 160×8.
- **`#status`** is the muted, 13px status line with `min-height: 20px`.
- **`#lid`** is the small 12px tinylid line (`font-variant-numeric: tabular-nums`).
- **`#out`** is the transcript card: `unicode-bidi: plaintext; text-align: start` (the
  comment says "Persian lines right-to-left, each line by its own text"), `white-space:
  pre-wrap` (so the snapshots' spaces and newlines matter), `min-height: 200px`,
  `max-height: 60vh; overflow-y: auto`, 17px text. The scroll listener and auto-follow
  logic in `app.js` work against this scroll box.
- **`.tail`** (used by `tailEl`) is the muted colour for the tentative tail of the
  transcript; **`.empty`** is the faint placeholder; **`#lid[hidden]`, `#dl[hidden]`**
  use the browser's default hidden styling.
- `* { box-sizing: border-box }`, button `cursor: pointer`, etc.

The HTML also carries the page copy: the heading, the "no audio leaves the device" note,
the two GitHub links and the language note
([index.html:173-185](../../index.html#L173-L185)). The visible text is static; the only
texts that change while the app runs are in `#status`, `#dl`, `#lid`, `#mic`, and `#out`.

## What is *not* here

- No inline script and no event handler attributes (`onclick=` etc.);
- no service-worker registration;
- no model names or configuration (that is [models.js](models.md));
- no DOM nodes for transcript words — `app.js` creates the three spans once and only
  writes their `textContent`;
- no JavaScript tests or build hooks.

## How the page gets alive

1. Load → the HTML shows the disabled Record/Clear buttons, `Loading…`, the placeholder
   transcript, hidden `#dl` / `#lid`.
2. The browser evaluates only `app.js` as a module; it imports the other six page modules
   ([architecture.md §3](../architecture.md#3-boot-from-opening-the-page-to-ready)).
3. On the recognition worker's `ready`, `app.js` enables `#mic` and `#clear` and sets
   the status ([app.md](app.md#onworkerev--worker-message-handler)).
4. While recording: `ui.mic` changes the button to `■ Stop` with class `on`; chunks
   produce transcript snapshots rendered into `#out`; `ui.lid` reveals `#lid`;
   `showModel` drives `#dl`.
5. On `loaded`: `#dl` is hidden again.

## Line map

| Lines | What |
|---|---|
| [1-9](../../index.html#L1-L9) | doctype, head, title, the single `<script type="module">` |
| [11-168](../../index.html#L11-L168) | `<style>` — custom properties, layout, states |
| [12-21](../../index.html#L12-L21) | light theme custom properties |
| [23-34](../../index.html#L23-L34) | dark theme (`prefers-color-scheme: dark`) overrides |
| [36-168](../../index.html#L36-L168) | `box-sizing`, layout, buttons (`.primary`, `.on`, `:disabled`), `#dl`, `#status`, `#lid`, `#out`, `.tail`, `.empty`, `progress` |
| [173-181](../../index.html#L173-L181) | heading + description + links (placeholder `xxxx` URL as written) |
| [182-186](../../index.html#L182-L186) | `.bar`: `#mic`, `#clear`, `#langnote` |
| [187](../../index.html#L187) | `#dl` (hidden) |
| [188](../../index.html#L188) | `#status` → "Loading…" |
| [189](../../index.html#L189) | `#lid` (hidden) |
| [190](../../index.html#L190) | `#out` with the `.empty` placeholder |
| [192-194](../../index.html#L192-L194) | closing tags |

Related: [app.md](app.md) (the only module that uses these ids), [sw.md](sw.md) (what the
module script eventually registers), [architecture.md §1](../architecture.md#1-what-the-code-is).

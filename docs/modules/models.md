# models.js — model catalog and download/load bookkeeping

[src/models.js](../../src/models.js) · 91 lines · DOM-free page module

**Job.** Know which recognizer model file belongs to which language (`en` → `en-ru-uk.tzf`,
`de` → `fr-de.tzf`), fetch it (`.gz` first, plain fallback), gunzip it when necessary,
stream it with progress reports, hand the bytes to the recognition worker, and remember
which files are loaded or in flight. No DOM: progress is reported through a caller
callback.

**At a glance**

| | |
|---|---|
| Imports | `worker-client.js`: `postWorker` |
| Exports | `BASE`, `MODELS`, `canAuto`, `fetchModelFile`, `gunzip`, `langName`, `modelLoaded`, `isLoaded`, `getModel` |
| Used by | `app.js` (English preload, boot's VAD/tinypar fetch, `gunzip`, `langName`), `session.js` (`getModel`, `isLoaded`, `MODELS`, `canAuto`, `langName`), `language.js` (`BASE`, `canAuto`, `fetchModelFile`, `gunzip` — tinylid) |
| State | module-level `loaded = {}` and `loading = {}`, both keyed by **file name** |

**Code-analysis context.** 91 lines, fan-in 3, fan-out 1; no findings.

## Archify view

> **Model loader — models.js · loading**
> “Static catalog and download bookkeeping. MODELS (en/de) names files; getModel()
> deduplicates in-flight loads by file, fetches .gz then plain, gunzips only gzip, posts
> {type:'model', file, buf}, and resolves when a worker 'loaded' event calls
> modelLoaded(file). isLoaded() is keyed by file. (src/models.js:16-90)”

Archify connections: `session → models` getModel(lang) · `language → models` tinylid.bin
+ allowlist · `models → assets` **fetch .gz -> plain fallback** · `models → bridge` post
model bytes. (`app.js` also imports `models.js` — an edge only the code-analysis import
graph has.)

## The catalog

[models.js:10-20](../../src/models.js#L10-L20):

```js
export const BASE = "/models/";

export const MODELS = {
    en: { file: "en-ru-uk.tzf", mb: 33.4 },
    de: { file: "fr-de.tzf", mb: 32.3 },
};

export const canAuto = l => Object.hasOwn(MODELS, l);
```

- `BASE` is **absolute** (`/models/`): the app must be served from the domain root.
- `file` is the identity of a model everywhere (worker pointer map, `loaded`/`loading`
  maps, the worker's `loaded` reply).
- `mb` is the nominal download size in megabytes; it is used only as the fallback
  `total` when a response has no `Content-Length`.
- The `MODELS` keys are the auto-detection allowlist (`canAuto`). Only `en` and `de` exist:
  English uses `en-ru-uk.tzf` (the only bundle with English), German uses `fr-de.tzf`
  (shared with French). The language is selected per session
  (`tinyasr_session_new` gets the language string), not by the file alone.
- `langName(l)` ([models.js:42-45](../../src/models.js#L42-L45)) renders a language code
  as an English display name via `Intl.DisplayNames(["en"], {type:"language"})` and
  falls back to the code itself if that throws.

## `fetchModelFile(name)` and `gunzip(buf)`

**`fetchModelFile(name)`** ([models.js:25-31](../../src/models.js#L25-L31)):

```js
const r = await fetch(name + ".gz");
if (r.ok) return r;
const plain = await fetch(name);
if (!plain.ok) throw new Error(`${name}: ${plain.status} ${plain.statusText}`);
return plain;
```

Return value is a `Response` (the `fetch` result) so callers choose `arrayBuffer()` or
stream reading. The `.gz` is preferred; a missing `.gz` (not ok) falls back to a plain
file of the bare name.

**`gunzip(buf)`** ([models.js:36-40](../../src/models.js#L36-L40)): looks at the first two
bytes. If they are not the gzip magic `0x1f 0x8b`, the buffer is returned unchanged (a
plain file, or one the server already decompressed via `Content-Encoding`). Otherwise it
does

```js
return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
```

The VAD, tinypar and tinylid downloads go through the same two helpers; see
[architecture.md §9](../architecture.md#9-model-and-asset-loading) for the asset list.

## Load bookkeeping

- `loaded[file] === true` — the worker confirmed this file is loaded.
- `loading[file]` — exists while the first load is in flight: `{ p, done }` (`p` is the
  promise returned to callers; `done` resolves it).
- Both are keyed by file name, not language. `isLoaded(lang)` is
  `!!loaded[MODELS[lang].file]` ([models.js:59](../../src/models.js#L59)).
- `loading[file]` is not deleted on success; `loaded[file]` short-circuits later calls.
  On failure `loading[file]` is deleted so a later call can retry.
- `modelLoaded(file)` ([models.js:52-54](../../src/models.js#L52-L54)) is called by
  `app.js` when the worker sends `loaded`:
  `loaded[file] = true; loading[file].done();`. It requires a `loading[file]` entry to
  exist (the recognition worker only sends `loaded` after a `model` message).

## `getModel(lang, report)` — the one loader

[models.js:65-91](../../src/models.js#L65-L91):

```js
export function getModel(lang, report = () => { }) {
    const M = MODELS[lang];
    if (loaded[M.file]) return Promise.resolve();
    if (loading[M.file]) return loading[M.file].p;
    let done, fail; const p = new Promise((res, rej) => { done = res; fail = rej; });
    loading[M.file] = { p, done };
    (async () => { ... })();
    return p;
}
```

1. **Already loaded** → resolved promise, no report.
2. **Already loading** → the same promise (`loading[M.file].p`) is returned. The second
   caller's `report` is ignored; the first load's reports are the ones shown. This is
   what deduplicates the English preload (`app.js`) against a Record click.
3. **Fresh load** → report `{lang, phase:"start"}`; download
   `fetchModelFile(BASE + M.file)`; `total = +r.headers.get("content-length") || M.mb * 1e6`;
   read `r.body.getReader()` in a loop, pushing pieces and calling
   `report({lang, phase:"downloading", got, total})` initially and after every piece;
   then `report({lang, phase:"loading"})`; `gunzip(await new Blob(parts).arrayBuffer())`;
   `postWorker({type:"model", file: M.file, buf}, [buf])` (the `ArrayBuffer` is
   transferred to the recognition worker); **return without resolving**.
4. The returned promise settles later: on success when `app.js` receives the worker's
   `loaded` reply, calls `modelLoaded(file)`, and `done()` resolves `p`; on error when
   the async block catches: `report({lang, phase:"error", message: err.message})`,
   `delete loading[M.file]`, `fail(err)`.

```mermaid
stateDiagram-v2
    [*] --> Unloaded
    Unloaded --> Downloading: getModel(lang)
    Downloading --> Loading: stream done → gunzip → postWorker model
    Downloading --> Unloaded: error → delete loading[file] → fail promise
    Loading --> Loaded: worker loaded → modelLoaded(file) → done()
    Loaded --> Loaded: getModel resolves immediately
```

### Report shapes

| phase | fields | `app.js` `showModel` reaction |
|---|---|---|
| `start` | `lang` | unhide `#dl` |
| `downloading` | `lang, got, total` | progress bar + MB counters |
| `loading` | `lang` | “Loading the … model…” |
| `error` | `lang, message` | “Could not download `<BASE + file>`: message” |

(`showModel` is at [app.js:35-42](../../src/app.js#L35-L42).) There is no report for a
successful load — `app.js`'s `onWorker` handles `loaded` and hides `#dl`.

## Who calls it

- **`app.js`** — `getModel("en", ui.model)` after the recognition worker is `ready`
  (English is always preloaded). Also uses `fetchModelFile` + `gunzip` directly for the
  VAD and tinypar, and `langName` in `showModel`.
- **`session.js`** — `await getModel(startLang, ui.model)` before starting a recording,
  and `await getModel(r.lang, ui.model)` inside `switchTo` before posting `replay`.
- **`language.js`** — does not call `getModel`; it reuses `fetchModelFile`, `gunzip`,
  `BASE`, `canAuto` for `tinylid.bin`.

## Edge cases

- A second `getModel` call for a file that is loading gets the same promise but not the
  report callback; a caller that shows its own progress will not see it.
- If a load fails, the promise rejects for all current waiters; a later call creates a
  new loading entry (retry). `loaded` remains false.
- A rejected `getModel` inside `switchTo` is caught there; inside `onRecordClick` it is
  caught by the same `catch` as microphone errors (`"Microphone: " + err.message`).
- The model buffer transferred to the worker is detached on the page after the
  `postMessage` (that is intended — only the worker needs the bytes).
- `BASE` being absolute means serving the app under a sub-path would break the model
  URLs (`/models/...` would resolve at the domain root).

## Line map

| Lines | What |
|---|---|
| [1-3](../../src/models.js#L1-L3) | module comment + `postWorker` import |
| [10](../../src/models.js#L10) | `BASE = "/models/"` |
| [16-20](../../src/models.js#L16-L20) | `MODELS` (en, de) and `canAuto` allowlist |
| [25-31](../../src/models.js#L25-L31) | `fetchModelFile(name)` — `.gz` → plain fallback |
| [36-40](../../src/models.js#L36-L40) | `gunzip(buf)` — magic check, `DecompressionStream` |
| [42-45](../../src/models.js#L42-L45) | `langName(l)` — `Intl.DisplayNames` |
| [47](../../src/models.js#L47) | `loaded`, `loading` maps |
| [52-54](../../src/models.js#L52-L54) | `modelLoaded(file)` |
| [59](../../src/models.js#L59) | `isLoaded(lang)` |
| [65-91](../../src/models.js#L65-L91) | `getModel(lang, report)` — dedupe, stream, progress, gunzip, post, resolve on worker `loaded` |

Related: [worker-client.md](worker-client.md) (`postWorker`), [worker.md](worker.md)
(`model` branch → `loaded`), [app.md](app.md#the-model-download-line--showmodelm)
(`showModel`), [language.md](language.md) (tinylid payload), [architecture.md §9](../architecture.md#9-model-and-asset-loading).

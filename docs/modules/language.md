# language.js — language preference and the tinylid client

[src/language.js](../../src/language.js) · 98 lines · DOM-free page module

**Job.** Remember which language the next recording should start in, own the tinylid
worker (booting it, sending prediction requests, matching replies), filter out pauses
with `speechOnly`, and expose the verdict helpers and thresholds (`LID_AT`, `LID_MOVE`,
`verdict`, `likeliest`, `lidText`) that [session.js](session.md) uses. No DOM.

**At a glance**

| | |
|---|---|
| Imports | `models.js`: `BASE, canAuto, fetchModelFile, gunzip` · `worker-client.js`: `threads, pick, loadWorkerSources, engineWorker` |
| Exports | `LID_AT`, `LID_MOVE`, `lastLang`, `saveLang`, `lidBoot`, `speechOnly`, `verdict`, `likeliest`, `lidText` |
| State | `lid` (the Worker), `lidLangs` (index → language name, from the worker's `ready`), `lidSeq` (request id), `lidWait` (id → resolve callback) |
| Worker-side counterpart | [lid.js](lid.md) |

**Code-analysis context.** 98 lines, fan-in 2, fan-out 2; no findings.

## Archify view

> **Language client — language.js · tinylid**
> “Language preference and tinylid client. LID_AT schedules checks at 1/2/5/10/20 s of
> speech; speechOnly() drops pauses; verdict() calls detect() -> the LID worker;
> likeliest() and LID_MOVE handle unsure Stop results; saveLang writes localStorage.
> canAuto() allows only MODELS keys (en, de). (src/language.js:12-97)”

Archify connections: `app → language` lidBoot() at startup · `session → language`
verdict() on speech steps · `language → lid` **engineWorker -> predict** · `lid →
language` ready / probs · `language → models` tinylid.bin + allowlist · `language →
bridge` load sources + WASM.

## The two constants

[language.js:12](../../src/language.js#L12) and [language.js:15](../../src/language.js#L15):

```js
export const LID_AT = [[1, 0.85], [2, 0.75], [5, 0.6], [10, 0.6], [20, 0.6]];
export const LID_MOVE = 0.4;
```

- **`LID_AT`** is the check schedule: `[seconds of speech, minimum probability]`. After
  1 s of speech a top language counts as sure at 0.85; after 2 s at 0.75; after 5, 10 and
  20 s at 0.6. `session.autoStep` walks the array via `rec.step` (see
  [session.md](session.md#autostep--finalcheck--switchto)). Later checks hear more; a
  short window can be unsure or wrong.
- **`LID_MOVE`** is the probability from which an *unsure* verdict at Stop may still
  replace the language with the allowlisted "likeliest" language. The comment records
  the calibration: on 949 unsure clips (0.7–2.5 s of en/ru/uk speech) the top language
  was right in 15–34 % below it and 51–55 % above it.

The header comment notes the thresholds are unchanged from the original app and that
tinylid still classifies all its 60 classes ("v14, 2026-11-23"); `verdict` keeps using
the overall top-1 language and confidence so the thresholds stay calibrated. The only
restriction is the allowlist `canAuto` (the `MODELS` keys: `en`, `de`).

## The language preference

[language.js:18-28](../../src/language.js#L18-L28):

| function | behaviour |
|---|---|
| `savedLang()` (not exported) | reads `localStorage.getItem("tinyasr.lang")` inside `try/catch`; returns it only if `canAuto(l)` is true, else `null` |
| `lastLang()` | `savedLang()` if any; else the first two letters of `navigator.language` (`(navigator.language \|\| "en").slice(0, 2)`) if that is in the allowlist; else `"en"` |
| `saveLang(l)` | `localStorage.setItem("tinyasr.lang", l)` inside `try/catch` (storage may be unavailable) |

The saved key is `tinyasr.lang`. `saveLang` is called by `session.js` for sure verdicts
(and just before a switch); an unsure "likeliest" switch at Stop does not save. The
English model is preloaded at boot regardless of the preference; `lastLang()` only
decides where the next recording starts ([session.md](session.md#onrecordclickui--start)).

## The tinylid worker client

### `lidBoot()`

[language.js:33-48](../../src/language.js#L33-L48), called once from `app.boot()` without
`await` (a rejection only logs `console.warn("tinylid:", err)`):

```js
const [s, wasm, model, mt] = await Promise.all([
    loadWorkerSources(),
    pick("tinyasr"),
    fetchModelFile(BASE + "tinylid.bin").then(r => r.arrayBuffer()).then(gunzip),
    threads > 1 ? pick("tinyasr-mt").catch(() => null) : null,
]);
lid = engineWorker(s, s.lid);          // Blob of threads.js + lid.js
lid.onmessage = ev => {
    const m = ev.data;
    if (m.type === "ready") lidLangs = m.langs;
    else if (m.type === "probs") { lidWait[m.id]?.(m.probs); delete lidWait[m.id]; }
};
lid.postMessage({ type: "init", wasm, model, mt, threads, helper: s.helper },
                [wasm, model].concat(mt ? [mt] : []));
```

- The same `tinyasr` WASM bytes and (when threaded) the same `tinyasr-mt` build are used
  for the lid worker as for recognition; the worker instantiates its **own** WASM
  instance and memory.
- The model is `/models/tinylid.bin` (fetched as `.gz`, gunzipped).
- `ready` supplies `langs` — the array that maps probability index → language name.
  `probs` resolves the request with the matching `id` via `lidWait`.
- The worker's returned `threads` field is not used on this side.
- A failure here does not stop recognition; until `lidLangs` exists (and `lid` exists),
  `detect` returns `null`.

### `detect(x)`

[language.js:50-62](../../src/language.js#L50-L62), private:

```js
if (!lid || !lidLangs) return Promise.resolve(null);
const id = ++lidSeq;
return new Promise(res => {
    lidWait[id] = probs => {
        if (!probs) return res(null);
        const top = [...probs].map((p, i) => ({ lang: lidLangs[i], p })).sort((a, b) => b.p - a.p);
        res({ lang: top[0].lang, p: top[0].p, top });
    };
    lid.postMessage({ type: "predict", id, x }, [x.buffer]);
});
```

- Returns `null` while the lid worker is not ready.
- One incrementing `lidSeq` id per request; the promise resolves when `probs` for that id
  arrives (`probs === null` → `null`).
- Builds **all** `{lang, p}` pairs from `probs` and `lidLangs`, sorted descending; keeps
  the full list in `top` (not just the top 5). The allowlist check later has to be able
  to find `en`/`de` wherever they rank.
- The input buffer is transferred (`[x.buffer]`); callers pass a fresh slice.

## `speechOnly(a)` — drop pauses and room noise

[language.js:65-82](../../src/language.js#L65-L82). "Only the speech, as in the tinylid
demo" (comment):

1. `hop = 480` samples = 30 ms at 16 kHz; `nf = floor(a.length / hop)` frames (a partial
   trailing frame is ignored); if `nf === 0`, return an empty subarray.
2. For each frame `f`: `e = Σ a[i]²`, then `db[f] = 10 * log10(e / hop + 1e-12)` (mean
   square in dB).
3. `floor` = the 10th percentile of the frame levels (sort a copy);
   `thr = Math.max(floor + 12, -55)`.
4. `pad = Math.round(0.2 / 0.03) = 7` frames. Every frame with `db[f] > thr` marks the
   frame and 7 frames on each side (clipped at the ends) in a `keep` mask.
5. Returns a new `Float32Array` made of every kept 480-sample frame in order (the output
   can be much shorter than the input).

## `verdict(x, sec, minP)` — the sure/unsure rule

[language.js:85-91](../../src/language.js#L85-L91):

```js
export async function verdict(x, sec, minP) {
    const sp = speechOnly(x);
    if (sp.length < sec * 16000) return undefined;
    const r = await detect(sp.slice(0, sec * 16000));
    if (r) r.sure = r.p >= minP && r.lang !== "other";
    return r;
}
```

| return | meaning |
|---|---|
| `undefined` | not enough speech yet (`speechOnly(x)` shorter than `sec` s) — the caller must not advance its step |
| `null` | no answer (lid not ready, or the worker returned a non-zero predict code) |
| `{lang, p, top, sure}` | `lang` = top class, `p` = its probability, `top` = all classes sorted (see `detect`), `sure` = `p >= minP && lang !== "other"` |

It sends exactly `sec` seconds of *speech* (`sp.slice(0, sec*16000)`) to the worker; the
"other" class can never be `sure`. The thresholds/schedule that callers pass in are
described above.

## `likeliest(r)` and `lidText(r, sec, minP)`

- `likeliest(r)` ([language.js:93](../../src/language.js#L93)): the first entry in the
  sorted `r.top` that is in the allowlist and has `p >= 0.1`; `null` if none. (`top.find(
  t => canAuto(t.lang) && t.p >= 0.1) || null`.) Used at Stop when the verdict was not
  sure: `session.finalCheck` switches to it only if `t.p >= LID_MOVE`.
- `lidText(r, sec, minP)` ([language.js:95-98](../../src/language.js#L95-L98)): the line
  shown in `#lid`:
  `tinylid, <sec>.1 s of speech: lang NN% · lang NN% · …` (top 5), plus
  `  (not sure: needs NN%)` when `r.p >= minP && r.lang !== "other"` is false. It uses
  the `p`/`lang` check, not `r.sure` directly.

## Request flow

```mermaid
sequenceDiagram
    participant S as session.js
    participant L as language.js
    participant LW as lid worker

    S->>L: verdict(x, sec, minP)
    L->>L: sp = speechOnly(x)
    alt sp.length < sec × 16000
        L-->>S: undefined (step not consumed)
    else enough speech
        L->>LW: predict {id, x: sp.slice(0, sec × 16000)} — transferred
        LW-->>L: probs {id, probs}
        L->>L: top = all classes sorted, sure = p ≥ minP and lang ≠ other
        L-->>S: {lang, p, top, sure} or null
    end
    Note over S: ui.lid(lidText(...)) · sure and allowlisted → confirm or switch
```

## Edge cases

- `lidWait[id]` entries are resolved by the worker's `probs` reply; there is no timeout
  and no rejection path. If the worker never answers, the promise stays pending.
- `detect` resolves `null` if `probs` is `null` (non-zero return code from
  `tinylid_predict*`) — the caller treats that as not sure.
- The ids make responses self-identifying even though the worker answers in request
  order.
- `speechOnly` sorts a copy for the percentile (`[...db].sort(...)`); the original is
  untouched.
- `lastLang()` can return `"de"` from `navigator.language` even though the boot preload
  is always `"en"`.
- `saveLang`/`savedLang` swallow storage exceptions (e.g. blocked localStorage).

## Line map

| Lines | What |
|---|---|
| [1-4](../../src/language.js#L1-L4) | module comment, imports |
| [6-15](../../src/language.js#L6-L15) | allowlist/threshold comments, `LID_AT`, `LID_MOVE` |
| [18-22](../../src/language.js#L18-L22) | `savedLang()` — `localStorage["tinyasr.lang"]` + `canAuto` |
| [23-27](../../src/language.js#L23-L27) | `lastLang()` — saved → browser language → `en` |
| [28](../../src/language.js#L28) | `saveLang(l)` |
| [31-48](../../src/language.js#L31-L48) | `lidBoot()` — sources/WASM/model, Blob worker, init, message routing |
| [50-62](../../src/language.js#L50-L62) | `detect(x)` — id, predict, sorted `top` |
| [65-82](../../src/language.js#L65-L82) | `speechOnly(a)` — 30 ms energy frames, floor, threshold, padding |
| [85-91](../../src/language.js#L85-L91) | `verdict(x, sec, minP)` — undefined / null / `{lang,p,top,sure}` |
| [93](../../src/language.js#L93) | `likeliest(r)` |
| [95-98](../../src/language.js#L95-L98) | `lidText(r, sec, minP)` |

Related: [lid.md](lid.md) (the worker side), [session.md](session.md) (caller),
[models.md](models.md) (`canAuto`, `fetchModelFile`, `gunzip`), [architecture.md §5](../architecture.md#5-language-auto-detection).

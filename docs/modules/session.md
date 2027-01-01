# session.js — the recording state machine

[src/session.js](../../src/session.js) · 137 lines · DOM-free page module

**Job.** Everything that happens between clicking **Record** and getting a finished
transcript: ensure the starting model is loaded, open the microphone, buffer the audio,
start the worker session, run language checks at 1 / 2 / 5 / 10 / 20 s of speech, switch
language mid-recording (replay), do a final language check at Stop and stop the session.
It never touches the DOM; feedback goes through the `ui` object that
[app.js](app.md) passes in.

**At a glance**

| | |
|---|---|
| Imports | `models.js`: `MODELS, canAuto, langName, getModel, isLoaded` · `language.js`: `LID_AT, LID_MOVE, lastLang, saveLang, verdict, lidText, likeliest, speechOnly` · `transcript.js`: `newParagraph, currentParagraph` · `audio.js`: `openMic, closeMic` · `worker-client.js`: `postWorker` |
| Exports | `isRecording()`, `markCleared()`, `onRecordClick(ui)` |
| State | module-level `recording` (`null` or `{stream, ctx, rec}`) and `recAudio` (array of `Float32Array` copies of all chunks of the current recording) |
| Code-analysis signal | `autoStep` at line 59: cyclomatic complexity 15, 26 lines — info-level "maintenance signal, not a defect" (`COMP-3939ab324270`) |

**Code-analysis context.** 137 lines, fan-in 1, fan-out 5 (the highest reading weight); the only finding is the info-level `autoStep` complexity signal above.

## Archify view

> **Recording session — session.js · recorder**
> “DOM-free recording state machine. onRecordClick() ensures the start model, creates a
> new paragraph, opens the mic and posts start. onChunk() appends recAudio, posts audio
> and calls autoStep(); autoStep()/finalCheck() call verdict(), and a confident language
> change calls switchTo() (getModel -> replay). stopMic() calls finalCheck and posts
> stop. (src/session.js:17-137)”

Archify connections: `app → session` **Record / Clear** · `session → audio` **openMic(raw)
-> 40 ms chunks** · `session → language` verdict() on speech steps · `session → models`
getModel(lang) · `session → transcript` paragraph anchors · `session → bridge` **post
audio / start / replay**.

## State

```js
let recording = null, recAudio = [];
```

`recording` is the whole live recording: `{stream, ctx, rec}` where `stream` / `ctx` are
the microphone `MediaStream` and `AudioContext` from `openMic`, and `rec` is the
per-recording bookkeeping record:

| field | initial | set by | meaning |
|---|---|---|---|
| `lang` | `lastLang()` | `switchTo` | current language code (`"en"` / `"de"`) |
| `file` | `MODELS[lang].file` | `switchTo` | model file for the current language |
| `step` | `0` | `autoStep` | index into `LID_AT`; advanced when a verdict is not `undefined` |
| `busy` | `false` | `autoStep` | a `verdict()` request is in flight |
| `done` | `false` | `stopMic` | recording stopped |
| `para` | `currentParagraph()` | — | the word array (paragraph) this recording writes into |
| `confirmed` | — (undefined) | `autoStep`, `switchTo` callers | a sure verdict has fixed a language; later switches need `p >= 0.8` |
| `cleared` | — (undefined) | `markCleared` | user pressed Clear during this recording |

`recAudio` holds a `.slice()` copy of every chunk since the last `onRecordClick` start.
`peak`, `heard` and `raw` are closure state inside `onRecordClick` for the silent
microphone retry. `busy(ui, b)` is a one-line helper that sets `#mic.disabled` via
`ui.mic({disabled: b})`.

## Exports

| export | signature | description |
|---|---|---|
| `isRecording()` | → boolean | `!!recording`; `app.js` uses it to avoid overwriting a recording's status after the English preload resolves |
| `markCleared()` | → void | `if (recording?.rec) recording.rec.cleared = true`; called by the `#clear` click before `clearTranscript()` |
| `onRecordClick(ui)` | async | the Record/Stop button: stops if a recording exists, otherwise starts one |

## `onRecordClick(ui)` — start

[session.js:17-53](../../src/session.js#L17-L53):

1. **Toggle.** `if (recording) { stopMic(ui); return; }`
2. **Starting language.** `startLang = lastLang()` (saved preference → browser language →
   `"en"`); `M = MODELS[startLang]`; `busy(ui, true)` disables the button while we wait.
3. **Model.** `if (!isLoaded(startLang)) ui.status("Downloading the model…"); await
   getModel(startLang, ui.model);` — the download is shown in `#dl` through the
   `ui.model` report callback and resolves only after the worker confirmed the load.
4. **New paragraph.** `recAudio = []; ui.transcript(newParagraph());` then
   `rec.para = currentParagraph()`. `newParagraph` pushes a fresh array only if the
   previous paragraph has words; otherwise the existing empty array is reused.
   `rec.para` is the anchor later comparisons use ("the paragraph is still mine").
5. **Create `rec`** with `{lang, file, step: 0, busy: false, done: false, para}` and
   define `onChunk` (below) plus `let peak = 0, heard = 0, raw = true`.
6. **Open the microphone.** `const { stream, ctx } = await openMic(true, onChunk)` —
   `true` = no browser echo cancellation / noise suppression / gain control.
7. **Start the worker session.** `postWorker({type:"start", file: M.file, lang: startLang})`.
8. **Publish state.** `recording = { stream, ctx, rec }`;
   `ui.mic({disabled:false, text:"■ Stop", on:true})`;
   `ui.status("Listening… (English, detecting the language)")` using `langName`.

If anything in the `try` throws (model load, `openMic` permission failure, …) the
`catch` calls `busy(ui, false)` and `ui.status("Microphone: " + err.message)` — note the
"Microphone:" prefix is also used for a model error.

## `onChunk` — every 16 kHz chunk

Defined inside `onRecordClick` ([session.js:28-46](../../src/session.js#L28-L46)):

- `peak = max(peak, |v|)` over the chunk; `heard += x.length`.
- **Silence fallback** (below).
- `recAudio.push(x.slice())` — keep a copy.
- `postWorker({type:"audio", x}, [x.buffer])` — transfer the chunk's buffer to the
  recognition worker (after this `x.buffer` is detached).
- `autoStep(rec, ui)` — maybe start a language check.

The worker replies to `audio` with an `events` message; that is handled by
`app.js`'s `onWorker`, not here.

### Silence fallback

Some setups only deliver sound when the browser's own processing (gain control etc.) is
enabled. If `heard >= 2 * 16000` and `peak < 0.001` and the recording is still this
`rec` ([session.js:31-43](../../src/session.js#L31-L43)):

1. **first time** (`raw === true`): `raw = false; heard = 0; closeMic(recording)`; call
   `openMic(false, onChunk)` — this time `getUserMedia({audio: true})` with browser
   processing on — and when it resolves, if this recording is still current replace
   `recording.stream` / `recording.ctx` via `Object.assign(recording, m)`, else close the
   new mic. If `openMic` rejects → `ui.status("Microphone: " + err.message)`.
2. **still silent** after another 2 s (`raw === false` and this is the chunk that crosses
   the 32000-sample threshold again): one status line with the track label
   (`stream.getAudioTracks()[0]?.getSettings?.()` and `t?.label`), the sample rate
   (`st.sampleRate || recording.ctx.sampleRate`) and the peak in dBFS
   (`20*log10(peak)`, or "exactly 0" when peak is 0). Recording continues.

The threshold check uses `recording?.rec === rec`, so a stale `onChunk` from a previous
recording cannot reopen anything.

## autoStep / finalCheck / switchTo

The three functions that turn tinylid results into a language switch.

### `autoStep(rec, ui)` — checks during recording

[session.js:59-84](../../src/session.js#L59-L84), called on every chunk:

1. Return if `rec.busy || rec.done || rec.step >= LID_AT.length`.
2. `[sec, minP] = LID_AT[rec.step]`; count `n = Σ recAudio[i].length`. If
   `n < sec * 16000` return (coarse gate; `verdict` re-checks speech-only length).
3. `rec.busy = true`; concatenate `recAudio` into one `Float32Array x`.
   `verdict(x, sec, minP).then(r => { ... })`.
4. After settling: `rec.busy = false`; `if (r !== undefined) rec.step++` (a check that
   got a definite answer consumes its step even if the answer was "not sure").
5. `if (!r) return;` → `ui.lid(lidText(r, sec, minP))` → `if (!r.sure) return;`.
6. A sure verdict for a language **not** in `canAuto` (only en/de allowed): status
   "Listening… this sounds like X (NN%); auto-detect only supports English and German.
   Staying with Y." and return.
7. If `r.lang === rec.lang`: `rec.confirmed = true`, `saveLang(r.lang)`, status
   "Listening… English (detected, NN%)" (unless a different recording is current), return.
8. If `rec.confirmed && r.p < 0.8` → return (after a confirmed language only a clearly
   surer answer can switch).
9. Otherwise: `saveLang(r.lang); rec.confirmed = true; switchTo(rec, r, ui)`.

`LID_AT` (from [language.js](language.md)) is `[[1,.85],[2,.75],[5,.6],[10,.6],[20,.6]]`.
The comment above the function mentions "1, 2 and 5 s"; the constant also schedules 10
and 20 s. The 0.8 gate's comment calls it "no ru/uk flip-flop".

### `finalCheck(rec, ui)` — at Stop

[session.js:89-108](../../src/session.js#L89-L108), async:

1. Return if `rec.confirmed` is set or `recAudio` is empty.
2. Concatenate all audio; `sec = speechOnly(x).length / 16000`; return if `sec < 0.5` or
   `sec > 30`.
3. `r = await verdict(x, sec, 0.6)`; null → return; `ui.lid(lidText(r, sec, 0.6))`.
4. `r.sure`: if not `canAuto(r.lang)` → return; `saveLang(r.lang)`; if
   `r.lang !== rec.lang` → `switchTo(rec, r, ui)`; return.
5. Not sure: `t = likeliest(r)` (highest-ranked allowlisted language with `p >= 0.1`). If
   `t && t.p >= LID_MOVE` (0.4) and `t.lang !== rec.lang` →
   `switchTo(rec, t, ui, false)` — the "likeliest, not sure" path. No `saveLang` here.

`finalCheck` is invoked by `stopMic` without `await`: it runs synchronously up to its
first `await` (inside `verdict`), returns a promise, and then `stopMic` posts
`{type:"stop"}`. By the time it reaches `switchTo`, `recording` is already `null`, so
`live === false` and the `replay` is sent with `finish: true`.

### `switchTo(rec, r, ui, sure = true)`

[session.js:113-124](../../src/session.js#L113-L124), async:

1. `M = MODELS[r.lang]`; status `Listening… switching to <Language> (NN%)` plus
   `, downloading its model` when not loaded — only while this recording is live.
2. `await getModel(r.lang, ui.model)`. On error: `ui.status("Could not load the
   <Language> model: " + err.message)` and return (old language stays).
3. Guard: return if another recording is now active (`recording && recording.rec !== rec`),
   if `rec.cleared`, or if `rec.done && currentParagraph() !== rec.para` ("something
   newer started meanwhile": a new recording started a new paragraph).
4. `rec.lang = r.lang; rec.file = M.file;` `live = recording?.rec === rec`.
5. `postWorker({type:"replay", file: rec.file, lang: r.lang, chunks: recAudio.map(c => c.slice()), finish: !live})`.
   The chunks are copies (structured clone); `finish` is `true` after Stop.
6. Status: `Listening… <what>` when live, `Done: <what>` otherwise, where `what` is
   `<Language> (detected, NN%)` or `<Language> (likeliest, not sure, NN%)`.

The worker-side `replay` drops the old session silently, creates a new session in the new
language and pushes the recording so far; it replies with one `events` message with
`reset: true`, then `stop()` if `finish` — see [worker.md](worker.md#message-branches).

### `stopMic(ui)`

[session.js:129-137](../../src/session.js#L129-L137):

```js
const r = recording; recording = null;
if (r.rec) r.rec.done = true;
closeMic(r);
if (r.rec && !r.rec.cleared) finalCheck(r.rec, ui);
postWorker({ type: "stop" });
ui.mic({ disabled: false, text: "● Record", on: false });
ui.status("Stopped.");
```

Order matters: `recording` is cleared first, so everything that checks "still live" now
sees `false`; `done` is set; the mic is closed; `finalCheck` starts (async); `stop` goes
to the worker; the button returns to Record. The worker's final events (`finish`) and a
possible later re-decode are still painted via `app.js`. The `stopped` reply is ignored.

## Timeline example

```
click Record ─ getModel ─ newParagraph ─ openMic ─ post start ─ recording = {...}
  chunk 1..n ─ recAudio.push(slice) ─ post audio ─ worker → events → app paints
  after 1 s speech ─ verdict(…, 1, .85) → maybe switchTo → replay → events reset
  after 2 s speech ─ step 1 …
click Stop ─ stopMic ─ post stop ─ worker finish events → app paints ─ stopped ignored
             └ finalCheck (async) → maybe switchTo(finish:true) → replay → events reset + finish
```

## Edge cases and guards

- `recording?.rec === rec` comparisons in `onChunk` / `switchTo` / status updates stop
  late callbacks from an old recording from acting on a new one.
- `rec.cleared` skips `finalCheck` at Stop and makes `switchTo` abandon a pending switch;
  the recording itself is not stopped by Clear.
- A failed model download during a switch leaves `rec.lang` unchanged, but `saveLang` was
  already called by `autoStep` just before `switchTo` — the remembered language for the
  *next* recording may already be the new one.
- `verdict` returning `undefined` (not enough speech) does not advance `step`; a `null`
  result (lid not ready / predict failed) does advance it.
- `autoStep`'s `verdict(...).then(...)` has no `catch`: a rejection would leave
  `rec.busy === true` for that recording.
- At most one `verdict` is in flight per recording (`rec.busy`).
- `recAudio` grows with the recording and is only reset at the next `onRecordClick`.

## Symbols and line map

| Lines | Symbol | Purpose |
|---|---|---|
| [5-9](../../src/session.js#L5-L9) | imports | models, language, transcript, audio, worker-client |
| [11-12](../../src/session.js#L11-L12) | `recording`, `recAudio`, `busy` | module state + button helper |
| [14-15](../../src/session.js#L14-L15) | `isRecording`, `markCleared` | exports used by app.js |
| [17-53](../../src/session.js#L17-L53) | `onRecordClick(ui)` | start / stop toggle, start path |
| [28-46](../../src/session.js#L28-L46) | `onChunk` | peak/heard, silence fallback, copy+transfer, `autoStep` |
| [59-84](../../src/session.js#L59-L84) | `autoStep` | scheduled verdicts, confirm or switch |
| [89-108](../../src/session.js#L89-L108) | `finalCheck` | Stop-time verdict and uncertain move |
| [113-124](../../src/session.js#L113-L124) | `switchTo` | model → guards → replay |
| [129-137](../../src/session.js#L129-L137) | `stopMic` | close, final check, post stop, reset button |

Related: [language.md](language.md) (what `verdict`, `likeliest`, `LID_AT`, `LID_MOVE`
mean), [worker.md](worker.md#message-branches) (`start`/`audio`/`replay`/`stop`),
[transcript.md](transcript.md#the-paragraph-anchor) (`newParagraph`, `rec.para`, reset),
[app.md](app.md#the-ui-surface) (the `ui` methods), [audio.md](audio.md) (`openMic`).

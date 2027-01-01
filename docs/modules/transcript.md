# transcript.js — transcript state and plain-text views

[src/transcript.js](../../src/transcript.js) · 37 lines · DOM-free page module

**Job.** Hold the transcript as data (paragraphs of committed words, plus the still-open
words and the tentative tail from tinyasr's `partial` events) and turn it into plain-text
snapshots that [app.js](app.md) paints. It never touches the DOM and returns only strings.

**At a glance**

| | |
|---|---|
| Imports | none |
| Exports | `transcriptView()`, `newParagraph()`, `currentParagraph()`, `clearTranscript()`, `applyEvents(m)` |
| Used by | `app.js` (first paint, `events` messages, Clear), `session.js` (new paragraph, paragraph anchor) |
| State | module-level `paras` (array of paragraph word arrays), `openW` (open words), `tail` (tentative tail words) |

**Code-analysis context.** 37 lines, fan-in 2, fan-out 0; no findings.

## Archify view

> **Transcript state — transcript.js · state**
> “DOM-free transcript state: paragraphs, open words and tail. transcriptView() returns
> plain strings; applyEvents() handles reset, commit, replace and partial;
> newParagraph(), currentParagraph() and clearTranscript() mutate these arrays in place.
> (src/transcript.js:1-37)”

Archify connections: `app → transcript` **Paint view snapshots** · `session → transcript`
paragraph anchors.

## State and the shape of a word

```js
let paras = [[]], openW = [], tail = [];  // frozen words, per recording (paragraph)
```

- `paras` — an array of paragraphs. Each paragraph is an array of **committed** word
  objects (tinyasr's JSON). There is always at least one paragraph (`[[]]`).
- `openW` — the "open" / live words from the latest `partial` event.
- `tail` — the tentative tail from the latest `partial` event (shown muted via the CSS
  class `tail` in [app.js](app.md#rendering-the-transcript)).

`transcript.js` reads only two fields from a word object:

| field | used for |
|---|---|
| `text` | the string emitted; if it is `"\n"` or `"\n\n"` it is emitted alone (no space added) |
| `join` | when truthy, no space is inserted before this word (the source comment mentions Khmer syllables) |

Extra fields on the word objects from tinyasr are simply carried along.

## `transcriptView()` — the snapshot

[transcript.js:11-19](../../src/transcript.js#L11-L19) returns:

| field | value |
|---|---|
| `empty` | `true` iff no frozen words, no open words and no tail: `!frozen.length && !openW.length && !tail.length` |
| `frozen` | the committed paragraphs as text: `paras.map(p => p.length ? spans(p) : null).filter(…).join("\n\n")` — non-empty paragraphs separated by a blank line |
| `open` | `spans(openW)`, prefixed with `" "` when there is frozen text, open words exist, and `openW[0].join` is falsy |
| `tail` | `spans(tail)`, prefixed with `" "` when there is frozen text or open words, tail words exist, and `tail[0].join` is falsy; `""` if there are no tail words |

`spans(ws)` ([transcript.js:4-9](../../src/transcript.js#L4-L9)) is the word-to-text
rule:

```js
function spans(ws) {
    return ws.map((w, i) => {
        if (w.text === "\n" || w.text === "\n\n") return w.text;
        return (i && !w.join ? " " : "") + w.text;
    }).join("");
}
```

A word is emitted as `w.text`; every non-newline word after the first gets a leading
space unless `w.join` is true. The join rule is also applied between the snapshot's
parts (`frozen` → `open` → `tail`), so the concatenation of the three strings is the
displayed text.

**Worked example** (made-up words, not model output): with
`paras = [[{text:"hello"},{text:"world"}]]`, `openW = [{text:"how"},{text:"are"}]`,
`tail = [{text:"you"}]`, the view is

```
{ empty: false, frozen: "hello world", open: " how are", tail: " you" }
```

and `frozen + open + tail` is `"hello world how are you"`. If `tail[0]` had `join: true`,
the tail would be `"you"` without the leading space.

## Event handling — `applyEvents(m)`

[transcript.js:27-37](../../src/transcript.js#L27-L37) consumes one `events` message from
the recognition worker (`m = {ev: [...], reset?: true}`) and returns `transcriptView()`:

| input | effect |
|---|---|
| `m.reset === true` | first, clear the **last paragraph in place**: `paras[paras.length - 1].length = 0`; then `openW = []; tail = [];` — the following events of the same message refill the paragraph |
| event `{type:"commit", words}` | `paras[last].push(...e.words)`; `openW = []`; `tail = []` |
| event `{type:"replace", words}` | replace the whole current paragraph's words in place: `cur.splice(0, cur.length, ...e.words)`; `openW = []`; `tail = []` |
| event `{type:"partial", open, tail}` | `openW = e.open; tail = e.tail` (no change to `paras`) |

Events are applied in the order they appear in `m.ev`. A message can have both `reset:
true` and many events (that is what the worker sends for a `replay`). At the end the
current view is returned for the caller to paint.

## `newParagraph()`, `currentParagraph()`, `clearTranscript()`

- `newParagraph()` — if the last paragraph has any words, push a new empty `[]`
  (`if (paras[paras.length - 1].length) paras.push([])`), then return `transcriptView()`.
  It is called by `session.onRecordClick` before a recording starts, so each recording
  writes a new paragraph (unless the previous recording left the last paragraph empty).
- `currentParagraph()` — returns `paras[paras.length - 1]`, the **same array object**,
  which `session.js` stores as `rec.para`.
- `clearTranscript()` — resets all three variables (`paras = [[]]; openW = []; tail = [];`)
  and returns the empty view. It is called by the `#clear` click handler in `app.js`
  after `markCleared()`.

## The paragraph anchor

`session.js` remembers `rec.para = currentParagraph()` at the start of a recording and
uses the identity of that array in `switchTo`'s guard:

```js
if ((recording && recording.rec !== rec) || rec.cleared || (rec.done && currentParagraph() !== rec.para)) return;
```

and in the transcript reset produced by a `replay`: the worker sends `events` with
`reset: true`; `applyEvents` does `paras[last].length = 0` **instead of replacing the
array**, so `rec.para` (and `currentParagraph()`) remain the same object and the replayed
rephrase belongs to the same paragraph. `clearTranscript()` on the other hand replaces
`paras` wholesale; the old anchor then points to an array no longer in `paras` — the
`rec.cleared` guard makes sure no switch is attempted for a cleared recording.

## Interaction diagram

```mermaid
flowchart LR
  EV["worker events message"] --> AE["applyEvents(m)"]
  AE -->|reset| RST["clear last paragraph in place<br/>openW = tail = []"]
  RST --> EVENTS["events in order"]
  EVENTS --> C["commit: append words to current paragraph"]
  EVENTS --> RP["replace: replace current paragraph words"]
  EVENTS --> P["partial: openW = open · tail = tail"]
  C --> V["transcriptView() — plain strings"]
  RP --> V
  P --> V
  V --> APP["app.js renderTranscript → three span textContent"]
```

## Edge cases

- `partial` replaces `openW`/`tail` wholesale; it never appends.
- `commit` and `replace` always clear the open and tail words.
- `clearTranscript()` is not called on Stop: a finished transcript stays visible and the
  next recording starts a new paragraph.
- The view strings contain no HTML and are written by `app.js` with `textContent`.
- The newline word `"\n"` / `"\n\n"` is emitted without the join/space logic.

## Line map

| Lines | What |
|---|---|
| [1](../../src/transcript.js#L1) | comment: no DOM, every change returns the view |
| [2](../../src/transcript.js#L2) | state: `paras`, `openW`, `tail` |
| [4-9](../../src/transcript.js#L4-L9) | `spans(ws)` — text + spacing / newlines / `join` |
| [11-19](../../src/transcript.js#L11-L19) | `transcriptView()` — `{empty, frozen, open, tail}` |
| [20](../../src/transcript.js#L20) | `newParagraph()` |
| [21](../../src/transcript.js#L21) | `currentParagraph()` |
| [23-25](../../src/transcript.js#L23-L25) | `clearTranscript()` |
| [27-37](../../src/transcript.js#L27-L37) | `applyEvents(m)` — reset, commit, replace, partial |

Related: [app.md](app.md#rendering-the-transcript) (rendering the snapshot),
[session.md](session.md#switchtorec-r-ui-sure--true) (switch guard), [worker.md](worker.md)
(the producer of the events), [architecture.md §6](../architecture.md#6-the-transcript-model).

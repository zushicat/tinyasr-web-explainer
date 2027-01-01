# audio.js — microphone capture and the 16 kHz resampler

[src/audio.js](../../src/audio.js) · 23 lines · DOM-free page module

**Job.** Open the microphone, resample the device's audio to 16 kHz mono inside an inline
`AudioWorkletProcessor`, and deliver `Float32Array` chunks (about 40 ms each) to the
`onChunk` callback that [session.js](session.md) supplies. Also closes the microphone.

**At a glance**

| | |
|---|---|
| Imports | none |
| Exports | `openMic(raw, onChunk)` → `Promise<{stream, ctx}>` · `closeMic(m)` → void |
| Used by | `session.js` (`openMic(true, onChunk)` on Record; `openMic(false, onChunk)` for the silent-microphone retry; `closeMic(recording)` on Stop) |
| Worker? | no dedicated worker file: the worklet source is an inline template string in this module |

**Code-analysis context.** 23 lines, fan-in 1, fan-out 0; no findings.

## Archify view

> **Microphone capture — audio.js · 16 kHz**
> “openMic(raw, onChunk) gets microphone access and installs an inline AudioWorklet that
> resamples the device rate to 16 kHz, posting 40 ms Float32Array chunks. closeMic() stops
> tracks and closes the AudioContext. raw=false enables browser echo cancellation, noise
> suppression and gain control. (src/audio.js:6-22)”

Archify connection: `session → audio` **openMic(raw) -> 40 ms chunks**. `audio.js` has no
outgoing edges in the code-analysis import graph.

## `openMic(raw, onChunk)` — step by step

`session.onRecordClick` calls this (`openMic(true, onChunk)` — [session.js:47](../../src/session.js#L47)). [audio.js:6-22](../../src/audio.js#L6-L22):

1. **Microphone constraints** ([audio.js:7](../../src/audio.js#L7)):

   ```js
   navigator.mediaDevices.getUserMedia({
       audio: raw ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false } : true
   })
   ```

   - `raw === true`: the browser's echo cancellation, noise suppression and automatic gain
     control are all switched off — the comment says the model was trained on raw audio.
     This is what `session.js` asks for first.
   - `raw === false`: `{audio: true}` — the browser's default processing stays enabled.
     `session.js` retries this way after 2 s of silence (see
     [session.md — Silence fallback](session.md#silence-fallback)).

2. **AudioContext** — `new AudioContext()` with the device's default sample rate (not
   forced to 16 kHz: the comment says a 16 kHz context on a 48 kHz input gives silence
   on some setups).
3. **Inline AudioWorklet module** ([audio.js:9-16](../../src/audio.js#L9-L16)): the
   `proc` string defines `class P extends AudioWorkletProcessor`, registers it as
   `"p"` and is loaded with
   `await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([proc], {type:"text/javascript"})))`.
4. **Wire it** ([audio.js:17-19](../../src/audio.js#L17-L19)):
   `ctx.createMediaStreamSource(stream)` → `new AudioWorkletNode(ctx, "p")`;
   `node.port.onmessage = ev => onChunk(ev.data)`; `src.connect(node)`. The node is not
   connected to `ctx.destination` (there is no playback of the microphone).
5. **Resume** if the context is suspended (`await ctx.resume()`), then return
   `{stream, ctx}` ([audio.js:20-21](../../src/audio.js#L20-L21)). `session.js` stores
   these in `recording` and later passes the whole object to `closeMic`.

The worklet module is one long template literal; it is never loaded as a page script.

## The AudioWorkletProcessor `P`

Inside the AudioWorkletGlobalScope, [`audio.js:9-15`](../../src/audio.js#L9-L15) is a
class with a per-node state:

| field | meaning |
|---|---|
| `r` | `sampleRate / 16000` — the resampling ratio of the device rate to 16 kHz (e.g. 3 at 48 kHz) |
| `t` | the fractional read cursor into the *current* input block; carried over from the previous block (can be negative) |
| `p` | last raw input sample of the previous block |
| `q` | last filtered input sample of the previous block |
| `o` | accumulated output samples (a plain array) |

`process(i)` is called with blocks of input (typically 128 frames at 48 kHz):

1. **Take the mono channel.** `const c = i[0][0]; if (!c) return true;` — silence/no
   channel simply continues (`return true` keeps the processor alive).
2. **Three-tap smoothing when downsampling by at least 2×**:
   for each sample `j`, it forms `x[j]` as the average of the previous, current and next
   sample (`a`, `b`, `d`), using `this.p` for the previous sample at `j=0` and `c[j]` for
   the missing next sample at the block edge. When `r < 2` (device rate below 32 kHz) it
   uses `c[j]` unchanged. This is a cheap anti-alias step in front of interpolation.
3. **Linear interpolation at the output rate.** While `t < n − 1`:
   `k = floor(t)`, `f = t − k`, take `a = k < 0 ? this.q : x[k]` and push
   `a + (x[k+1] − a)·f` into `this.o`, then `t += r`. `k < 0` is the boundary
   between blocks: interpolation starts from the previous block's last filtered sample
   (`this.q`). The loop condition guarantees `x[k+1]` exists in the current block.
4. **Carry the state.** `this.t = t − n` (the cursor for the next block),
   `this.p = c[n−1]` (last raw sample) and `this.q = x[n−1]` (last filtered sample).
5. **Emit a chunk** when `this.o.length >= 640` (640 samples = 40 ms at 16 kHz):
   `const o = Float32Array.from(this.o); this.o = []; this.port.postMessage(o, [o.buffer])`.
   The output array is transferred to the page; because the interpolation loop can add
   slightly more than 640 samples per block sequence, a chunk can be a few samples over
   640. `session.js` treats chunks as arbitrary-length `Float32Array`s.
6. `process` returns `true` (keep running).

The result is a stream of 16 kHz mono `Float32Array`s: the page receives them through
`node.port.onmessage` → `onChunk(ev.data)` and `session.js` forwards each one to the
recognition worker (see [session.md](session.md#onchunk--every-16-khz-chunk)).

## `closeMic(m)`

[audio.js:23](../../src/audio.js#L23):

```js
export function closeMic(m) { m.stream.getTracks().forEach(t => t.stop()); m.ctx.close(); }
```

`m` is the plain object `{stream, ctx}`. All tracks are stopped (`t.stop()`) and the
`AudioContext` is closed. `session.js` calls it when Stop is clicked, when the silent-mic
retry replaces the stream, and (defensively) if a retry resolves for a recording that is
no longer current.

## Notes and edges

- The worklet module's object URL (`URL.createObjectURL(new Blob([proc]))`) is created
  on every `openMic` call and never revoked in this file.
- `openMic` has no timeout: if the user never answers the browser's permission prompt the
  promise stays pending (the button stays disabled by `busy(ui, true)` until an answer).
- A `getUserMedia` rejection (permission denied, no device) propagates to
  `session.onRecordClick`'s `catch`, which reports `"Microphone: " + err.message`.
- The worklet posts chunks with a transfer list; after transfer the worklet's
  `Float32Array` buffer is gone, but the worklet makes a new array for the next chunk.
- `audio.js` uses no DOM (`document` is never referenced); it uses the Web Audio and
  `navigator.mediaDevices` browser APIs directly.

## Line map

| Lines | What |
|---|---|
| [1](../../src/audio.js#L1) | one-line module comment (AudioWorklet resamples to 16 kHz, 40 ms pieces to `onChunk`) |
| [6-22](../../src/audio.js#L6-L22) | `openMic(raw, onChunk)` |
| [7](../../src/audio.js#L7) | `getUserMedia` constraints (`raw` vs browser-processing) |
| [8](../../src/audio.js#L8) | `new AudioContext()` |
| [9-15](../../src/audio.js#L9-L15) | inline `AudioWorkletProcessor` `P` (smoothing, interpolation, 640-sample posts) |
| [16](../../src/audio.js#L16) | `ctx.audioWorklet.addModule(blobURL)` |
| [17-19](../../src/audio.js#L17-L19) | media source, `AudioWorkletNode("p")`, `port.onmessage`, `src.connect(node)` |
| [20-21](../../src/audio.js#L20-L21) | resume if suspended; return `{stream, ctx}` |
| [23](../../src/audio.js#L23) | `closeMic(m)` |

Related: [session.md](session.md) (the consumer), [worker.md](worker.md) (where
chunks end up), [architecture.md §4.2](../architecture.md#42-audio-chunks-in-events-out).

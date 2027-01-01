// One recording's lifecycle: the Record button, audio chunks arriving from the microphone, the scheduled
// language checks (autoStep), the language check at Stop (finalCheck), switching language mid-recording
// (switchTo), and Stop. No DOM: it reports what to show through the `ui` object app.js passes in.

import { MODELS, canAuto, langName, getModel, isLoaded } from "./models.js";
import { LID_AT, LID_MOVE, lastLang, saveLang, verdict, lidText, likeliest, speechOnly } from "./language.js";
import { newParagraph, currentParagraph } from "./transcript.js";
import { openMic, closeMic } from "./audio.js";
import { postWorker } from "./worker-client.js";

let recording = null, recAudio = [];
function busy(ui, b) { ui.mic({ disabled: b }); }

export function isRecording() { return !!recording; }
export function markCleared() { if (recording?.rec) recording.rec.cleared = true; }

export async function onRecordClick(ui) {
    if (recording) { stopMic(ui); return; }
    const startLang = lastLang(), M = MODELS[startLang];
    busy(ui, true);
    try {
        if (!isLoaded(startLang)) ui.status("Downloading the model…");
        await getModel(startLang, ui.model);
        recAudio = [];
        ui.transcript(newParagraph());  // a new recording, a new paragraph
        const rec = { lang: startLang, file: M.file, step: 0, busy: false, done: false, para: currentParagraph() };
        let peak = 0, heard = 0, raw = true;
        const onChunk = x => {
            for (const v of x) peak = Math.max(peak, Math.abs(v));
            heard += x.length;
            // 2 s of (near) zeros from the raw microphone: some setups only deliver sound with the browser's own processing
            // (gain control etc.); reopen it that way and keep recording. Still zeros: say which input it is.
            if (heard >= 2 * 16000 && peak < 0.001 && recording?.rec === rec) {
                if (raw) {
                    raw = false; heard = 0;
                    closeMic(recording);
                    openMic(false, onChunk).then(m => { if (recording?.rec === rec) Object.assign(recording, m); else closeMic(m); })
                        .catch(err => ui.status("Microphone: " + err.message));
                } else if (heard < 2 * 16000 + x.length) {
                    const t = recording.stream.getAudioTracks()[0], st = t?.getSettings?.() || {};
                    ui.status(`No sound from the microphone "${t?.label || "default"}" (${st.sampleRate || recording.ctx.sampleRate} Hz, peak ${peak ? (20 * Math.log10(peak)).toFixed(0) + " dBFS" : "exactly 0"}): it may be muted, or not the input you speak into.`);
                }
            }
            recAudio.push(x.slice()); postWorker({ type: "audio", x }, [x.buffer]);
            autoStep(rec, ui);
        };
        const { stream, ctx } = await openMic(true, onChunk);
        postWorker({ type: "start", file: M.file, lang: startLang });
        recording = { stream, ctx, rec };
        ui.mic({ disabled: false, text: "■ Stop", on: true });
        ui.status(`Listening… (${langName(startLang)}, detecting the language)`);
    } catch (err) { busy(ui, false); ui.status("Microphone: " + err.message); }
}

// **********
// one detection at a time, at 1, 2 and 5 s of speech (pauses do not count); a sure answer that is not the current language switches
// (the model downloads if needed; the recording so far is replayed into it)
// **********
function autoStep(rec, ui) {
    if (rec.busy || rec.done || rec.step >= LID_AT.length) return;
    const [sec, minP] = LID_AT[rec.step], n = recAudio.reduce((a, c) => a + c.length, 0);
    if (n < sec * 16000) return;
    rec.busy = true;
    const x = new Float32Array(n); let k = 0; for (const c of recAudio) { x.set(c, k); k += c.length; }
    verdict(x, sec, minP).then(r => {
        rec.busy = false;
        if (r !== undefined) rec.step++;  // that much speech heard: the next check waits for more
        if (!r) return;
        ui.lid(lidText(r, sec, minP));
        if (!r.sure) return;  // not sure: keep going (the next check hears more; at Stop the likeliest may be taken)
        if (!canAuto(r.lang)) {
            if (recording?.rec === rec) ui.status(`Listening… this sounds like ${langName(r.lang)} (${Math.round(100 * r.p)}%); auto-detect only supports English and German. Staying with ${langName(rec.lang)}.`);
            return;
        }
        if (r.lang === rec.lang) {
            rec.confirmed = true; saveLang(r.lang);
            if (recording?.rec === rec) ui.status(`Listening… ${langName(r.lang)} (detected, ${Math.round(100 * r.p)}%)`);
            return;
        }
        if (rec.confirmed && r.p < 0.8) return;  // a confirmed language moves only on a clearly surer answer (no ru/uk flip-flop)
        saveLang(r.lang); rec.confirmed = true;
        switchTo(rec, r, ui);
    });
}

// **********
// at Stop: tinylid on all the speech of the recording (>= 0.5 s, <= 30 s), unless a check already confirmed the language
// **********
async function finalCheck(rec, ui) {
    if (rec.confirmed || !recAudio.length) return;
    const n = recAudio.reduce((a, c) => a + c.length, 0), x = new Float32Array(n);
    let k = 0; for (const c of recAudio) { x.set(c, k); k += c.length; }
    const sec = speechOnly(x).length / 16000;
    if (sec < 0.5 || sec > 30) return;  // long recordings: the checks while recording decided (or the language stays)
    const r = await verdict(x, sec, 0.6);
    if (!r) return;
    ui.lid(lidText(r, sec, 0.6));
    if (r.sure) {
        if (!canAuto(r.lang)) return;
        saveLang(r.lang);
        if (r.lang !== rec.lang) switchTo(rec, r, ui);
        return;
    }
    // not sure (a short phrase, or noise): tinylid's likeliest language, unless that is little more than a guess (see
    // LID_MOVE); then the recording stays in the language it was recognized in
    const t = likeliest(r);
    if (t && t.p >= LID_MOVE && t.lang !== rec.lang) switchTo(rec, t, ui, false);
}

// **********
//
// **********
async function switchTo(rec, r, ui, sure = true) {
    const M = MODELS[r.lang];
    if (recording?.rec === rec) ui.status(`Listening… switching to ${langName(r.lang)} (${Math.round(100 * r.p)}%)${isLoaded(r.lang) ? "" : ", downloading its model"}`);
    try { await getModel(r.lang, ui.model); }
    catch (err) { ui.status(`Could not load the ${langName(r.lang)} model: ${err.message}`); return; }
    if ((recording && recording.rec !== rec) || rec.cleared || (rec.done && currentParagraph() !== rec.para)) return;  // something newer started meanwhile
    rec.lang = r.lang; rec.file = M.file;
    const live = recording?.rec === rec;
    postWorker({ type: "replay", file: rec.file, lang: r.lang, chunks: recAudio.map(c => c.slice()), finish: !live });
    const what = `${langName(r.lang)} (${sure ? "detected" : "likeliest, not sure"}, ${Math.round(100 * r.p)}%)`;
    ui.status(live ? `Listening… ${what}` : `Done: ${what}`);
}

// **********
//
// **********
function stopMic(ui) {
    const r = recording; recording = null;
    if (r.rec) r.rec.done = true;
    closeMic(r);
    if (r.rec && !r.rec.cleared) finalCheck(r.rec, ui);
    postWorker({ type: "stop" });
    ui.mic({ disabled: false, text: "● Record", on: false });
    ui.status("Stopped.");
}

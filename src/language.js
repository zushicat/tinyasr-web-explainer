// Page-side language handling: the language preference (localStorage) and the tinylid client (its own worker,
// threshold schedule and verdict helpers). The worker-side code is src/lid.js; thresholds are unchanged. No DOM.
import { BASE, canAuto, fetchModelFile, gunzip } from "./models.js";
import { threads, pick, loadWorkerSources, engineWorker } from "./worker-client.js";

// Auto-detect only chooses English or German: the keys of MODELS are the allowlist used below. tinylid still
// classifies its 60 classes (v14, 2026-11-23), and `verdict` keeps using the overall top-1 + confidence, so the
// thresholds stay calibrated. en is recognized with en-ru-uk.tzf (the only model that contains English), de with
// fr-de.tzf (German shares it with French).
// tinylid runs once the speech heard so far (pauses not counted) is this long; its top language counts when this sure.
// Later checks hear more and can still correct an earlier verdict (a short window is often unsure or wrong).
export const LID_AT = [[1, 0.85], [2, 0.75], [5, 0.6], [10, 0.6], [20, 0.6]];
// An unsure answer (at Stop) replaces the current / remembered language only from this probability: on 949 unsure clips
// (0.7-2.5 s of en / ru / uk speech) the top language was right in 15-34% below it, in 51-55% above
export const LID_MOVE = 0.4;

// the last language tinylid was sure of: where the next recording starts (this browser only)
function savedLang() {
    let l = null;
    try { l = localStorage.getItem("tinyasr.lang"); } catch { }
    return canAuto(l) ? l : null;
}
export function lastLang() {
    const l = savedLang();
    const ui = (navigator.language || "en").slice(0, 2);
    return l || (canAuto(ui) ? ui : "en");
}
export function saveLang(l) { try { localStorage.setItem("tinyasr.lang", l); } catch { } }

// ---- language auto-detect (tinylid) ----
let lid = null, lidLangs = null, lidSeq = 0;
const lidWait = {};
export async function lidBoot() {
    // tinylid is in tinyasr's WebAssembly (the same files the recognizer loads: cached after the first)
    const [s, wasm, model, mt] = await Promise.all([
        loadWorkerSources(),
        pick("tinyasr"),
        fetchModelFile(BASE + "tinylid.bin").then(r => r.arrayBuffer()).then(gunzip),
        threads > 1 ? pick("tinyasr-mt").catch(() => null) : null,
    ]);
    lid = engineWorker(s, s.lid);
    lid.onmessage = ev => {
        const m = ev.data;
        if (m.type === "ready") lidLangs = m.langs;
        else if (m.type === "probs") { lidWait[m.id]?.(m.probs); delete lidWait[m.id]; }
    };
    lid.postMessage({ type: "init", wasm, model, mt, threads, helper: s.helper }, [wasm, model].concat(mt ? [mt] : []));
}
// top language and its probability for 16 kHz audio, or null
function detect(x) {
    if (!lid || !lidLangs) return Promise.resolve(null);
    const id = ++lidSeq;
    return new Promise(res => {
        lidWait[id] = probs => {
            if (!probs) return res(null);
            // all candidates (not just the top 5): the allowlist checks must find en/de wherever they rank
            const top = [...probs].map((p, i) => ({ lang: lidLangs[i], p })).sort((a, b) => b.p - a.p);
            res({ lang: top[0].lang, p: top[0].p, top });
        };
        lid.postMessage({ type: "predict", id, x }, [x.buffer]);
    });
}
// Only the speech, as in the tinylid demo: 30 ms frames louder than the mic's own noise floor (+12 dB, at least
// -55 dBFS), plus 200 ms around them. Pauses and room noise never reach tinylid.
export function speechOnly(a) {
    const hop = 480, nf = Math.floor(a.length / hop);
    if (!nf) return a.subarray(0, 0);
    const db = new Float32Array(nf);
    for (let f = 0; f < nf; f++) {
        let e = 0;
        for (let i = f * hop; i < (f + 1) * hop; i++) e += a[i] * a[i];
        db[f] = 10 * Math.log10(e / hop + 1e-12);
    }
    const floor = [...db].sort((x, y) => x - y)[Math.floor(nf * 0.1)];
    const thr = Math.max(floor + 12, -55), pad = Math.round(0.2 / 0.03);
    const keep = new Uint8Array(nf);
    for (let f = 0; f < nf; f++) if (db[f] > thr) for (let g = Math.max(0, f - pad); g <= Math.min(nf - 1, f + pad); g++) keep[g] = 1;
    const out = new Float32Array(keep.reduce((s, k) => s + k, 0) * hop);
    let o = 0;
    for (let f = 0; f < nf; f++) if (keep[f]) { out.set(a.subarray(f * hop, (f + 1) * hop), o); o += hop; }
    return out;
}
// tinylid on the first `sec` s of speech of x: {lang, p} when it is that sure (not "other"), null when it is not sure,
// undefined when there is not that much speech yet
export async function verdict(x, sec, minP) {
    const sp = speechOnly(x);
    if (sp.length < sec * 16000) return undefined;
    const r = await detect(sp.slice(0, sec * 16000));
    if (r) r.sure = r.p >= minP && r.lang !== "other";
    return r;
}
// when tinylid is not sure: still one language, the likeliest it heard that a model recognizes ({lang, p}; null below 10%)
export const likeliest = r => r.top.find(t => canAuto(t.lang) && t.p >= 0.1) || null;
// tinylid's last answer as one line for the page (#lid): its top 5 languages, the speech it heard, and whether that counted
export function lidText(r, sec, minP) {
    return `tinylid, ${sec.toFixed(1)} s of speech: ` + r.top.slice(0, 5).map(t => `${t.lang} ${Math.round(100 * t.p)}%`).join(" · ")
        + (r.p >= minP && r.lang !== "other" ? "" : `  (not sure: needs ${Math.round(100 * minP)}%)`);
}

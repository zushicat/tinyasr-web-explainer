import { threads, pick, loadWorkerSources, engineWorker, setWorker, postWorker } from "./worker-client.js";
import { BASE, MODELS, fetchModelFile, gunzip, getModel, modelLoaded, langName } from "./models.js";
import { lidBoot } from "./language.js";
import { applyEvents, clearTranscript, transcriptView } from "./transcript.js";
import { onRecordClick, isRecording, markCleared } from "./session.js";


// **********
// DOM helpers for app.js only: the one page module that reads and writes index.html.
// **********
export const $ = id => document.getElementById(id);
export const status = s => $("status").textContent = s;
export const esc = s => String(s).replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));

// **********
// The transcript view: the only DOM code for #out. transcript.js returns plain-text snapshots.
// **********
const frozenEl = document.createElement("span"), openEl = document.createElement("span"), tailEl = document.createElement("span");
tailEl.className = "tail";
let follow = true;
function renderTranscript(view) {
    const out = $("out");
    if (view.empty) { out.innerHTML = '<span class="empty">Transcript appears here. Press Record to start.</span>'; return; }
    if (!out.contains(frozenEl)) { out.innerHTML = ""; out.append(frozenEl, openEl, tailEl); }
    frozenEl.textContent = view.frozen;
    openEl.textContent = view.open;
    tailEl.textContent = view.tail;
    if (follow) out.scrollTop = out.scrollHeight;
}
$("out").addEventListener("scroll", () => { const o = $("out"); follow = o.scrollTop + o.clientHeight >= o.scrollHeight - 40; });

// **********
// The model download line, rendered from the updates models.getModel reports.
// **********
function showModel(m) {
    const dl = $("dl");
    if (m.phase === "start") { dl.hidden = false; return; }
    if (m.phase === "downloading")
        dl.innerHTML = `Downloading the ${esc(langName(m.lang))} model… <progress value="${m.got}" max="${m.total || 1}"></progress> ${(m.got / 1e6).toFixed(1)} / ${(m.total / 1e6).toFixed(1)} MB`;
    else if (m.phase === "loading") dl.innerHTML = `Loading the ${esc(langName(m.lang))} model…`;
    else if (m.phase === "error") dl.innerHTML = `Could not download ${esc(BASE + MODELS[m.lang].file)}: ${esc(m.message)}`;
}

// **********
// What the functional modules may call to show something: app.js does the DOM part.
// **********
const ui = {
    status,
    mic(s) {
        const b = $("mic");
        if (s.disabled !== undefined) b.disabled = s.disabled;
        if (s.text !== undefined) b.textContent = s.text;
        if (s.on !== undefined) b.classList.toggle("on", s.on);
    },
    lid(text) { const el = $("lid"); el.hidden = false; el.textContent = text; },
    transcript: renderTranscript,
    model: showModel,
};

// ****************************************
//
// ****************************************
async function boot() {
    lidBoot().catch(err => console.warn("tinylid:", err));
    const [s, wasm, vad, para, mt] = await Promise.all([
        loadWorkerSources(),
        pick("tinyasr"),
        fetchModelFile(BASE + "silero_vad.onnx").then(r => r.arrayBuffer()).then(gunzip),
        fetchModelFile(BASE + "tinypar.tpar").then(r => r.arrayBuffer()).then(gunzip).catch(() => null),
        threads > 1 ? pick("tinyasr-mt").catch(() => null) : null,
    ]);
    const w = engineWorker(s, s.worker);
    w.onmessage = onWorker;
    setWorker(w);
    postWorker({ type: "init", wasm, vad, para, mt, threads, helper: s.helper }, [wasm, vad].concat(para ? [para] : []).concat(mt ? [mt] : []));
}

// ****************************************
//
// ****************************************
function onWorker(ev) {
    const m = ev.data;
    if (m.type === "ready") {
        ["mic", "clear"].forEach(id => $(id).disabled = false);
        const info = `Ready${m.threads > 1 ? ` (${m.threads} threads)` : ""}.`;
        status(`${info} Loading the English model…`);
        getModel("en", ui.model).then(() => {
            if (!isRecording()) status(`${info} English model loaded — press Record to start.`);
        }).catch(err => {
            if (!isRecording()) status(`${info} Could not load the English model: ${err.message}`);
        });
    } else if (m.type === "loaded") {
        modelLoaded(m.file);
        $("dl").hidden = true;
    } else if (m.type === "error") {
        status("Error: " + m.text);
    } else if (m.type === "events") {
        renderTranscript(applyEvents(m));
    }
}

// ****************************************
//
// ****************************************
$("clear").onclick = () => { markCleared(); renderTranscript(clearTranscript()); };
renderTranscript(transcriptView());
$("mic").onclick = () => onRecordClick(ui);

// **********
// threads need the page cross-origin isolated (COOP / COEP headers), which a static host (GitHub Pages) can't send:
// sw.js adds them to every response; the first visit reloads once it controls the page (once: if isolation still
// fails, e.g. service workers off, the page runs on one thread)
// **********
if (!self.crossOriginIsolated && window.isSecureContext && "serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").then(() => navigator.serviceWorker.ready).then(() => {
        let tried = false;
        try { tried = sessionStorage.getItem("tinyasr.coi") === "1"; sessionStorage.setItem("tinyasr.coi", "1"); } catch { }
        if (!tried) location.reload();
    }).catch(err => console.warn("sw.js:", err));
}
boot().catch(err => status("Failed to start: " + err.message));

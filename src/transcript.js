// The transcript: paragraph word data and the live partial words. No DOM: every change returns the view app.js paints.
let paras = [[]], openW = [], tail = [];  // frozen words, per recording (paragraph)
// words as plain text: a space before each unless it is joined to the one before (Khmer syllables)
function spans(ws) {
    return ws.map((w, i) => {
        if (w.text === "\n" || w.text === "\n\n") return w.text;
        return (i && !w.join ? " " : "") + w.text;
    }).join("");
}
// what app.js needs to paint #out: plain text (not HTML) — the frozen paragraphs, the live words and the tentative tail
export function transcriptView() {
    const frozen = paras.flat();
    return {
        empty: !frozen.length && !openW.length && !tail.length,
        frozen: paras.map(p => p.length ? spans(p) : null).filter(x => x !== null).join("\n\n"),
        open: (frozen.length && openW.length && !openW[0].join ? " " : "") + spans(openW),
        tail: tail.length ? ((frozen.length || openW.length) && !tail[0].join ? " " : "") + spans(tail) : "",
    };
}
export function newParagraph() { if (paras[paras.length - 1].length) paras.push([]); return transcriptView(); }
export function currentParagraph() { return paras[paras.length - 1]; }
// the Clear button first calls session.markCleared(), then this
export function clearTranscript() {
    paras = [[]]; openW = []; tail = []; return transcriptView();
}

export function applyEvents(m) {
    if (m.reset) { paras[paras.length - 1].length = 0; openW = []; tail = []; }  // in place: rec.para stays this array
    for (const e of m.ev) {
        if (e.type === "commit") {
            paras[paras.length - 1].push(...e.words); openW = []; tail = [];
        } else if (e.type === "replace") {
            const cur = paras[paras.length - 1]; cur.splice(0, cur.length, ...e.words); openW = []; tail = [];
        } else if (e.type === "partial") { openW = e.open; tail = e.tail; }
    }
    return transcriptView();
}

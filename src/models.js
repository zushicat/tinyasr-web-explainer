// Recognizer model catalog and download/load bookkeeping. No DOM: download progress is reported to the caller.

import { postWorker } from "./worker-client.js";

// **********
// models next to the page (repository root: /models/). English is preloaded when the page opens; German is
// downloaded when autodetect first switches to it. They're stored gzip-compressed (name.gz, unpacked here); a
// plain file of the name is used when there's no .gz. mb: the download (gzip) size
// **********
export const BASE = new URL("../models/", import.meta.url).href;  // instead of simply: export const BASE = "/models/";

// **********
// The only two recognizer bundles auto-detect can choose; their keys are the allowlist used below.
// en is the only bundle that contains English; German shares fr-de.tzf with French.
// **********
export const MODELS = {
    en: { file: "en-ru-uk.tzf", mb: 33.4 },
    de: { file: "fr-de.tzf", mb: 32.3 },
};
export const canAuto = l => Object.hasOwn(MODELS, l);

// **********
// fetches name.gz, or name itself when there's no .gz
// **********
export async function fetchModelFile(name) {
    const r = await fetch(name + ".gz");
    if (r.ok) return r;
    const plain = await fetch(name);
    if (!plain.ok) throw new Error(`${name}: ${plain.status} ${plain.statusText}`);
    return plain;
}

// **********
// gzip data unpacked; anything else as it is (a plain file, or one the server already unpacked: Content-Encoding)
// **********
export async function gunzip(buf) {
    const b = new Uint8Array(buf, 0, Math.min(2, buf.byteLength));
    if (b[0] !== 0x1f || b[1] !== 0x8b) return buf;
    return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}

export const langName = l => {
    try { return new Intl.DisplayNames(["en"], { type: "language" }).of(l) || l; }
    catch { return l; }
};

const loaded = {}, loading = {};

// **********
// the worker confirmed that the model for this file is loaded
// **********
export function modelLoaded(file) {
    loaded[file] = true; loading[file].done();
}

// **********
// whether the model for a language is loaded in the worker (loaded/loading are keyed by file name)
// **********
export function isLoaded(lang) { return !!loaded[MODELS[lang].file]; }

// **********
// download a model (with progress) and hand it to the worker; resolves once it is loaded there, rejects (and can be
// retried) when the download fails. report({lang, phase, ...}) receives start/downloading/loading/error updates.
// **********
export function getModel(lang, report = () => { }) {
    const M = MODELS[lang];
    if (loaded[M.file]) return Promise.resolve();
    if (loading[M.file]) return loading[M.file].p;
    let done, fail; const p = new Promise((res, rej) => { done = res; fail = rej; }); loading[M.file] = { p, done };
    (async () => {
        report({ lang, phase: "start" });
        try {
            const r = await fetchModelFile(BASE + M.file);
            const total = +r.headers.get("content-length") || M.mb * 1e6, rd = r.body.getReader(), parts = [];
            let got = 0; report({ lang, phase: "downloading", got, total });
            for (; ;) {
                const { done, value } = await rd.read(); if (done) break;
                parts.push(value); got += value.length;
                report({ lang, phase: "downloading", got, total });
            }
            report({ lang, phase: "loading" });
            const buf = await gunzip(await new Blob(parts).arrayBuffer());
            postWorker({ type: "model", file: M.file, buf }, [buf]);
        } catch (err) {
            report({ lang, phase: "error", message: err.message });
            delete loading[M.file];  // let a later attempt retry; the waiters of this one get the rejection
            fail(err);
        }
    })();
    return p;
}

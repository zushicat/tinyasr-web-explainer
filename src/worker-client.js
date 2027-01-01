// Page-side engine plumbing: how many threads the page may use, where the worker-side source text lives, how a
// blob worker is cut, and the handle of the recognition worker.

export const threads = self.crossOriginIsolated && typeof SharedArrayBuffer === "function" ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
const get = f => fetch(f).then(r => { if (!r.ok) throw new Error(`${f}: ${r.status}`); return r.arrayBuffer(); });
// the relaxed-SIMD build where the browser has it (the same results, faster), else the plain one
export const pick = name => get(name + "-relaxed.wasm").catch(() => null).then(b => b && WebAssembly.validate(b) ? b : get(name + ".wasm"));

// the worker-side sources are the files in src/ (worker code is text: it must not run as a page script)
let workerSrcs = null;
export function loadWorkerSources() {
    workerSrcs ??= Promise.all(["threads", "worker", "helper", "lid"].map(async n => {
        const r = await fetch(`./src/${n}.js`);
        if (!r.ok) throw new Error(`src/${n}.js: ${r.status}`);
        return r.text();
    })).then(([threads, worker, helper, lid]) => ({ threads, worker, helper, lid }));
    return workerSrcs;
}

export function engineWorker(s, extra) {
    const src = URL.createObjectURL(new Blob([s.threads, "\n", extra], { type: "text/javascript" }));
    const w = new Worker(src);
    // WebKit still needs the blob after the Worker constructor returns.
    const release = () => URL.revokeObjectURL(src);
    w.addEventListener("message", release, { once: true });
    w.addEventListener("error", release, { once: true });
    return w;
}

let worker = null;
export function setWorker(w) { worker = w; }
export function postWorker(message, transfer = []) { worker.postMessage(message, transfer); }

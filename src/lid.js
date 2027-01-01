// tinylid (spoken language ID; in tinyasr's WebAssembly, its own instance and helpers here): {type:"init", wasm,
// model} -> {type:"ready", langs};
// {type:"predict", id, x} -> {type:"probs", id, probs} (16 kHz mono, the clip's real length)
let ex, h, n;
onmessage = async ev => {
    const m = ev.data;
    if (m.type === "init") {
        ex = await instantiate(m, "tinyasr");
        const b = new Uint8Array(m.model), p = ex.tinylid_alloc(b.length);
        mem().set(b, p);
        h = ex.tinylid_load(p, b.length); ex.tinylid_dealloc(p, b.length);
        if (H) ex.tinylid_set_parallel_for(h, ex.tinyasr_web_parallel_for(), 0, H + 1);
        n = ex.tinylid_num_languages(h);
        const langs = [];
        for (let i = 0; i < n; i++) langs.push(str(ex.tinylid_language(h, i)));
        postMessage({ type: "ready", langs, threads: H + 1 });
    } else if (m.type === "predict") {
        const a = ex.tinylid_alloc(m.x.length * 4), o = ex.tinylid_alloc(n * 4);
        new Float32Array(MEM.buffer, a, m.x.length).set(m.x);
        const predict = H ? ex.tinylid_predict_parallel : ex.tinylid_predict;
        const rc = predict(h, a, m.x.length, 16000, 0, o);
        const probs = new Float32Array(MEM.buffer, o, n).slice();
        ex.tinylid_dealloc(a, m.x.length * 4); ex.tinylid_dealloc(o, n * 4);
        postMessage({ type: "probs", id: m.id, probs: rc === 0 ? probs : null });
    }
};
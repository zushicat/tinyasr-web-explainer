// Microphone capture: the AudioWorklet resamples the device's own rate to 16 kHz and sends 40 ms pieces to onChunk.

// The microphone at the device's own rate (a 16 kHz AudioContext on a 48 kHz input gives silence on some setups),
// resampled to 16 kHz in the worklet (linear interpolation over a 3-tap average), 40 ms pieces to onChunk.
// raw: without the browser's echo cancellation / noise suppression / gain control (the model was trained on raw audio).
export async function openMic(raw, onChunk) {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: raw ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false } : true });
    const ctx = new AudioContext();
    const proc = `class P extends AudioWorkletProcessor{constructor(){super();this.r=sampleRate/16000;this.t=0;this.p=0;this.q=0;this.o=[]}
process(i){const c=i[0][0];if(!c)return true;const r=this.r,n=c.length,x=new Float32Array(n);
for(let j=0;j<n;j++){const a=j>0?c[j-1]:this.p,b=c[j],d=j+1<n?c[j+1]:c[j];x[j]=r>=2?(a+b+d)/3:b}
let t=this.t;while(t<n-1){const k=Math.floor(t),f=t-k,a=k<0?this.q:x[k];this.o.push(a+(x[k+1]-a)*f);t+=r}
this.t=t-n;this.p=c[n-1];this.q=x[n-1];
if(this.o.length>=640){const o=Float32Array.from(this.o);this.o=[];this.port.postMessage(o,[o.buffer])}return true}}
registerProcessor("p",P)`;
    await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([proc], { type: "text/javascript" })));
    const src = ctx.createMediaStreamSource(stream), node = new AudioWorkletNode(ctx, "p");
    node.port.onmessage = ev => onChunk(ev.data);
    src.connect(node);
    if (ctx.state === "suspended") await ctx.resume();
    return { stream, ctx };
}
export function closeMic(m) { m.stream.getTracks().forEach(t => t.stop()); m.ctx.close(); }

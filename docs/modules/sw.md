# sw.js — the service worker that adds COOP / COEP

[sw.js](../../sw.js) · 16 lines · service worker (not an ES module, not imported by
anything) · registered at runtime by [app.js:114-120](../../src/app.js#L114-L120)

**Job.** A static host cannot set response headers. This service worker intercepts every
fetch within its scope, lets the network response come back, and re-wraps it with
`Cross-Origin-Opener-Policy: same-origin`,
`Cross-Origin-Embedder-Policy: require-corp` and
`Cross-Origin-Resource-Policy: cross-origin`. Those headers make the page
cross-origin-isolated, which is what allows `SharedArrayBuffer` and WASM threads
([worker-client.js](worker-client.md#threads--the-thread-decision)). It does **not**
cache anything.

**At a glance**

| | |
|---|---|
| Events | `install`, `activate`, `fetch` |
| Install | `self.skipWaiting()` |
| Activate | `ev.waitUntil(self.clients.claim())` |
| Fetch | re-fetch; skip one invalid cache mode; pass opaque responses through; otherwise add the three headers to a copy of the response |
| Registrations | only from `app.js`; there is no service-worker code in `index.html` |

**Code-analysis context.** 16 lines; an isolated module in the code-analysis module graph (no edges); no findings.

## Archify view

> **Service worker — sw.js · COOP/COEP**
> “Service worker. Its fetch handler re-fetches every request; opaque responses pass
> through, otherwise it adds COOP: same-origin, COEP: require-corp and CORP: cross-origin.
> install calls skipWaiting(); activate calls clients.claim(). app.js registers it only
> on a secure, non-isolated page. (src/sw.js:1-16; src/app.js:114-120)”

(The detail's `src/sw.js` is the diagram's path spelling; the file is `sw.js` at the
repository root. The source comment "index.html registers it" is likewise approximate —
the registration is in `app.js`.)

Archify connections: `app → sw` **Register if not isolated** (dashed) · `sw → assets`
**COOP / COEP headers**.

## The whole file

[sw.js:1-16](../../sw.js#L1-L16):

```js
// Cross-origin isolation for a static host (GitHub Pages can't set headers): every response this page and its workers
// get comes back with COOP / COEP, so SharedArrayBuffer and WebAssembly threads work (index.html registers it).
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", ev => ev.waitUntil(self.clients.claim()));
self.addEventListener("fetch", ev => {
  const r = ev.request;
  if (r.cache === "only-if-cached" && r.mode !== "same-origin") return;
  ev.respondWith(fetch(r).then(res => {
    if (res.status === 0) return res;  // opaque: as it is
    const h = new Headers(res.headers);
    h.set("Cross-Origin-Opener-Policy", "same-origin");
    h.set("Cross-Origin-Embedder-Policy", "require-corp");
    h.set("Cross-Origin-Resource-Policy", "cross-origin");
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
  }));
});
```

### `install` and `activate`

- `install` → `self.skipWaiting()`: the new worker activates immediately instead of
  waiting for all old clients to close.
- `activate` → `ev.waitUntil(self.clients.claim())`: the active worker takes control of
  existing pages (the page that just registered it), so the reload in `app.js` will go
  through its `fetch` handler.

### `fetch`

For every request in the worker's scope:

1. `r = ev.request`.
2. **Skip** requests with `r.cache === "only-if-cached"` and a mode other than
   `same-origin`: the function returns without calling `respondWith`, letting the
   browser handle it (this cache mode is only allowed for same-origin mode, and passing
   it to `fetch()` would throw).
3. Otherwise `ev.respondWith(fetch(r).then(res => …))` — fetch the request normally from
   the network.
4. **Opaque response** (`res.status === 0`, e.g. a `no-cors` cross-origin response) is
   returned as is: its headers cannot be read or changed.
5. Else make a mutable copy: `h = new Headers(res.headers)` and set
   - `Cross-Origin-Opener-Policy: same-origin`
   - `Cross-Origin-Embedder-Policy: require-corp`
   - `Cross-Origin-Resource-Policy: cross-origin`
6. Return `new Response(res.body, {status: res.status, statusText: res.statusText, headers: h})`
   — the original body stream is reused, status code and status text preserved.

Because the handler is registered for all fetches in scope, the headers end up on the
document, the ES modules, the `fetch()` calls for worker source text, WASM and models,
the worker scripts, and the model data — everything the page and its workers request
through the same origin.

The `Cross-Origin-Resource-Policy` addition permits cross-origin embedding of those
responses (for example embedding a model or image elsewhere); the COOP/COEP pair is what
produces `self.crossOriginIsolated === true` on the document.

## Registration and the one-time reload

Only in `app.js` ([app.js:114-120](../../src/app.js#L114-L120)):

```js
if (!self.crossOriginIsolated && window.isSecureContext && "serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").then(() => navigator.serviceWorker.ready).then(() => {
        let tried = false;
        try { tried = sessionStorage.getItem("tinyasr.coi") === "1"; sessionStorage.setItem("tinyasr.coi", "1"); } catch { }
        if (!tried) location.reload();
    }).catch(err => console.warn("sw.js:", err));
}
```

- The block runs only when the page is **not** isolated, is in a **secure context**
  (`https:` or `localhost`) and has Service Worker support. If the page is already
  isolated (a worker is controlling it) the block is a no-op.
- `register("sw.js")` is relative to the page; the script is at the site root, so its
  scope is the whole site.
- After `navigator.serviceWorker.ready` (active worker), a `sessionStorage` flag
  `tinyasr.coi` guards a **one-time reload**. First time: read (missing → false), set to
  `"1"`, reload. Next time: `tried` is true, no reload.
- After the reload the service worker controls the page and the response has been
  wrapped, so `self.crossOriginIsolated` is `true` and `threads` (a module-level
  constant in `worker-client.js`) is recomputed with the isolated value.
- If the registration fails, `.catch` only warns; the app runs single-threaded. If
  storage is unavailable the catch leaves `tried` false and the page would reload each
  load (the one-shot guard depends on session storage).

```mermaid
sequenceDiagram
    participant T as tab (page: app.js)
    participant SW as sw.js

    T->>T: page not isolated (threads = 1 at module load)
    T->>SW: navigator.serviceWorker.register("sw.js")
    SW->>SW: install — skipWaiting()
    SW->>SW: activate — clients.claim()
    T->>T: await navigator.serviceWorker.ready
    T->>T: sessionStorage tinyasr.coi? set "1", if it was not set → location.reload()
    T->>SW: reloaded page fetches /, src/*.js, *.wasm, models/*
    SW-->>T: responses + COOP same-origin + COEP require-corp + CORP cross-origin
    T->>T: crossOriginIsolated === true → threads = min(4, hardwareConcurrency)
```

Runtime check: the controlling worker's script URL was
`http://127.0.0.1:3099/sw.js`; a `page.fetch("/src/app.js")` response carried
`cross-origin-opener-policy: same-origin`,
`cross-origin-embedder-policy: require-corp` and
`cross-origin-resource-policy: cross-origin`; `self.crossOriginIsolated` was `true`.
The app was served by `python -m http.server 3099`, which sends none of these headers
itself.

## Edge cases and limitations

- **No caching.** There is no `caches` API use, no offline support, no versioned asset
  list. The worker is a header-rewriting proxy only.
- **Opaque responses** are returned unchanged (no headers can be read).
- **`only-if-cached`** requests that are not same-origin are left to the browser (no
  `respondWith`).
- A failed network fetch rejects `fetch(r)`; the worker does not supply a fallback
  response.
- The headers are set on every non-opaque response in scope, not just the document.
- The service worker is only useful for a secure context. `python -m http.server` on
  `127.0.0.1`/`localhost` counts as secure in browsers; a plain-http LAN address does not.
- `skipWaiting` + `clients.claim` mean a newly installed worker immediately takes over
  existing clients.

## Line map

| Lines | What |
|---|---|
| [1-2](../../sw.js#L1-L2) | comment: cross-origin isolation for a static host via COOP/COEP |
| [3](../../sw.js#L3) | install → `self.skipWaiting()` |
| [4](../../sw.js#L4) | activate → `ev.waitUntil(self.clients.claim())` |
| [5-16](../../sw.js#L5-L16) | fetch listener |
| [7](../../sw.js#L7) | skip cross-origin `only-if-cached` |
| [8](../../sw.js#L8) | `ev.respondWith(fetch(r).then(…))` |
| [9](../../sw.js#L9) | opaque (`status === 0`) → return unchanged |
| [10-13](../../sw.js#L10-L13) | copy headers; set COOP, COEP, CORP |
| [14](../../sw.js#L14) | new `Response` with the original body/status and the new headers |

Related: [app.md](app.md#service-worker-registration) (registration / reload block),
[worker-client.md](worker-client.md#threads--the-thread-decision) (why it matters),
[architecture.md §8.2](../architecture.md#82-the-service-worker-adding-coop--coep).

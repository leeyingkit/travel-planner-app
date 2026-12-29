// travel-planner as a static website: the page's own /api/... calls are answered inside this browser by the
// product's own server code (src/travel_planner/server.py and the modules it uses), run by pyrun.js from the syntax
// trees in server-code.js that publish/build.sh generates from SRC. Nothing here decides an answer: this file only
// hands each request to the product's request Handler, as Python's http.server would, and returns what it wrote.
//
// Files the product writes (its data file and photos folder) are kept in this browser's localStorage under
// "tp.site.fs:" keys, removed by Clear My Data like every other "tp." key. Nothing is sent anywhere.
(function (root) {
  'use strict';
  const R = root.PyRun;
  const S = root.PyStd;
  const CODE = root.TP_PY;
  if (!R || !S || !CODE) throw new Error('pyrun.js, pystd.js and server-code.js must load before static-server.js');

  const randomBytes = (n) => { const b = new Uint8Array(n); root.crypto.getRandomValues(b); return b; };
  const NO_BODY = new Set([101, 103, 204, 205, 304]);

  // storage: {getItem, setItem, removeItem, key, length} (localStorage); now(): milliseconds, read from the clock.
  // Returns {handle(request) → answer, photoUrl(name), dataFile}. An answer is {status, headers, body} or
  // {dropped: true} when the product's code raised (its server would close the connection without an answer).
  function createServer({ storage, now = () => Date.now(), log = null }) {
    const host = { storage, now, randomBytes, tables: CODE.tables, log, cwd: '/browser' };
    const rt = R.createRuntime({ modules: CODE.modules, tables: CODE.tables, stdlib: S.makeStdlib(host) });
    const server = rt.importModule('travel_planner.server');
    const storageMod = rt.importModule('travel_planner.storage');
    const config = rt.importModule('travel_planner.config');
    const { Headers, Reader, Writer } = rt.importModule('http.server').bridge;
    const dataFile = R.getattr(config, 'DATA_FILE');
    // As make_server does: TripStore(data_file) behind make_handler, with no access key, so only "this computer"
    // (the page itself) may call; the request comes from 127.0.0.1 for host "localhost".
    const store = R.call(R.getattr(storageMod, 'TripStore'), [dataFile]);
    const Handler = R.call(R.getattr(server, 'make_handler'), [store]);

    function handle({ method, target, contentType = null, body = null }) {
      const h = new R.PyObject(Handler);
      h.resp = { status: null, headers: [], body: [] };
      const headers = new R.PyObject(Headers);
      headers.h = new Map([['host', 'localhost']]);
      if (contentType !== null) headers.h.set('content-type', contentType);
      if (body && body.length) headers.h.set('content-length', String(body.length));
      else if (method === 'POST' || method === 'PUT') headers.h.set('content-length', '0');
      const rfile = new R.PyObject(Reader);
      rfile.buf = body || new Uint8Array(0);
      rfile.pos = 0;
      const wfile = new R.PyObject(Writer);
      wfile.resp = h.resp;
      const attrs = {
        command: method, path: target, request_version: 'HTTP/1.1', requestline: `${method} ${target} HTTP/1.1`,
        headers, rfile, wfile, client_address: R.tup(['127.0.0.1', 0]), close_connection: false,
      };
      for (const [k, v] of Object.entries(attrs)) h.d.set(k, v);
      try {
        if (R.truthy(R.call(R.getattr(h, 'parse_request'), []))) {
          const run = R.getattr(h, `do_${method}`, null);
          if (run === null) R.call(R.getattr(h, 'send_error'), [501, `Unsupported method (${R.pyRepr(method)})`]);
          else R.call(run, []);
        }
      } catch (err) {
        const py = R.asPython(err);
        if (!py) console.error('static site: the server code could not run here:', err && err.message); // eslint-disable-line no-console
        return { dropped: true, error: py ? py.describe() : String(err && err.message) };
      }
      if (h.resp.status === null) return { dropped: true, error: 'no answer' };
      const size = h.resp.body.reduce((n, b) => n + b.length, 0);
      const out = new Uint8Array(size);
      let at = 0;
      for (const b of h.resp.body) { out.set(b, at); at += b.length; }
      return { status: h.resp.status, headers: h.resp.headers, body: out };
    }

    const photos = new Map(); // a photo's name never names another picture, so its data: URL can be kept
    function photoUrl(name) {
      if (photos.has(name)) return photos.get(name);
      const res = handle({ method: 'GET', target: `/api/photos/${encodeURIComponent(name)}` });
      if (res.dropped || res.status !== 200) return 'data:,'; // shows as a missing picture, like the app's 404
      const type = (res.headers.filter(([k]) => k.toLowerCase() === 'content-type').pop() || [0, 'image/jpeg'])[1];
      let s = '';
      for (let k = 0; k < res.body.length; k += 0x8000) s += String.fromCharCode.apply(null, res.body.subarray(k, k + 0x8000));
      const url = `data:${type};base64,${root.btoa(s)}`;
      photos.set(name, url);
      return url;
    }
    return { handle, photoUrl, dataFile: R.pyStr(dataFile) };
  }

  // Wraps fetch so that same-site "/api/..." calls are answered by `server`; everything else goes to realFetch.
  function makeFetch(server, realFetch) {
    return async function fetch(input, init = {}) {
      if (typeof input !== 'string' || !input.startsWith('/api/')) return realFetch(input, init);
      if (init.signal && init.signal.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
      const method = String(init.method || 'GET').toUpperCase();
      const headers = new Headers(init.headers || {});
      let contentType = headers.get('content-type');
      let body = null;
      const b = init.body;
      if (typeof b === 'string') {
        body = new TextEncoder().encode(b);
        if (contentType === null) contentType = 'text/plain;charset=UTF-8';
      } else if (typeof Blob !== 'undefined' && b instanceof Blob) {
        body = new Uint8Array(await b.arrayBuffer());
        if (contentType === null && b.type) contentType = b.type;
      } else if (b instanceof ArrayBuffer) body = new Uint8Array(b);
      else if (ArrayBuffer.isView(b)) body = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
      const answer = server.handle({ method, target: input.split('#')[0], contentType, body });
      if (answer.dropped) throw new TypeError('Failed to fetch'); // what a browser reports for a closed connection
      const out = new Headers();
      for (const [k, v] of answer.headers) if (/^(content-type|cache-control)$/i.test(k)) out.set(k, v);
      const empty = method === 'HEAD' || NO_BODY.has(answer.status);
      return new Response(empty ? null : answer.body, { status: answer.status, headers: out });
    };
  }

  const api = { createServer, makeFetch, FS_PREFIX: S.FS_PREFIX };
  root.TravelPlannerStatic = api;

  // In the page: answer /api/... here, and give the page the photos it keeps (api.js asks photoUrl()).
  if (typeof window !== 'undefined' && window === root && !root.TP_STATIC_NO_INSTALL) {
    const storage = {
      getItem: (k) => root.localStorage.getItem(k),
      setItem: (k, v) => root.localStorage.setItem(k, v),
      removeItem: (k) => root.localStorage.removeItem(k),
      key: (i) => root.localStorage.key(i),
      get length() { return root.localStorage.length; },
    };
    let server = null;
    const serverNow = () => {
      if (!server) {
        try { server = createServer({ storage }); } catch (err) {
          console.error('static site: the server code could not start here:', err && err.message); // eslint-disable-line no-console
          throw new TypeError('Failed to fetch');
        }
      }
      return server;
    };
    const realFetch = root.fetch.bind(root);
    root.fetch = makeFetch({ handle: (req) => serverNow().handle(req) }, realFetch);
    api.photoUrl = (name) => { try { return serverNow().photoUrl(name); } catch { return 'data:,'; } };
  }
})(globalThis);

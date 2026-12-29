// Python's standard library, as far as the product's server code uses it, for pyrun.js in the browser.
//
// These are stand-ins for Python itself (json, re, datetime, pathlib, os, http.server, ...), not for the product:
// they hold no travel-planner rule. Files live in this browser's localStorage under "tp.site.fs:<path>" keys (one
// per file or folder), so the product's own TripStore keeps its data file and photos folder here. The network is
// never used: opening an address fails as it does when a computer is offline. Parts the server code never reaches
// in a browser (cookies, HTML parsing) stop with a clear "not available" error instead of pretending.
(function (root) {
  'use strict';
  const R = root.PyRun || (typeof require === 'function' ? require('./pyrun.js') : null);
  if (!R) throw new Error('pyrun.js must load before pystd.js');
  const {
    PyFloat, PyBytes, PyTuple, PyDict, PyClass, PyObject, PyModule, PyGen, Property, PyRaise,
    tup, native, kwArg, call, getattr, isinstance, truthy, pyStr, pyRepr, floatRepr, toArray, pyErr, utf8Encode, decode,
    intVal, isInt, inRanges, typeName, unsupported,
  } = R;
  const FS_PREFIX = 'tp.site.fs:';

  const mod = (name, entries) => { const m = new PyModule(name); for (const [k, v] of Object.entries(entries)) m.d.set(k, v); return m; };
  const methods = (obj) => new Map(Object.entries(obj).map(([k, v]) => [k, typeof v === 'function' && !v.pyName ? native(k, v) : v]));
  const klass = (name, base, body = {}, opts = {}) => new PyClass(name, [base || R.builtin('object')], methods(body), opts);
  const staticFn = (name, f) => { const fn = native(name, f); fn.isStatic = true; return fn; };
  const notAvailable = (what) => native(what, () => { throw pyErr('NotImplementedError', `${what} is not available in the static site`); });
  const exClass = (name, base) => new PyClass(name, [base], new Map());
  const bytesOf = (x, what) => { if (!(x instanceof PyBytes)) throw pyErr('TypeError', `${what}: a bytes-like object is required, not '${typeName(x)}'`); return x.b; };

  // ------------------------------------------------------------------ json
  function jsonModule() {
    const JSONDecodeError = exClass('JSONDecodeError', R.builtin('ValueError'));
    const fail = (msg, pos) => new PyRaise(call(JSONDecodeError, [`${msg}: char ${pos}`]));
    const WS = ' \t\n\r';
    function parse(text) {
      let i = 0;
      const ws = () => { while (i < text.length && WS.includes(text[i])) i++; };
      function str() {
        const start = i++;
        let out = '';
        for (;;) {
          if (i >= text.length) throw fail('Unterminated string starting at', start);
          const c = text[i++];
          if (c === '"') return out;
          if (c === '\\') {
            const e = text[i++];
            const simple = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
            if (e !== undefined && Object.prototype.hasOwnProperty.call(simple, e)) out += simple[e];
            else if (e === 'u' && /^[0-9a-fA-F]{4}$/.test(text.slice(i, i + 4))) { out += String.fromCharCode(parseInt(text.slice(i, i + 4), 16)); i += 4; }
            else throw fail('Invalid \\escape', i - 2);
          } else if (c < ' ') throw fail('Invalid control character at', i - 1);
          else out += c;
        }
      }
      function scalar() {
        const c = text[i];
        if (c === '"') return str();
        for (const [word, v] of [['null', null], ['true', true], ['false', false], ['NaN', NaN], ['Infinity', Infinity], ['-Infinity', -Infinity]]) {
          if (text.startsWith(word, i)) { i += word.length; return typeof v === 'number' ? new PyFloat(v) : v; }
        }
        const m = /^(-?(?:0|[1-9][0-9]*))(\.[0-9]+)?([eE][-+]?[0-9]+)?/.exec(text.slice(i, i + 5000));
        if (!m) throw fail('Expecting value', i);
        if (!m[2] && !m[3] && m[1].replace('-', '').length > 4300) throw pyErr('ValueError', 'Exceeds the limit (4300 digits) for integer string conversion');
        i += m[0].length;
        return m[2] || m[3] ? new PyFloat(Number(m[0])) : R.normInt(BigInt(m[1]));
      }
      function key() {
        ws();
        if (text[i] !== '"') throw fail('Expecting property name enclosed in double quotes', i);
        const k = str(); ws();
        if (text[i++] !== ':') throw fail("Expecting ':' delimiter", i - 1);
        return k;
      }
      // Without recursion (a browser's stack is smaller than Python's), with Python's nesting limit: CPython 3.12
      // raises RecursionError past 9997 open arrays or objects (a server thread may crash even sooner).
      function value() {
        const stack = [];
        let v;
        for (;;) {
          ws();
          const c = text[i];
          if (c === '[' || c === '{') {
            if (stack.length + 1 > 9997) throw pyErr('RecursionError', 'maximum recursion depth exceeded while decoding a JSON document');
            i++; ws();
            if (c === '[' && text[i] === ']') { i++; v = []; }
            else if (c === '{' && text[i] === '}') { i++; v = new PyDict(); }
            else { stack.push(c === '[' ? { list: [] } : { dict: new PyDict(), key: key() }); continue; }
          } else v = scalar();
          for (;;) {
            const top = stack[stack.length - 1];
            if (!top) return v;
            if (top.list) top.list.push(v); else top.dict.set(top.key, v);
            ws();
            const d = text[i++];
            if (d === ',') { if (top.dict) top.key = key(); break; }
            if (d === (top.list ? ']' : '}')) { stack.pop(); v = top.list || top.dict; continue; }
            throw fail("Expecting ',' delimiter", i - 1);
          }
        }
      }
      ws();
      const v = value();
      ws();
      if (i !== text.length) throw fail('Extra data', i);
      return v;
    }
    function detectEncoding(b) {
      const starts = (...xs) => xs.every((x, k) => b[k] === x);
      if (starts(0, 0, 0xfe, 0xff) || starts(0xff, 0xfe, 0, 0)) return 'utf-32';
      if (starts(0xfe, 0xff) || starts(0xff, 0xfe)) return 'utf-16';
      if (starts(0xef, 0xbb, 0xbf)) return 'utf-8-sig';
      if (b.length >= 4) {
        if (!b[0]) return b[1] ? 'utf-16-be' : 'utf-32-be';
        if (!b[1]) return b[2] || b[3] ? 'utf-16-le' : 'utf-32-le';
      } else if (b.length === 2) {
        if (!b[0]) return 'utf-16-be';
        if (!b[1]) return 'utf-16-le';
      }
      return 'utf-8';
    }
    const loads = native('loads', (a) => {
      let s = a[0];
      if (s instanceof PyBytes) s = decode(s.b, detectEncoding(s.b), 'surrogatepass');
      else if (typeof s !== 'string') throw pyErr('TypeError', `the JSON object must be str, bytes or bytearray, not ${typeName(s)}`);
      else if (s.startsWith('﻿')) throw new PyRaise(call(JSONDecodeError, ['Unexpected UTF-8 BOM (decode using utf-8-sig): char 0']));
      return parse(s);
    });
    function quote(s, ascii) {
      let out = '"';
      for (const ch of s) {
        const c = ch.codePointAt(0);
        if (ch === '"') out += '\\"';
        else if (ch === '\\') out += '\\\\';
        else if (ch === '\n') out += '\\n';
        else if (ch === '\r') out += '\\r';
        else if (ch === '\t') out += '\\t';
        else if (ch === '\b') out += '\\b';
        else if (ch === '\f') out += '\\f';
        else if (c < 0x20 || (ascii && c > 0x7e)) {
          if (c > 0xffff) { const h = ch.charCodeAt(0); const l = ch.charCodeAt(1); out += `\\u${h.toString(16).padStart(4, '0')}\\u${l.toString(16).padStart(4, '0')}`; }
          else out += `\\u${c.toString(16).padStart(4, '0')}`;
        } else out += ch;
      }
      return `${out}"`;
    }
    function dump(x, ascii, indent, level) {
      if (x === null) return 'null';
      if (x === true) return 'true';
      if (x === false) return 'false';
      if (typeof x === 'number' || typeof x === 'bigint') return String(x);
      if (x instanceof PyFloat) return Number.isNaN(x.v) ? 'NaN' : x.v === Infinity ? 'Infinity' : x.v === -Infinity ? '-Infinity' : floatRepr(x.v);
      if (typeof x === 'string') return quote(x, ascii);
      const nl = indent === null ? '' : `\n${' '.repeat(indent * (level + 1))}`;
      const end = indent === null ? '' : `\n${' '.repeat(indent * level)}`;
      const sep = indent === null ? ', ' : ',';
      if (Array.isArray(x)) {
        if (!x.length) return '[]';
        return `[${nl}${x.map((v) => dump(v, ascii, indent, level + 1)).join(sep + nl)}${end}]`;
      }
      if (x instanceof PyDict) {
        if (!x.size) return '{}';
        const items = x.entries().map(([k, v]) => {
          let key;
          if (typeof k === 'string') key = k;
          else if (k === null || typeof k === 'boolean' || isInt(k) || k instanceof PyFloat) key = dump(k, ascii, null, 0);
          else throw pyErr('TypeError', `keys must be str, int, float, bool or None, not ${typeName(k)}`);
          return `${quote(key, ascii)}: ${dump(v, ascii, indent, level + 1)}`;
        });
        return `{${nl}${items.join(sep + nl)}${end}}`;
      }
      throw pyErr('TypeError', `Object of type ${typeName(x)} is not JSON serializable`);
    }
    const dumps = native('dumps', (a, kw) => {
      for (const k of Object.keys(kw || {})) if (!['ensure_ascii', 'indent'].includes(k)) throw unsupported(`json.dumps(${k}=...)`);
      const indent = kwArg(kw, 'indent', null);
      return dump(a[0], truthy(kwArg(kw, 'ensure_ascii', true)), indent === null ? null : Number(intVal(indent)), 0);
    });
    return mod('json', { loads, dumps, JSONDecodeError, detect_encoding: native('detect_encoding', (a) => detectEncoding(bytesOf(a[0], 'detect_encoding'))) });
  }

  // ------------------------------------------------------------------ re
  function reModule(tables) {
    const body = (ranges) => ranges.map(([a, b]) => (a === b ? `\\u{${a.toString(16)}}` : `\\u{${a.toString(16)}}-\\u{${b.toString(16)}}`)).join('');
    const DIGIT = body(tables.reDigit);
    const SPACE = body(tables.reSpace);
    const SYNTAX = '^$\\.*+?()[]{}|/';
    // Python pattern → JavaScript RegExp source ("u" flag). Only constructs with the same meaning are accepted.
    function translate(p) {
      let out = ''; let inClass = false;
      const a = Array.from(p);
      for (let i = 0; i < a.length; i++) {
        const c = a[i];
        if (c === '\\') {
          const n = a[++i];
          if (n === undefined) throw pyErr('ValueError', 'bad escape (end of pattern)');
          if (n === 'd') out += inClass ? DIGIT : `[${DIGIT}]`;
          else if (n === 's') out += inClass ? SPACE : `[${SPACE}]`;
          else if (/[A-Za-z0-9]/.test(n)) {
            const simple = { n: '\\n', t: '\\t', r: '\\r', f: '\\f', v: '\\v' };
            if (simple[n]) out += simple[n]; else throw unsupported(`regular expression escape \\${n}`);
          } else if (SYNTAX.includes(n) || (inClass && n === '-')) out += `\\${n}`;
          else out += n;
        } else if (inClass) {
          if (c === ']') inClass = false;
          else if (c === '[') { out += '\\['; continue; }
          out += c;
        } else if (c === '[') {
          inClass = true; out += c;
          if (a[i + 1] === '^') { out += '^'; i++; }
          if (a[i + 1] === ']') { out += '\\]'; i++; }
        } else if (c === '$') out += '(?=\\n?$)';
        else if (c === '.') out += '[^\\n]';
        else if (c === '(' && a[i + 1] === '?') {
          if (a[i + 2] !== ':') throw unsupported('regular expression group (?...)');
          out += c;
        } else out += c;
      }
      return out;
    }
    const Match = klass('Match', null, {
      group: (a) => { const m = a[0].m; const n = a.length > 1 ? Number(intVal(a[1])) : 0; return m[n] === undefined ? null : m[n]; },
      groups: (a) => tup(a[0].m.slice(1).map((x) => (x === undefined ? null : x))),
    });
    const match = (m) => { if (!m) return null; const o = new PyObject(Match); o.m = Array.from(m); return o; };
    function replTemplate(repl) {
      let out = '';
      for (let i = 0; i < repl.length; i++) {
        const c = repl[i];
        if (c === '$') { out += '$$'; continue; }
        if (c !== '\\') { out += c; continue; }
        const rest = repl.slice(i + 1);
        const g = /^([0-9]{1,2})/.exec(rest) || /^g<([0-9]+)>/.exec(rest);
        if (g) { out += `$${g[1]}`; i += g[0].length; continue; }
        const n = rest[0];
        const simple = { '\\': '\\', n: '\n', t: '\t', r: '\r' };
        if (n === undefined || !Object.prototype.hasOwnProperty.call(simple, n)) throw unsupported(`replacement escape \\${n}`);
        out += simple[n];
        i++;
      }
      return out;
    }
    const Pattern = klass('Pattern', null, {
      match: (a) => { const r = a[0].sticky; r.lastIndex = 0; return match(r.exec(a[1])); },
      fullmatch: (a) => { const r = new RegExp(`(?:${a[0].src})(?![\\s\\S])`, 'uy'); return match(r.exec(a[1])); },
      search: (a) => match(new RegExp(a[0].src, 'u').exec(a[1])),
      sub: (a, kw) => {
        if (a.length > 3 || kw) throw unsupported('re.sub with count or flags');
        if (typeof a[1] !== 'string') throw unsupported('re.sub with a function');
        return a[2].replace(new RegExp(a[0].src, 'gu'), replTemplate(a[1]));
      },
    });
    const cache = new Map();
    const compile = native('compile', (a) => {
      if (a.length > 1 && truthy(a[1])) throw unsupported('regular expression flags');
      if (typeof a[0] !== 'string') throw unsupported('bytes patterns');
      if (cache.has(a[0])) return cache.get(a[0]);
      const o = new PyObject(Pattern);
      o.src = translate(a[0]);
      o.sticky = new RegExp(o.src, 'uy');
      o.d.set('pattern', a[0]);
      cache.set(a[0], o);
      return o;
    });
    const via = (name) => native(name, (a, kw) => call(getattr(call(compile, [a[0]]), name), a.slice(1), kw));
    return mod('re', { compile, match: via('match'), fullmatch: via('fullmatch'), search: via('search'), sub: via('sub'), Pattern, Match });
  }

  // ------------------------------------------------------------------ datetime (date only)
  function datetimeModule() {
    const DAYS_BEFORE_MONTH = [0, 0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
    const isLeap = (y) => y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
    const daysIn = (y, m) => (m === 2 && isLeap(y) ? 29 : [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m]);
    const toOrdinal = (y, m, d) => { const p = y - 1; return p * 365 + Math.floor(p / 4) - Math.floor(p / 100) + Math.floor(p / 400) + DAYS_BEFORE_MONTH[m] + (m > 2 && isLeap(y) ? 1 : 0) + d; };
    function fromOrdinal(ord) {
      let n = ord - 1;
      const n400 = Math.floor(n / 146097); n %= 146097;
      const n100 = Math.floor(n / 36524); n %= 36524;
      const n4 = Math.floor(n / 1461); n %= 1461;
      const n1 = Math.floor(n / 365); n %= 365;
      const y = n400 * 400 + 1 + n100 * 100 + n4 * 4 + n1;
      if (n1 === 4 || n100 === 4) return [y - 1, 12, 31];
      let m = 1;
      while (m < 12 && DAYS_BEFORE_MONTH[m + 1] + (m + 1 > 2 && isLeap(y) ? 1 : 0) <= n) m++;
      return [y, m, n - DAYS_BEFORE_MONTH[m] - (m > 2 && isLeap(y) ? 1 : 0) + 1];
    }
    // CPython's date.fromisoformat (its C parser): the day's ordinal, or null when Python raises ValueError.
    function parseIso(s) {
      if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s)) return null;
      const b = new TextEncoder().encode(s);
      if (![7, 8, 10].includes(b.length)) return null;
      let p = 0;
      const digits = (n) => {
        let v = 0;
        for (let k = 0; k < n; k++) { const c = b[p + k]; if (c === undefined || c < 48 || c > 57) return null; v = v * 10 + (c - 48); }
        p += n; return v;
      };
      const year = digits(4); if (year === null) return null;
      const sep = b[p] === 45; if (sep) p++;
      let y; let m; let d;
      if (b[p] === 87) {
        p++;
        const week = digits(2); if (week === null) return null;
        let day = 1;
        if (p < b.length) { if (sep && b[p++] !== 45) return null; day = digits(1); if (day === null) return null; }
        if (year < 1 || year > 9999) return null;
        const jan1 = toOrdinal(year, 1, 1);
        if (week <= 0 || week >= 53) {
          const firstWeekday = (jan1 + 7) % 7;
          if (!(week === 53 && (firstWeekday === 4 || (firstWeekday === 3 && isLeap(year))))) return null;
        }
        if (day <= 0 || day >= 8) return null;
        const wd = (jan1 + 6) % 7;
        const monday = jan1 - wd + (wd > 3 ? 7 : 0);
        [y, m, d] = fromOrdinal(monday + (week - 1) * 7 + day - 1);
      } else {
        y = year;
        m = digits(2); if (m === null) return null;
        if (sep && b[p++] !== 45) return null;
        d = digits(2); if (d === null) return null;
      }
      if (y < 1 || y > 9999 || m < 1 || m > 12 || d < 1 || d > daysIn(y, m)) return null;
      return toOrdinal(y, m, d);
    }
    const timedelta = klass('timedelta', null, {});
    const delta = (days) => { const o = new PyObject(timedelta); o.d.set('days', days); o.d.set('seconds', 0); return o; };
    const iso = (o) => { const [y, m, d] = fromOrdinal(o.ord); return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`; };
    const other = (x) => { if (!(x instanceof PyObject) || x.cls !== date) throw pyErr('TypeError', "can't compare date to other types"); return x.ord; };
    const date = klass('date', null, {
      isoformat: (a) => iso(a[0]),
      __str__: (a) => iso(a[0]),
      __repr__: (a) => { const [y, m, d] = fromOrdinal(a[0].ord); return `datetime.date(${y}, ${m}, ${d})`; },
      __sub__: (a) => {
        if (a[1] instanceof PyObject && a[1].cls === date) return delta(a[0].ord - a[1].ord);
        throw pyErr('TypeError', 'unsupported operand type(s) for -');
      },
      __eq__: (a) => a[1] instanceof PyObject && a[1].cls === date && a[0].ord === a[1].ord,
      __lt__: (a) => a[0].ord < other(a[1]),
      __le__: (a) => a[0].ord <= other(a[1]),
      __gt__: (a) => a[0].ord > other(a[1]),
      __ge__: (a) => a[0].ord >= other(a[1]),
      __hash__: (a) => a[0].ord,
    }, { make: () => { throw unsupported('date(y, m, d)'); } });
    date.dict.set('fromisoformat', staticFn('fromisoformat', (a) => {
      if (typeof a[0] !== 'string') throw pyErr('TypeError', 'fromisoformat: argument must be str');
      const ord = parseIso(a[0]);
      if (ord === null) throw pyErr('ValueError', `Invalid isoformat string: ${pyRepr(a[0])}`);
      const o = new PyObject(date); o.ord = ord; return o;
    }));
    date.dict.set('year', new Property((o) => fromOrdinal(o.ord)[0]));
    date.dict.set('month', new Property((o) => fromOrdinal(o.ord)[1]));
    date.dict.set('day', new Property((o) => fromOrdinal(o.ord)[2]));
    return mod('datetime', { date, timedelta });
  }

  // ------------------------------------------------------------------ files: pathlib and os on localStorage
  function fileSystem(host) {
    const storage = host.storage;
    const oserr = (name, errno, why, path) => pyErr(name, `[Errno ${errno}] ${why}: ${pyRepr(path)}`);
    const get = (key) => {
      let raw;
      try { raw = storage.getItem(FS_PREFIX + key); } catch (e) { throw oserr('PermissionError', 13, `Permission denied (${e && e.name})`, key); }
      if (raw === null || raw === undefined) return null;
      try { return JSON.parse(raw); } catch { throw oserr('OSError', 5, 'Input/output error', key); }
    };
    const put = (key, entry) => {
      try { storage.setItem(FS_PREFIX + key, JSON.stringify(entry)); } catch (e) { throw oserr('OSError', 28, `No space left on device (${e && e.name})`, key); }
    };
    const drop = (key) => { try { storage.removeItem(FS_PREFIX + key); } catch (e) { throw oserr('PermissionError', 13, 'Permission denied', key); } };
    const now = () => host.now() / 1000;
    const parentOf = (p) => (p.lastIndexOf('/') <= 0 ? '/' : p.slice(0, p.lastIndexOf('/')));
    const isDir = (p) => p === '/' || get(`${p}/`) !== null;
    const isFile = (p) => p !== '/' && get(p) !== null;
    function needParent(p) { if (!isDir(parentOf(p))) throw oserr('FileNotFoundError', 2, 'No such file or directory', p); }
    function keys() {
      const out = [];
      try { for (let i = 0; i < storage.length; i++) { const k = storage.key(i); if (k && k.startsWith(FS_PREFIX)) out.push(k.slice(FS_PREFIX.length)); } } catch (e) { throw oserr('PermissionError', 13, 'Permission denied', '/'); }
      return out;
    }
    return {
      isDir,
      isFile,
      exists: (p) => isDir(p) || isFile(p),
      mkdir(p, parents, existOk) {
        if (isDir(p)) { if (existOk) return; throw oserr('FileExistsError', 17, 'File exists', p); }
        if (isFile(p)) throw oserr('FileExistsError', 17, 'File exists', p);
        if (!isDir(parentOf(p))) {
          if (!parents) throw oserr('FileNotFoundError', 2, 'No such file or directory', p);
          this.mkdir(parentOf(p), true, true);
        }
        put(`${p}/`, { m: now() });
      },
      list(p) {
        if (!isDir(p)) throw oserr(isFile(p) ? 'NotADirectoryError' : 'FileNotFoundError', isFile(p) ? 20 : 2, isFile(p) ? 'Not a directory' : 'No such file or directory', p);
        const base = p === '/' ? '/' : `${p}/`;
        const out = new Set();
        for (const k of keys()) {
          if (!k.startsWith(base) || k === base) continue;
          const rest = k.slice(base.length).replace(/\/$/, '');
          if (rest && !rest.includes('/')) out.add(base + rest);
        }
        return [...out].sort();
      },
      readBytes(p) {
        if (isDir(p)) throw oserr('IsADirectoryError', 21, 'Is a directory', p);
        const e = get(p);
        if (!e) throw oserr('FileNotFoundError', 2, 'No such file or directory', p);
        if (typeof e.t === 'string') return utf8Encode(e.t);
        const s = atob(e.b || '');
        const out = new Uint8Array(s.length);
        for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
        return out;
      },
      readText(p) {
        const e = isDir(p) ? null : get(p);
        if (e && typeof e.t === 'string') return e.t;
        return decode(this.readBytes(p), 'utf-8', 'strict');
      },
      writeBytes(p, bytes) {
        if (isDir(p)) throw oserr('IsADirectoryError', 21, 'Is a directory', p);
        needParent(p);
        let s = '';
        for (let k = 0; k < bytes.length; k += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(k, k + 0x8000));
        put(p, { m: now(), b: btoa(s) });
      },
      writeText(p, text) {
        if (isDir(p)) throw oserr('IsADirectoryError', 21, 'Is a directory', p);
        needParent(p);
        utf8Encode(text); // a lone surrogate cannot be written, as in Python
        put(p, { m: now(), t: text });
      },
      stat(p) {
        if (p === '/') return { m: 0, size: 0 };
        const e = get(p) || get(`${p}/`);
        if (!e) throw oserr('FileNotFoundError', 2, 'No such file or directory', p);
        return { m: e.m, size: typeof e.t === 'string' ? utf8Encode(e.t).length : Math.floor(((e.b || '').length * 3) / 4) };
      },
      unlink(p) {
        if (isDir(p)) throw oserr('IsADirectoryError', 21, 'Is a directory', p);
        if (!isFile(p)) throw oserr('FileNotFoundError', 2, 'No such file or directory', p);
        drop(p);
      },
      replace(src, dst) {
        const e = isDir(src) ? null : get(src);
        if (!e) throw oserr('FileNotFoundError', 2, 'No such file or directory', src);
        if (isDir(dst)) throw oserr('IsADirectoryError', 21, 'Is a directory', dst);
        needParent(dst);
        if (src === dst) return;
        put(dst, e);
        drop(src);
      },
      touch(p) {
        const e = isDir(p) ? get(`${p}/`) : get(p);
        if (!e) throw oserr('FileNotFoundError', 2, 'No such file or directory', p);
        e.m = now();
        put(isDir(p) ? `${p}/` : p, e);
      },
    };
  }

  function pathModules(host, fs) {
    const CWD = host.cwd || '/browser';
    const clean = (s) => {
      const abs = s.startsWith('/');
      const parts = s.split('/').filter((x) => x && x !== '.');
      const body = parts.join('/');
      return abs ? `/${body}` : body || '.';
    };
    const resolve = (p) => {
      const out = [];
      for (const x of (p.startsWith('/') ? p : `${CWD}/${p}`).split('/')) {
        if (!x || x === '.') continue;
        if (x === '..') out.pop(); else out.push(x);
      }
      return `/${out.join('/')}`;
    };
    const join = (a, b) => (b.startsWith('/') ? clean(b) : clean(a === '.' ? b : `${a}/${b}`));
    const fsPath = (x) => {
      if (typeof x === 'string') return resolve(x);
      if (x instanceof PyObject && typeof x.p === 'string') return resolve(x.p);
      throw pyErr('TypeError', `expected str or os.PathLike object, not ${typeName(x)}`);
    };
    const Path = klass('PosixPath', null, {}, {
      make: (a) => {
        let p = '.';
        for (const part of a) {
          if (typeof part === 'string') p = join(p, part);
          else if (part instanceof PyObject && typeof part.p === 'string') p = join(p, part.p);
          else throw pyErr('TypeError', `argument should be a str or an os.PathLike object, not '${typeName(part)}'`);
        }
        return mk(p);
      },
      check: (x) => x instanceof PyObject && typeof x.p === 'string',
    });
    const mk = (p) => { const o = new PyObject(Path); o.p = p; return o; };
    const name = (p) => (p === '/' || p === '.' ? '' : p.slice(p.lastIndexOf('/') + 1));
    const suffix = (p) => { const n = name(p); const i = n.lastIndexOf('.'); return i > 0 && i < n.length - 1 ? n.slice(i) : ''; };
    const parent = (p) => { if (p === '/' || p === '.') return p; const i = p.lastIndexOf('/'); return i < 0 ? '.' : i === 0 ? '/' : p.slice(0, i); };
    const strArg = (x) => (typeof x === 'string' ? x : x instanceof PyObject && typeof x.p === 'string' ? x.p : (() => { throw pyErr('TypeError', 'expected str or Path'); })());
    const M = {
      __truediv__: (a) => mk(join(a[0].p, strArg(a[1]))),
      __str__: (a) => a[0].p,
      __fspath__: (a) => a[0].p,
      __repr__: (a) => `PosixPath(${pyRepr(a[0].p)})`,
      __eq__: (a) => a[1] instanceof PyObject && a[1].cls === Path && a[1].p === a[0].p,
      __hash__: (a) => a[0].p,
      as_posix: (a) => a[0].p,
      with_suffix: (a) => {
        const s = a[1];
        if (typeof s !== 'string' || (s && (!s.startsWith('.') || s === '.' || s.includes('/')))) throw pyErr('ValueError', `Invalid suffix ${pyRepr(s)}`);
        const n = name(a[0].p);
        if (!n) throw pyErr('ValueError', `${pyRepr(a[0].p)} has an empty name`);
        const stem = suffix(a[0].p) ? n.slice(0, n.length - suffix(a[0].p).length) : n;
        return mk(join(parent(a[0].p), stem + s));
      },
      resolve: (a) => mk(resolve(a[0].p)),
      absolute: (a) => mk(a[0].p.startsWith('/') ? a[0].p : join(CWD, a[0].p)),
      exists: (a) => fs.exists(fsPath(a[0])),
      is_file: (a) => fs.isFile(fsPath(a[0])),
      is_dir: (a) => fs.isDir(fsPath(a[0])),
      mkdir: (a, kw) => { fs.mkdir(fsPath(a[0]), truthy(kwArg(kw, 'parents', a[2] || false)), truthy(kwArg(kw, 'exist_ok', a[3] || false))); return null; },
      iterdir: (a) => { const base = a[0].p; const listed = fs.list(fsPath(a[0])); return new PyGen(listed.map((full) => mk(join(base, full.slice(full.lastIndexOf('/') + 1))))[Symbol.iterator]()); },
      stat: (a) => { const s = fs.stat(fsPath(a[0])); const o = new PyObject(StatResult); o.d.set('st_mtime', new PyFloat(s.m)); o.d.set('st_size', s.size); return o; },
      unlink: (a, kw) => {
        try { fs.unlink(fsPath(a[0])); } catch (e) {
          if (truthy(kwArg(kw, 'missing_ok', false)) && e instanceof PyRaise && isinstance(e.exc, R.builtin('FileNotFoundError'))) return null;
          throw e;
        }
        return null;
      },
      read_text: (a) => fs.readText(fsPath(a[0])),
      read_bytes: (a) => new PyBytes(fs.readBytes(fsPath(a[0]))),
      write_text: (a) => { if (typeof a[1] !== 'string') throw pyErr('TypeError', `data must be str, not ${typeName(a[1])}`); fs.writeText(fsPath(a[0]), a[1]); return R.strLen(a[1]); },
      write_bytes: (a) => { fs.writeBytes(fsPath(a[0]), bytesOf(a[1], 'write_bytes')); return a[1].b.length; },
    };
    for (const [k, v] of Object.entries(M)) Path.dict.set(k, native(k, v));
    Path.dict.set('name', new Property((o) => name(o.p)));
    Path.dict.set('suffix', new Property((o) => suffix(o.p)));
    Path.dict.set('stem', new Property((o) => { const n = name(o.p); return n.slice(0, n.length - suffix(o.p).length); }));
    Path.dict.set('parent', new Property((o) => mk(parent(o.p))));
    Path.dict.set('parents', new Property((o) => { const out = []; let p = o.p; while (parent(p) !== p) { p = parent(p); out.push(mk(p)); } return tup(out); }));
    Path.dict.set('cwd', staticFn('cwd', () => mk(CWD)));
    const StatResult = klass('stat_result', null, {});
    const os = mod('os', {
      replace: native('replace', (a) => { fs.replace(fsPath(a[0]), fsPath(a[1])); return null; }),
      rename: native('rename', (a) => { fs.replace(fsPath(a[0]), fsPath(a[1])); return null; }),
      utime: native('utime', (a) => { if (a.length > 1 && a[1] !== null) throw unsupported('os.utime with times'); fs.touch(fsPath(a[0])); return null; }),
      unlink: native('unlink', (a) => { fs.unlink(fsPath(a[0])); return null; }),
      getcwd: native('getcwd', () => CWD),
      fspath: native('fspath', (a) => (typeof a[0] === 'string' ? a[0] : a[0].p)),
      environ: new PyDict(), // the site has no environment: every setting takes its default
      sep: '/',
    });
    return { pathlib: mod('pathlib', { Path, PosixPath: Path }), os };
  }

  // ------------------------------------------------------------------ urllib.parse
  function urlParse() {
    const SCHEME = /^[A-Za-z][A-Za-z0-9+\-.]*$/;
    const SplitResult = klass('SplitResult', null, {
      __getitem__: (a) => a[0].parts[Number(intVal(a[1]))],
      __iter__: (a) => new PyGen(a[0].parts[Symbol.iterator]()),
      geturl: (a) => { const [s, n, p, q, f] = a[0].parts; return `${s ? `${s}:` : ''}${n || s === 'file' ? `//${n}` : ''}${p}${q ? `?${q}` : ''}${f ? `#${f}` : ''}`; },
    });
    function hostOf(netloc) {
      const at = netloc.lastIndexOf('@');
      const hp = at >= 0 ? netloc.slice(at + 1) : netloc;
      if (hp.startsWith('[')) { const end = hp.indexOf(']'); return end > 0 ? hp.slice(1, end).toLowerCase() : null; }
      const host = hp.split(':')[0];
      return host ? host.toLowerCase() : null;
    }
    const urlsplit = native('urlsplit', (a, kw) => {
      let url = a[0];
      if (typeof url !== 'string') throw unsupported('urlsplit of bytes');
      if ((a.length > 1 && a[1]) || kwArg(kw, 'scheme', '')) throw unsupported('urlsplit with a default scheme');
      url = url.replace(/^[\x00-\x20]+/, '').replace(/[\t\r\n]/g, '');
      let scheme = ''; let netloc = ''; let query = ''; let fragment = '';
      const i = url.indexOf(':');
      if (i > 0 && SCHEME.test(url.slice(0, i))) { scheme = url.slice(0, i).toLowerCase(); url = url.slice(i + 1); }
      if (url.slice(0, 2) === '//') {
        let end = url.length;
        for (const c of '/?#') { const k = url.indexOf(c, 2); if (k >= 0) end = Math.min(end, k); }
        netloc = url.slice(2, end); url = url.slice(end);
        if ((netloc.includes('[') && !netloc.includes(']')) || (netloc.includes(']') && !netloc.includes('['))) throw pyErr('ValueError', 'Invalid IPv6 URL');
      }
      if (url.includes('#')) { const k = url.indexOf('#'); fragment = url.slice(k + 1); url = url.slice(0, k); }
      if (url.includes('?')) { const k = url.indexOf('?'); query = url.slice(k + 1); url = url.slice(0, k); }
      const o = new PyObject(SplitResult);
      o.parts = [scheme, netloc, url, query, fragment];
      ['scheme', 'netloc', 'path', 'query', 'fragment'].forEach((k, n) => o.d.set(k, o.parts[n]));
      o.d.set('hostname', hostOf(netloc));
      return o;
    });
    const SAFE = /[A-Za-z0-9_.\-~]/;
    function quote(s, safe, plus) {
      const bytes = typeof s === 'string' ? utf8Encode(s) : bytesOf(s, 'quote');
      let out = '';
      for (const b of bytes) {
        const ch = String.fromCharCode(b);
        if (b < 0x80 && (SAFE.test(ch) || safe.includes(ch))) out += ch;
        else if (plus && ch === ' ') out += '+';
        else out += `%${b.toString(16).toUpperCase().padStart(2, '0')}`;
      }
      return out;
    }
    function unquote(s, plus) {
      if (plus) s = s.replace(/\+/g, ' ');
      const bytes = [];
      for (let i = 0; i < s.length;) {
        if (s[i] === '%' && /^[0-9a-fA-F]{2}$/.test(s.slice(i + 1, i + 3))) { bytes.push(parseInt(s.slice(i + 1, i + 3), 16)); i += 3; continue; }
        const enc = utf8Encode(s[i]); bytes.push(...enc); i++;
      }
      return new TextDecoder('utf-8').decode(Uint8Array.from(bytes)); // errors="replace", like Python
    }
    const urlencode = native('urlencode', (a) => {
      const q = a[0];
      const pairs = q instanceof PyDict ? q.entries() : toArray(q).map((p) => toArray(p));
      return pairs.map(([k, v]) => `${quote(typeof k === 'string' ? k : pyStr(k), '', true)}=${quote(typeof v === 'string' || v instanceof PyBytes ? v : pyStr(v), '', true)}`).join('&');
    });
    const parseQsl = native('parse_qsl', (a, kw) => {
      const blanks = truthy(kwArg(kw, 'keep_blank_values', a[1] || false));
      const out = [];
      for (const part of String(a[0]).split('&')) {
        if (!part) continue;
        const eqAt = part.indexOf('=');
        const k = eqAt < 0 ? part : part.slice(0, eqAt);
        const v = eqAt < 0 ? '' : part.slice(eqAt + 1);
        if (eqAt < 0 && !blanks) continue;
        if (v || blanks) out.push(tup([unquote(k, true), unquote(v, true)]));
      }
      return out;
    });
    const parseQs = native('parse_qs', (a, kw) => {
      const d = new PyDict();
      for (const [k, v] of call(parseQsl, a, kw)) { if (!d.has(k)) d.set(k, []); d.get(k).push(v); }
      return d;
    });
    return mod('urllib.parse', {
      urlsplit, urlencode, parse_qsl: parseQsl, parse_qs: parseQs,
      quote: native('quote', (a, kw) => quote(a[0], kwArg(kw, 'safe', a.length > 1 ? a[1] : '/'), false)),
      quote_plus: native('quote_plus', (a, kw) => quote(a[0], kwArg(kw, 'safe', a.length > 1 ? a[1] : ''), true)),
      unquote: native('unquote', (a) => unquote(a[0], false)),
      unquote_plus: native('unquote_plus', (a) => unquote(a[0], true)),
    });
  }

  // ------------------------------------------------------------------ http.server: the request the page made
  function httpServer() {
    const Headers = klass('HTTPMessage', null, {
      get: (a) => { const k = String(a[1]).toLowerCase(); return a[0].h.has(k) ? a[0].h.get(k) : (a.length > 2 ? a[2] : null); },
      __getitem__: (a) => { const k = String(a[1]).toLowerCase(); return a[0].h.has(k) ? a[0].h.get(k) : null; },
      __contains__: (a) => a[0].h.has(String(a[1]).toLowerCase()),
    });
    const Reader = klass('BufferedReader', null, {
      read: (a) => {
        const r = a[0];
        const n = a.length > 1 && a[1] !== null ? Number(intVal(a[1])) : -1;
        const end = n < 0 ? r.buf.length : Math.min(r.buf.length, r.pos + n);
        const out = r.buf.slice(r.pos, end); r.pos = end;
        return new PyBytes(out);
      },
    });
    const Writer = klass('BufferedWriter', null, {
      write: (a) => { const b = bytesOf(a[1], 'write'); a[0].resp.body.push(b); return b.length; },
      flush: () => null,
    });
    const Base = klass('BaseHTTPRequestHandler', null, {
      parse_request: () => true, // the request line and headers were read by the browser bridge
      send_response: (a) => { a[0].resp.status = Number(intVal(a[1])); return null; },
      send_response_only: (a) => { a[0].resp.status = Number(intVal(a[1])); return null; },
      send_header: (a) => { a[0].resp.headers.push([pyStr(a[1]), pyStr(a[2])]); return null; },
      end_headers: () => null,
      flush_headers: () => null,
      send_error: (a) => {
        const self = a[0];
        self.resp.status = Number(intVal(a[1]));
        self.resp.headers.push(['Content-Type', 'text/html;charset=utf-8']);
        if (a[2] !== undefined && a[2] !== null) self.resp.body.push(utf8Encode(pyStr(a[2])));
        return null;
      },
      log_message: () => null, log_request: () => null, log_error: () => null,
      address_string: (a) => a[0].d.get('client_address')[0],
      version_string: () => 'travel-planner',
    });
    Base.dict.set('server_version', 'BaseHTTP/0.6');
    Base.dict.set('protocol_version', 'HTTP/1.0');
    const m = mod('http.server', {
      BaseHTTPRequestHandler: Base,
      ThreadingHTTPServer: klass('ThreadingHTTPServer', null, {}, { make: () => { throw pyErr('NotImplementedError', 'ThreadingHTTPServer is not available in the static site'); } }),
      HTTPServer: klass('HTTPServer', null, {}, { make: () => { throw pyErr('NotImplementedError', 'HTTPServer is not available in the static site'); } }),
    });
    // Used by static-server.js to hand a request to the product's Handler and collect its answer.
    m.bridge = { Headers, Reader, Writer };
    return m;
  }

  // ------------------------------------------------------------------ the rest
  function makeStdlib(host) {
    const tables = host.tables;
    const fs = fileSystem(host);
    let paths = null;
    const P = () => { paths = paths || pathModules(host, fs); return paths; };
    const randomBytes = (n) => host.randomBytes(Number(intVal(n)));
    const Logger = klass('Logger', null, Object.fromEntries(['debug', 'info', 'warning', 'error', 'exception', 'critical'].map((level) => [level, (a) => {
      if (host.log) {
        let i = 2;
        const msg = pyStr(a[1]).replace(/%[sr%]/g, (t) => (t === '%%' ? '%' : i < a.length ? (t === '%r' ? pyRepr(a[i++]) : pyStr(a[i++])) : t));
        host.log(level, msg);
      }
      return null;
    }])));
    const loggers = new Map();
    const URLError = exClass('URLError', R.builtin('OSError'));
    const lock = klass('lock', null, {
      __enter__: () => true, __exit__: () => false, acquire: () => true, release: () => null,
    });
    const HTTPStatus = new PyClass('HTTPStatus', [R.builtin('object')], new Map(Object.entries(tables.httpStatus)));
    return {
      __future__: () => mod('__future__', { annotations: true }),
      json: jsonModule,
      re: () => reModule(tables),
      datetime: datetimeModule,
      pathlib: () => P().pathlib,
      os: () => P().os,
      time: () => mod('time', {
        time: native('time', () => new PyFloat(host.now() / 1000)),
        monotonic: native('monotonic', () => new PyFloat(host.now() / 1000)),
      }),
      secrets: () => mod('secrets', {
        token_bytes: native('token_bytes', (a) => new PyBytes(randomBytes(a.length ? a[0] : 32))),
        token_hex: native('token_hex', (a) => Array.from(randomBytes(a.length ? a[0] : 32), (x) => x.toString(16).padStart(2, '0')).join('')),
        token_urlsafe: native('token_urlsafe', (a) => {
          const b = randomBytes(a.length ? a[0] : 32);
          return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
        }),
      }),
      threading: () => mod('threading', { Lock: lock, RLock: lock }),
      logging: () => mod('logging', {
        getLogger: native('getLogger', (a) => {
          const name = a.length ? a[0] : 'root';
          if (!loggers.has(name)) { const o = new PyObject(Logger); o.d.set('name', name); loggers.set(name, o); }
          return loggers.get(name);
        }),
        basicConfig: native('basicConfig', () => null),
        disable: native('disable', () => null),
        DEBUG: 10, INFO: 20, WARNING: 30, ERROR: 40, CRITICAL: 50,
      }),
      collections: () => mod('collections', {
        OrderedDict: new PyClass('OrderedDict', [R.builtin('object')], new Map(), {
          make: (a, kw) => call(R.builtin('dict'), a, kw),
          check: (x) => x instanceof PyDict,
        }),
      }),
      http: () => mod('http', { HTTPStatus }),
      'http.server': httpServer,
      'http.cookies': () => {
        const CookieError = exClass('CookieError', R.builtin('Exception'));
        return mod('http.cookies', {
          CookieError,
          SimpleCookie: klass('SimpleCookie', null, { load: notAvailable('SimpleCookie.load') }),
        });
      },
      urllib: () => mod('urllib', {}),
      'urllib.parse': urlParse,
      'urllib.error': () => mod('urllib.error', { URLError }),
      'urllib.request': () => {
        const Request = klass('Request', null, {
          __init__: (a, kw) => { a[0].d.set('full_url', a[1]); a[0].d.set('headers', kwArg(kw, 'headers', new PyDict())); return null; },
        });
        const Opener = klass('OpenerDirector', null, {
          // The static site never uses the network: the product's code sees what it sees when offline.
          open: () => { throw new PyRaise(call(URLError, ['<urlopen error the static site does not use the network>'])); },
        });
        return mod('urllib.request', {
          Request,
          HTTPRedirectHandler: klass('HTTPRedirectHandler', null, { redirect_request: notAvailable('HTTPRedirectHandler.redirect_request') }),
          build_opener: native('build_opener', () => new PyObject(Opener)),
          urlopen: native('urlopen', () => call(getattr(new PyObject(Opener), 'open'), [])),
        });
      },
      html: () => mod('html', { unescape: notAvailable('html.unescape') }),
      'html.parser': () => mod('html.parser', {
        HTMLParser: klass('HTMLParser', null, { __init__: () => null, feed: notAvailable('HTMLParser.feed') }),
      }),
      ipaddress: () => {
        const AddressValueError = exClass('AddressValueError', R.builtin('ValueError'));
        const V4 = klass('IPv4Address', null, { __str__: (a) => a[0].s }, {
          make: (a) => {
            const s = a[0];
            const parts = typeof s === 'string' ? s.split('.') : [];
            if (parts.length !== 4 || !parts.every((p) => /^(0|[1-9][0-9]{0,2})$/.test(p) && Number(p) <= 255)) {
              throw new PyRaise(call(AddressValueError, [`Expected 4 octets in ${pyRepr(s)}`]));
            }
            const o = new PyObject(V4); o.s = s; o.d.set('version', 4); o.d.set('is_loopback', parts[0] === '127');
            return o;
          },
        });
        return mod('ipaddress', {
          IPv4Address: V4,
          AddressValueError,
          ip_address: native('ip_address', (a) => {
            try { return call(V4, [a[0]]); } catch (e) {
              if (!(e instanceof PyRaise)) throw e;
              throw pyErr('ValueError', `${pyRepr(a[0])} does not appear to be an IPv4 or IPv6 address`);
            }
          }),
        });
      },
      hmac: () => mod('hmac', {
        compare_digest: native('compare_digest', (a) => {
          const v = (x) => (typeof x === 'string' ? x : Array.from(bytesOf(x, 'compare_digest')).join(','));
          return v(a[0]) === v(a[1]);
        }),
      }),
      mimetypes: () => mod('mimetypes', { guess_type: native('guess_type', () => tup([null, null])) }),
    };
  }

  const api = { makeStdlib, FS_PREFIX };
  root.PyStd = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(globalThis);

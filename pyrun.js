// A small Python interpreter for the browser, used by the static site to run the product's own server code.
//
// publish/build.sh turns the product's Python modules into syntax trees (server-code.js, generated from SRC with
// Python's own `ast` module); this file runs those trees with Python's meaning (whole numbers, floats, text as code
// points, dicts in order, exceptions, classes, closures, generators). It knows nothing about travel-planner: every
// rule the site applies is the product's code, run as written. Python's standard library is stood in for by
// pystd.js. Anything this interpreter does not support stops with a clear error instead of guessing.
(function (root) {
  'use strict';

  // ------------------------------------------------------------------ values
  // None → null, bool → boolean, int → number (or BigInt beyond 2^53), float → PyFloat, str → string,
  // bytes → PyBytes, list → Array, tuple → PyTuple, dict → PyDict, set → PySet.
  class PyFloat { constructor(v) { this.v = v; } }
  class PyBytes { constructor(b) { this.b = b; } }
  class PyTuple extends Array {}
  const tup = (items) => { const t = new PyTuple(); for (const x of items) t.push(x); return t; };
  class PyDict {
    constructor() { this.m = new Map(); }
    get(k, dflt) { const e = this.m.get(hashKey(k)); return e ? e[1] : dflt; }
    has(k) { return this.m.has(hashKey(k)); }
    set(k, v) { const h = hashKey(k); const e = this.m.get(h); if (e) e[1] = v; else this.m.set(h, [k, v]); }
    del(k) { const h = hashKey(k); if (!this.m.has(h)) throw pyErr('KeyError', k); this.m.delete(h); }
    keys() { return [...this.m.values()].map((e) => e[0]); }
    entries() { return [...this.m.values()]; }
    get size() { return this.m.size; }
  }
  const dictOf = (obj) => { const d = new PyDict(); for (const [k, v] of Object.entries(obj)) d.set(k, v); return d; };
  class PySet {
    constructor(items) { this.m = new Map(); if (items) for (const x of items) this.add(x); }
    add(x) { const h = hashKey(x); if (!this.m.has(h)) this.m.set(h, x); }
    has(x) { return this.m.has(hashKey(x)); }
    values() { return [...this.m.values()]; }
    get size() { return this.m.size; }
  }
  class PyClass {
    constructor(name, bases, dict, opts = {}) {
      this.name = name; this.bases = bases; this.dict = dict; // dict: Map
      this.make = opts.make || null;   // builtin types: how calling the class makes a value
      this.check = opts.check || null; // builtin types: isinstance test
      if (bases.length > 1) throw unsupported(`class ${name} with more than one base`);
    }
    mro() { const out = []; for (let c = this; c; c = c.bases[0]) out.push(c); return out; }
  }
  class PyObject { constructor(cls) { this.cls = cls; this.d = new Map(); } }
  class PyModule { constructor(name) { this.name = name; this.d = new Map([['__name__', name]]); } }
  class PyFunction {
    constructor(name, node, closure, mod, defaults, kwDefaults) {
      Object.assign(this, { name, node, closure, mod, defaults, kwDefaults, cls: null });
    }
  }
  class BoundMethod { constructor(self, fn) { this.self = self; this.fn = fn; } }
  class PySuper { constructor(cls, self) { this.cls = cls; this.self = self; } }
  class PyGen { constructor(it) { this.it = it; } }
  class Property { constructor(get) { this.get = get; } }
  // A raised Python exception travelling through JavaScript.
  class PyRaise extends Error {
    constructor(exc) { super(); this.exc = exc; }
    describe() { try { return `${this.exc.cls.name}: ${pyStr(this.exc)}`; } catch { return `${this.exc.cls.name}`; } }
  }
  class Unsupported extends Error {}
  const unsupported = (what) => new Unsupported(`pyrun: not supported: ${what}`);

  // Native callables are JavaScript functions taking (args, kwargs-object-or-null).
  const native = (name, fn) => { fn.pyName = name; return fn; };
  const kwArg = (kw, name, dflt) => (kw && Object.prototype.hasOwnProperty.call(kw, name) ? kw[name] : dflt);

  // ------------------------------------------------------------------ numbers
  const isBool = (x) => typeof x === 'boolean';
  const isInt = (x) => typeof x === 'number' || typeof x === 'bigint' || typeof x === 'boolean';
  const isNum = (x) => isInt(x) || x instanceof PyFloat;
  const intVal = (x) => (typeof x === 'boolean' ? (x ? 1 : 0) : x);
  const normInt = (b) => (typeof b === 'bigint' && b >= -9007199254740991n && b <= 9007199254740991n ? Number(b) : b);
  const toNumber = (x) => (x instanceof PyFloat ? x.v : Number(intVal(x)));
  function intOp(op, a, b) {
    a = intVal(a); b = intVal(b);
    if (op === '**') {
      if (b < 0) return floatOp('**', a, b);
      if (b > 100000) throw unsupported('such a large power');
      return normInt(BigInt(a) ** BigInt(b));
    }
    if (typeof a === 'number' && typeof b === 'number') {
      let r;
      if (op === '+') r = a + b; else if (op === '-') r = a - b; else if (op === '*') r = a * b;
      else if (op === '%') { if (b === 0) throw pyErr('ZeroDivisionError', 'integer modulo by zero'); r = ((a % b) + b) % b; if (Object.is(r, -0)) r = 0; }
      else if (op === '//') { if (b === 0) throw pyErr('ZeroDivisionError', 'integer division or modulo by zero'); r = Math.floor(a / b); }
      else if (op === '|') return Number(BigInt(a) | BigInt(b));
      else if (op === '&') return Number(BigInt(a) & BigInt(b));
      if (Number.isSafeInteger(r)) return r;
    }
    const x = BigInt(a); const y = BigInt(b);
    if ((op === '%' || op === '//') && y === 0n) throw pyErr('ZeroDivisionError', 'integer division or modulo by zero');
    let r;
    if (op === '+') r = x + y; else if (op === '-') r = x - y; else if (op === '*') r = x * y;
    else if (op === '%') { r = x % y; if (r !== 0n && (r < 0n) !== (y < 0n)) r += y; }
    else if (op === '//') { r = x / y; if ((x % y !== 0n) && ((x < 0n) !== (y < 0n))) r -= 1n; }
    else if (op === '|') r = x | y; else if (op === '&') r = x & y;
    return normInt(r);
  }
  function floatOp(op, a, b) {
    const x = toNumber(a); const y = toNumber(b);
    if (op === '+') return new PyFloat(x + y);
    if (op === '-') return new PyFloat(x - y);
    if (op === '*') return new PyFloat(x * y);
    if (op === '**') {
      if (x === 0 && y < 0) throw pyErr('ZeroDivisionError', '0.0 cannot be raised to a negative power');
      return new PyFloat(x ** y);
    }
    if (y === 0 && (op === '/' || op === '%' || op === '//')) throw pyErr('ZeroDivisionError', 'float division by zero');
    if (op === '/') return new PyFloat(x / y);
    if (op === '%') { let r = x % y; if (r && (r < 0) !== (y < 0)) r += y; return new PyFloat(r); }
    if (op === '//') return new PyFloat(Math.floor(x / y));
    throw pyErr('TypeError', `unsupported operand type(s) for ${op}: 'float'`);
  }
  // repr(float): the shortest digits that read back the same, written the way Python writes them.
  function floatRepr(v) {
    if (Number.isNaN(v)) return 'nan';
    if (!Number.isFinite(v)) return v > 0 ? 'inf' : '-inf';
    if (v === 0) return Object.is(v, -0) ? '-0.0' : '0.0';
    const [mant, expS] = v.toExponential().split('e');
    const e = Number(expS);
    const neg = mant.startsWith('-');
    const digits = mant.replace('-', '').replace('.', '');
    let out;
    if (e >= -4 && e < 16) {
      if (e >= 0) {
        const intPart = digits.slice(0, e + 1).padEnd(e + 1, '0');
        const frac = digits.slice(e + 1);
        out = `${intPart}.${frac || '0'}`;
      } else out = `0.${'0'.repeat(-e - 1)}${digits}`;
    } else {
      const m = digits.length > 1 ? `${digits[0]}.${digits.slice(1)}` : digits;
      out = `${m}e${e < 0 ? '-' : '+'}${String(Math.abs(e)).padStart(2, '0')}`;
    }
    return (neg ? '-' : '') + out;
  }

  // ------------------------------------------------------------------ text (code points, like Python's str)
  const HAS_SURROGATE = /[\uD800-\uDFFF]/;
  const cps = (s) => (HAS_SURROGATE.test(s) ? Array.from(s) : null);
  const strLen = (s) => { const c = cps(s); return c ? c.length : s.length; };
  let TABLES = null; // set by createRuntime: character tables made from Python at build time
  const inRanges = (ranges, code) => {
    let lo = 0; let hi = ranges.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (code < ranges[mid][0]) hi = mid - 1; else if (code > ranges[mid][1]) lo = mid + 1; else return ranges[mid];
    }
    return null;
  };
  const isSpace = (ch) => inRanges(TABLES.space, ch.codePointAt(0)) !== null;
  function strStrip(s, chars, left, right) {
    const a = Array.from(s);
    const drop = chars === null || chars === undefined ? isSpace : ((set) => (ch) => set.has(ch))(new Set(Array.from(chars)));
    let i = 0; let j = a.length;
    if (left) while (i < j && drop(a[i])) i++;
    if (right) while (j > i && drop(a[j - 1])) j--;
    return a.slice(i, j).join('');
  }
  function strRepr(s) {
    const q = s.includes("'") && !s.includes('"') ? '"' : "'";
    let out = q;
    for (const ch of s) {
      const c = ch.codePointAt(0);
      if (ch === '\\') out += '\\\\';
      else if (ch === q) out += `\\${q}`;
      else if (ch === '\n') out += '\\n';
      else if (ch === '\r') out += '\\r';
      else if (ch === '\t') out += '\\t';
      else if (c < 0x20 || c === 0x7f) out += `\\x${c.toString(16).padStart(2, '0')}`;
      else if (c >= 0xd800 && c <= 0xdfff) out += `\\u${c.toString(16)}`;
      else out += ch;
    }
    return out + q;
  }
  const cmpStr = (a, b) => {
    if (!HAS_SURROGATE.test(a) && !HAS_SURROGATE.test(b)) return a < b ? -1 : a > b ? 1 : 0;
    const x = Array.from(a, (c) => c.codePointAt(0)); const y = Array.from(b, (c) => c.codePointAt(0));
    for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
    return x.length - y.length;
  };
  // UTF-8, as Python encodes str (a lone surrogate cannot be encoded).
  function utf8Encode(s) {
    if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s)) {
      throw pyErr('UnicodeEncodeError', "'utf-8' codec can't encode character: surrogates not allowed");
    }
    return new TextEncoder().encode(s);
  }

  // ------------------------------------------------------------------ hashing and equality
  let nextId = 1;
  const ids = new WeakMap();
  const idOf = (o) => { if (!ids.has(o)) ids.set(o, nextId++); return ids.get(o); };
  function hashKey(x) {
    if (typeof x === 'string') return `s${x}`;
    if (x === null) return 'N';
    if (typeof x === 'boolean') return x ? 'n1' : 'n0';
    if (typeof x === 'number') return `n${x}`;
    if (typeof x === 'bigint') return `n${x}`;
    if (x instanceof PyFloat) return Number.isInteger(x.v) ? `n${BigInt(x.v)}` : `f${x.v}`;
    if (x instanceof PyTuple) return `t(${x.map(hashKey).join(',')})`;
    if (x instanceof PyBytes) return `b${x.b.join(',')}`;
    if (x instanceof PyObject) {
      const h = lookup(x.cls, '__hash__');
      if (h) return `h${pyStr(call(bindIfMethod(x, h), []))}`;
      return `o${idOf(x)}`;
    }
    if (Array.isArray(x) || x instanceof PyDict || x instanceof PySet) throw pyErr('TypeError', `unhashable type: '${typeName(x)}'`);
    return `o${idOf(x)}`;
  }
  function eq(a, b) {
    if (a === b) return !(a instanceof PyFloat && Number.isNaN(a.v));
    if (isNum(a) && isNum(b)) {
      if (a instanceof PyFloat || b instanceof PyFloat) return toNumber(a) === toNumber(b);
      return intVal(a) == intVal(b); // eslint-disable-line eqeqeq -- BigInt and number compare by value
    }
    if (typeof a === 'string' || typeof b === 'string') return false;
    if (Array.isArray(a) && Array.isArray(b)) {
      if ((a instanceof PyTuple) !== (b instanceof PyTuple) || a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) if (!eq(a[i], b[i])) return false;
      return true;
    }
    if (a instanceof PyDict && b instanceof PyDict) {
      if (a.size !== b.size) return false;
      for (const [k, v] of a.entries()) if (!b.has(k) || !eq(v, b.get(k))) return false;
      return true;
    }
    if (a instanceof PySet && b instanceof PySet) return a.size === b.size && a.values().every((x) => b.has(x));
    if (a instanceof PyBytes && b instanceof PyBytes) return a.b.length === b.b.length && a.b.every((x, i) => x === b.b[i]);
    if (a instanceof PyObject) {
      const m = lookup(a.cls, '__eq__');
      if (m) return truthy(call(bindIfMethod(a, m), [b]));
    }
    return false;
  }
  function compare(a, b, op) { // < <= > >=
    let c;
    if (isNum(a) && isNum(b)) {
      if (a instanceof PyFloat || b instanceof PyFloat) {
        const x = toNumber(a); const y = toNumber(b);
        return op === '<' ? x < y : op === '<=' ? x <= y : op === '>' ? x > y : x >= y;
      }
      const x = intVal(a); const y = intVal(b);
      return op === '<' ? x < y : op === '<=' ? x <= y : op === '>' ? x > y : x >= y;
    }
    if (typeof a === 'string' && typeof b === 'string') c = cmpStr(a, b);
    else if (Array.isArray(a) && Array.isArray(b) && (a instanceof PyTuple) === (b instanceof PyTuple)) {
      let i = 0;
      while (i < a.length && i < b.length && eq(a[i], b[i])) i++;
      if (i < a.length && i < b.length) return compare(a[i], b[i], op);
      c = a.length - b.length;
    } else if (a instanceof PyObject) {
      const name = { '<': '__lt__', '<=': '__le__', '>': '__gt__', '>=': '__ge__' }[op];
      const m = lookup(a.cls, name);
      if (m) return truthy(call(bindIfMethod(a, m), [b]));
      throw pyErr('TypeError', `'${op}' not supported for ${typeName(a)}`);
    } else throw pyErr('TypeError', `'${op}' not supported between instances of '${typeName(a)}' and '${typeName(b)}'`);
    return op === '<' ? c < 0 : op === '<=' ? c <= 0 : op === '>' ? c > 0 : c >= 0;
  }
  function truthy(x) {
    if (x === null || x === false) return false;
    if (x === true) return true;
    if (typeof x === 'number') return x !== 0;
    if (typeof x === 'bigint') return x !== 0n;
    if (typeof x === 'string') return x.length > 0;
    if (x instanceof PyFloat) return x.v !== 0;
    if (Array.isArray(x)) return x.length > 0;
    if (x instanceof PyDict || x instanceof PySet) return x.size > 0;
    if (x instanceof PyBytes) return x.b.length > 0;
    if (x instanceof PyObject) {
      const b = lookup(x.cls, '__bool__');
      if (b) return truthy(call(bindIfMethod(x, b), []));
      const l = lookup(x.cls, '__len__');
      if (l) return truthy(call(bindIfMethod(x, l), []));
    }
    return true;
  }
  function typeName(x) {
    if (x === null) return 'NoneType';
    if (typeof x === 'boolean') return 'bool';
    if (typeof x === 'number' || typeof x === 'bigint') return 'int';
    if (typeof x === 'string') return 'str';
    if (x instanceof PyFloat) return 'float';
    if (x instanceof PyTuple) return 'tuple';
    if (Array.isArray(x)) return 'list';
    if (x instanceof PyDict) return 'dict';
    if (x instanceof PySet) return 'set';
    if (x instanceof PyBytes) return 'bytes';
    if (x instanceof PyObject) return x.cls.name;
    if (x instanceof PyClass) return 'type';
    if (x instanceof PyModule) return 'module';
    return 'function';
  }

  // ------------------------------------------------------------------ str() and repr()
  function pyStr(x) {
    if (typeof x === 'string') return x;
    if (x instanceof PyObject) {
      const m = lookup(x.cls, '__str__') || lookup(x.cls, '__repr__');
      if (m) return call(bindIfMethod(x, m), []);
      return `<${x.cls.name} object>`;
    }
    return pyRepr(x);
  }
  function pyRepr(x) {
    if (x === null) return 'None';
    if (x === true) return 'True';
    if (x === false) return 'False';
    if (typeof x === 'number' || typeof x === 'bigint') return String(x);
    if (typeof x === 'string') return strRepr(x);
    if (x instanceof PyFloat) return floatRepr(x.v);
    if (x instanceof PyTuple) return x.length === 1 ? `(${pyRepr(x[0])},)` : `(${x.map(pyRepr).join(', ')})`;
    if (Array.isArray(x)) return `[${x.map(pyRepr).join(', ')}]`;
    if (x instanceof PyDict) return `{${x.entries().map(([k, v]) => `${pyRepr(k)}: ${pyRepr(v)}`).join(', ')}}`;
    if (x instanceof PySet) return x.size ? `{${x.values().map(pyRepr).join(', ')}}` : 'set()';
    if (x instanceof PyBytes) {
      let s = "b'";
      for (const c of x.b) {
        if (c === 0x5c) s += '\\\\'; else if (c === 0x27) s += "\\'"; else if (c === 10) s += '\\n'; else if (c === 13) s += '\\r';
        else if (c === 9) s += '\\t'; else if (c < 0x20 || c >= 0x7f) s += `\\x${c.toString(16).padStart(2, '0')}`; else s += String.fromCharCode(c);
      }
      return `${s}'`;
    }
    if (x instanceof PyObject) {
      const m = lookup(x.cls, '__repr__');
      if (m) return call(bindIfMethod(x, m), []);
      return `<${x.cls.name} object>`;
    }
    if (x instanceof PyClass) return `<class '${x.name}'>`;
    if (x instanceof PyModule) return `<module '${x.name}'>`;
    return `<function ${x.name || x.pyName || ''}>`;
  }

  // ------------------------------------------------------------------ classes, attributes and calls
  function lookup(cls, name) {
    for (const c of cls.mro()) if (c.dict.has(name)) return c.dict.get(name);
    return undefined;
  }
  const isMethodLike = (v) => v instanceof PyFunction || (typeof v === 'function' && !v.isStatic);
  const bindIfMethod = (self, v) => (isMethodLike(v) ? new BoundMethod(self, v) : v);
  const NO_DEFAULT = Symbol('no default');
  function getattr(obj, name, dflt = NO_DEFAULT) {
    let v;
    if (obj instanceof PyObject) {
      if (obj.d.has(name)) return obj.d.get(name);
      if (name === '__class__') return obj.cls;
      v = lookup(obj.cls, name);
      if (v instanceof Property) return v.get(obj);
      if (v !== undefined) return bindIfMethod(obj, v);
    } else if (obj instanceof PyModule) {
      if (obj.d.has(name)) return obj.d.get(name);
    } else if (obj instanceof PyClass) {
      if (name === '__name__') return obj.name;
      v = lookup(obj, name);
      if (v !== undefined) return v;
    } else if (obj instanceof PySuper) {
      for (const c of obj.cls.mro().slice(1)) {
        if (c.dict.has(name)) { v = c.dict.get(name); return v instanceof Property ? v.get(obj.self) : bindIfMethod(obj.self, v); }
      }
    } else {
      const table = methodTable(obj);
      if (table && Object.prototype.hasOwnProperty.call(table, name)) {
        const fn = table[name];
        return native(name, (args, kw) => fn(obj, args, kw));
      }
    }
    if (dflt !== NO_DEFAULT) return dflt;
    throw pyErr('AttributeError', `'${typeName(obj)}' object has no attribute '${name}'`);
  }
  function setattr(obj, name, value) {
    if (obj instanceof PyObject) obj.d.set(name, value);
    else if (obj instanceof PyModule) obj.d.set(name, value);
    else if (obj instanceof PyClass) obj.dict.set(name, value);
    else throw pyErr('AttributeError', `cannot set '${name}' on '${typeName(obj)}'`);
  }
  function call(f, args, kw = null) {
    if (typeof f === 'function') return f(args, kw);
    if (f instanceof PyFunction) return callFunction(f, args, kw);
    if (f instanceof BoundMethod) return call(f.fn, [f.self, ...args], kw);
    if (f instanceof PyClass) {
      if (f.make) return f.make(args, kw, f);
      for (const c of f.mro()) if (c.make) return c.make(args, kw, f); // a Python subclass of a builtin type
      const obj = new PyObject(f);
      const init = lookup(f, '__init__');
      if (init) call(new BoundMethod(obj, init), args, kw);
      return obj;
    }
    if (f instanceof PyObject) {
      const m = lookup(f.cls, '__call__');
      if (m) return call(new BoundMethod(f, m), args, kw);
    }
    throw pyErr('TypeError', `'${typeName(f)}' object is not callable`);
  }
  function isinstance(x, cls) {
    if (cls instanceof PyTuple) return cls.some((c) => isinstance(x, c));
    if (!(cls instanceof PyClass)) throw pyErr('TypeError', 'isinstance() arg 2 must be a type');
    if (cls.check) return cls.check(x);
    return x instanceof PyObject && x.cls.mro().includes(cls);
  }

  // ------------------------------------------------------------------ iteration
  function* iterDictKeys(d) { for (const k of d.keys()) yield k; }
  function pyIter(x) {
    if (typeof x === 'string') return x[Symbol.iterator]();
    if (Array.isArray(x)) return Array.from(x)[Symbol.iterator]();
    if (x instanceof PyDict) return iterDictKeys(x);
    if (x instanceof PySet) return x.values()[Symbol.iterator]();
    if (x instanceof PyBytes) return Array.from(x.b)[Symbol.iterator]();
    if (x instanceof PyGen) return x.it;
    if (x instanceof PyObject) {
      const m = lookup(x.cls, '__iter__');
      if (m) return pyIter(call(new BoundMethod(x, m), []));
    }
    throw pyErr('TypeError', `'${typeName(x)}' object is not iterable`);
  }
  const toArray = (x) => Array.from({ [Symbol.iterator]: () => pyIter(x) });
  function contains(container, x) {
    if (typeof container === 'string') {
      if (typeof x !== 'string') throw pyErr('TypeError', "'in <string>' requires string as left operand");
      return container.includes(x);
    }
    if (container instanceof PyDict || container instanceof PySet) return container.has(x);
    if (container instanceof PyObject) {
      const m = lookup(container.cls, '__contains__');
      if (m) return truthy(call(new BoundMethod(container, m), [x]));
    }
    for (const y of { [Symbol.iterator]: () => pyIter(container) }) if (eq(y, x)) return true;
    return false;
  }

  // ------------------------------------------------------------------ errors
  let BUILTINS = null; // name → value, made once
  function pyErr(name, msg) {
    const cls = BUILTINS.get(name);
    return new PyRaise(call(cls, msg === undefined ? [] : [msg]));
  }
  // A JavaScript failure inside the interpreter becomes the matching Python exception where Python has one.
  function asPython(e) {
    if (e instanceof PyRaise) return e;
    if (e instanceof RangeError && /call stack/i.test(e.message)) return pyErr('RecursionError', 'maximum recursion depth exceeded');
    return null;
  }

  // ------------------------------------------------------------------ methods of builtin types
  function sliceBounds(len, lower, upper) {
    const norm = (v, d) => {
      if (v === null || v === undefined) return d;
      let n = Number(intVal(v));
      if (n < 0) n += len;
      return Math.min(Math.max(n, 0), len);
    };
    return [norm(lower, 0), norm(upper, len)];
  }
  function index(len, i, kind = 'list') {
    if (!isInt(i)) throw pyErr('TypeError', `${kind} indices must be integers`);
    let n = Number(intVal(i));
    if (n < 0) n += len;
    if (n < 0 || n >= len) throw pyErr('IndexError', `${kind} index out of range`);
    return n;
  }
  const startsOrEnds = (test) => (s, args) => {
    const what = args[0];
    const opts = what instanceof PyTuple ? Array.from(what) : [what];
    for (const p of opts) if (typeof p !== 'string') throw pyErr('TypeError', 'startswith first arg must be str or a tuple of str');
    if (args.length > 1) throw unsupported('startswith/endswith with start or end');
    return opts.some((p) => test(s, p));
  };
  function splitWhitespace(s, max) {
    const out = []; let cur = null; let n = 0;
    const a = Array.from(s);
    for (let i = 0; i < a.length; i++) {
      const ch = a[i];
      if (max >= 0 && n >= max && cur === null && !isSpace(ch)) { out.push(strStrip(a.slice(i).join(''), null, false, true)); return out; }
      if (isSpace(ch)) { if (cur !== null) { out.push(cur); cur = null; n++; } } else cur = (cur || '') + ch;
    }
    if (cur !== null) out.push(cur);
    return out;
  }
  const STR = {
    strip: (s, a) => strStrip(s, a[0], true, true),
    lstrip: (s, a) => strStrip(s, a[0], true, false),
    rstrip: (s, a) => strStrip(s, a[0], false, true),
    lower: (s) => s.toLowerCase(),
    upper: (s) => s.toUpperCase(),
    startswith: startsOrEnds((s, p) => s.startsWith(p)),
    endswith: startsOrEnds((s, p) => s.endsWith(p)),
    split(s, a, kw) {
      const sep = a.length > 0 ? a[0] : kwArg(kw, 'sep', null);
      const max = Number(intVal(a.length > 1 ? a[1] : kwArg(kw, 'maxsplit', -1)));
      if (sep === null) return splitWhitespace(s, max);
      if (sep === '') throw pyErr('ValueError', 'empty separator');
      const parts = s.split(sep);
      if (max < 0 || parts.length <= max + 1) return parts;
      return [...parts.slice(0, max), parts.slice(max).join(sep)];
    },
    partition(s, a) {
      const i = s.indexOf(a[0]);
      return i < 0 ? tup([s, '', '']) : tup([s.slice(0, i), a[0], s.slice(i + a[0].length)]);
    },
    find(s, a) {
      if (a.length > 1) throw unsupported('str.find with start');
      const i = s.indexOf(a[0]);
      return i < 0 ? -1 : strLen(s.slice(0, i));
    },
    replace(s, a) {
      if (a.length > 2) throw unsupported('str.replace with count');
      return s.split(a[0]).join(a[1]);
    },
    join(s, a) {
      const items = toArray(a[0]);
      items.forEach((x) => { if (typeof x !== 'string') throw pyErr('TypeError', 'sequence item: expected str instance'); });
      return items.join(s);
    },
    isdigit: (s) => s.length > 0 && Array.from(s).every((ch) => inRanges(TABLES.isdigit, ch.codePointAt(0)) !== null),
    isspace: (s) => s.length > 0 && Array.from(s).every(isSpace),
    encode(s, a, kw) {
      const enc = String(a.length ? a[0] : kwArg(kw, 'encoding', 'utf-8')).toLowerCase().replace('_', '-');
      if (enc !== 'utf-8' && enc !== 'utf8') throw unsupported(`str.encode(${enc})`);
      return new PyBytes(utf8Encode(s));
    },
  };
  const LIST = {
    append: (l, a) => { l.push(a[0]); return null; },
    extend: (l, a) => { for (const x of toArray(a[0])) l.push(x); return null; },
    insert: (l, a) => { const [i] = sliceBounds(l.length, a[0], null); l.splice(i, 0, a[1]); return null; },
    pop: (l, a) => { const i = index(l.length, a.length ? a[0] : -1); return l.splice(i, 1)[0]; },
    index: (l, a) => { const i = l.findIndex((x) => eq(x, a[0])); if (i < 0) throw pyErr('ValueError', `${pyRepr(a[0])} is not in list`); return i; },
    count: (l, a) => l.filter((x) => eq(x, a[0])).length,
    remove: (l, a) => { l.splice(LIST.index(l, a), 1); return null; },
    copy: (l) => Array.from(l),
  };
  const TUPLE = { index: LIST.index, count: LIST.count };
  const DICT = {
    get: (d, a) => d.get(a[0], a.length > 1 ? a[1] : null),
    items: (d) => d.entries().map(([k, v]) => tup([k, v])),
    keys: (d) => d.keys(),
    values: (d) => d.entries().map((e) => e[1]),
    update(d, a, kw) {
      if (a.length) {
        const src = a[0];
        if (src instanceof PyDict) for (const [k, v] of src.entries()) d.set(k, v);
        else for (const pair of toArray(src)) { const [k, v] = toArray(pair); d.set(k, v); }
      }
      if (kw) for (const [k, v] of Object.entries(kw)) d.set(k, v);
      return null;
    },
    pop(d, a) {
      if (d.has(a[0])) { const v = d.get(a[0]); d.del(a[0]); return v; }
      if (a.length > 1) return a[1];
      throw pyErr('KeyError', a[0]);
    },
    popitem(d, a, kw) { // dict and OrderedDict (last=False takes the oldest)
      const last = truthy(kwArg(kw, 'last', a.length ? a[0] : true));
      if (!d.size) throw pyErr('KeyError', 'popitem(): dictionary is empty');
      const e = last ? d.entries()[d.size - 1] : d.entries()[0];
      d.del(e[0]);
      return tup(e);
    },
    setdefault(d, a) { if (!d.has(a[0])) d.set(a[0], a.length > 1 ? a[1] : null); return d.get(a[0]); },
    copy(d) { const c = new PyDict(); for (const [k, v] of d.entries()) c.set(k, v); return c; },
  };
  const SET = {
    add: (s, a) => { s.add(a[0]); return null; },
    update: (s, a) => { for (const it of a) for (const x of toArray(it)) s.add(x); return null; },
    union: (s, a) => { const r = new PySet(s.values()); for (const it of a) for (const x of toArray(it)) r.add(x); return r; },
    difference: (s, a) => new PySet(s.values().filter((x) => !a.some((it) => toArray(it).some((y) => eq(x, y))))),
    discard: (s, a) => { s.m.delete(hashKey(a[0])); return null; },
    remove: (s, a) => { if (!s.has(a[0])) throw pyErr('KeyError', a[0]); s.m.delete(hashKey(a[0])); return null; },
    copy: (s) => new PySet(s.values()),
  };
  const bytesStarts = (test) => (s, a) => {
    const opts = a[0] instanceof PyTuple ? Array.from(a[0]) : [a[0]];
    return opts.some((p) => { if (!(p instanceof PyBytes)) throw pyErr('TypeError', 'expected bytes'); return test(s.b, p.b); });
  };
  const BYTES = {
    startswith: bytesStarts((b, p) => p.length <= b.length && p.every((x, i) => b[i] === x)),
    endswith: bytesStarts((b, p) => p.length <= b.length && p.every((x, i) => b[b.length - p.length + i] === x)),
    decode(s, a, kw) {
      const enc = a.length ? a[0] : kwArg(kw, 'encoding', 'utf-8');
      const errors = a.length > 1 ? a[1] : kwArg(kw, 'errors', 'strict');
      return api.decode(s.b, enc, errors);
    },
  };
  function methodTable(x) {
    if (typeof x === 'string') return STR;
    if (x instanceof PyTuple) return TUPLE;
    if (Array.isArray(x)) return LIST;
    if (x instanceof PyDict) return DICT;
    if (x instanceof PySet) return SET;
    if (x instanceof PyBytes) return BYTES;
    if (x instanceof PyGen) return { __next__: (g) => nextOf(g) };
    return null;
  }
  function nextOf(g, dflt = NO_DEFAULT) {
    const r = (g instanceof PyGen ? g.it : pyIter(g)).next();
    if (!r.done) return r.value;
    if (dflt !== NO_DEFAULT) return dflt;
    throw pyErr('StopIteration');
  }

  // ------------------------------------------------------------------ operators
  function binop(op, a, b) {
    if (isNum(a) && isNum(b)) {
      if (op === '/') {
        if (!(a instanceof PyFloat) && !(b instanceof PyFloat) && toNumber(b) === 0) throw pyErr('ZeroDivisionError', 'division by zero');
        return floatOp('/', a, b);
      }
      if (a instanceof PyFloat || b instanceof PyFloat) return floatOp(op, a, b);
      return intOp(op, a, b);
    }
    if (op === '+') {
      if (typeof a === 'string' && typeof b === 'string') return a + b;
      if (a instanceof PyTuple && b instanceof PyTuple) return tup([...a, ...b]);
      if (Array.isArray(a) && Array.isArray(b) && !(a instanceof PyTuple) && !(b instanceof PyTuple)) return [...a, ...b];
      if (a instanceof PyBytes && b instanceof PyBytes) { const r = new Uint8Array(a.b.length + b.b.length); r.set(a.b); r.set(b.b, a.b.length); return new PyBytes(r); }
    }
    if (op === '*' && isInt(b)) {
      const n = Math.max(0, Number(intVal(b)));
      if (typeof a === 'string') return a.repeat(n);
      if (Array.isArray(a)) { const r = []; for (let i = 0; i < n; i++) r.push(...a); return a instanceof PyTuple ? tup(r) : r; }
    }
    if (a instanceof PySet && b instanceof PySet) {
      if (op === '-') return new PySet(a.values().filter((x) => !b.has(x)));
      if (op === '|') return new PySet([...a.values(), ...b.values()]);
      if (op === '&') return new PySet(a.values().filter((x) => b.has(x)));
    }
    if (a instanceof PyObject) {
      const name = { '+': '__add__', '-': '__sub__', '*': '__mul__', '/': '__truediv__', '%': '__mod__', '|': '__or__' }[op];
      const m = lookup(a.cls, name);
      if (m) return call(new BoundMethod(a, m), [b]);
    }
    throw pyErr('TypeError', `unsupported operand type(s) for ${op}: '${typeName(a)}' and '${typeName(b)}'`);
  }
  function getitem(x, key) {
    if (key instanceof PySlice) {
      if (key.step !== null) throw unsupported('slices with a step');
      if (typeof x === 'string') {
        const c = cps(x);
        const [i, j] = sliceBounds(c ? c.length : x.length, key.lower, key.upper);
        return c ? c.slice(i, j).join('') : x.slice(i, j);
      }
      if (Array.isArray(x)) { const [i, j] = sliceBounds(x.length, key.lower, key.upper); const r = Array.from(x).slice(i, j); return x instanceof PyTuple ? tup(r) : r; }
      if (x instanceof PyBytes) { const [i, j] = sliceBounds(x.b.length, key.lower, key.upper); return new PyBytes(x.b.slice(i, j)); }
    } else {
      if (x instanceof PyDict) {
        if (!x.has(key)) throw pyErr('KeyError', key);
        return x.get(key);
      }
      if (Array.isArray(x)) return x[index(x.length, key, x instanceof PyTuple ? 'tuple' : 'list')];
      if (typeof x === 'string') { const c = cps(x) || x; return c[index(c.length, key, 'string')]; }
      if (x instanceof PyBytes) return x.b[index(x.b.length, key, 'index')];
    }
    if (x instanceof PyObject) {
      const m = lookup(x.cls, '__getitem__');
      if (m) return call(new BoundMethod(x, m), [key]);
    }
    throw pyErr('TypeError', `'${typeName(x)}' object is not subscriptable`);
  }
  function setitem(x, key, value) {
    if (x instanceof PyDict) { x.set(key, value); return; }
    if (Array.isArray(x) && !(x instanceof PyTuple)) { x[index(x.length, key)] = value; return; }
    throw pyErr('TypeError', `'${typeName(x)}' object does not support item assignment`);
  }
  class PySlice { constructor(lower, upper, step) { Object.assign(this, { lower, upper, step }); } }

  // ------------------------------------------------------------------ the evaluator
  // A frame: {scope: Scope|null (module level), mod, fn (the PyFunction running, for super()), isClass, handling}
  class Scope { constructor(parent) { this.v = new Map(); this.p = parent; } }
  const BREAK = { s: 'break' };
  const CONTINUE = { s: 'continue' };

  function lookupName(f, name) {
    for (let s = f.scope; s; s = s.p) if (s.v.has(name)) return s.v.get(name);
    if (f.mod.d.has(name)) return f.mod.d.get(name);
    if (BUILTINS.has(name)) return BUILTINS.get(name);
    throw pyErr('NameError', `name '${name}' is not defined`);
  }
  function bind(f, name, value) { if (f.scope) f.scope.v.set(name, value); else f.mod.d.set(name, value); }

  function assign(f, target, value) {
    switch (target._) {
      case 'Name': bind(f, target.id, value); return;
      case 'Attribute': setattr(evaluate(target.value, f), target.attr, value); return;
      case 'Subscript': setitem(evaluate(target.value, f), evaluate(target.slice, f), value); return;
      case 'Tuple': case 'List': {
        const items = toArray(value);
        if (items.length !== target.elts.length) {
          throw pyErr('ValueError', items.length > target.elts.length ? `too many values to unpack (expected ${target.elts.length})`
            : `not enough values to unpack (expected ${target.elts.length}, got ${items.length})`);
        }
        target.elts.forEach((t, i) => assign(f, t, items[i]));
        return;
      }
      default: throw unsupported(`assignment to ${target._}`);
    }
  }

  const BINOPS = { Add: '+', Sub: '-', Mult: '*', Div: '/', Mod: '%', FloorDiv: '//', Pow: '**', BitOr: '|', BitAnd: '&' };

  function constant(node) {
    switch (node.k) {
      case 'none': return null;
      case 'bool': case 'str': case 'int': return node.v;
      case 'bigint': return normInt(BigInt(node.v));
      case 'float': return new PyFloat(node.v === 'nan' ? NaN : node.v === 'inf' ? Infinity : node.v === '-inf' ? -Infinity : Number(node.v));
      case 'bytes': return new PyBytes(Uint8Array.from(node.v));
      default: throw unsupported(`constant of kind ${node.k}`);
    }
  }

  function evalArgs(nodeArgs, keywords, f) {
    const args = [];
    for (const a of nodeArgs || []) {
      if (a._ === 'Starred') args.push(...toArray(evaluate(a.value, f)));
      else args.push(evaluate(a, f));
    }
    let kw = null;
    for (const k of keywords || []) {
      if (!k.arg) {
        const d = evaluate(k.value, f);
        kw = kw || Object.create(null);
        for (const [kk, vv] of d.entries()) kw[kk] = vv;
      } else { kw = kw || Object.create(null); kw[k.arg] = evaluate(k.value, f); }
    }
    return [args, kw];
  }

  // Comprehensions run in their own scope, lazily, like Python's.
  function* comprehension(gens, i, f, yieldValue, firstIter) {
    const g = gens[i];
    if (g.is_async) throw unsupported('async comprehensions');
    const source = i === 0 ? firstIter : evaluate(g.iter, f);
    for (const item of { [Symbol.iterator]: () => pyIter(source) }) {
      assign(f, g.target, item);
      if (!(g.ifs || []).every((c) => truthy(evaluate(c, f)))) continue;
      if (i + 1 < gens.length) yield* comprehension(gens, i + 1, f, yieldValue);
      else yield yieldValue(f);
    }
  }
  function comprehend(node, f) {
    const inner = { ...f, scope: new Scope(f.scope), isClass: false };
    const first = evaluate(node.generators[0].iter, f); // evaluated at once, in the enclosing scope
    if (node._ === 'DictComp') {
      const d = new PyDict();
      for (const [k, v] of comprehension(node.generators, 0, inner, (fr) => [evaluate(node.key, fr), evaluate(node.value, fr)], first)) d.set(k, v);
      return d;
    }
    const it = comprehension(node.generators, 0, inner, (fr) => evaluate(node.elt, fr), first);
    if (node._ === 'GeneratorExp') return new PyGen(it);
    if (node._ === 'SetComp') return new PySet(it);
    return Array.from(it);
  }

  function makeFunction(node, f) {
    const a = node.args;
    if ((a.posonlyargs || []).length) throw unsupported('positional-only parameters');
    if ((node.decorator_list || []).length) throw unsupported(`decorators (function ${node.name})`);
    const defaults = (a.defaults || []).map((d) => evaluate(d, f));
    const kwDefaults = (a.kw_defaults || []).map((d) => (d === null ? NO_DEFAULT : evaluate(d, f)));
    const closure = f.isClass ? f.scope.p : f.scope;
    return new PyFunction(node.name || '<lambda>', node, closure, f.mod, defaults, kwDefaults);
  }

  function callFunction(fn, args, kw) {
    const a = fn.node.args;
    const scope = new Scope(fn.closure);
    const params = (a.args || []).map((p) => p.arg);
    const nDefaults = fn.defaults.length;
    for (let i = 0; i < params.length; i++) {
      if (i < args.length) scope.v.set(params[i], args[i]);
      else if (kw && Object.prototype.hasOwnProperty.call(kw, params[i])) scope.v.set(params[i], kw[params[i]]);
      else if (i >= params.length - nDefaults) scope.v.set(params[i], fn.defaults[i - (params.length - nDefaults)]);
      else throw pyErr('TypeError', `${fn.name}() missing required argument: '${params[i]}'`);
      if (i < args.length && kw && Object.prototype.hasOwnProperty.call(kw, params[i])) {
        throw pyErr('TypeError', `${fn.name}() got multiple values for argument '${params[i]}'`);
      }
    }
    if (args.length > params.length) {
      if (!a.vararg) throw pyErr('TypeError', `${fn.name}() takes ${params.length} positional arguments but ${args.length} were given`);
    }
    if (a.vararg) scope.v.set(a.vararg.arg, tup(args.slice(params.length)));
    (a.kwonlyargs || []).forEach((p, i) => {
      if (kw && Object.prototype.hasOwnProperty.call(kw, p.arg)) scope.v.set(p.arg, kw[p.arg]);
      else if (fn.kwDefaults[i] !== NO_DEFAULT) scope.v.set(p.arg, fn.kwDefaults[i]);
      else throw pyErr('TypeError', `${fn.name}() missing required keyword argument: '${p.arg}'`);
    });
    const known = new Set([...params, ...(a.kwonlyargs || []).map((p) => p.arg)]);
    const extra = kw ? Object.keys(kw).filter((k) => !known.has(k)) : [];
    if (a.kwarg) { const d = new PyDict(); extra.forEach((k) => d.set(k, kw[k])); scope.v.set(a.kwarg.arg, d); }
    else if (extra.length) throw pyErr('TypeError', `${fn.name}() got an unexpected keyword argument '${extra[0]}'`);
    const frame = { scope, mod: fn.mod, fn, isClass: false, handling: null };
    if (fn.node._ === 'Lambda') return evaluate(fn.node.body, frame);
    const r = execBlock(fn.node.body, frame);
    return r && r.ret !== undefined ? r.ret : null;
  }

  function evaluate(node, f) {
    switch (node._) {
      case 'Constant': return constant(node);
      case 'Name': return lookupName(f, node.id);
      case 'Attribute': return getattr(evaluate(node.value, f), node.attr);
      case 'Subscript': return getitem(evaluate(node.value, f), evaluate(node.slice, f));
      case 'Slice': return new PySlice(node.lower ? evaluate(node.lower, f) : null, node.upper ? evaluate(node.upper, f) : null, node.step ? evaluate(node.step, f) : null);
      case 'Call': {
        if (node.func._ === 'Name' && node.func.id === 'super' && !(node.args || []).length) {
          if (!f.fn || !f.fn.cls) throw pyErr('RuntimeError', 'super(): no class');
          const first = (f.fn.node.args.args || [])[0];
          return new PySuper(f.fn.cls, f.scope.v.get(first.arg));
        }
        const fn = evaluate(node.func, f);
        const [args, kw] = evalArgs(node.args, node.keywords, f);
        return call(fn, args, kw);
      }
      case 'BinOp': {
        const op = BINOPS[node.op._];
        if (!op) throw unsupported(`operator ${node.op._}`);
        return binop(op, evaluate(node.left, f), evaluate(node.right, f));
      }
      case 'UnaryOp': {
        const v = evaluate(node.operand, f);
        if (node.op._ === 'Not') return !truthy(v);
        if (node.op._ === 'USub') {
          if (v instanceof PyFloat) return new PyFloat(-v.v);
          if (isInt(v)) return intOp('-', 0, v);
        }
        if (node.op._ === 'UAdd' && isNum(v)) return isBool(v) ? intVal(v) : v;
        throw unsupported(`unary ${node.op._} on ${typeName(v)}`);
      }
      case 'BoolOp': {
        let v;
        for (const n of node.values) {
          v = evaluate(n, f);
          if (node.op._ === 'And' ? !truthy(v) : truthy(v)) return v;
        }
        return v;
      }
      case 'Compare': {
        let left = evaluate(node.left, f);
        for (let i = 0; i < node.ops.length; i++) {
          const right = evaluate(node.comparators[i], f);
          let ok;
          switch (node.ops[i]._) {
            case 'Eq': ok = eq(left, right); break;
            case 'NotEq': ok = !eq(left, right); break;
            case 'Lt': ok = compare(left, right, '<'); break;
            case 'LtE': ok = compare(left, right, '<='); break;
            case 'Gt': ok = compare(left, right, '>'); break;
            case 'GtE': ok = compare(left, right, '>='); break;
            case 'Is': ok = left === right; break;
            case 'IsNot': ok = left !== right; break;
            case 'In': ok = contains(right, left); break;
            case 'NotIn': ok = !contains(right, left); break;
            default: throw unsupported(`comparison ${node.ops[i]._}`);
          }
          if (!ok) return false;
          left = right;
        }
        return true;
      }
      case 'IfExp': return truthy(evaluate(node.test, f)) ? evaluate(node.body, f) : evaluate(node.orelse, f);
      case 'List': return (node.elts || []).flatMap((e) => (e._ === 'Starred' ? toArray(evaluate(e.value, f)) : [evaluate(e, f)]));
      case 'Tuple': return tup((node.elts || []).flatMap((e) => (e._ === 'Starred' ? toArray(evaluate(e.value, f)) : [evaluate(e, f)])));
      case 'Set': return new PySet((node.elts || []).map((e) => evaluate(e, f)));
      case 'Dict': {
        const d = new PyDict();
        (node.keys || []).forEach((k, i) => {
          if (k === null) { for (const [kk, vv] of evaluate(node.values[i], f).entries()) d.set(kk, vv); } else d.set(evaluate(k, f), evaluate(node.values[i], f));
        });
        return d;
      }
      case 'ListComp': case 'SetComp': case 'GeneratorExp': case 'DictComp': return comprehend(node, f);
      case 'Lambda': return makeFunction(node, f);
      case 'JoinedStr': return (node.values || []).map((v) => (v._ === 'Constant' ? v.v : evaluate(v, f))).join('');
      case 'FormattedValue': {
        if (node.format_spec) throw unsupported('format specifications in f-strings');
        const v = evaluate(node.value, f);
        if (node.conversion === 114) return pyRepr(v);
        if (node.conversion === -1 || node.conversion === 115 || node.conversion === undefined) return pyStr(v);
        throw unsupported('f-string conversion !a');
      }
      default: throw unsupported(`expression ${node._}`);
    }
  }

  // Runs statements; returns undefined, BREAK, CONTINUE or {ret: value}.
  function execBlock(stmts, f) {
    for (const s of stmts || []) {
      const r = execute(s, f);
      if (r !== undefined) return r;
    }
    return undefined;
  }

  function execute(node, f) {
    switch (node._) {
      case 'Expr': evaluate(node.value, f); return undefined;
      case 'Pass': return undefined;
      case 'Assign': { const v = evaluate(node.value, f); for (const t of node.targets) assign(f, t, v); return undefined; }
      case 'AnnAssign': if (node.value) assign(f, node.target, evaluate(node.value, f)); return undefined;
      case 'AugAssign': {
        const op = BINOPS[node.op._];
        if (!op || node.target._ !== 'Name') throw unsupported('this augmented assignment');
        bind(f, node.target.id, binop(op, lookupName(f, node.target.id), evaluate(node.value, f)));
        return undefined;
      }
      case 'Return': return { ret: node.value ? evaluate(node.value, f) : null };
      case 'If': return truthy(evaluate(node.test, f)) ? execBlock(node.body, f) : execBlock(node.orelse, f);
      case 'While': {
        while (truthy(evaluate(node.test, f))) {
          const r = execBlock(node.body, f);
          if (r === BREAK) return undefined;
          if (r !== undefined && r !== CONTINUE) return r;
        }
        return execBlock(node.orelse, f);
      }
      case 'For': {
        if (node.type_comment) throw unsupported('type comments');
        for (const item of { [Symbol.iterator]: () => pyIter(evaluate(node.iter, f)) }) {
          assign(f, node.target, item);
          const r = execBlock(node.body, f);
          if (r === BREAK) return undefined;
          if (r !== undefined && r !== CONTINUE) return r;
        }
        return execBlock(node.orelse, f);
      }
      case 'Break': return BREAK;
      case 'Continue': return CONTINUE;
      case 'FunctionDef': bind(f, node.name, makeFunction(node, f)); return undefined;
      case 'ClassDef': {
        if ((node.decorator_list || []).length || (node.keywords || []).length) throw unsupported(`class ${node.name} with decorators or keywords`);
        const bases = (node.bases || []).map((b) => evaluate(b, f));
        const ns = new Scope(f.scope);
        execBlock(node.body, { ...f, scope: ns, isClass: true });
        const cls = new PyClass(node.name, bases.length ? bases : [BUILTINS.get('object')], ns.v);
        for (const v of ns.v.values()) if (v instanceof PyFunction && !v.cls) v.cls = cls;
        bind(f, node.name, cls);
        return undefined;
      }
      case 'Raise': {
        if (!node.exc) {
          if (!f.handling) throw pyErr('RuntimeError', 'No active exception to reraise');
          throw f.handling;
        }
        let exc = evaluate(node.exc, f);
        if (exc instanceof PyClass) exc = call(exc, []);
        if (node.cause) setattr(exc, '__cause__', evaluate(node.cause, f));
        throw new PyRaise(exc);
      }
      case 'Try': {
        let result;
        let failed = false;
        try {
          result = execBlock(node.body, f);
        } catch (e) {
          const pe = asPython(e);
          if (!pe) throw e;
          failed = true;
          let handled = false;
          for (const h of node.handlers || []) {
            if (h.type && !isinstance(pe.exc, evaluate(h.type, f))) continue;
            handled = true;
            if (h.name) bind(f, h.name, pe.exc);
            const before = f.handling;
            f.handling = pe;
            try {
              result = execBlock(h.body, f);
            } finally {
              f.handling = before;
              if (h.name) { if (f.scope) f.scope.v.delete(h.name); else f.mod.d.delete(h.name); }
              if (node.finalbody) { const r = execBlock(node.finalbody, f); if (r !== undefined) result = r; } // eslint-disable-line no-unsafe-finally
            }
            return result;
          }
          if (!handled) {
            if (node.finalbody) { const r = execBlock(node.finalbody, f); if (r !== undefined) return r; }
            throw pe;
          }
        }
        if (!failed && result === undefined) result = execBlock(node.orelse, f);
        if (node.finalbody) { const r = execBlock(node.finalbody, f); if (r !== undefined) return r; }
        return result;
      }
      case 'With': {
        const items = node.items || [];
        if (items.length !== 1) throw unsupported('with several context managers');
        const ctx = evaluate(items[0].context_expr, f);
        const value = call(getattr(ctx, '__enter__'), []);
        if (items[0].optional_vars) assign(f, items[0].optional_vars, value);
        let r;
        try {
          r = execBlock(node.body, f);
        } catch (e) {
          const pe = asPython(e);
          if (!pe) throw e;
          if (truthy(call(getattr(ctx, '__exit__'), [pe.exc.cls, pe.exc, null]))) return undefined;
          throw pe;
        }
        call(getattr(ctx, '__exit__'), [null, null, null]);
        return r;
      }
      case 'Import': {
        for (const a of node.names) {
          const mod = f.mod.rt.importModule(a.name);
          if (a.asname) bind(f, a.asname, mod);
          else bind(f, a.name.split('.')[0], f.mod.rt.importModule(a.name.split('.')[0]));
        }
        return undefined;
      }
      case 'ImportFrom': {
        let base = node.module || '';
        if (node.level) {
          const pkg = f.mod.d.get('__package__').split('.');
          const up = pkg.slice(0, pkg.length - (node.level - 1)).join('.');
          base = base ? `${up}.${base}` : up;
        }
        const mod = f.mod.rt.importModule(base);
        for (const a of node.names) {
          if (a.name === '*') throw unsupported('import *');
          let v = mod.d.has(a.name) ? mod.d.get(a.name) : undefined;
          if (v === undefined) v = f.mod.rt.importModule(`${base}.${a.name}`);
          bind(f, a.asname || a.name, v);
        }
        return undefined;
      }
      case 'Global': case 'Nonlocal': throw unsupported(node._);
      default: throw unsupported(`statement ${node._}`);
    }
  }

  // The node types this interpreter runs; the build refuses code that uses any other.
  const SUPPORTED = [
    'Module', 'Expr', 'Pass', 'Assign', 'AnnAssign', 'AugAssign', 'Return', 'If', 'While', 'For', 'Break', 'Continue',
    'FunctionDef', 'ClassDef', 'Raise', 'Try', 'ExceptHandler', 'With', 'withitem', 'Import', 'ImportFrom', 'alias',
    'Constant', 'Name', 'Attribute', 'Subscript', 'Slice', 'Call', 'keyword', 'Starred', 'BinOp', 'UnaryOp', 'BoolOp',
    'Compare', 'IfExp', 'List', 'Tuple', 'Set', 'Dict', 'ListComp', 'SetComp', 'GeneratorExp', 'DictComp',
    'comprehension', 'Lambda', 'JoinedStr', 'FormattedValue', 'arguments', 'arg',
    'Add', 'Sub', 'Mult', 'Div', 'Mod', 'FloorDiv', 'Pow', 'BitOr', 'BitAnd', 'Not', 'USub', 'UAdd', 'And', 'Or',
    'Eq', 'NotEq', 'Lt', 'LtE', 'Gt', 'GtE', 'Is', 'IsNot', 'In', 'NotIn',
  ];

  // ------------------------------------------------------------------ builtins
  function makeBuiltins() {
    const B = new Map();
    const object = new PyClass('object', [], new Map([
      ['__init__', native('__init__', () => null)],
    ]), { check: () => true });
    object.bases = [];
    B.set('object', object);
    const type = (name, check, make, methods = {}) => {
      const cls = new PyClass(name, [object], new Map(Object.entries(methods)), { check, make });
      B.set(name, cls);
      return cls;
    };
    const one = (args, what) => { if (args.length > 1) throw unsupported(`${what} with more than one argument`); return args[0]; };
    type('int', isInt, (a) => {
      if (!a.length) return 0;
      if (a.length > 1) throw unsupported('int() with a base');
      const x = a[0];
      if (isBool(x)) return x ? 1 : 0;
      if (isInt(x)) return x;
      if (x instanceof PyFloat) {
        if (!Number.isFinite(x.v)) throw pyErr(Number.isNaN(x.v) ? 'ValueError' : 'OverflowError', 'cannot convert float to integer');
        return normInt(BigInt(Math.trunc(x.v)));
      }
      if (typeof x === 'string') {
        const s = strStrip(x, null, true, true);
        let ascii = '';
        for (const ch of s) {
          const r = inRanges(TABLES.decimal, ch.codePointAt(0));
          ascii += r ? String(r[2] + ch.codePointAt(0) - r[0]) : ch;
        }
        if (!/^[+-]?[0-9]+(?:_[0-9]+)*$/.test(ascii)) throw pyErr('ValueError', `invalid literal for int() with base 10: ${pyRepr(x)}`);
        const digits = ascii.replace(/_/g, '').replace(/^[+-]/, '');
        if (digits.length > 4300) throw pyErr('ValueError', 'Exceeds the limit (4300 digits) for integer string conversion');
        return normInt(BigInt(ascii.replace(/_/g, '')));
      }
      throw pyErr('TypeError', `int() argument must be a string or a number, not '${typeName(x)}'`);
    });
    type('bool', isBool, (a) => (a.length ? truthy(a[0]) : false));
    type('float', (x) => x instanceof PyFloat, (a) => {
      const x = one(a, 'float()');
      if (x === undefined) return new PyFloat(0);
      if (isNum(x)) return new PyFloat(toNumber(x));
      throw unsupported('float() of text');
    });
    type('str', (x) => typeof x === 'string', (a, kw) => {
      if (a.length > 1 || kw) {
        if (!(a[0] instanceof PyBytes)) throw pyErr('TypeError', 'decoding to str: need a bytes-like object');
        return api.decode(a[0].b, a[1] || kwArg(kw, 'encoding', 'utf-8'), a[2] || kwArg(kw, 'errors', 'strict'));
      }
      return a.length ? pyStr(a[0]) : '';
    });
    type('bytes', (x) => x instanceof PyBytes, (a) => {
      const x = one(a, 'bytes()');
      if (x === undefined) return new PyBytes(new Uint8Array(0));
      if (x instanceof PyBytes) return x;
      if (Array.isArray(x)) return new PyBytes(Uint8Array.from(x.map((n) => Number(intVal(n)))));
      throw unsupported('bytes() of this value');
    });
    type('list', (x) => Array.isArray(x) && !(x instanceof PyTuple), (a) => (a.length ? toArray(one(a, 'list()')) : []));
    type('tuple', (x) => x instanceof PyTuple, (a) => tup(a.length ? toArray(one(a, 'tuple()')) : []));
    type('set', (x) => x instanceof PySet, (a) => new PySet(a.length ? toArray(one(a, 'set()')) : []));
    type('dict', (x) => x instanceof PyDict, (a, kw) => { const d = new PyDict(); DICT.update(d, a, kw); return d; });
    type('type', (x) => x instanceof PyClass, (a) => {
      const x = one(a, 'type()');
      if (x instanceof PyObject) return x.cls;
      return B.get(typeName(x)) || object;
    });

    // Exceptions: BaseException keeps its arguments; str() shows them as Python does.
    const exc = (name, base, extra = {}) => {
      const cls = new PyClass(name, [base], new Map(Object.entries(extra)));
      B.set(name, cls);
      return cls;
    };
    const baseExc = exc('BaseException', object, {
      __init__: native('__init__', (a) => { a[0].d.set('args', tup(a.slice(1))); return null; }),
      __str__: native('__str__', (a) => {
        const args = a[0].d.get('args') || tup([]);
        return args.length === 0 ? '' : args.length === 1 ? pyStr(args[0]) : pyRepr(args);
      }),
      __repr__: native('__repr__', (a) => `${a[0].cls.name}(${(a[0].d.get('args') || []).map(pyRepr).join(', ')})`),
    });
    const E = exc('Exception', baseExc);
    exc('StopIteration', E);
    const arith = exc('ArithmeticError', E);
    exc('ZeroDivisionError', arith); exc('OverflowError', arith);
    exc('AttributeError', E);
    exc('NameError', E);
    const lookupErr = exc('LookupError', E);
    exc('IndexError', lookupErr);
    exc('KeyError', lookupErr, {
      __str__: native('__str__', (a) => { const args = a[0].d.get('args'); return args.length === 1 ? pyRepr(args[0]) : baseExc.dict.get('__str__')(a); }),
    });
    const valueErr = exc('ValueError', E);
    const unicodeErr = exc('UnicodeError', valueErr);
    exc('UnicodeEncodeError', unicodeErr); exc('UnicodeDecodeError', unicodeErr);
    exc('TypeError', E);
    exc('ModuleNotFoundError', exc('ImportError', E));
    exc('UnboundLocalError', B.get('NameError'));
    const runtimeErr = exc('RuntimeError', E);
    exc('RecursionError', runtimeErr); exc('NotImplementedError', runtimeErr);
    const os = exc('OSError', E);
    exc('FileNotFoundError', os); exc('FileExistsError', os); exc('IsADirectoryError', os);
    exc('NotADirectoryError', os); exc('PermissionError', os); exc('ConnectionError', os);
    B.set('IOError', os); B.set('EnvironmentError', os);

    const fn = (name, f) => B.set(name, native(name, f));
    fn('len', (a) => {
      const x = a[0];
      if (typeof x === 'string') return strLen(x);
      if (Array.isArray(x)) return x.length;
      if (x instanceof PyDict || x instanceof PySet) return x.size;
      if (x instanceof PyBytes) return x.b.length;
      if (x instanceof PyObject) { const m = lookup(x.cls, '__len__'); if (m) return call(new BoundMethod(x, m), []); }
      throw pyErr('TypeError', `object of type '${typeName(x)}' has no len()`);
    });
    fn('isinstance', (a) => isinstance(a[0], a[1]));
    fn('issubclass', (a) => (a[1] instanceof PyTuple ? Array.from(a[1]) : [a[1]]).some((c) => a[0].mro().includes(c)));
    fn('getattr', (a) => getattr(a[0], a[1], a.length > 2 ? a[2] : NO_DEFAULT));
    fn('hasattr', (a) => { try { getattr(a[0], a[1]); return true; } catch (e) { if (e instanceof PyRaise && isinstance(e.exc, B.get('AttributeError'))) return false; throw e; } });
    fn('setattr', (a) => { setattr(a[0], a[1], a[2]); return null; });
    fn('next', (a) => nextOf(a[0], a.length > 1 ? a[1] : NO_DEFAULT));
    fn('iter', (a) => new PyGen(pyIter(a[0])));
    fn('repr', (a) => pyRepr(a[0]));
    fn('sorted', (a, kw) => {
      const key = kwArg(kw, 'key', null);
      const items = toArray(a[0]).map((x) => [key === null ? x : call(key, [x]), x]);
      items.sort((x, y) => (compare(x[0], y[0], '<') ? -1 : compare(y[0], x[0], '<') ? 1 : 0));
      if (truthy(kwArg(kw, 'reverse', false))) items.reverse();
      return items.map((x) => x[1]);
    });
    fn('any', (a) => toArray(a[0]).some(truthy));
    fn('all', (a) => toArray(a[0]).every(truthy));
    fn('abs', (a) => (a[0] instanceof PyFloat ? new PyFloat(Math.abs(a[0].v)) : compare(a[0], 0, '<') ? intOp('-', 0, a[0]) : intVal(a[0])));
    fn('min', (a) => { const items = a.length === 1 ? toArray(a[0]) : a; if (!items.length) throw pyErr('ValueError', 'min() arg is an empty sequence'); return items.reduce((m, x) => (compare(x, m, '<') ? x : m)); });
    fn('max', (a) => { const items = a.length === 1 ? toArray(a[0]) : a; if (!items.length) throw pyErr('ValueError', 'max() arg is an empty sequence'); return items.reduce((m, x) => (compare(x, m, '>') ? x : m)); });
    fn('range', (a) => {
      const [start, stop, step] = a.length === 1 ? [0, a[0], 1] : [a[0], a[1], a.length > 2 ? a[2] : 1];
      const out = [];
      for (let i = Number(start); step > 0 ? i < stop : i > stop; i += Number(step)) out.push(i);
      return new PyGen(out[Symbol.iterator]());
    });
    fn('enumerate', (a) => new PyGen(toArray(a[0]).map((x, i) => tup([i + Number(a[1] || 0), x]))[Symbol.iterator]()));
    fn('zip', (a) => { const ls = a.map(toArray); const n = Math.min(...ls.map((l) => l.length)); return new PyGen(Array.from({ length: n }, (_, i) => tup(ls.map((l) => l[i])))[Symbol.iterator]()); });
    fn('print', () => null); // the server prints nothing a visitor should see
    B.set('None', null); B.set('True', true); B.set('False', false);
    return B;
  }

  // ------------------------------------------------------------------ a runtime: modules and their globals
  // options: {modules: {name: {file, package, ast}}, tables, stdlib: {name: (rt) => PyModule}, ...host values}
  function createRuntime(options) {
    TABLES = options.tables;
    if (!BUILTINS) BUILTINS = makeBuiltins();
    const loaded = new Map();
    const rt = {
      options,
      importModule(name) {
        if (loaded.has(name)) return loaded.get(name);
        const dot = name.lastIndexOf('.');
        const parent = dot > 0 ? rt.importModule(name.slice(0, dot)) : null;
        let mod;
        const code = options.modules[name];
        if (code) {
          mod = new PyModule(name);
          mod.rt = rt;
          mod.d.set('__file__', code.file);
          mod.d.set('__package__', code.package);
          loaded.set(name, mod);
          try {
            execBlock(code.ast.body, { scope: null, mod, fn: null, isClass: false, handling: null, rt });
          } catch (e) { loaded.delete(name); throw e; }
        } else if (options.stdlib[name]) {
          mod = options.stdlib[name](rt);
          loaded.set(name, mod);
        } else throw pyErr('ModuleNotFoundError', `No module named '${name}'`);
        if (parent) parent.d.set(name.slice(dot + 1), mod);
        return mod;
      },
    };
    return rt;
  }

  // Bytes → str with Python's codecs (only what json and pathlib need).
  function decode(bytes, encoding = 'utf-8', errors = 'strict') {
    const enc = String(encoding).toLowerCase().replace(/_/g, '-');
    const pass = errors === 'surrogatepass';
    if (errors !== 'strict' && !pass) throw unsupported(`decode errors=${errors}`);
    const bad = (why) => pyErr('UnicodeDecodeError', `'${enc}' codec can't decode bytes: ${why}`);
    let b = bytes;
    if (enc === 'utf-8-sig') {
      if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) b = b.subarray(3);
      return decode(b, 'utf-8', errors);
    }
    if (enc === 'utf-8' || enc === 'utf8') {
      let out = '';
      const cont = (x) => x !== undefined && x >= 0x80 && x <= 0xbf;
      for (let i = 0; i < b.length;) {
        const c = b[i];
        if (c < 0x80) { out += String.fromCharCode(c); i++; continue; }
        let cp; let n;
        if (c >= 0xc2 && c <= 0xdf) { if (!cont(b[i + 1])) throw bad('invalid continuation byte'); cp = ((c & 0x1f) << 6) | (b[i + 1] & 0x3f); n = 2; }
        else if (c >= 0xe0 && c <= 0xef) {
          const lo = c === 0xe0 ? 0xa0 : 0x80;
          const hi = c === 0xed && !pass ? 0x9f : 0xbf;
          if (b[i + 1] === undefined || b[i + 1] < lo || b[i + 1] > hi || !cont(b[i + 2])) throw bad('invalid continuation byte');
          cp = ((c & 0x0f) << 12) | ((b[i + 1] & 0x3f) << 6) | (b[i + 2] & 0x3f); n = 3;
        } else if (c >= 0xf0 && c <= 0xf4) {
          const lo = c === 0xf0 ? 0x90 : 0x80;
          const hi = c === 0xf4 ? 0x8f : 0xbf;
          if (b[i + 1] === undefined || b[i + 1] < lo || b[i + 1] > hi || !cont(b[i + 2]) || !cont(b[i + 3])) throw bad('invalid continuation byte');
          cp = ((c & 0x07) << 18) | ((b[i + 1] & 0x3f) << 12) | ((b[i + 2] & 0x3f) << 6) | (b[i + 3] & 0x3f); n = 4;
        } else throw bad('invalid start byte');
        out += cp >= 0xd800 && cp <= 0xdfff ? String.fromCharCode(cp) : String.fromCodePoint(cp);
        i += n;
      }
      return out;
    }
    let m = /^utf-(16|32)(?:-(le|be))?$/.exec(enc);
    if (m) {
      const size = Number(m[1]) / 8;
      let little = m[2] !== 'be';
      if (!m[2]) {
        const bomLE = size === 2 ? [0xff, 0xfe] : [0xff, 0xfe, 0, 0];
        const bomBE = size === 2 ? [0xfe, 0xff] : [0, 0, 0xfe, 0xff];
        if (bomLE.every((x, i) => b[i] === x)) { b = b.subarray(size); little = true; }
        else if (bomBE.every((x, i) => b[i] === x)) { b = b.subarray(size); little = false; }
      }
      if (b.length % size) throw bad('truncated data');
      let out = '';
      for (let i = 0; i < b.length; i += size) {
        let u = 0;
        for (let k = 0; k < size; k++) u = u * 256 + b[i + (little ? size - 1 - k : k)];
        if (size === 4) {
          if (u > 0x10ffff) throw bad('code point not in range(0x110000)');
          if (u >= 0xd800 && u <= 0xdfff && !pass) throw bad('code point in surrogate code point range(0xd800, 0xe000)');
          out += u >= 0xd800 && u <= 0xdfff ? String.fromCharCode(u) : String.fromCodePoint(u);
        } else {
          if (u >= 0xd800 && u <= 0xdbff) {
            const nx = i + 2 < b.length ? (little ? b[i + 3] * 256 + b[i + 2] : b[i + 2] * 256 + b[i + 3]) : -1;
            if (nx >= 0xdc00 && nx <= 0xdfff) { out += String.fromCharCode(u, nx); i += 2; continue; }
            if (!pass) throw bad(nx < 0 ? 'unexpected end of data' : 'illegal UTF-16 surrogate');
          } else if (u >= 0xdc00 && u <= 0xdfff && !pass) throw bad('illegal encoding');
          out += String.fromCharCode(u);
        }
      }
      return out;
    }
    m = /^(latin-?1|iso-8859-1|ascii)$/.exec(enc);
    if (m) {
      if (enc === 'ascii' && b.some((x) => x > 0x7f)) throw bad('ordinal not in range(128)');
      return Array.from(b, (x) => String.fromCharCode(x)).join('');
    }
    throw unsupported(`codec ${encoding}`);
  }

  const api = {
    PyFloat, PyBytes, PyTuple, PyDict, PySet, PyClass, PyObject, PyModule, PyFunction, BoundMethod, PyGen, Property,
    PyRaise, Unsupported, SUPPORTED, NO_DEFAULT,
    tup, dictOf, native, kwArg, createRuntime, call, getattr, setattr, isinstance, truthy, eq, pyStr, pyRepr, floatRepr,
    strRepr, pyIter, toArray, lookup, pyErr, asPython, utf8Encode, decode, hashKey, intVal, normInt, isInt, isNum,
    strStrip, strLen, inRanges, typeName, unsupported,
    builtin: (name) => { if (!BUILTINS) BUILTINS = makeBuiltins(); return BUILTINS.get(name); },
    tables: () => TABLES,
  };
  root.PyRun = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(globalThis);

// [agentic-fork] JavaScript that runs INSIDE the expression sandbox realm (03-expressions.md §2–§4).
// It is a plain string on purpose: functions defined here belong to the sandbox realm, so a
// `constructor` chain never reaches the host's Function. The host reaches it only through the
// `bridge` function captured below, which speaks JSON strings in both directions.

export const SANDBOX_BOOTSTRAP = String.raw`(function (bridge) {
  "use strict";
  var parse = JSON.parse, stringify = JSON.stringify;
  var L = typeof luxon !== "undefined" ? luxon : undefined;
  function call(op, arg) {
    var out = parse(bridge(op, stringify(arg === undefined ? null : arg)));
    if (out.e) { var err = new Error(out.e.message); err.code = out.e.code; throw err; }
    return out.v;
  }
  var fns = Object.create(null);
  var statics = call("statics");

  function isDateTime(v) { return !!(L && v instanceof L.DateTime); }
  function exportValue(v, depth) {
    if (depth > 64) return null;
    if (v === undefined || typeof v === "function" || typeof v === "symbol") return undefined;
    if (typeof v === "bigint") return String(v);
    if (isDateTime(v)) return v.toISO();
    if (L && (v instanceof L.Duration || v instanceof L.Interval)) return v.toISO();
    if (v instanceof Date) return isNaN(v.getTime()) ? null : v.toISOString();
    if (Array.isArray(v)) { var a = []; for (var i = 0; i < v.length; i++) { var x = exportValue(v[i], depth + 1); a.push(x === undefined ? null : x); } return a; }
    if (v && typeof v === "object") {
      var o = {};
      for (var k of Object.keys(v)) { var y = exportValue(v[k], depth + 1); if (y !== undefined) o[k] = y; }
      return o;
    }
    return v;
  }

  // ---- extension methods (03 §3) ----
  function words(s) { return String(s).replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[^A-Za-z0-9]+/).filter(Boolean); }
  function isEmptyValue(v) {
    if (v === null || v === undefined) return true;
    if (typeof v === "string" || Array.isArray(v)) return v.length === 0;
    if (typeof v === "object") return Object.keys(v).length === 0;
    return false;
  }
  function deepEqual(a, b) { return stringify(a) === stringify(b); }
  function toDateTime(v, zone) {
    if (!L) return new Date(v);
    if (isDateTime(v)) return v;
    if (v instanceof Date) return L.DateTime.fromJSDate(v, { zone: zone || statics.timezone });
    if (typeof v === "number") return L.DateTime.fromMillis(v, { zone: zone || statics.timezone });
    var s = String(v);
    var d = L.DateTime.fromISO(s, { zone: zone || statics.timezone });
    if (!d.isValid) d = L.DateTime.fromRFC2822(s, { zone: zone || statics.timezone });
    if (!d.isValid) d = L.DateTime.fromHTTP(s, { zone: zone || statics.timezone });
    if (!d.isValid) d = L.DateTime.fromSQL(s, { zone: zone || statics.timezone });
    if (!d.isValid) throw new Error("Cannot convert to DateTime: " + s);
    return d;
  }
  var EXT = {
    string: {
      isEmpty: function (s) { return s.length === 0; },
      isNotEmpty: function (s) { return s.length > 0; },
      toNumber: function (s) { var n = Number(s.trim()); if (s.trim() === "" || isNaN(n)) throw new Error("Cannot convert to number: " + s); return n; },
      toDateTime: function (s, zone) { return toDateTime(s, zone); },
      toBoolean: function (s) { var t = s.trim().toLowerCase(); return !(t === "" || t === "false" || t === "0" || t === "no" || t === "off"); },
      extractEmail: function (s) { var m = s.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/); return m ? m[0] : undefined; },
      extractUrl: function (s) { var m = s.match(/https?:\/\/[^\s"'<>]+/); return m ? m[0] : undefined; },
      extractDomain: function (s) {
        var m = s.match(/@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/); if (m) return m[1];
        var u = s.match(/^(?:[a-z]+:\/\/)?([^/:?#\s]+)/i); return u ? u[1].replace(/^www\./, "") : undefined;
      },
      removeTags: function (s) { return s.replace(/<[^>]*>/g, ""); },
      toSnakeCase: function (s) { return words(s).map(function (w) { return w.toLowerCase(); }).join("_"); },
      toCamelCase: function (s) { return words(s).map(function (w, i) { w = w.toLowerCase(); return i ? w.charAt(0).toUpperCase() + w.slice(1) : w; }).join(""); },
      toTitleCase: function (s) { return s.replace(/\w\S*/g, function (w) { return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase(); }); },
      hash: function (s, alg) { return call("hash", { text: s, alg: alg || "md5" }); },
      base64Encode: function (s) { return call("base64", { text: s, decode: false }); },
      base64Decode: function (s) { return call("base64", { text: s, decode: true }); },
      urlEncode: function (s, all) { return all ? encodeURIComponent(s) : encodeURI(s); },
      urlDecode: function (s, all) { return all ? decodeURIComponent(s) : decodeURI(s); },
      parseJson: function (s) { return parse(s); },
      quote: function (s, q) { q = q || '"'; return q + s.split(q).join("\\" + q) + q; }
    },
    number: {
      round: function (n, d) { var f = Math.pow(10, d || 0); return Math.round(n * f) / f; },
      floor: function (n) { return Math.floor(n); },
      ceil: function (n) { return Math.ceil(n); },
      isEven: function (n) { return n % 2 === 0; },
      isOdd: function (n) { return Math.abs(n % 2) === 1; },
      format: function (n, locale, opts) { return new Intl.NumberFormat(locale, opts).format(n); },
      toBoolean: function (n) { return n !== 0; }
    },
    array: {
      first: function (a) { return a[0]; },
      last: function (a) { return a[a.length - 1]; },
      isEmpty: function (a) { return a.length === 0; },
      isNotEmpty: function (a) { return a.length > 0; },
      pluck: function (a) {
        var keys = Array.prototype.slice.call(arguments, 1);
        return a.map(function (x) {
          if (!x || typeof x !== "object") return x;
          if (keys.length === 1) return x[keys[0]];
          var o = {}; keys.forEach(function (k) { o[k] = x[k]; }); return o;
        });
      },
      unique: function (a, key) {
        var seen = []; var out = [];
        a.forEach(function (x) { var k = key && x && typeof x === "object" ? x[key] : x; if (!seen.some(function (s) { return deepEqual(s, k); })) { seen.push(k); out.push(x); } });
        return out;
      },
      sum: function (a) { return a.reduce(function (t, x) { return t + Number(x); }, 0); },
      average: function (a) { return a.length ? a.reduce(function (t, x) { return t + Number(x); }, 0) / a.length : NaN; },
      min: function (a) { return Math.min.apply(null, a.map(Number)); },
      max: function (a) { return Math.max.apply(null, a.map(Number)); },
      chunk: function (a, n) { var out = []; n = Math.max(1, n | 0); for (var i = 0; i < a.length; i += n) out.push(a.slice(i, i + n)); return out; },
      compact: function (a) { return a.filter(function (x) { return !isEmptyValue(x); }); },
      difference: function (a, b) { return a.filter(function (x) { return !b.some(function (y) { return deepEqual(x, y); }); }); },
      intersection: function (a, b) { return a.filter(function (x) { return b.some(function (y) { return deepEqual(x, y); }); }); },
      union: function (a, b) { return EXT.array.unique(a.concat(b)); },
      randomItem: function (a) { return a[Math.floor(Math.random() * a.length)]; },
      smartJoin: function (a, k, v) { var o = {}; a.forEach(function (x) { if (x && typeof x === "object") o[x[k]] = x[v]; }); return o; }
    },
    object: {
      isEmpty: function (o) { return Object.keys(o).length === 0; },
      isNotEmpty: function (o) { return Object.keys(o).length > 0; },
      keys: function (o) { return Object.keys(o); },
      values: function (o) { return Object.values(o); },
      hasField: function (o, k) { return Object.prototype.hasOwnProperty.call(o, k); },
      removeField: function (o, k) { var c = Object.assign({}, o); delete c[k]; return c; },
      merge: function (o, other) { return Object.assign({}, other, o); },
      compact: function (o) { var c = {}; Object.keys(o).forEach(function (k) { if (!isEmptyValue(o[k])) c[k] = o[k]; }); return c; },
      toJsonString: function (o) { return stringify(o); },
      urlEncode: function (o) { return Object.keys(o).map(function (k) { return encodeURIComponent(k) + "=" + encodeURIComponent(String(o[k])); }).join("&"); }
    }
  };
  function ext(value, name) {
    if (value !== null && value !== undefined && typeof value[name] === "function") return value[name].bind(value);
    var table = typeof value === "string" ? EXT.string
      : typeof value === "number" ? EXT.number
      : Array.isArray(value) ? EXT.array
      : value && typeof value === "object" && !isDateTime(value) ? EXT.object : null;
    var fn = table && Object.prototype.hasOwnProperty.call(table, name) ? table[name] : null;
    if (!fn) throw new TypeError(name + " is not a function");
    return function () { return fn.apply(null, [value].concat(Array.prototype.slice.call(arguments))); };
  }

  // ---- context variables (03 §2) ----
  function nodeAccessor(name) {
    var o = {};
    Object.defineProperty(o, "item", { get: function () { return call("pairedItem", { node: name }); }, enumerable: true });
    Object.defineProperty(o, "isExecuted", { get: function () { return call("isExecuted", { node: name }); }, enumerable: true });
    Object.defineProperty(o, "params", { get: function () { return call("params", { node: name }); }, enumerable: true });
    Object.defineProperty(o, "context", { get: function () { return call("nodeContext", { node: name }); }, enumerable: true });
    o.all = function (branch, runIndex) { return call("nodeItems", { node: name, branch: branch, runIndex: runIndex }) || []; };
    o.first = function (branch, runIndex) { var a = o.all(branch, runIndex); return a[0]; };
    o.last = function (branch, runIndex) { var a = o.all(branch, runIndex); return a[a.length - 1]; };
    o.itemMatching = function (itemIndex) { return call("pairedItem", { node: name, itemIndex: itemIndex }); };
    return o;
  }
  var input = {};
  Object.defineProperty(input, "item", { get: function () { return call("currentItem"); }, enumerable: true });
  Object.defineProperty(input, "params", { get: function () { return call("params", {}); }, enumerable: true });
  input.all = function (i) { return call("inputItems", { input: i || 0 }) || []; };
  input.first = function (i) { var a = input.all(i); return a[0]; };
  input.last = function (i) { var a = input.all(i); return a[a.length - 1]; };

  var legacyNode = new Proxy({}, {
    get: function (_t, name) {
      if (typeof name !== "string") return undefined;
      var acc = nodeAccessor(name);
      var o = {};
      Object.defineProperty(o, "json", { get: function () { var it = acc.item; return it ? it.json : undefined; }, enumerable: true });
      Object.defineProperty(o, "binary", { get: function () { var it = acc.item; return it ? it.binary : undefined; }, enumerable: true });
      Object.defineProperty(o, "parameter", { get: function () { return acc.params; }, enumerable: true });
      return o;
    }
  });

  var customData = {
    set: function (k, v) { call("customDataSet", { key: String(k), value: String(v) }); },
    get: function (k) { return call("customDataGet", { key: String(k) }); },
    getAll: function () { return call("customDataGet", {}); },
    setAll: function (o) { Object.keys(o || {}).forEach(function (k) { customData.set(k, o[k]); }); }
  };

  function now() { return L ? L.DateTime.now().setZone(statics.timezone) : new Date(); }

  var BUILDERS = {
    $json: function (req) { var it = call("currentItem"); return it ? it.json : undefined; },
    $binary: function (req) { var it = call("currentItem"); return it ? it.binary || {} : undefined; },
    $input: function () { return input; },
    $: function () { return nodeAccessor; },
    $node: function () { return legacyNode; },
    $prevNode: function () { return call("prevNode"); },
    $workflow: function () { return statics.workflow; },
    $execution: function () { var e = Object.assign({}, statics.execution); e.customData = customData; return e; },
    $vars: function () { return statics.vars; },
    $env: function () { return statics.env; },
    $now: function () { return now(); },
    $today: function () { var n = now(); return L ? n.startOf("day") : new Date(n.getFullYear(), n.getMonth(), n.getDate()); },
    $runIndex: function (req) { return req.runIndex; },
    $itemIndex: function (req) { return req.itemIndex; },
    $nodeVersion: function (req) { return req.nodeVersion; },
    $if: function () { return function (c, a, b) { return c ? a : b; }; },
    $ifEmpty: function () { return function (v, f) { return isEmptyValue(v) ? f : v; }; },
    $min: function () { return function () { return Math.min.apply(null, arguments); }; },
    $max: function () { return function () { return Math.max.apply(null, arguments); }; },
    $agent: function () { return call("agent"); },
    $jmespath: function () { return function (obj, expr) { return call("jmespath", { data: exportValue(obj, 0), expr: String(expr) }); }; },
    DateTime: function () { return L ? L.DateTime : undefined; },
    Duration: function () { return L ? L.Duration : undefined; },
    Interval: function () { return L ? L.Interval : undefined; },
    __ext: function () { return ext; }
  };

  return {
    variables: Object.keys(BUILDERS),
    define: function (id, fn, paramsJson) { fns[id] = { fn: fn, params: parse(paramsJson) }; },
    run: function (reqJson) {
      var req = parse(reqJson);
      var entry = fns[req.id];
      var args = entry.params.map(function (name) { return BUILDERS[name](req); });
      var value = entry.fn.apply(undefined, args);
      return stringify({ v: exportValue(value, 0) });
    }
  };
})`;

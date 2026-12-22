// A2A-BUN-IOS-FIX (v2) qjs_prelude.js = qjs_core (utf8/base64) + DOM/Bun/node shims + frames + user loader
// A2A-BUN-IOS-FIX (v2)：iOS 内嵌脚本宿主的 JS 侧辅助（随 HOST_PRELUDE include_str! 进 Rust）。
// 提供：
//   · 纯 JS 的 UTF-8 编解码、base64 编解码（QuickJS 没有 TextEncoder/TextDecoder/atob/btoa 的原生实现）；
//   · 帧通道的 JS 侧队列（__a2a_deliver / __a2a_take —— 等待 Rust 侧 __a2a_send 对端）；
//   · `__a2a_register(globalThis, bridges)`：把 bridges 分给各个子文件（见 qjs_prelude.js 底部）。
// 注：DOM 垫片（Buffer/URL/Response…）与 node:* 模块在 qjs_prelude.js 里；本文件只放纯算法。
(function (g) {
  // ── UTF-8 ─────────────────────────────────────────────────────
  g.__a2a_utf8encode = function (str) {
    str = String(str === undefined || str === null ? "" : str);
    var out = new Uint8Array(str.length * 3 + 3), p = 0;
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c < 0x80) { out[p++] = c; }
      else if (c < 0x800) { out[p++] = 0xc0 | (c >> 6); out[p++] = 0x80 | (c & 0x3f); }
      else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
        var c2 = str.charCodeAt(i + 1);
        if (c2 >= 0xdc00 && c2 <= 0xdfff) {
          var cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00);
          out[p++] = 0xf0 | (cp >> 18); out[p++] = 0x80 | ((cp >> 12) & 0x3f); out[p++] = 0x80 | ((cp >> 6) & 0x3f); out[p++] = 0x80 | (cp & 0x3f);
          i++; continue;
        }
        out[p++] = 0xef; // replacement char (0xEF 0xBF 0xBD)
        out[p++] = 0xbf; out[p++] = 0xbd; continue;
      }
      else { out[p++] = 0xe0 | (c >> 12); out[p++] = 0x80 | ((c >> 6) & 0x3f); out[p++] = 0x80 | (c & 0x3f); }
    }
    return out.subarray(0, p);
  };
  g.__a2a_utf8decode = function (bytes) {
    var b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    var out = "", i = 0, n = b.length;
    while (i < n) {
      var c = b[i];
      if (c < 0x80) { out += String.fromCharCode(c); i++; }
      else if ((c & 0xe0) === 0xc0 && i + 1 < n) { out += String.fromCharCode(((c & 0x1f) << 6) | (b[i + 1] & 0x3f)); i += 2; }
      else if ((c & 0xf0) === 0xe0 && i + 2 < n) { out += String.fromCharCode(((c & 0x0f) << 12) | ((b[i + 1] & 0x3f) << 6) | (b[i + 2] & 0x3f)); i += 3; }
      else if ((c & 0xf8) === 0xf0 && i + 3 < n) {
        var cp = (((c & 0x07) << 18) | ((b[i + 1] & 0x3f) << 12) | ((b[i + 2] & 0x3f) << 6) | (b[i + 3] & 0x3f)) - 0x10000;
        out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff)); i += 4;
      }
      else { out += "\ufffd"; i++; }
    }
    return out;
  };
  // ── base64 ────────────────────────────────────────────────────
  var B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  var B64U = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  var B64_REV = {};
  for (var i = 0; i < 64; i++) { B64_REV[B64.charAt(i)] = i; B64_REV[B64U.charAt(i)] = i; }
  g.__a2a_b64decode = function (str, enc) {
    var s = String(str).replace(/[\r\n\s]/g, "").replace(/-/g, "+").replace(/_/g, "/");
    var pad = 0; while (s.length && s.charAt(s.length - 1) === "=") { s = s.slice(0, -1); pad++; }
    var out = new Uint8Array(Math.floor(s.length * 3 / 4)), p = 0;
    for (var i = 0; i < s.length; i += 4) {
      var c0 = B64_REV[s.charAt(i)] || 0, c1 = B64_REV[s.charAt(i + 1)] || 0, c2 = B64_REV[s.charAt(i + 2)] || 0, c3 = B64_REV[s.charAt(i + 3)] || 0;
      out[p++] = (c0 << 2) | (c1 >> 4);
      if (i + 2 < s.length) out[p++] = ((c1 & 15) << 4) | (c2 >> 2);
      if (i + 3 < s.length) out[p++] = ((c2 & 3) << 6) | c3;
    }
    return out.subarray(0, p);
  };
  g.__a2a_b64encode = function (bytes, enc) {
    var b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    var alpha = enc === "base64url" ? B64U : B64;
    var out = [], i = 0;
    while (i < b.length) {
      var b0 = b[i++], b1 = i < b.length ? b[i++] : 0, b2 = i < b.length ? b[i++] : 0;
      var t = (b0 << 16) | (b1 << 8) | b2;
      out.push(alpha.charAt((t >> 18) & 63), alpha.charAt((t >> 12) & 63));
      out.push(i - 1 <= b.length ? (b.length - (i - 2) >= 1 ? alpha.charAt((t >> 6) & 63) : (enc === "base64url" ? "" : "=")) : "=");
      out.push(b.length - (i - 3) >= 3 ? alpha.charAt(t & 63) : (enc === "base64url" ? "" : "="));
    }
    return out.join("");
  };
  // 上面 base64 尾部处理在短输入时易错——用经典写法重写之
  g.__a2a_b64encode = function (bytes, enc) {
    var b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    var alpha = enc === "base64url" ? B64U : B64;
    var out = "", i = 0, n = b.length;
    while (i + 2 < n) { var t3 = (b[i] << 16) | (b[i + 1] << 8) | b[i + 2]; out += alpha.charAt((t3 >> 18) & 63) + alpha.charAt((t3 >> 12) & 63) + alpha.charAt((t3 >> 6) & 63) + alpha.charAt(t3 & 63); i += 3; }
    if (n - i === 1) { var t1 = b[i] << 16; out += alpha.charAt((t1 >> 18) & 63) + alpha.charAt((t1 >> 12) & 63) + (enc === "base64url" ? "" : "=="); }
    else if (n - i === 2) { var t2 = (b[i] << 16) | (b[i + 1] << 8); out += alpha.charAt((t2 >> 18) & 63) + alpha.charAt((t2 >> 12) & 63) + alpha.charAt((t2 >> 6) & 63) + (enc === "base64url" ? "" : "="); }
    return out;
  };
})(globalThis);

// A2A-BUN-IOS-FIX (v2)：iOS 内嵌脚本宿主的 JS 侧垫片（随 HOST_PRELUDE include_str! 进 Rust）。
// 在 QuickJS（rquickjs）里提供 host/*.mjs 与常见 OpenCode v1 插件会用到的全局对象与 node:* 模块垫片。
// 约定：
//   · 全局（Buffer/URL/Headers/Request/Response/ReadableStream/TextEncoder/TextDecoder/AbortController/
//     AbortSignal/DOMException/EventTarget/Event/MessageEvent/Blob/atob/btoa/setTimeout/clearTimeout/setInterval/
//     structuredClone/console/process/Bun 最小桩）在本文件求值后挂在 globalThis 上；
//   · `globalThis.__a2a_send(text)` 由 Rust 注入（rquickjs Function）；`__a2a_take()` / `__a2a_deliver(json)` 在这里定义；
//   · node:* 模块通过 `__a2a_require(spec)` 查表；Rust 侧把 `__require` 的 node:* 分支接到这里（bundle 的 `__require`
//     先查 `__modules`，找不到时落到 `__a2a_require`）。
//   · 用户插件加载器：`__a2a_user_import(specOrUrl, fromDir)` —— Rust 侧提供 `__a2a_user_load(url, fromDir)` 同步读文件 +
//     改写（调用本文件里的 `__a2a_user_rewrite`），返回 exports。
(function (globalThis) {
  var g = globalThis;
  function noop() {}
  var hasOwn = function (o, k) { return Object.prototype.hasOwnProperty.call(o, k); };
  if (!Array.prototype.at) Array.prototype.at = function (n) { n = Math.trunc(n) || 0; if (n < 0) n += this.length; return n < 0 || n >= this.length ? undefined : this[n]; };
  if (!Object.hasOwn) Object.hasOwn = function (o, k) { return Object.prototype.hasOwnProperty.call(Object(o), k); };

  // ────────────────────────────────────────────────────────────────
  // 0. Intl 轻量 polyfill（QuickJS 无 Intl；插件模块顶层常用 Intl.NumberFormat/DateTimeFormat）
  //    A2A-QJS-INTL-FIX：仅当宿主未提供 Intl 时安装；纯标准 JS，不依赖 Node/浏览器 API。
  // ────────────────────────────────────────────────────────────────
  if (!g.Intl) {
    var IntlPolyfill = (function () {
      var DEFAULT_LOCALE = "en-US";
      var SUPPORTED_LANGS = ["en", "zh", "ja", "ko", "fr", "de", "es", "pt", "ru", "it", "nl", "sv", "da", "fi", "nb", "ar", "hi", "th", "vi", "id", "tr", "pl", "uk"];

      function toLocaleList(locales) {
        if (typeof locales === "string") return [locales];
        if (locales && typeof locales.length === "number") {
          var a = [];
          for (var i = 0; i < locales.length; i++) if (typeof locales[i] === "string") a.push(locales[i]);
          return a;
        }
        return [];
      }
      function normLocale(locales) {
        var list = toLocaleList(locales);
        var s = list.length ? String(list[0]).trim() : "";
        if (!s) return DEFAULT_LOCALE;
        s = s.replace(/_/g, "-");
        var low = s.toLowerCase();
        if (low === "en") return "en-US";
        if (low === "zh" || low === "zh-hans" || low === "zh-cn") return "zh-CN";
        if (low === "zh-hant" || low === "zh-tw") return "zh-TW";
        return s;
      }
      function langOf(loc) { return String(loc || DEFAULT_LOCALE).split("-")[0].toLowerCase(); }
      function pad2(n) { return n < 10 ? "0" + n : "" + n; }
      function supportedLocalesOf(locales) {
        var list = toLocaleList(locales), out = [];
        for (var i = 0; i < list.length; i++) {
          var s = list[i].replace(/_/g, "-");
          var lang = s.split("-")[0].toLowerCase();
          if (SUPPORTED_LANGS.indexOf(lang) >= 0) out.push(s);
        }
        return out;
      }
      function getCanonicalLocales(locales) {
        var list = toLocaleList(locales), out = [];
        for (var i = 0; i < list.length; i++) {
          var s = list[i].replace(/_/g, "-");
          if (!/^[A-Za-z0-9-]+$/.test(s)) throw new RangeError("Invalid language tag: " + list[i]);
          out.push(s);
        }
        return out;
      }

      // ── NumberFormat ────────────────────────────────────────────
      var CURRENCY_SYMBOLS = {
        USD: "$", CNY: "¥", RMB: "¥", EUR: "€", JPY: "¥", GBP: "£", HKD: "HK$", TWD: "NT$",
        KRW: "₩", INR: "₹", AUD: "A$", CAD: "C$", SGD: "S$", NZD: "NZ$", CHF: "CHF",
        RUB: "₽", BRL: "R$", THB: "฿", VND: "₫", PHP: "₱", IDR: "Rp", MYR: "RM",
        SEK: "kr", NOK: "kr", DKK: "kr", PLN: "zł", TRY: "₺", ILS: "₪", AED: "AED",
        SAR: "SAR", MXN: "MX$", ZAR: "R"
      };
      var CURRENCY_NAMES = {
        USD: ["US dollar", "US dollars", "美元"], CNY: ["Chinese yuan", "Chinese yuan", "人民币"],
        EUR: ["euro", "euros", "欧元"], JPY: ["Japanese yen", "Japanese yen", "日元"],
        GBP: ["British pound", "British pounds", "英镑"], HKD: ["Hong Kong dollar", "Hong Kong dollars", "港币"],
        TWD: ["New Taiwan dollar", "New Taiwan dollars", "新台币"], KRW: ["South Korean won", "South Korean won", "韩元"],
        INR: ["Indian rupee", "Indian rupees", "印度卢比"], AUD: ["Australian dollar", "Australian dollars", "澳大利亚元"],
        CAD: ["Canadian dollar", "Canadian dollars", "加拿大元"]
      };
      var CURRENCY_CODES = ["USD", "CNY", "EUR", "JPY", "GBP", "HKD", "TWD", "KRW", "INR", "AUD", "CAD", "SGD", "CHF", "RUB", "BRL", "THB", "VND", "PHP", "IDR", "MYR", "NZD", "SEK", "NOK", "DKK", "PLN", "TRY", "ILS", "AED", "SAR", "MXN", "ZAR"];

      function NumberFormat(locales, options) {
        if (!(this instanceof NumberFormat)) return new NumberFormat(locales, options);
        options = options || {};
        this._locale = normLocale(locales);
        var style = options.style || "decimal";
        if (style !== "currency" && style !== "percent" && style !== "decimal") style = "decimal";
        this._style = style;
        this._currency = options.currency ? String(options.currency).toUpperCase() : (style === "currency" ? "USD" : undefined);
        var cd = options.currencyDisplay || "symbol";
        if (cd !== "symbol" && cd !== "code" && cd !== "name") cd = "symbol";
        this._currencyDisplay = cd;
        var defMin = style === "currency" ? 2 : 0;
        var defMax = style === "currency" ? 2 : (style === "percent" ? 0 : 3);
        var rawMin = options.minimumFractionDigits;
        var rawMax = options.maximumFractionDigits;
        var minF, maxF;
        if (typeof rawMin === "number" && isFinite(rawMin)) minF = Math.floor(rawMin);
        else if (typeof rawMax === "number" && isFinite(rawMax)) minF = Math.min(defMin, Math.floor(rawMax));
        else minF = defMin;
        if (typeof rawMax === "number" && isFinite(rawMax)) maxF = Math.floor(rawMax);
        else maxF = Math.max(defMax, minF);
        if (minF < 0) minF = 0; if (minF > 20) minF = 20;
        if (maxF < 0) maxF = 0; if (maxF > 20) maxF = 20;
        if (minF > maxF) maxF = minF;
        this._minFrac = minF; this._maxFrac = maxF;
        var mini = options.minimumIntegerDigits;
        if (typeof mini !== "number" || !isFinite(mini)) mini = 1;
        mini = Math.floor(mini);
        if (mini < 1) mini = 1; if (mini > 21) mini = 21;
        this._minIntegerDigits = mini;
        this._useGrouping = options.useGrouping === false ? false : true;
      }
      NumberFormat.prototype._group = function (intStr) {
        while (intStr.length < this._minIntegerDigits) intStr = "0" + intStr;
        if (!this._useGrouping) return intStr;
        var out = "", c = 0;
        for (var i = intStr.length - 1; i >= 0; i--) {
          out = intStr.charAt(i) + out;
          c++;
          if (c % 3 === 0 && i > 0) out = "," + out;
        }
        return out;
      };
      // 十进制 half-up（halfExpand）舍入：不依赖二进制 toFixed，避免 2.675→2.67 这类分位误差；≥1e21 用 BigInt 展开。
      function decimalDigits(abs, maxFrac) {
        if (abs >= 1e21) {
          var es = String(abs);
          var em = /^(\d+)(?:\.(\d+))?e\+(\d+)$/i.exec(es);
          if (em) {
            var ed = em[1] + (em[2] || "");
            var ex = parseInt(em[3], 10) - (em[2] || "").length;
            for (var ez = 0; ez < ex; ez++) ed += "0";
            return { intPart: ed, frac: "" };
          }
          var big = typeof BigInt === "function" ? BigInt(Math.trunc(abs)).toString() : es.replace(/\.\d+$/, "");
          return { intPart: big, frac: "" };
        }
        var str = String(abs);
        if (str.indexOf("e") >= 0 || str.indexOf("E") >= 0) str = abs.toFixed(Math.min(20, maxFrac + 2));
        var dot = str.indexOf(".");
        var intP = dot >= 0 ? str.slice(0, dot) : str;
        var frac = dot >= 0 ? str.slice(dot + 1) : "";
        if (frac.length > maxFrac) {
          var next = frac.charCodeAt(maxFrac) - 48;
          var keep = frac.slice(0, maxFrac);
          if (next >= 5) {
            var digits = (intP + keep).split("");
            var c = 1;
            for (var x = digits.length - 1; x >= 0 && c; x--) {
              var dv = (digits[x].charCodeAt(0) - 48) + c;
              if (dv >= 10) { digits[x] = "0"; c = 1; } else { digits[x] = String(dv); c = 0; }
            }
            var all = (c ? "1" : "") + digits.join("");
            if (maxFrac === 0) { intP = all; keep = ""; }
            else {
              if (all.length <= maxFrac) all = new Array(maxFrac - all.length + 2).join("0") + all;
              intP = all.slice(0, all.length - maxFrac);
              keep = all.slice(all.length - maxFrac);
            }
          }
          frac = keep;
        }
        while (frac.length < maxFrac) frac += "0";
        return { intPart: intP, frac: frac };
      }
      NumberFormat.prototype.formatToParts = function (value) {
        var n = typeof value === "number" ? value : Number(value);
        var parts = [];
        var curPre = null;
        if (this._style === "currency") {
          var code0 = this._currency || "USD";
          if (this._currencyDisplay === "code") curPre = code0 + " ";
          else if (this._currencyDisplay === "symbol") curPre = CURRENCY_SYMBOLS[code0] || (code0 + " ");
        }
        if (isNaN(n)) {
          if (curPre !== null) parts.push({ type: "currency", value: curPre });
          parts.push({ type: "nan", value: "NaN" });
          if (this._style === "percent") parts.push({ type: "percentSign", value: "%" });
          return parts;
        }
        var neg = n < 0 || (n === 0 && 1 / n < 0);
        var abs = Math.abs(n);
        if (this._style === "percent") abs = abs * 100;
        if (!isFinite(abs)) {
          if (neg) parts.push({ type: "minusSign", value: "-" });
          if (curPre !== null) parts.push({ type: "currency", value: curPre });
          parts.push({ type: "infinity", value: "∞" });
          if (this._style === "percent") parts.push({ type: "percentSign", value: "%" });
          return parts;
        }
        var dd = decimalDigits(abs, this._maxFrac);
        var intPart = dd.intPart, fracPart = dd.frac;
        while (fracPart.length > this._minFrac && fracPart.charAt(fracPart.length - 1) === "0") fracPart = fracPart.slice(0, -1);
        intPart = this._group(intPart);
        var curVal = null, curPrefix = true;
        if (this._style === "currency") {
          var code = this._currency || "USD";
          if (this._currencyDisplay === "code") { curVal = code + " "; curPrefix = true; }
          else if (this._currencyDisplay === "name") {
            var nm = CURRENCY_NAMES[code];
            var zh = langOf(this._locale) === "zh";
            curVal = " " + (nm ? (zh ? nm[2] : (abs === 1 ? nm[0] : nm[1])) : (code + " currency"));
            curPrefix = false;
          } else {
            var sym = CURRENCY_SYMBOLS[code];
            curVal = sym ? sym : (code + " ");
            curPrefix = true;
          }
        }
        if (neg) parts.push({ type: "minusSign", value: "-" });
        if (curVal !== null && curPrefix) parts.push({ type: "currency", value: curVal });
        var buf = "";
        for (var i = 0; i < intPart.length; i++) {
          var ch = intPart.charAt(i);
          if (ch === ",") {
            if (buf) { parts.push({ type: "integer", value: buf }); buf = ""; }
            parts.push({ type: "group", value: "," });
          } else buf += ch;
        }
        if (buf) parts.push({ type: "integer", value: buf });
        if (fracPart.length) {
          parts.push({ type: "decimal", value: "." });
          parts.push({ type: "fraction", value: fracPart });
        }
        if (this._style === "percent") parts.push({ type: "percentSign", value: "%" });
        if (curVal !== null && !curPrefix) parts.push({ type: "currency", value: curVal });
        return parts;
      };
      NumberFormat.prototype.format = function (value) {
        var parts = this.formatToParts(value);
        var s = "";
        for (var i = 0; i < parts.length; i++) s += parts[i].value;
        return s;
      };
      NumberFormat.prototype.resolvedOptions = function () {
        var o = {
          locale: this._locale, numberingSystem: "latn", style: this._style,
          minimumIntegerDigits: this._minIntegerDigits, minimumFractionDigits: this._minFrac,
          maximumFractionDigits: this._maxFrac, useGrouping: this._useGrouping
        };
        if (this._style === "currency") { o.currency = this._currency; o.currencyDisplay = this._currencyDisplay; }
        return o;
      };
      NumberFormat.supportedLocalesOf = supportedLocalesOf;

      Number.prototype.toLocaleString = function (locales, options) {
        return new NumberFormat(locales, options).format(Number(this));
      };

      // ── DateTimeFormat ──────────────────────────────────────────
      var TZ_OFFSETS = {
        UTC: 0, "Etc/UTC": 0, GMT: 0, "Etc/GMT": 0,
        "Asia/Shanghai": 480, "Asia/Chongqing": 480, "Asia/Harbin": 480, "Asia/Urumqi": 360,
        "Asia/Tokyo": 540, "Asia/Seoul": 540, "Asia/Singapore": 480, "Asia/Hong_Kong": 480,
        "Asia/Macau": 480, "Asia/Taipei": 480, "Asia/Kolkata": 330, "Asia/Calcutta": 330,
        "Asia/Kathmandu": 345, "Asia/Dubai": 240, "Asia/Bangkok": 420, "Asia/Karachi": 300,
        "Asia/Jakarta": 420, "Asia/Manila": 480, "Asia/Tehran": 210,
        "Europe/London": 0, "Europe/Dublin": 0, "Europe/Lisbon": 0,
        "Europe/Paris": 60, "Europe/Berlin": 60, "Europe/Madrid": 60, "Europe/Rome": 60,
        "Europe/Amsterdam": 60, "Europe/Brussels": 60, "Europe/Vienna": 60, "Europe/Stockholm": 60,
        "Europe/Oslo": 60, "Europe/Copenhagen": 60, "Europe/Warsaw": 60, "Europe/Prague": 60,
        "Europe/Zurich": 60, "Europe/Moscow": 180, "Europe/Istanbul": 180, "Europe/Athens": 120,
        "Europe/Helsinki": 120, "Europe/Kyiv": 120, "Europe/Bucharest": 120,
        "America/New_York": -300, "America/Toronto": -300, "America/Detroit": -300,
        "America/Chicago": -360, "America/Denver": -420, "America/Phoenix": -420,
        "America/Los_Angeles": -480, "America/Vancouver": -480, "America/Anchorage": -540,
        "Pacific/Honolulu": -600, "America/Mexico_City": -360, "America/Sao_Paulo": -180,
        "America/Argentina/Buenos_Aires": -180, "America/Bogota": -300, "America/Lima": -300,
        "Australia/Sydney": 600, "Australia/Melbourne": 600, "Australia/Brisbane": 600,
        "Australia/Perth": 480, "Pacific/Auckland": 720,
        "Africa/Cairo": 120, "Africa/Johannesburg": 120, "Africa/Lagos": 60, "Africa/Nairobi": 180
      };
      var WEEKDAYS_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
      var WEEKDAYS_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
      var WEEKDAYS_NARROW = ["S", "M", "T", "W", "T", "F", "S"];
      var WEEKDAYS_ZH_SHORT = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
      var WEEKDAYS_ZH_LONG = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];
      var WEEKDAYS_ZH_NARROW = ["日", "一", "二", "三", "四", "五", "六"];
      var MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
      var MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
      var MONTHS_NARROW = ["J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"];

      function tzOffsetFor(tz, date) {
        if (tz === undefined || tz === null || tz === "") return -date.getTimezoneOffset();
        var key = String(tz);
        if (hasOwn(TZ_OFFSETS, key)) return TZ_OFFSETS[key];
        var low = key.toLowerCase();
        for (var k in TZ_OFFSETS) if (hasOwn(TZ_OFFSETS, k) && k.toLowerCase() === low) return TZ_OFFSETS[k];
        try { return -date.getTimezoneOffset(); } catch (e) { return 0; }
      }
      function localZoneName() {
        var off = 0;
        try { off = -new Date().getTimezoneOffset(); } catch (e) {}
        var map = { "0": "UTC", "480": "Asia/Shanghai", "540": "Asia/Tokyo", "330": "Asia/Kolkata", "60": "Europe/Paris", "-300": "America/New_York", "-480": "America/Los_Angeles", "-360": "America/Chicago" };
        if (hasOwn(map, off)) return map[off];
        var sign = off < 0 ? "-" : "+";
        var a = Math.abs(off);
        return "UTC" + sign + pad2(Math.floor(a / 60)) + ":" + pad2(a % 60);
      }
      function dateFieldOrder(locale) {
        var l = String(locale).toLowerCase();
        if (l.indexOf("en-ca") === 0 || l.indexOf("zh") === 0 || l.indexOf("ja") === 0 || l.indexOf("ko") === 0 || l.indexOf("sv") === 0 || l.indexOf("lt") === 0) return "ymd";
        if (l.indexOf("en-gb") === 0 || l.indexOf("en-au") === 0 || l.indexOf("en-nz") === 0 || l.indexOf("en-ie") === 0 || l.indexOf("en-in") === 0) return "dmy";
        if (l.indexOf("en") === 0) return "mdy";
        return "dmy";
      }

      function DateTimeFormat(locales, options) {
        if (!(this instanceof DateTimeFormat)) return new DateTimeFormat(locales, options);
        options = options || {};
        this._locale = normLocale(locales);
        this._tz = (options.timeZone !== undefined && options.timeZone !== null && options.timeZone !== "") ? String(options.timeZone) : localZoneName();
        var o = {};
        var fields = ["year", "month", "day", "weekday", "hour", "minute", "second", "dayPeriod", "timeZoneName"];
        var anyDate = false, anyTime = false;
        for (var i = 0; i < fields.length; i++) {
          var f = fields[i];
          if (options[f] !== undefined && options[f] !== false) {
            o[f] = String(options[f]);
            if (f === "year" || f === "month" || f === "day" || f === "weekday") anyDate = true;
            if (f === "hour" || f === "minute" || f === "second" || f === "dayPeriod") anyTime = true;
          }
        }
        if (!anyDate && !anyTime) { o.year = "numeric"; o.month = "numeric"; o.day = "numeric"; anyDate = true; }
        this._opts = o; this._hasDate = anyDate; this._hasTime = anyTime;
        var hc = options.hourCycle;
        if (hc !== "h12" && hc !== "h23" && hc !== "h11" && hc !== "h24") hc = undefined;
        if (typeof options.hour12 === "boolean") hc = options.hour12 ? "h12" : "h23";
        if (!hc) hc = langOf(this._locale) === "zh" ? "h23" : (langOf(this._locale) === "en" ? "h12" : "h23");
        this._hourCycle = hc;
        this._hour12 = hc === "h12" || hc === "h11";
      }
      DateTimeFormat.prototype._weekdayValue = function (style, wday, lang) {
        if (lang === "zh") {
          if (style === "long") return WEEKDAYS_ZH_LONG[wday];
          if (style === "narrow") return WEEKDAYS_ZH_NARROW[wday];
          return WEEKDAYS_ZH_SHORT[wday];
        }
        if (style === "long") return WEEKDAYS_LONG[wday];
        if (style === "narrow") return WEEKDAYS_NARROW[wday];
        return WEEKDAYS_SHORT[wday];
      };
      DateTimeFormat.prototype._fieldValue = function (f, year, month, day) {
        var style = this._opts[f];
        if (f === "year") return style === "2-digit" ? pad2(year % 100) : String(year);
        if (f === "month") {
          if (style === "short") return MONTHS_SHORT[month - 1];
          if (style === "long") return MONTHS_LONG[month - 1];
          if (style === "narrow") return MONTHS_NARROW[month - 1];
          if (style === "2-digit") return pad2(month);
          return String(month);
        }
        if (f === "day") return style === "2-digit" ? pad2(day) : String(day);
        return "";
      };
      DateTimeFormat.prototype.formatToParts = function (date) {
        var d = date === undefined ? new Date() : (date && typeof date.getTime === "function" ? date : new Date(date));
        var ms = d.getTime();
        if (isNaN(ms)) throw new RangeError("Invalid time value");
        var off = tzOffsetFor(this._tz, d);
        var shifted = new Date(ms + off * 60000);
        var year = shifted.getUTCFullYear(), month = shifted.getUTCMonth() + 1, day = shifted.getUTCDate();
        var wday = shifted.getUTCDay();
        var hour24 = shifted.getUTCHours(), minute = shifted.getUTCMinutes(), second = shifted.getUTCSeconds();
        var o = this._opts, parts = [];
        var lang = langOf(this._locale), zh = lang === "zh";

        if (this._hasDate) {
          var dateParts = [];
          if (o.weekday !== undefined) dateParts.push({ type: "weekday", value: this._weekdayValue(o.weekday, wday, lang) });
          var order = dateFieldOrder(this._locale);
          var seq = order === "ymd" ? ["year", "month", "day"] : (order === "mdy" ? ["month", "day", "year"] : ["day", "month", "year"]);
          var included = [];
          for (var i = 0; i < seq.length; i++) {
            var f = seq[i];
            if (o[f] !== undefined) included.push({ type: f, value: this._fieldValue(f, year, month, day) });
          }
          var anyTextMonth = o.month === "short" || o.month === "long" || o.month === "narrow";
          var sep;
          if (order === "ymd") sep = this._locale.toLowerCase().indexOf("en-ca") === 0 ? "-" : "/";
          else sep = "/";
          if (included.length) {
            if (anyTextMonth && order !== "ymd") {
              for (var j = 0; j < included.length; j++) {
                if (j > 0) dateParts.push({ type: "literal", value: included[j].type === "year" ? ", " : " " });
                dateParts.push(included[j]);
              }
            } else {
              for (var k = 0; k < included.length; k++) {
                if (k > 0) dateParts.push({ type: "literal", value: sep });
                dateParts.push(included[k]);
              }
            }
          }
          for (var dp = 0; dp < dateParts.length; dp++) parts.push(dateParts[dp]);
          // 若 weekday 后紧跟日期，补上 ", " 分隔
          if (o.weekday !== undefined && (o.year !== undefined || o.month !== undefined || o.day !== undefined)) {
            var wi = -1;
            for (var w = 0; w < parts.length; w++) if (parts[w].type === "weekday") { wi = w; break; }
            if (wi >= 0 && parts[wi + 1] && parts[wi + 1].type !== "literal") parts.splice(wi + 1, 0, { type: "literal", value: ", " });
          }
        }

        if (this._hasTime) {
          var timeParts = [];
          var h = hour24, dayPeriod = null;
          if (this._hourCycle === "h12" || this._hourCycle === "h11") {
            dayPeriod = hour24 < 12 ? (zh ? "上午" : "AM") : (zh ? "下午" : "PM");
            h = hour24 % 12;
            if (this._hourCycle === "h12" && h === 0) h = 12;
          } else if (this._hourCycle === "h24") {
            h = hour24 === 0 ? 24 : hour24;
          }
          var tseq = ["hour", "minute", "second"];
          var tinc = [];
          for (var t = 0; t < tseq.length; t++) {
            var tf = tseq[t];
            if (o[tf] === undefined) continue;
            var val;
            if (tf === "hour") val = o.hour === "2-digit" ? pad2(h) : String(h);
            else if (tf === "minute") val = o.minute === "2-digit" ? pad2(minute) : String(minute);
            else val = o.second === "2-digit" ? pad2(second) : String(second);
            tinc.push({ type: tf, value: val });
          }
          if (this._hour12 && o.hour !== undefined && zh) timeParts.push({ type: "dayPeriod", value: dayPeriod });
          for (var q = 0; q < tinc.length; q++) {
            if (q > 0) timeParts.push({ type: "literal", value: ":" });
            timeParts.push(tinc[q]);
          }
          if (this._hour12 && o.hour !== undefined && !zh) {
            timeParts.push({ type: "literal", value: " " });
            timeParts.push({ type: "dayPeriod", value: dayPeriod });
          }
          if (o.timeZoneName !== undefined) {
            var tzn;
            if (off === 0) tzn = "UTC";
            else {
              var sign = off < 0 ? "-" : "+";
              var ao = Math.abs(off);
              if (o.timeZoneName === "short") tzn = "GMT" + sign + (ao % 60 === 0 ? String(ao / 60) : pad2(Math.floor(ao / 60)) + ":" + pad2(ao % 60));
              else tzn = "GMT" + sign + pad2(Math.floor(ao / 60)) + ":" + pad2(ao % 60);
            }
            timeParts.push({ type: "literal", value: " " });
            timeParts.push({ type: "timeZoneName", value: tzn });
          }
          if (parts.length && timeParts.length) parts.push({ type: "literal", value: zh ? " " : ", " });
          for (var tp = 0; tp < timeParts.length; tp++) parts.push(timeParts[tp]);
        }
        return parts;
      };
      DateTimeFormat.prototype.format = function (date) {
        var parts = this.formatToParts(date);
        var s = "";
        for (var i = 0; i < parts.length; i++) s += parts[i].value;
        return s;
      };
      DateTimeFormat.prototype.resolvedOptions = function () {
        var o = { locale: this._locale, calendar: "gregory", numberingSystem: "latn", timeZone: this._tz, hourCycle: this._hourCycle, hour12: this._hour12 };
        var keys = ["weekday", "year", "month", "day", "hour", "minute", "second", "dayPeriod", "timeZoneName"];
        for (var i = 0; i < keys.length; i++) if (this._opts[keys[i]] !== undefined) o[keys[i]] = this._opts[keys[i]];
        return o;
      };
      DateTimeFormat.supportedLocalesOf = supportedLocalesOf;

      function copyOptions(options) {
        var o = {};
        if (!options) return o;
        for (var k in options) if (hasOwn(options, k)) o[k] = options[k];
        return o;
      }
      function hasAnyDateField(o) { return o.year !== undefined || o.month !== undefined || o.day !== undefined || o.weekday !== undefined; }
      function hasAnyTimeField(o) { return o.hour !== undefined || o.minute !== undefined || o.second !== undefined || o.dayPeriod !== undefined; }
      Date.prototype.toLocaleString = function (locales, options) {
        var o = copyOptions(options);
        if (!hasAnyDateField(o) && !hasAnyTimeField(o)) {
          o.year = "numeric"; o.month = "numeric"; o.day = "numeric";
          o.hour = "numeric"; o.minute = "numeric"; o.second = "numeric";
        }
        return new DateTimeFormat(locales, o).format(this);
      };
      Date.prototype.toLocaleDateString = function (locales, options) {
        var o = copyOptions(options);
        delete o.hour; delete o.minute; delete o.second; delete o.dayPeriod;
        if (!hasAnyDateField(o)) { o.year = "numeric"; o.month = "numeric"; o.day = "numeric"; }
        return new DateTimeFormat(locales, o).format(this);
      };
      Date.prototype.toLocaleTimeString = function (locales, options) {
        var o = copyOptions(options);
        delete o.year; delete o.month; delete o.day; delete o.weekday;
        if (!hasAnyTimeField(o)) { o.hour = "numeric"; o.minute = "numeric"; o.second = "numeric"; }
        return new DateTimeFormat(locales, o).format(this);
      };

      // ── Collator ────────────────────────────────────────────────
      function Collator(locales, options) {
        if (!(this instanceof Collator)) return new Collator(locales, options);
        options = options || {};
        this._locale = normLocale(locales);
        this._sensitivity = options.sensitivity || "variant";
        this._numeric = !!options.numeric;
        this._caseFirst = options.caseFirst || "false";
        this._ignorePunctuation = !!options.ignorePunctuation;
        this._usage = options.usage || "sort";
      }
      Collator.prototype.compare = function (a, b) {
        var x = a === undefined ? "" : String(a), y = b === undefined ? "" : String(b);
        if (this._ignorePunctuation) {
          var punct = /[.,!?;:'"()\[\]{}\-_\/\\@#$%^&*+=|~`<>]/g;
          x = x.replace(punct, ""); y = y.replace(punct, "");
        }
        if (this._sensitivity === "base" || this._sensitivity === "accent") { x = x.toLowerCase(); y = y.toLowerCase(); }
        if (this._numeric) {
          var ax = x.match(/(\d+|\D+)/g) || [], ay = y.match(/(\d+|\D+)/g) || [];
          var n = Math.min(ax.length, ay.length);
          for (var i = 0; i < n; i++) {
            var p = ax[i], q = ay[i];
            var pn = /^\d+$/.test(p), qn = /^\d+$/.test(q);
            if (pn && qn) {
              var dp = Number(p) - Number(q);
              if (dp !== 0) return dp < 0 ? -1 : 1;
              if (p.length !== q.length) return p.length < q.length ? -1 : 1;
            } else if (p !== q) return p < q ? -1 : 1;
          }
          if (ax.length !== ay.length) return ax.length < ay.length ? -1 : 1;
          return 0;
        }
        if (x === y) return 0;
        return x < y ? -1 : 1;
      };
      Collator.prototype.resolvedOptions = function () {
        return { locale: this._locale, usage: this._usage, sensitivity: this._sensitivity, ignorePunctuation: this._ignorePunctuation, collation: "default", numeric: this._numeric, caseFirst: this._caseFirst };
      };
      Collator.supportedLocalesOf = supportedLocalesOf;
      String.prototype.localeCompare = function (that, locales, options) {
        return new Collator(locales, options).compare(String(this), that === undefined ? "" : String(that));
      };

      // ── RelativeTimeFormat ──────────────────────────────────────
      var RT_UNITS = ["second", "minute", "hour", "day", "week", "month", "year"];
      var RT_UNIT_ZH = { second: "秒", minute: "分钟", hour: "小时", day: "天", week: "周", month: "个月", year: "年" };
      function normUnit(unit) {
        var u = String(unit);
        if (u.length > 1 && u.charAt(u.length - 1) === "s") u = u.slice(0, -1);
        if (RT_UNITS.indexOf(u) < 0) throw new RangeError("Invalid unit: " + unit);
        return u;
      }
      function RelativeTimeFormat(locales, options) {
        if (!(this instanceof RelativeTimeFormat)) return new RelativeTimeFormat(locales, options);
        options = options || {};
        this._locale = normLocale(locales);
        this._numeric = options.numeric === "auto" ? "auto" : "always";
        this._style = options.style || "long";
      }
      RelativeTimeFormat.prototype.format = function (value, unit) {
        var v = Number(value), u = normUnit(unit);
        if (isNaN(v)) throw new RangeError("Invalid value");
        var zh = langOf(this._locale) === "zh";
        var abs = Math.abs(v);
        var isInt = Math.floor(v) === v;
        if (this._numeric === "auto" && isInt) {
          if (zh) {
            if (u === "day") { if (v === -1) return "昨天"; if (v === 0) return "今天"; if (v === 1) return "明天"; }
            if (u === "second" && v === 0) return "现在";
            if (v === 0) return "本" + RT_UNIT_ZH[u];
          } else {
            if (u === "day") { if (v === -1) return "yesterday"; if (v === 0) return "today"; if (v === 1) return "tomorrow"; }
            if (u === "second" && v === 0) return "now";
            if (v === 0) return "this " + u;
          }
        }
        if (zh) return String(abs) + RT_UNIT_ZH[u] + (v < 0 ? "前" : "后");
        var plural = abs === 1 ? u : u + "s";
        return v < 0 ? String(abs) + " " + plural + " ago" : "in " + String(abs) + " " + plural;
      };
      RelativeTimeFormat.prototype.formatToParts = function (value, unit) {
        return [{ type: "literal", value: this.format(value, unit) }];
      };
      RelativeTimeFormat.prototype.resolvedOptions = function () {
        return { locale: this._locale, style: this._style, numeric: this._numeric, numberingSystem: "latn" };
      };
      RelativeTimeFormat.supportedLocalesOf = supportedLocalesOf;

      // ── PluralRules ─────────────────────────────────────────────
      function PluralRules(locales, options) {
        if (!(this instanceof PluralRules)) return new PluralRules(locales, options);
        options = options || {};
        this._locale = normLocale(locales);
        this._type = options.type === "ordinal" ? "ordinal" : "cardinal";
        var mi = typeof options.minimumIntegerDigits === "number" ? Math.floor(options.minimumIntegerDigits) : 1;
        this._minInt = mi < 1 ? 1 : (mi > 21 ? 21 : mi);
        var mf = typeof options.minimumFractionDigits === "number" ? Math.floor(options.minimumFractionDigits) : 0;
        this._minFrac = mf < 0 ? 0 : (mf > 20 ? 20 : mf);
        var xf = typeof options.maximumFractionDigits === "number" ? Math.floor(options.maximumFractionDigits) : Math.max(this._minFrac, 3);
        this._maxFrac = xf < this._minFrac ? this._minFrac : (xf > 20 ? 20 : xf);
      }
      PluralRules.prototype.select = function (n) {
        n = Number(n);
        if (isNaN(n)) return "other";
        var lang = langOf(this._locale);
        if (lang === "zh" || lang === "ja" || lang === "ko" || lang === "vi" || lang === "th" || lang === "id") return "other";
        var a = Math.abs(n);
        if (this._type === "ordinal") {
          if (lang === "en") {
            var t = a % 10, h = a % 100;
            if (t === 1 && h !== 11) return "one";
            if (t === 2 && h !== 12) return "two";
            if (t === 3 && h !== 13) return "few";
          }
          return "other";
        }
        if (lang === "fr" || lang === "pt") return (a === 0 || a === 1) ? "one" : "other";
        return a === 1 ? "one" : "other";
      };
      PluralRules.prototype.resolvedOptions = function () {
        return {
          locale: this._locale, type: this._type,
          pluralCategories: this._type === "cardinal" ? ["one", "other"] : ["one", "two", "few", "other"],
          minimumIntegerDigits: this._minInt, minimumFractionDigits: this._minFrac, maximumFractionDigits: this._maxFrac
        };
      };
      PluralRules.supportedLocalesOf = supportedLocalesOf;

      // ── ListFormat ──────────────────────────────────────────────
      function ListFormat(locales, options) {
        if (!(this instanceof ListFormat)) return new ListFormat(locales, options);
        options = options || {};
        this._locale = normLocale(locales);
        this._type = options.type === "disjunction" ? "disjunction" : (options.type === "unit" ? "unit" : "conjunction");
        this._style = options.style || "long";
      }
      ListFormat.prototype.formatToParts = function (list) {
        var arr = [];
        if (list && typeof list.length === "number") for (var i = 0; i < list.length; i++) arr.push(String(list[i]));
        if (!arr.length) return [];
        if (arr.length === 1) return [{ type: "element", value: arr[0] }];
        var zh = langOf(this._locale) === "zh";
        var parts = [];
        var lastConn;
        if (zh) lastConn = this._type === "disjunction" ? "或" : (this._type === "unit" ? "、" : "和");
        else if (this._type === "unit") lastConn = this._style === "narrow" ? " " : ", ";
        else {
          var word = this._type === "disjunction" ? "or" : (this._style === "narrow" ? "&" : "and");
          lastConn = (this._style === "narrow" && this._type !== "disjunction" ? " " : (arr.length > 2 ? ", " : " ")) + word + " ";
        }
        for (var j = 0; j < arr.length; j++) {
          if (j > 0) {
            if (j === arr.length - 1) {
              if (zh) parts.push({ type: "literal", value: lastConn });
              else parts.push({ type: "literal", value: lastConn });
            } else {
              parts.push({ type: "literal", value: zh ? "、" : ", " });
            }
          }
          parts.push({ type: "element", value: arr[j] });
        }
        return parts;
      };
      ListFormat.prototype.format = function (list) {
        var parts = this.formatToParts(list), s = "";
        for (var i = 0; i < parts.length; i++) s += parts[i].value;
        return s;
      };
      ListFormat.prototype.resolvedOptions = function () {
        return { locale: this._locale, type: this._type, style: this._style };
      };
      ListFormat.supportedLocalesOf = supportedLocalesOf;

      // ── Segmenter ───────────────────────────────────────────────
      function Segmenter(locales, options) {
        if (!(this instanceof Segmenter)) return new Segmenter(locales, options);
        options = options || {};
        this._locale = normLocale(locales);
        var g = options.granularity;
        this._granularity = (g === "word" || g === "sentence" || g === "grapheme") ? g : "grapheme";
      }
      function segmentsFor(str, granularity) {
        var s = String(str === undefined ? "" : str);
        var segs = [];
        if (granularity === "word") {
          var re = /\S+|\s+/g, m;
          while ((m = re.exec(s)) !== null) segs.push(m[0]);
        } else if (granularity === "sentence") {
          var re2 = /[^.!?。！？]+[.!?。！？]*\s*/g, m2;
          while ((m2 = re2.exec(s)) !== null) {
            if (m2[0]) segs.push(m2[0]);
            if (re2.lastIndex === m2.index) re2.lastIndex++;
          }
        } else {
          if (typeof Array.from === "function") segs = Array.from(s);
          else for (var i = 0; i < s.length; i++) segs.push(s.charAt(i));
        }
        return segs;
      }
      Segmenter.prototype.segment = function (input) {
        var str = String(input === undefined ? "" : input);
        var segs = segmentsFor(str, this._granularity);
        var items = [], idx = 0;
        for (var i = 0; i < segs.length; i++) {
          items.push({ segment: segs[i], index: idx, input: str });
          idx += segs[i].length;
        }
        return {
          [Symbol.iterator]: function () {
            var k = 0;
            return {
              next: function () {
                if (k < items.length) return { value: items[k++], done: false };
                return { value: undefined, done: true };
              }
            };
          },
          containing: function (codeUnitIndex) {
            var q = Number(codeUnitIndex) || 0;
            for (var j = 0; j < items.length; j++) {
              var it = items[j];
              if (q >= it.index && q < it.index + it.segment.length) return it;
            }
            return undefined;
          }
        };
      };
      Segmenter.prototype.resolvedOptions = function () {
        return { locale: this._locale, granularity: this._granularity };
      };
      Segmenter.supportedLocalesOf = supportedLocalesOf;

      // ── DisplayNames（极简）─────────────────────────────────────
      function DisplayNames(locales, options) {
        if (!(this instanceof DisplayNames)) return new DisplayNames(locales, options);
        options = options || {};
        this._locale = normLocale(locales);
        this._type = options.type || "language";
        this._style = options.style || "long";
      }
      DisplayNames.prototype.of = function (code) { return code === undefined ? undefined : String(code); };
      DisplayNames.prototype.resolvedOptions = function () {
        return { locale: this._locale, style: this._style, type: this._type, fallback: "code" };
      };
      DisplayNames.supportedLocalesOf = supportedLocalesOf;

      function supportedValuesOf(key) {
        var k = String(key);
        if (k === "timeZone") {
          var tz = [];
          for (var z in TZ_OFFSETS) if (hasOwn(TZ_OFFSETS, z)) tz.push(z);
          return tz;
        }
        if (k === "calendar") return ["buddhist", "chinese", "coptic", "dangi", "ethioaa", "ethiopic", "gregory", "hebrew", "indian", "islamic", "islamic-civil", "islamic-rgsa", "islamic-tbla", "islamic-umalqura", "iso8601", "japanese", "persian", "roc"];
        if (k === "currency") return CURRENCY_CODES.slice();
        if (k === "numberingSystem") return ["arab", "arabext", "beng", "deva", "fullwide", "gujr", "guru", "hanidec", "khmr", "knda", "laoo", "latn", "limb", "mlym", "mong", "mymr", "orya", "tamldec", "telu", "thai", "tibt"];
        if (k === "collation") return ["big5han", "compat", "dict", "emoji", "eor", "gb2312", "gbp", "guru", "han", "hani", "hebr", "hira", "jamo", "java", "jpnyc", "kana", "kana-qwerty", "khmer", "korean", "latin", "latn", "mymr", "phonebk", "phonetic", "pinyin", "reformed", "search", "searchjl", "stroke", "tamil", "telu", "thai", "tibt", "trad", "unihan", "zhuyin"];
        if (k === "unit") return ["acre", "bit", "byte", "celsius", "centimeter", "day", "degree", "fahrenheit", "fluid-ounce", "foot", "gallon", "gigabyte", "gram", "hectare", "hour", "inch", "kilobyte", "kilogram", "kilometer", "liter", "megabyte", "meter", "mile", "milliliter", "millimeter", "millisecond", "minute", "month", "ounce", "percent", "petabyte", "pound", "second", "stone", "terabyte", "ton", "week", "yard", "year"];
        return [];
      }

      // 原生 Intl 的 format 是 bound 函数，可解构/传回调（如 [1,2].map(new Intl.NumberFormat().format)）。这里为每个实例绑定。
      function bindFormat(Ctor) {
        function Wrapped(a, b) {
          var inst = new Ctor(a, b);
          inst.format = function (v) { return Ctor.prototype.format.call(inst, v); };
          return inst;
        }
        Wrapped.prototype = Ctor.prototype;
        for (var k in Ctor) if (hasOwn(Ctor, k)) Wrapped[k] = Ctor[k];
        return Wrapped;
      }
      return {
        NumberFormat: bindFormat(NumberFormat),
        DateTimeFormat: bindFormat(DateTimeFormat),
        Collator: Collator,
        RelativeTimeFormat: RelativeTimeFormat,
        PluralRules: PluralRules,
        ListFormat: bindFormat(ListFormat),
        Segmenter: Segmenter,
        DisplayNames: DisplayNames,
        getCanonicalLocales: getCanonicalLocales,
        supportedValuesOf: supportedValuesOf
      };
    })();
    g.Intl = IntlPolyfill;
  }

  // ────────────────────────────────────────────────────────────────
  // 1. console / process / 定时器
  // ────────────────────────────────────────────────────────────────
  if (!g.console) g.console = { log: noop, info: noop, warn: noop, error: noop, debug: noop, trace: noop, assert: noop, time: noop, timeEnd: noop, dir: noop };
  if (!g.process) g.process = {};
  var proc = g.process;
  if (!proc.env) proc.env = {};
  if (!proc.argv) proc.argv = ["bun", "run", "main.mjs"];
  proc.platform = "ios";
  proc.version = proc.version || "v0.0.0-qjs";
  if (!proc.versions) proc.versions = {};
  if (typeof proc.pid !== "number") proc.pid = 1;
  proc.exitCode = proc.exitCode || 0;
  proc.cwd = proc.cwd || function () { return "/"; };
  proc.nextTick = function (fn) { var a = Array.prototype.slice.call(arguments, 1); Promise.resolve().then(function () { fn.apply(null, a); }); };
  proc.hrtime = function (prev) { var ms = Date.now(); return [Math.floor(ms / 1000), (ms % 1000) * 1e6]; };
  proc.hrtime.bigint = function () { return BigInt(Date.now()) * 1000000n; };
  proc.memoryUsage = function () { return { rss: 0, heapTotal: 0, heapUsed: 0, external: 0 }; };
  proc.exit = function (code) { proc.exitCode = code || 0; };
  proc.on = noop; proc.once = noop; proc.off = noop; proc.emit = noop; proc.removeListener = noop; proc.addListener = noop;
  proc.kill = function () { throw new Error("process.kill not supported in embedded QuickJS engine"); };
  proc.stdout = proc.stdout || { write: function () { return true; } };
  proc.stderr = proc.stderr || { write: function () { return true; } };
  proc.stdin = proc.stdin || null;
  proc.getBuiltinModule = function (name) { return g.__a2a_require(name); };

  // 定时器：QuickJS 自带 setTimeout 的可能性不确定 → 用自建（由 microtask 轮询驱动，保证引擎 idle 时也会触发）。
  // 说明：真机上 rquickjs 的 AsyncRuntime 有内建定时器？为稳妥，这里实现最小的 setTimeout/clearTimeout/setInterval：
  // 用 setImmediate 风格 —— 通过 Promise 链 + 宿主 tick。由 `__a2a_tick`（Rust 每轮 idle 后调用）推进到期的回调。
  var timers = { next: 1, map: {} };
  function timeoutHandle(id) {
    return { _id: id, ref: function () { return this; }, unref: function () { return this; }, hasRef: function () { return true; },
      refresh: function () { var t = timers.map[id]; if (t) t.at = Date.now() + t.delay; return this; },
      [Symbol.toPrimitive]: function () { return id; }, toString: function () { return String(id); } };
  }
  g.setTimeout = function (fn, ms) { var a = Array.prototype.slice.call(arguments, 2); var id = timers.next++; timers.map[id] = { fn: fn, at: Date.now() + (ms || 0), args: a, interval: 0, delay: (ms || 0) }; return timeoutHandle(id); };
  g.clearTimeout = function (h) { var id = h && typeof h === "object" ? h._id : h; delete timers.map[id]; };
  g.setInterval = function (fn, ms) { var a = Array.prototype.slice.call(arguments, 2); var id = timers.next++; var every = Math.max(1, ms || 1); timers.map[id] = { fn: fn, at: Date.now() + every, args: a, interval: every, delay: every }; return timeoutHandle(id); };
  g.clearInterval = g.clearTimeout;
  g.queueMicrotask = function (fn) { Promise.resolve().then(fn); };
  g.setImmediate = function (fn) { var a = Array.prototype.slice.call(arguments, 1); return g.setTimeout.apply(null, [fn, 0].concat(a)); };
  g.__a2a_tick = function () {
    var now = Date.now();
    for (var id in timers.map) { var t = timers.map[id]; if (t.at <= now) { try { t.fn.apply(null, t.args); } catch (e) {} if (t.interval) t.at = now + t.interval; else delete timers.map[id]; } }
  };

  // A2A-QJS-CRYPTO-FIX：Rust 桥参数类型适配。
  //   · __a2a_digest / __a2a_hmac 的 bytes/key 是 rquickjs `Vec<u8>`，只接受 JS 普通 Array，
  //     传 Uint8Array 会抛 "Error converting from js 'object' into type 'array'" → 统一经 bridgeU8 转数组；
  //   · __a2a_random(len: i32) -> Vec<u8> 每次最多 1_048_575 字节，返回新数组 → 统一分块（≤1_000_000）取值回填。
  function bridgeU8(x) {
    x = x || [];
    var out = new Array(x.length);
    for (var i = 0; i < x.length; i++) out[i] = x[i] & 255;
    return out;
  }
  function bridgeFillRandom(target, count) {
    var filled = 0;
    while (filled < count) {
      var part = Math.min(65536, count - filled);
      var chunk = globalThis.__a2a_random ? globalThis.__a2a_random(part) : null;
      if (!chunk || typeof chunk.length !== "number" || chunk.length === 0) throw new Error("random bridge unavailable");
      var take = Math.min(part, chunk.length);
      for (var k = 0; k < take; k++) target[filled + k] = chunk[k] & 255;
      filled += take;
    }
    return target;
  }

  // WebCrypto 的 getRandomValues 只接受整数 TypedArray（Uint8/Int16/Uint16/Int32/Uint32），按字节视图填充整个 buffer。
  function fillRandomView(arr) {
    if (!arr || typeof arr !== "object" || !arr.buffer || typeof arr.byteLength !== "number") throw new TypeError("getRandomValues requires an integer typed array");
    var tag = Object.prototype.toString.call(arr);
    if (tag === "[object DataView]") throw new TypeError("getRandomValues does not accept DataView");
    var bpe = arr.BYTES_PER_ELEMENT;
    if (bpe !== 1 && bpe !== 2 && bpe !== 4) throw new TypeError("getRandomValues requires an integer typed array");
    var view = new Uint8Array(arr.buffer, arr.byteOffset || 0, arr.byteLength);
    bridgeFillRandom(view, view.length);
    return arr;
  }
  // WebCrypto-lite（插件常用 crypto.randomUUID() / crypto.getRandomValues()；Node 用户可从 node:crypto 走完整桥）
  if (!g.crypto) {
    g.crypto = {
      getRandomValues: function (arr) { return fillRandomView(arr); },
      randomUUID: function () { return g.__a2a_uuid(); },
      subtle: {
        digest: function (alg, data) {
          try {
            var name = typeof alg === "string" ? alg : (alg && alg.name) || "";
            if (data === null || data === undefined || typeof data.byteLength !== "number") return Promise.reject(new TypeError("subtle.digest requires a BufferSource"));
            var view = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset || 0, data.byteLength);
            var out = g.__a2a_digest(normHashAlg(name), Array.prototype.slice.call(view));
            return Promise.resolve(new Uint8Array(out).buffer);
          } catch (e) { return Promise.reject(e); }
        },
      },
    };
  }

  // ────────────────────────────────────────────────────────────────
  // 2. Buffer
  // ────────────────────────────────────────────────────────────────
  class BufferE extends Uint8Array {
    static from(value, enc) {
      if (typeof value === "string") return BufferE._fromString(value, enc || "utf8");
      if (value instanceof ArrayBuffer) return new BufferE(value);
      if (ArrayBuffer.isView(value)) return new BufferE(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
      if (Array.isArray(value) || (value && typeof value.length === "number")) return new BufferE(value);
      return new BufferE(0);
    }
    static _fromString(s, enc) {
      if (enc === "base64" || enc === "base64url") { var b = g.__a2a_b64decode(s, enc); return new BufferE(b); }
      if (enc === "hex") { var n = s.length >> 1, out = new BufferE(n); for (var i = 0; i < n; i++) out[i] = parseInt(s.substr(i * 2, 2), 16); return out; }
      if (enc === "latin1" || enc === "binary") { var arr = new BufferE(s.length); for (var j = 0; j < s.length; j++) arr[j] = s.charCodeAt(j) & 255; return arr; }
      return new BufferE(g.__a2a_utf8encode(s));
    }
    static alloc(n, fill) { var b = new BufferE(n); if (fill !== undefined) b.fill(fill); return b; }
    static allocUnsafe(n) { return new BufferE(n); }
    static isBuffer(v) { return v instanceof BufferE || v instanceof Uint8Array; }
    static isView(v) { return ArrayBuffer.isView(v); }
    static concat(list, totalLength) {
      var len = 0; for (var i = 0; i < list.length; i++) len += list[i].byteLength;
      if (totalLength !== undefined) len = totalLength;
      var out = new BufferE(len), off = 0;
      for (var k = 0; k < list.length && off < len; k++) { var src = list[k]; var n = Math.min(src.byteLength, len - off); out.set(src.subarray ? src.subarray(0, n) : src, off); off += n; }
      return out;
    }
    static byteLength(s, enc) { if (typeof s !== "string") return s.byteLength || s.length || 0; if (enc === "utf8" || enc === "utf-8") return g.__a2a_utf8encode(s).length; if (enc === "base64" || enc === "base64url") return g.__a2a_b64decode(s, enc).length; return s.length; }
    toString(enc, start, end) {
      var sub = (start !== undefined || end !== undefined) ? this.subarray(start || 0, end === undefined ? this.length : end) : this;
      enc = enc || "utf8";
      if (enc === "base64") return g.__a2a_b64encode(sub, "base64");
      if (enc === "base64url") return g.__a2a_b64encode(sub, "base64url");
      if (enc === "hex") { var s = ""; for (var i = 0; i < sub.length; i++) s += (sub[i] < 16 ? "0" : "") + sub[i].toString(16); return s; }
      if (enc === "latin1" || enc === "binary") { var r = ""; for (var j = 0; j < sub.length; j++) r += String.fromCharCode(sub[j]); return r; }
      return g.__a2a_utf8decode(sub);
    }
  }
  g.Buffer = g.Buffer || BufferE;
  if (g.Buffer !== BufferE) { /* host may have supplied; keep ours for consistency */ g.Buffer = BufferE; }

  // atob / btoa
  g.atob = g.atob || function (s) { return g.__a2a_utf8decode(g.__a2a_b64decode(String(s), "base64")); };
  g.btoa = g.btoa || function (s) { return g.__a2a_b64encode(g.__a2a_utf8encode(String(s)), "base64"); };

  // ────────────────────────────────────────────────────────────────
  // 3. DOMException / AbortSignal / AbortController
  // ────────────────────────────────────────────────────────────────
  if (typeof g.DOMException === "undefined") {
    g.DOMException = function DOMException(message, name) {
      var e = Error.call(this, message); this.message = message || ""; this.name = name || "Error";
      if (e && e.stack) this.stack = e.stack;
    };
    g.DOMException.prototype = Object.create(Error.prototype);
    g.DOMException.prototype.constructor = g.DOMException;
  }
  // EventTarget / Event / MessageEvent（websocket.mjs 用）
  if (typeof g.Event === "undefined") {
    g.Event = function Event(type, init) { this.type = type; this.bubbles = !!(init && init.bubbles); this.cancelable = !!(init && init.cancelable); this.defaultPrevented = false; };
  }
  if (typeof g.MessageEvent === "undefined") {
    g.MessageEvent = function MessageEvent(type, init) { g.Event.call(this, type); this.data = init && init.data; this.origin = init && init.origin; };
    g.MessageEvent.prototype = Object.create(g.Event.prototype); g.MessageEvent.prototype.constructor = g.MessageEvent;
  }
  if (typeof g.EventTarget === "undefined") {
    g.EventTarget = function EventTarget() { this._listeners = {}; };
    g.EventTarget.prototype.addEventListener = function (type, fn) { if (!fn) return; (this._listeners[type] = this._listeners[type] || []).push(fn); };
    g.EventTarget.prototype.removeEventListener = function (type, fn) { var l = this._listeners[type]; if (!l) return; var i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); };
    g.EventTarget.prototype.dispatchEvent = function (ev) { var l = (this._listeners[ev.type] || []).slice(); for (var i = 0; i < l.length; i++) { try { l[i].call(this, ev); } catch (e) {} } return true; };
  }
  if (typeof g.Blob === "undefined") {
    g.Blob = function Blob(parts, opts) { var total = 0; var bufs = []; for (var i = 0; i < (parts || []).length; i++) { var p = parts[i]; var b = (p instanceof Uint8Array) ? p : g.__a2a_utf8encode(String(p)); bufs.push(b); total += b.length; } this._parts = bufs; this.size = total; this.type = (opts && opts.type) || ""; };
    g.Blob.prototype.arrayBuffer = function () { var out = new Uint8Array(this.size), off = 0; for (var i = 0; i < this._parts.length; i++) { out.set(this._parts[i], off); off += this._parts[i].length; } return Promise.resolve(out.buffer); };
    g.Blob.prototype.text = function () { return this.arrayBuffer().then(function (b) { return g.__a2a_utf8decode(new Uint8Array(b)); }); };
    g.Blob.prototype.slice = function (a, b) { return new Blob([this._joined().subarray(a || 0, b === undefined ? this.size : b)], { type: this.type }); };
    g.Blob.prototype._joined = function () { return g.Buffer.concat(this._parts); };
  }
  function AbortSignalE() { this.aborted = false; this.reason = undefined; this._l = []; this.onabort = null; }
  AbortSignalE.prototype.addEventListener = function (t, fn, o) { if (t === "abort" && fn) this._l.push(fn); if (o && o.once) fn.__once = true; };
  AbortSignalE.prototype.removeEventListener = function (t, fn) { if (t !== "abort") return; var i = this._l.indexOf(fn); if (i >= 0) this._l.splice(i, 1); };
  AbortSignalE.prototype.throwIfAborted = function () { if (this.aborted) throw (this.reason !== undefined ? this.reason : new g.DOMException("The operation was aborted", "AbortError")); };
  AbortSignalE.prototype._fire = function () {
    this.aborted = true;
    var l = this._l.slice();
    for (var i = 0; i < l.length; i++) { try { l[i].call(this, { type: "abort", target: this }); } catch (e) {} }
    if (this.onabort) { try { this.onabort({ type: "abort", target: this }); } catch (e) {} }
  };
  AbortSignalE.any = function (list) {
    var out = new AbortSignalE();
    for (var i = 0; i < list.length; i++) { (function (s) { if (!s) return; if (s.aborted) { out.reason = s.reason; out._fire(); return; } s.addEventListener("abort", function () { out.reason = s.reason; out._fire(); }); })(list[i]); }
    return out;
  };
  AbortSignalE.timeout = function (ms) { var out = new AbortSignalE(); g.setTimeout(function () { out.reason = new g.DOMException("The operation timed out", "TimeoutError"); out._fire(); }, ms); return out; };
  AbortSignalE.abort = function (reason) { var out = new AbortSignalE(); out.reason = reason; out._fire(); return out; };
  g.AbortSignal = AbortSignalE;
  g.AbortController = function AbortController() { this.signal = new AbortSignalE(); };
  g.AbortController.prototype.abort = function (reason) { if (this.signal.aborted) return; this.signal.reason = reason !== undefined ? reason : new g.DOMException("The operation was aborted", "AbortError"); this.signal._fire(); };

  // structuredClone（JSON 往返）
  g.structuredClone = g.structuredClone || function (v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); };

  // ────────────────────────────────────────────────────────────────
  // 4. URL / URLSearchParams
  // ────────────────────────────────────────────────────────────────
  class URLSearchParamsE {
    constructor(init) {
      this._p = [];
      if (typeof init === "string") { var s = init.charAt(0) === "?" ? init.slice(1) : init; if (s) { var parts = s.split("&"); for (var i = 0; i < parts.length; i++) { if (!parts[i]) continue; var eq = parts[i].indexOf("="); var k = eq < 0 ? parts[i] : parts[i].slice(0, eq); var v = eq < 0 ? "" : parts[i].slice(eq + 1); this._p.push([decodeURIComponent(k.replace(/\+/g, " ")), decodeURIComponent(v.replace(/\+/g, " "))]); } } }
      else if (init instanceof URLSearchParamsE) { this._p = init._p.map(function (e) { return [e[0], e[1]]; }); }
      else if (Array.isArray(init)) { this._p = init.map(function (e) { return [String(e[0]), String(e[1])]; }); }
      else if (init && typeof init === "object") { for (var k in init) if (hasOwn(init, k)) this._p.push([k, String(init[k])]); }
    }
    get(k) { for (var i = 0; i < this._p.length; i++) if (this._p[i][0] === k) return this._p[i][1]; return null; }
    getAll(k) { var o = []; for (var i = 0; i < this._p.length; i++) if (this._p[i][0] === k) o.push(this._p[i][1]); return o; }
    set(k, v) { var hit = false; var out = []; for (var i = 0; i < this._p.length; i++) { if (this._p[i][0] === k) { if (!hit) { out.push([k, String(v)]); hit = true; } } else out.push(this._p[i]); } if (!hit) out.push([k, String(v)]); this._p = out; }
    append(k, v) { this._p.push([String(k), String(v)]); }
    has(k) { return this._p.some(function (e) { return e[0] === k; }); }
    delete(k) { this._p = this._p.filter(function (e) { return e[0] !== k; }); }
    sort() { this._p.sort(function (a, b) { return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0; }); }
    forEach(fn, self) { for (var i = 0; i < this._p.length; i++) fn.call(self, this._p[i][1], this._p[i][0], this); }
    entries() { return this._p.map(function (e) { return [e[0], e[1]]; })[Symbol.iterator](); }
    keys() { return this._p.map(function (e) { return e[0]; })[Symbol.iterator](); }
    values() { return this._p.map(function (e) { return e[1]; })[Symbol.iterator](); }
    [Symbol.iterator]() { return this.entries(); }
    toString() { return this._p.map(function (e) { return encodeURIComponent(e[0]).replace(/%20/g, "+") + "=" + encodeURIComponent(e[1]).replace(/%20/g, "+"); }).join("&"); }
  }
  g.URLSearchParams = URLSearchParamsE;
  class URLE {
    constructor(input, base) {
      var s = String(input);
      var m = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/(?:([^@\/]*@)?)([^\/:?#]*)(?::(\d+))?(.*)$/.exec(s);
      var proto, userinfo = "", host, port, rest;
      if (m) { proto = m[1].toLowerCase(); userinfo = (m[2] || "").slice(0, -1); host = m[3]; port = m[4] || ""; rest = m[5] || ""; }
      else if (base) { var b = new URLE(base); var rel = s; if (rel.charAt(0) !== "/") { var dir = b.pathname.slice(0, b.pathname.lastIndexOf("/") + 1); rel = dir + rel; } proto = b.protocol.slice(0, -1); host = b.hostname; port = b.port === "443" || b.port === "80" || b.port === "" ? "" : b.port; rest = rel; userinfo = b.username ? (b.username + (b.password ? ":" + b.password : "")) : ""; }
      else throw new TypeError("Invalid URL: " + s);
      var hashIdx = rest.indexOf("#"); var hash = ""; if (hashIdx >= 0) { hash = rest.slice(hashIdx); rest = rest.slice(0, hashIdx); }
      var qIdx = rest.indexOf("?"); var search = ""; if (qIdx >= 0) { search = rest.slice(qIdx); rest = rest.slice(0, qIdx); }
      var pathname = rest || "/";
      this.protocol = proto + ":"; this.hostname = host; this.port = port; this.pathname = pathname; this.search = search; this.hash = hash;
      this.searchParams = new URLSearchParamsE(search);
      var at = userinfo.indexOf(":"); this.username = at >= 0 ? userinfo.slice(0, at) : userinfo; this.password = at >= 0 ? userinfo.slice(at + 1) : "";
    }
    get origin() { return this.protocol + "//" + this.host; }
    get host() { return this.port ? this.hostname + ":" + this.port : this.hostname; }
    set host(v) { var c = v.lastIndexOf(":"); if (c > 0) { this.hostname = v.slice(0, c); this.port = v.slice(c + 1); } else { this.hostname = v; this.port = ""; } }
    get href() { var u = this.username ? (this.username + (this.password ? ":" + this.password : "") + "@") : ""; var q = this.searchParams.toString(); var s = this.search; if (q && q !== s.slice(1)) s = "?" + q; return this.protocol + "//" + u + this.host + this.pathname + s + this.hash; }
    toString() { return this.href; }
    toJSON() { return this.href; }
    static canParse(s, base) { try { new URLE(s, base); return true; } catch (e) { return false; } }
  }
  g.URL = URLE;

  // ────────────────────────────────────────────────────────────────
  // 5. Headers / Request / Response / ReadableStream
  // ────────────────────────────────────────────────────────────────
  class HeadersE {
    constructor(init) {
      this._m = new Map();
      if (init instanceof HeadersE) { init._m.forEach(function (v, k) { this._m.set(k, v); }, this); }
      else if (Array.isArray(init)) { for (var i = 0; i < init.length; i++) this.append(init[i][0], init[i][1]); }
      else if (init && typeof init === "object") { var keys = Object.keys(init); for (var k = 0; k < keys.length; k++) this.append(keys[k], init[keys[k]]); }
    }
    get(n) { var v = this._m.get(String(n).toLowerCase()); return v === undefined ? null : v; }
    set(n, v) { this._m.set(String(n).toLowerCase(), String(v)); }
    append(n, v) { var k = String(n).toLowerCase(); this._m.set(k, this._m.has(k) ? this._m.get(k) + ", " + v : String(v)); }
    delete(n) { this._m.delete(String(n).toLowerCase()); }
    has(n) { return this._m.has(String(n).toLowerCase()); }
    forEach(fn, self) { this._m.forEach(function (v, k) { fn.call(self, v, k, this); }, this); }
    entries() { return this._m.entries(); }
    keys() { return this._m.keys(); }
    values() { return this._m.values(); }
    [Symbol.iterator]() { return this._m.entries(); }
  }
  g.Headers = HeadersE;

  // 最小 ReadableStream：支持 getReader().read()/releaseLock()、for await（异步迭代）、pipeTo 不需要。
  class ReadableStreamE {
    constructor(source, strategy) {
      this._q = []; this._waiters = []; this._done = false; this._err = null; this._source = source || {};
      this._controller = {
        enqueue: function (chunk) { if (this._done) return; this._q.push(chunk); this._wake(); }.bind(this),
        close: function () { this._done = true; this._wake(); }.bind(this),
        error: function (e) { this._err = e; this._done = true; this._wake(); }.bind(this),
      };
      this.locked = false;
      var self = this;
      if (typeof source.start === "function") { try { source.start(this._controller); } catch (e) { this._controller.error(e); } }
    }
    _wake() { var ws = this._waiters; this._waiters = []; for (var i = 0; i < ws.length; i++) ws[i](); }
    getReader() {
      var self = this; this.locked = true;
      return {
        read: function () {
          return new Promise(function (resolve, reject) {
            function attempt() {
              if (self._err) return reject(self._err);
              if (self._q.length) return resolve({ done: false, value: self._q.shift() });
              if (self._done) return resolve({ done: true, value: undefined });
              self._waiters.push(attempt);
              if (typeof self._source.pull === "function") { try { self._source.pull(self._controller); } catch (e) { reject(e); } }
            }
            attempt();
          });
        },
        releaseLock: function () { self.locked = false; },
        cancel: function (reason) { self._done = true; self._wake(); if (typeof self._source.cancel === "function") { try { self._source.cancel(reason); } catch (e) {} } return Promise.resolve(); },
      };
    }
    [Symbol.asyncIterator]() { var reader = this.getReader(); return { next: function () { return reader.read(); }, return: function () { reader.releaseLock(); return Promise.resolve({ done: true, value: undefined }); } }; }
  }
  g.ReadableStream = ReadableStreamE;

  // FormData: multipart/form-data encoder used by host images.mjs edit uploads.
  // fetch.mjs sets `content-type: multipart/form-data; boundary=<_boundary>` when
  // a FormData body is passed without an explicit content-type header.
  class FormDataE {
    constructor() {
      this._entries = [];
      this._boundary = "----a2aformdata" + Math.random().toString(16).slice(2) + Date.now().toString(16);
    }
    append(name, value, filename) {
      this._entries.push([String(name), value, filename === undefined ? undefined : String(filename)]);
    }
    set(name, value, filename) {
      var n = String(name);
      var next = [];
      var replaced = false;
      for (var i = 0; i < this._entries.length; i++) {
        if (this._entries[i][0] === n) { if (!replaced) { next.push([n, value, filename === undefined ? undefined : String(filename)]); replaced = true; } }
        else next.push(this._entries[i]);
      }
      if (!replaced) next.push([n, value, filename === undefined ? undefined : String(filename)]);
      this._entries = next;
    }
    delete(name) { var n = String(name); this._entries = this._entries.filter(function (e) { return e[0] !== n; }); }
    has(name) { var n = String(name); return this._entries.some(function (e) { return e[0] === n; }); }
    get(name) { var n = String(name); for (var i = 0; i < this._entries.length; i++) if (this._entries[i][0] === n) return this._entries[i][1]; return null; }
    getAll(name) { var n = String(name); return this._entries.filter(function (e) { return e[0] === n; }).map(function (e) { return e[1]; }); }
    forEach(fn, self) { for (var i = 0; i < this._entries.length; i++) fn.call(self, this._entries[i][1], this._entries[i][0], this); }
    entries() { return this._entries.map(function (e) { return [e[0], e[1]]; })[Symbol.iterator](); }
    keys() { return this._entries.map(function (e) { return e[0]; })[Symbol.iterator](); }
    values() { return this._entries.map(function (e) { return e[1]; })[Symbol.iterator](); }
    [Symbol.iterator]() { return this.entries(); }
    _encode() {
      var chunks = [];
      var B = g.Buffer;
      var q = function (s) { return String(s).replace(/"/g, "%22").replace(/\r/g, "%0D").replace(/\n/g, "%0A"); };
      for (var i = 0; i < this._entries.length; i++) {
        var entry = this._entries[i];
        var name = q(entry[0]);
        var value = entry[1];
        var filename = entry[2];
        var isBlob = value && typeof value === "object" && typeof value.arrayBuffer === "function";
        chunks.push(g.__a2a_utf8encode("--" + this._boundary + "\r\n"));
        if (isBlob) {
          if (filename === undefined) filename = "blob";
          chunks.push(g.__a2a_utf8encode("Content-Disposition: form-data; name=\"" + name + "\"; filename=\"" + q(filename) + "\"\r\n"));
          chunks.push(g.__a2a_utf8encode("Content-Type: " + (value.type || "application/octet-stream") + "\r\n\r\n"));
          var bytes;
          if (typeof value._joined === "function") bytes = value._joined();
          else if (value._parts) bytes = B.concat(value._parts);
          else throw new Error("FormData blob is not synchronously readable");
          chunks.push(bytes);
          chunks.push(g.__a2a_utf8encode("\r\n"));
        } else {
          chunks.push(g.__a2a_utf8encode("Content-Disposition: form-data; name=\"" + name + "\"\r\n\r\n"));
          chunks.push(g.__a2a_utf8encode(String(value)));
          chunks.push(g.__a2a_utf8encode("\r\n"));
        }
      }
      chunks.push(g.__a2a_utf8encode("--" + this._boundary + "--\r\n"));
      return B.concat(chunks);
    }
  }
  g.FormData = g.FormData || FormDataE;
  if (g.FormData !== FormDataE) g.FormData = FormDataE;
  function bodyTextOf(body) {
    if (body === undefined || body === null) return "";
    if (g.FormData && body instanceof g.FormData) return g.__a2a_utf8decode(body._encode());
    if (typeof body === "string") return body;
    if (body instanceof ArrayBuffer) return g.__a2a_utf8decode(new Uint8Array(body));
    if (ArrayBuffer.isView(body)) return g.__a2a_utf8decode(new Uint8Array(body.buffer, body.byteOffset, body.byteLength));
    return String(body);
  }
  function bodyBytesOf(body) {
    if (body === undefined || body === null) return new Uint8Array(0);
    if (g.FormData && body instanceof g.FormData) return body._encode();
    if (typeof body === "string") return g.__a2a_utf8encode(body);
    if (body instanceof ArrayBuffer) return new Uint8Array(body);
    if (ArrayBuffer.isView(body)) return new Uint8Array(body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength));
    return g.__a2a_utf8encode(String(body));
  }
  class ResponseE {
    constructor(body, init) {
      init = init || {};
      this.status = init.status === undefined ? 200 : init.status;
      this.statusText = init.statusText || "";
      this.headers = init.headers instanceof HeadersE ? init.headers : new HeadersE(init.headers || {});
      this.ok = this.status >= 200 && this.status < 300;
      this.url = init.url || "";
      this.redirected = false; this.type = "default"; this.bodyUsed = false;
      this._body = body;
    }
    _readerFactory() {
      var self = this;
      if (this._body && typeof this._body.getReader === "function") return this._body;
      return null;
    }
    get body() {
      if (!this._body) return null;
      if (this._body instanceof ReadableStreamE) return this._body;
      var bytes = bodyBytesOf(this._body);
      var ctrl = null, sent = false;
      return new ReadableStreamE({ start: function (c) { ctrl = c; }, pull: function (c) { if (!sent) { sent = true; c.enqueue(bytes); c.close(); } } });
    }
    async arrayBuffer() {
      if (this.bodyUsed) throw new TypeError("Body has already been consumed.");
      this.bodyUsed = true;
      var stream = this._body instanceof ReadableStreamE ? this._body : null;
      if (!stream) { var u8 = bodyBytesOf(this._body); return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength); }
      var reader = stream.getReader(); var chunks = []; var total = 0;
      for (;;) { var r = await reader.read(); if (r.done) break; var c = r.value; var u = c instanceof Uint8Array ? c : (typeof c === "string" ? g.__a2a_utf8encode(c) : new Uint8Array(c)); chunks.push(u); total += u.length; }
      var out = new Uint8Array(total), off = 0; for (var i = 0; i < chunks.length; i++) { out.set(chunks[i], off); off += chunks[i].length; }
      return out.buffer;
    }
    async text() { return g.__a2a_utf8decode(new Uint8Array(await this.arrayBuffer())); }
    async json() { return JSON.parse(await this.text()); }
    async blob() { var b = await this.arrayBuffer(); return new g.Blob([new Uint8Array(b)], { type: this.headers.get("content-type") || "" }); }
    clone() { return new ResponseE(this._body, { status: this.status, statusText: this.statusText, headers: this.headers, url: this.url }); }
  }
  g.Response = ResponseE;
  class RequestE {
    constructor(input, init) {
      init = init || {};
      var isReq = input instanceof RequestE;
      this.url = String(isReq ? input.url : input);
      this.method = (init.method || (isReq ? input.method : "GET")).toUpperCase();
      this.headers = init.headers instanceof HeadersE ? init.headers : new HeadersE(init.headers || (isReq ? input.headers : undefined));
      this._body = init.body !== undefined ? init.body : (isReq ? input._body : undefined);
      this.signal = init.signal || (isReq ? input.signal : undefined);
      this.redirect = init.redirect || "follow"; this.mode = "cors"; this.credentials = "same-origin";
      this.bodyUsed = false;
      this.cache = init.cache || "default";
    }
    async arrayBuffer() { this.bodyUsed = true; var u8 = bodyBytesOf(this._body); return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength); }
    async text() { return g.__a2a_utf8decode(new Uint8Array(await this.arrayBuffer())); }
    async json() { return JSON.parse(await this.text()); }
    clone() { var r = new RequestE(this.url, { method: this.method, headers: this.headers, body: this._body, signal: this.signal, redirect: this.redirect }); return r; }
  }
  g.Request = RequestE;

  // TextEncoder / TextDecoder
  g.TextEncoder = g.TextEncoder || function TextEncoder() { this.encoding = "utf-8"; };
  g.TextEncoder.prototype.encode = function (s) { return new Uint8Array(g.__a2a_utf8encode(String(s === undefined ? "" : s))); };
  g.TextEncoder.prototype.encodeInto = function (s, dest) { var u = this.encode(s); var n = Math.min(dest.length, u.length); dest.set(u.subarray(0, n)); return { read: s.length, written: n }; };
  g.TextDecoder = g.TextDecoder || function TextDecoder(label) { this.encoding = (label || "utf-8").toLowerCase(); };
  g.TextDecoder.prototype.decode = function (buf) { if (!buf) return ""; var u = buf instanceof Uint8Array ? buf : (buf instanceof ArrayBuffer ? new Uint8Array(buf) : ArrayBuffer.isView(buf) ? new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) : g.__a2a_utf8encode(String(buf))); return g.__a2a_utf8decode(u); };

  // ────────────────────────────────────────────────────────────────
  // 6. crypto（node:crypto）：走 Rust 桥的同步实现
  // ────────────────────────────────────────────────────────────────
  function bytesOfChunk(data, enc) {
    if (typeof data === "string") {
      if (enc === "hex") { var n = data.length >> 1, out = new Uint8Array(n); for (var i = 0; i < n; i++) out[i] = parseInt(data.substr(i * 2, 2), 16); return out; }
      if (enc === "base64" || enc === "base64url") return new Uint8Array(g.__a2a_b64decode(data, enc));
      if (enc === "latin1" || enc === "binary") { var a = new Uint8Array(data.length); for (var j = 0; j < data.length; j++) a[j] = data.charCodeAt(j) & 255; return a; }
      return g.__a2a_utf8encode(data);
    }
    if (Array.isArray(data)) return new Uint8Array(bridgeU8(data));
    if (data instanceof Uint8Array) return data;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    return g.__a2a_utf8encode(String(data));
  }
  var HASH_ALGS = { sha256: 1, sha512: 1, sha384: 1, sha1: 1, md5: 1 };
  var HMAC_ALGS = { sha256: 1, sha512: 1, sha384: 1, sha1: 1 };
  function normHashAlg(alg) { return String(alg).toLowerCase().replace(/-/g, ""); }
  function Hash(alg) {
    this._alg = normHashAlg(alg);
    if (!HASH_ALGS[this._alg]) throw new Error("Digest method not supported: " + alg);
    this._chunks = []; this._len = 0;
  }
  Hash.prototype.update = function (data, enc) { var b = bytesOfChunk(data, enc); this._chunks.push(b); this._len += b.length; return this; };
  Hash.prototype.digest = function (enc) {
    var joined = new Uint8Array(this._len), off = 0; for (var i = 0; i < this._chunks.length; i++) { joined.set(this._chunks[i], off); off += this._chunks[i].length; }
    var out = globalThis.__a2a_digest ? globalThis.__a2a_digest(this._alg, bridgeU8(joined)) : null; // Rust 注入：返回原始字节数组
    if (!out) throw new Error("digest bridge unavailable: " + this._alg);
    this._chunks = []; this._len = 0;
    if (!enc) return new BufferE(bridgeU8(out));
    if (enc === "hex") { var s = ""; for (var k = 0; k < out.length; k++) s += (out[k] < 16 ? "0" : "") + out[k].toString(16); return s; }
    if (enc === "base64" || enc === "base64url") return g.__a2a_b64encode(out, enc);
    if (enc === "latin1" || enc === "binary") { var r = ""; for (var m = 0; m < out.length; m++) r += String.fromCharCode(out[m]); return r; }
    return out;
  };
  function Hmac(alg, key) {
    this._alg = normHashAlg(alg);
    if (!HMAC_ALGS[this._alg]) throw new Error("Hmac algorithm not supported: " + alg);
    var keyB = bytesOfChunk(typeof key === "object" && key !== null && typeof key.byteLength === "number" ? key : key);
    this._key = keyB; this._chunks = []; this._len = 0;
  }
  Hmac.prototype.update = function (data, enc) { var b = bytesOfChunk(data, enc); this._chunks.push(b); this._len += b.length; return this; };
  Hmac.prototype.digest = function (enc) {
    var joined = new Uint8Array(this._len), off = 0; for (var i = 0; i < this._chunks.length; i++) { joined.set(this._chunks[i], off); off += this._chunks[i].length; }
    var out = globalThis.__a2a_hmac ? globalThis.__a2a_hmac(this._alg, bridgeU8(this._key), bridgeU8(joined)) : null;
    if (!out) throw new Error("hmac bridge unavailable: " + this._alg);
    if (!enc) return new BufferE(bridgeU8(out));
    if (enc === "hex") { var s = ""; for (var k = 0; k < out.length; k++) s += (out[k] < 16 ? "0" : "") + out[k].toString(16); return s; }
    if (enc === "base64" || enc === "base64url") return g.__a2a_b64encode(out, enc);
    return out;
  };
  var nodeCrypto = {
    createHash: function (alg) { return new Hash(alg); },
    createHmac: function (alg, key) { return new Hmac(alg, key); },
    randomUUID: function () { return globalThis.__a2a_uuid ? globalThis.__a2a_uuid() : "00000000-0000-4000-8000-000000000000".replace(/[08]/g, function () { return Math.floor(Math.random() * 16).toString(16); }); },
    randomBytes: function (n, cb) {
      if (n === undefined) n = 0;
      n = Number(n);
      if (!isFinite(n) || n < 0 || Math.floor(n) !== n) throw new RangeError("randomBytes: n must be a non-negative integer");
      if (n > 268435456) throw new RangeError("randomBytes: n too large");
      var out = new Uint8Array(n);
      bridgeFillRandom(out, n);
      var buf = g.Buffer.from(out);
      if (typeof cb === "function") { cb(null, buf); return; }
      return buf;
    },
    getRandomValues: function (arr) { return fillRandomView(arr); },
    randomFillSync: function (buf, off, len) {
      if (buf === null || buf === undefined || typeof buf.byteLength !== "number") throw new TypeError("randomFillSync requires an ArrayBufferView");
      var view = buf instanceof ArrayBuffer ? new Uint8Array(buf) : new Uint8Array(buf.buffer, buf.byteOffset || 0, buf.byteLength);
      var start = typeof off === "number" ? off : 0;
      var count = typeof len === "number" ? len : view.length - start;
      if (start < 0 || count < 0 || start + count > view.length) throw new RangeError("randomFillSync: out of range");
      bridgeFillRandom(view.subarray(start, start + count), count);
      return buf;
    },
    timingSafeEqual: function (a, b) { if (a.length !== b.length) return false; var r = 0; for (var i = 0; i < a.length; i++) r |= a[i] ^ b[i]; return r === 0; },
  };
  nodeCrypto.webcrypto = { subtle: g.crypto.subtle, getRandomValues: function (arr) { return fillRandomView(arr); } };
  nodeCrypto.default = nodeCrypto;

  // ────────────────────────────────────────────────────────────────
  // 7. node:path / node:url / node:os / node:events / node:async_hooks
  // ────────────────────────────────────────────────────────────────
  function posixNormalize(p) {
    p = String(p); if (!p) return ".";
    var abs = p.charAt(0) === "/";
    var parts = p.split("/"); var out = [];
    for (var i = 0; i < parts.length; i++) { var s = parts[i]; if (!s || s === ".") continue; if (s === "..") { if (out.length && out[out.length - 1] !== "..") out.pop(); else if (!abs) out.push(".."); } else out.push(s); }
    var r = (abs ? "/" : "") + out.join("/"); return r || (abs ? "/" : ".");
  }
  function posixJoin() {
    var args = []; for (var i = 0; i < arguments.length; i++) args.push(arguments[i]);
    var joined = args.filter(function (x) { return x !== undefined && x !== null && x !== ""; }).map(String).join("/");
    return posixNormalize(joined);
  }
  function posixResolve() {
    var args = []; for (var i = 0; i < arguments.length; i++) args.push(arguments[i]);
    var resolved = ""; var abs = false;
    for (var k = args.length - 1; k >= 0 && !abs; k--) { var p = String(args[k] || ""); if (!p) continue; resolved = p + (resolved ? "/" + resolved : ""); abs = p.charAt(0) === "/"; }
    if (!abs) resolved = (proc.cwd ? proc.cwd() : "/") + (resolved ? "/" + resolved : "");
    return posixNormalize(resolved);
  }
  function posixDirname(p) { p = String(p); var i = p.lastIndexOf("/"); if (i < 0) return "."; if (i === 0) return "/"; return p.slice(0, i) || "/"; }
  function posixBasename(p, ext) { p = String(p); var b = p.slice(p.lastIndexOf("/") + 1); if (ext && b.endsWith(ext)) b = b.slice(0, b.length - ext.length); return b; }
  function posixExtname(p) { p = String(p); var b = posixBasename(p); var i = b.lastIndexOf("."); if (i <= 0) return ""; return b.slice(i); }
  function posixRelative(from, to) {
    var f = posixResolve(from).split("/").filter(Boolean), t = posixResolve(to).split("/").filter(Boolean);
    var i = 0; while (i < f.length && i < t.length && f[i] === t[i]) i++;
    var up = []; for (var k = i; k < f.length; k++) up.push("..");
    var down = t.slice(i); var all = up.concat(down); return all.join("/") || "";
  }
  var pathAll = function (impl) {
    return function () {
      var O = { sep: "/", delimiter: ":", join: posixJoin, resolve: posixResolve, relative: posixRelative, isAbsolute: function (p) { return String(p).charAt(0) === "/"; }, dirname: posixDirname, basename: posixBasename, extname: posixExtname, normalize: posixNormalize, parse: function (p) { var b = posixBasename(p); var ext = posixExtname(p); return { root: p.charAt(0) === "/" ? "/" : "", dir: p.indexOf("/") >= 0 ? p.slice(0, p.lastIndexOf("/")) || "/" : "", base: b, ext: ext, name: b.slice(0, b.length - ext.length) }; }, format: function (o) { var d = o.dir ? o.dir + "/" : ""; var b = o.base || (o.name || "") + (o.ext || ""); return d + b; }, toNamespacedPath: function (p) { return p; }, posix: null, win32: null };
      O.posix = O; O.win32 = O; return O;
    }();
  }();
  nodeCrypto.default = nodeCrypto;

  var nodePath = pathAll;
  var nodeUrl = {
    pathToFileURL: function (p) {
      var s = String(p); if (s.indexOf("file://") === 0) return new URLE(s);
      var enc = s.split("/").map(function (seg) { return encodeURIComponent(seg); }).join("/");
      if (enc.charAt(0) !== "/") enc = "/" + enc;
      return new URLE("file://" + enc);
    },
    fileURLToPath: function (u) { var s = String(u && u.href ? u.href : u); if (s.indexOf("file://") === 0) s = s.slice(7); return decodeURIComponent(s); },
    URL: URLE, URLSearchParams: URLSearchParamsE,
  };
  var nodeOs = {
    platform: function () { return "ios"; }, type: function () { return "Darwin"; }, arch: function () { return "arm64"; }, release: function () { return "0.0.0"; }, version: function () { return ""; },
    homedir: function () { return "/"; }, tmpdir: function () { return "/tmp"; }, hostname: function () { return "ios"; }, EOL: "\n", endianness: function () { return "LE"; },
    cpus: function () { return [{ model: "arm64", speed: 0, times: { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 } }]; }, totalmem: function () { return 0; }, freemem: function () { return 0; }, networkInterfaces: function () { return {}; },
  };
  nodeOs.default = nodeOs;
  var nodeEvents = {
    once: function (emitter, name) {
      return new Promise(function (resolve, reject) {
        function onEvent() { cleanup(); resolve(Array.prototype.slice.call(arguments)); }
        function onError(err) { cleanup(); reject(err); }
        function cleanup() { if (emitter.removeListener) { emitter.removeListener(name, onEvent); if (name !== "error" && emitter.removeListener) emitter.removeListener("error", onError); } }
        if (emitter.once) emitter.once(name, onEvent); else if (emitter.on) emitter.on(name, onEvent);
        if (name !== "error" && emitter.on) emitter.on("error", onError);
        if (emitter.listenerCount && typeof emitter.listenerCount === "function" && emitter.listenerCount(name) === 0) {}
      });
    },
    EventEmitter: function EventEmitter() { this._events = {}; },
  };
  nodeEvents.EventEmitter.prototype.on = function (t, fn) { (this._events[t] = this._events[t] || []).push(fn); return this; };
  nodeEvents.EventEmitter.prototype.once = function (t, fn) { var self = this; function w() { self.removeListener(t, w); return fn.apply(self, arguments); } return this.on(t, w); };
  nodeEvents.EventEmitter.prototype.removeListener = function (t, fn) { var l = this._events[t]; if (l) { var i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); } return this; };
  nodeEvents.EventEmitter.prototype.emit = function (t) { var l = this._events[t]; if (l) for (var i = 0; i < l.length; i++) { try { l[i].apply(this, Array.prototype.slice.call(arguments, 1)); } catch (e) {} } return true; };
  nodeEvents.EventEmitter.prototype.listenerCount = function (t) { return (this._events[t] || []).length; };
  nodeEvents.default = nodeEvents;
  function AsyncLocalStorage() { this._s = []; }
  AsyncLocalStorage.prototype.getStore = function () { return this._s.length ? this._s[this._s.length - 1].store : undefined; };
  // A2A-QJS-ALS-FIX：嵌入式 QuickJS 没有 Node 的原生 async hooks——原来的 run 同步 finally 弹栈，
  // await 之后的续体（异步函数体里的 fetch 等）就看不到 store，报
  // 「Plugin network access requires a provider context」（Today 短信登录等）。
  // 这里让 store 一直留在栈上，直到 fn 返回的 Promise 落定再按记录移除。
  AsyncLocalStorage.prototype.run = function (store, fn) {
    var token = { store: store };
    this._s.push(token);
    var a = Array.prototype.slice.call(arguments, 2);
    var out;
    try { out = fn.apply(null, a); }
    catch (e) { this._remove(token); throw e; }
    if (out && (typeof out === "object" || typeof out === "function") && typeof out.then === "function") {
      var self = this;
      return out.then(
        function (v) { self._remove(token); return v; },
        function (e) { self._remove(token); throw e; }
      );
    }
    this._remove(token);
    return out;
  };
  AsyncLocalStorage.prototype._remove = function (token) {
    for (var i = this._s.length - 1; i >= 0; i--) {
      if (this._s[i] === token) { this._s.splice(i, 1); return; }
    }
  };
  AsyncLocalStorage.prototype.enterWith = function (store) { this._s.push(store); };
  AsyncLocalStorage.prototype.exit = function (fn) { var a = Array.prototype.slice.call(arguments, 1); return fn.apply(null, a); };
  AsyncLocalStorage.prototype.disable = function () { this._s.length = 0; };
  var nodeAsyncHooks = { AsyncLocalStorage: AsyncLocalStorage };

  // ────────────────────────────────────────────────────────────────
  // 8. node:fs / node:fs/promises（走 Rust 同步桥）
  // ────────────────────────────────────────────────────────────────
  function fsArg(p) {
    if (p && typeof p === "object" && typeof p.href === "string") p = p.href;
    if (typeof p === "string" && p.indexOf("file://") === 0) p = decodeURIComponent(p.slice(7));
    return p;
  }
  function fsCall(op, args) {
    // Rust 注入：__a2a_fs(op, argsJson) -> JSON { ok, value } / { ok:false, error, code }
    if (args) {
      if (args.path !== undefined) args.path = fsArg(args.path);
      if (args.a !== undefined) args.a = fsArg(args.a);
      if (args.b !== undefined) args.b = fsArg(args.b);
    }
    var res = globalThis.__a2a_fs(op, JSON.stringify(args));
    var parsed = JSON.parse(res);
    if (!parsed.ok) { var err = new Error(parsed.error || (op + " failed")); err.code = parsed.code || "EIO"; throw err; }
    return parsed.value;
  }
  var nodeFs = {
    readFileSync: function (p, enc) { if (enc === "utf8" || enc === "utf-8") return fsCall("readFile", { path: String(p), enc: "utf8" }); if (enc && typeof enc === "object") enc = enc.encoding; if (enc) return fsCall("readFile", { path: String(p), enc: String(enc) }); return g.Buffer.from(g.__a2a_b64decode(fsCall("readFile", { path: String(p), enc: "base64" }), "base64")); },
    writeFileSync: function (p, data, enc) { var text = typeof data === "string" ? data : g.Buffer.from(data).toString("utf8"); fsCall("writeFile", { path: String(p), data: text, enc: enc || "utf8" }); },
    existsSync: function (p) { try { fsCall("stat", { path: String(p) }); return true; } catch (e) { return false; } },
    statSync: function (p) { var s = fsCall("stat", { path: String(p) }); return statObj(s); },
    lstatSync: function (p) { return nodeFs.statSync(p); },
    mkdirSync: function (p, o) { fsCall("mkdir", { path: String(p), recursive: !!(o && o.recursive) }); return (o && o.recursive) ? String(p) : undefined; },
    readdirSync: function (p, o) { var list = fsCall("readdir", { path: String(p) }); if (o && o.withFileTypes) return list.map(function (n) { return { name: n, isFile: function () { return true; }, isDirectory: function () { return false; } }; }); return list; },
    unlinkSync: function (p) { fsCall("unlink", { path: String(p) }); },
    rmSync: function (p, o) { fsCall("rm", { path: String(p), recursive: !!(o && o.recursive) }); },
    renameSync: function (a, b) { fsCall("rename", { a: String(a), b: String(b) }); },
    realpathSync: function (p) { return fsCall("realpath", { path: String(p) }); },
    copyFileSync: function (a, b) { fsCall("copyFile", { a: String(a), b: String(b) }); },
    mkdtempSync: function (prefix) { var p = String(prefix) + "tmp" + Math.floor(Math.random() * 1e9).toString(36); fsCall("mkdir", { path: p, recursive: false }); return p; },
    rmdirSync: function (p, o) { fsCall("rm", { path: String(p), recursive: !!(o && o.recursive) }); },
    accessSync: function (p) { fsCall("stat", { path: String(p) }); },
    chmodSync: noop,
    constants: { F_OK: 0, R_OK: 4, W_OK: 2, X_OK: 1 },
  };
  function statObj(s) {
    return { isFile: function () { return !!s.file; }, isDirectory: function () { return !!s.dir; }, isSymbolicLink: function () { return !!s.link; }, size: s.size || 0, mtimeMs: s.mtimeMs || 0, mtime: new Date(s.mtimeMs || 0), ctimeMs: s.mtimeMs || 0, birthtimeMs: s.mtimeMs || 0, mode: s.mode || 0 };
  }
  nodeFs.default = nodeFs;
  var nodeFsPromises = {
    readFile: function (p, enc) { return new Promise(function (resolve, reject) { try { var e = (enc && typeof enc === "object") ? enc.encoding : enc; resolve(nodeFs.readFileSync(p, e)); } catch (err) { reject(err); } }); },
    writeFile: function (p, data, enc) { return new Promise(function (resolve, reject) { try { nodeFs.writeFileSync(p, data, enc); resolve(); } catch (err) { reject(err); } }); },
    stat: function (p) { return new Promise(function (resolve, reject) { try { resolve(nodeFs.statSync(p)); } catch (err) { reject(err); } }); },
    lstat: function (p) { return nodeFsPromises.stat(p); },
    mkdir: function (p, o) { return new Promise(function (resolve, reject) { try { resolve(nodeFs.mkdirSync(p, o)); } catch (err) { reject(err); } }); },
    readdir: function (p, o) { return new Promise(function (resolve, reject) { try { resolve(nodeFs.readdirSync(p, o)); } catch (err) { reject(err); } }); },
    realpath: function (p) { return new Promise(function (resolve, reject) { try { resolve(nodeFs.realpathSync(p)); } catch (err) { reject(err); } }); },
    access: function (p) { return new Promise(function (resolve, reject) { try { nodeFs.accessSync(p); resolve(); } catch (err) { reject(err); } }); },
    unlink: function (p) { return new Promise(function (resolve, reject) { try { nodeFs.unlinkSync(p); resolve(); } catch (err) { reject(err); } }); },
    rm: function (p, o) { return new Promise(function (resolve, reject) { try { nodeFs.rmSync(p, o); resolve(); } catch (err) { reject(err); } }); },
    rename: function (a, b) { return new Promise(function (resolve, reject) { try { nodeFs.renameSync(a, b); resolve(); } catch (err) { reject(err); } }); },
    copyFile: function (a, b) { return new Promise(function (resolve, reject) { try { nodeFs.copyFileSync(a, b); resolve(); } catch (err) { reject(err); } }); },
    mkdtemp: function (prefix) { return new Promise(function (resolve, reject) { try { resolve(nodeFs.mkdtempSync(prefix)); } catch (err) { reject(err); } }); },
    rmdir: function (p, o) { return new Promise(function (resolve, reject) { try { nodeFs.rmdirSync(p, o); resolve(); } catch (err) { reject(err); } }); },
    chmod: function () { return Promise.resolve(); }, lchmod: function () { return Promise.resolve(); }, chown: function () { return Promise.resolve(); }, lchown: function () { return Promise.resolve(); },
    utimes: function () { return Promise.resolve(); }, lutimes: function () { return Promise.resolve(); }, truncate: function () { return Promise.resolve(); },
    appendFile: function (p, data, enc) { return new Promise(function (resolve, reject) { try { var old = ""; try { old = nodeFs.readFileSync(p, "utf8"); } catch (e) {} nodeFs.writeFileSync(p, old + String(data), enc); resolve(); } catch (err) { reject(err); } }); },
    symlink: function () { return Promise.resolve(); }, link: function () { return Promise.resolve(); }, readlink: function () { return Promise.resolve(""); },
    open: function () { return Promise.reject(new Error("fs.open not supported in embedded QuickJS engine")); },
    opendir: function () { return Promise.reject(new Error("fs.opendir not supported in embedded QuickJS engine")); },
  };
  nodeFsPromises.default = nodeFsPromises;

  // ────────────────────────────────────────────────────────────────
  // 9. node:stream / node:net / node:tls / node:http2 / node:child_process（降级：明确报错）
  // ────────────────────────────────────────────────────────────────
  function unsupported(name, why) { return function () { throw new Error(name + " not supported in embedded QuickJS engine" + (why ? "：" + why : "")); }; }
  var nodeStream = { Duplex: function Duplex() {}, Readable: function Readable() {}, Writable: function Writable() {}, PassThrough: function PassThrough() {}, Transform: function Transform() {} };
  var nodeNet = { Socket: function Socket() {}, connect: unsupported("node:net.connect", "iOS 内嵌引擎不支持任意 TCP 套接字"), createConnection: unsupported("node:net.createConnection"), isIP: function () { return 0; } };
  var nodeTls = { connect: unsupported("node:tls.connect", "iOS 内嵌引擎不支持 TLS 套接字") };
  var nodeHttp2 = { constants: {}, connect: unsupported("node:http2.connect", "iOS 内嵌引擎不支持 HTTP/2 直连") };
  function ChildProcessE() {}
  ChildProcessE.prototype.spawn = unsupported("child_process.spawn", "iOS 沙盒不允许子进程");
  ChildProcessE.prototype.kill = function () {};
  var nodeChildProcess = { ChildProcess: ChildProcessE, spawn: unsupported("child_process.spawn", "iOS 沙盒不允许子进程"), spawnSync: unsupported("child_process.spawnSync"), execSync: unsupported("child_process.execSync"), execFileSync: unsupported("child_process.execFileSync") };
  nodeChildProcess.default = nodeChildProcess;

  // A2A-BUN-IOS-FIX (v2-r2)：node:timers / node:timers/promises（AStudio 等 Magpie 插件常用
  // `import { setTimeout as sleep } from "node:timers/promises"`；由 prelude 自建的 setTimeout 队列驱动）。
  var nodeTimers = {
    setTimeout: function (fn, ms) { return g.setTimeout.apply(null, arguments); },
    clearTimeout: function (id) { return g.clearTimeout(id); },
    setInterval: function (fn, ms) { return g.setInterval.apply(null, arguments); },
    clearInterval: function (id) { return g.clearInterval(id); },
    setImmediate: function (fn) { return g.setImmediate.apply(null, arguments); },
  };
  var nodeTimersPromises = {
    setTimeout: function (ms, value, options) {
      return new Promise(function (resolve) {
        var id = g.setTimeout(function () { resolve(value); }, ms);
        if (options && options.signal) {
          if (options.signal.aborted) { g.clearTimeout(id); resolve(undefined); }
          else if (options.signal.addEventListener) options.signal.addEventListener("abort", function () { g.clearTimeout(id); resolve(undefined); }, { once: true });
        }
      });
    },
    setImmediate: function (value) { return new Promise(function (resolve) { g.setTimeout(function () { resolve(value); }, 0); }); },
    setInterval: function () { return new Promise(function () {}); },
  };
  nodeTimersPromises.default = nodeTimersPromises;
  // A2A-BUN-IOS-FIX (v2-r2)：更多内建模块垫片（真实 Magpie 插件入口常静态 import 这些名字；
  // 缺失会让整个插件在加载期报 Cannot find module。凡本机无法提供的真实能力，调用时才抛错。）
  function emitters() {
    var o = {}; var ev = {};
    o.on = function (n, f) { (ev[n] = ev[n] || []).push(f); return o; };
    o.addListener = o.on;
    o.once = function (n, f) { function w() { o.off(n, w); try { f.apply(o, arguments); } catch (e) {} } return o.on(n, w); };
    o.off = o.removeListener = function (n, f) { var l = ev[n]; if (l) { var i = l.indexOf(f); if (i >= 0) l.splice(i, 1); } return o; };
    o.emit = function (n) { var l = ev[n] || []; var a = Array.prototype.slice.call(arguments, 1); for (var i = 0; i < l.length; i++) { try { l[i].apply(o, a); } catch (e) {} } return l.length > 0; };
    return o;
  }
  function httpShim(scheme) {
    function makeReq() {
      var req = emitters();
      req.write = function () { return true; };
      req.setTimeout = function () { return req; };
      req.setHeader = function () {}; req.getHeader = function () { return undefined; };
      req.destroy = function (err) { if (err) { var e = emitters(); e.error = err; } };
      req.abort = function () {};
      req.end = function () {
        var err = new Error('node:' + scheme + '.request is not supported in embedded QuickJS engine; use fetch()');
        err.code = 'ENOTSUP';
        setTimeout(function () { if (typeof req.emit === 'function') req.emit('error', err); }, 0);
        return req;
      };
      return req;
    }
    function request(a, b, c) {
      var cb = typeof b === 'function' ? b : (typeof c === 'function' ? c : null);
      var req = makeReq();
      if (cb) req.once('response', cb);
      return req;
    }
    var mod = {
      METHODS: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'],
      STATUS_CODES: { 200: 'OK', 201: 'Created', 204: 'No Content', 301: 'Moved Permanently', 302: 'Found', 304: 'Not Modified', 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed', 409: 'Conflict', 429: 'Too Many Requests', 500: 'Internal Server Error', 502: 'Bad Gateway', 503: 'Service Unavailable' },
      request: request,
      get: function (u, o, cb) { var req = request(u, o, cb); req.end(); return req; },
      createServer: function (handler) {
        var srv = emitters();
        srv.listen = function (port, host, cb) { var f = typeof port === 'function' ? port : (typeof host === 'function' ? host : cb); setTimeout(function () { try { srv.emit('listening'); if (typeof f === 'function') f(); } catch (e) {} }, 0); return srv; };
        srv.close = function (cb) { if (typeof cb === 'function') setTimeout(cb, 0); return srv; };
        srv.address = function () { return { address: '127.0.0.1', family: 'IPv4', port: 0 }; };
        srv.ref = function () { return srv; }; srv.unref = function () { return srv; };
        srv.setTimeout = function () { return srv; };
        srv._handler = handler;
        return srv;
      },
      Agent: function Agent() {},
      globalAgent: {},
    };
    mod.default = mod;
    return mod;
  }
  function nodeServers() {
    return {
      createServer: function (handler) {
        var srv = emitters();
        srv.listen = function (port, host, cb) { var f = typeof port === 'function' ? port : (typeof host === 'function' ? host : cb); setTimeout(function () { try { srv.emit('listening'); if (typeof f === 'function') f(); } catch (e) {} }, 0); return srv; };
        srv.close = function (cb) { if (typeof cb === 'function') setTimeout(cb, 0); return srv; };
        srv.address = function () { return { address: '127.0.0.1', family: 'IPv4', port: 0 }; };
        srv.on = srv.once = srv.off = srv.removeListener = function () { return srv; };
        srv.emit = function () { return false; };
        srv.unref = srv.ref = function () { return srv; };
        srv.setTimeout = function () { return srv; };
        srv._handler = handler;
        return srv;
      },
    };
  }
  var nodeHttp = httpShim('http');
  var nodeHttps = httpShim('https');
  var nodeZlib = {
    gzipSync: unsupported('zlib.gzipSync', 'iOS 内嵌引擎未内置 zlib'), gunzipSync: unsupported('zlib.gunzipSync'),
    inflateSync: unsupported('zlib.inflateSync'), deflateSync: unsupported('zlib.deflateSync'),
    inflateRawSync: unsupported('zlib.inflateRawSync'), deflateRawSync: unsupported('zlib.deflateRawSync'),
    gzip: unsupported('zlib.gzip'), gunzip: unsupported('zlib.gunzip'), inflate: unsupported('zlib.inflate'), deflate: unsupported('zlib.deflate'),
    brotliCompressSync: unsupported('zlib.brotliCompressSync'), brotliDecompressSync: unsupported('zlib.brotliDecompressSync'),
    constants: { Z_OK: 0, Z_NO_FLUSH: 0, Z_SYNC_FLUSH: 2, Z_FINISH: 4, Z_DEFAULT_COMPRESSION: -1, Z_BEST_SPEED: 1, Z_BEST_COMPRESSION: 9 },
    createGzip: function () { return new (function () { this.on = function () { return this; }; this.pipe = function (d) { return d; }; this.end = function () {}; })(); },
    createGunzip: function () { return new (function () { this.on = function () { return this; }; this.pipe = function (d) { return d; }; this.end = function () {}; })(); },
  };
  nodeZlib.default = nodeZlib;
  var nodeModule = {
    createRequire: function () { return function (spec) { return g.__a2a_require(String(spec)); }; },
    builtinModules: ['assert', 'async_hooks', 'buffer', 'child_process', 'crypto', 'dns/promises', 'events', 'fs', 'fs/promises', 'http', 'http2', 'https', 'module', 'net', 'os', 'path', 'perf_hooks', 'readline', 'stream', 'stream/promises', 'string_decoder', 'timers', 'timers/promises', 'tls', 'url', 'util', 'vm', 'worker_threads', 'zlib'],
    isBuiltin: function (name) { return typeof name === 'string' && (name.indexOf('node:') === 0 || ['assert', 'async_hooks', 'buffer', 'child_process', 'crypto', 'events', 'fs', 'fs/promises', 'http', 'http2', 'https', 'module', 'net', 'os', 'path', 'perf_hooks', 'readline', 'stream', 'stream/promises', 'string_decoder', 'timers', 'timers/promises', 'tls', 'url', 'util', 'vm', 'worker_threads', 'zlib'].indexOf(name) >= 0); },
    default: null,
  };
  nodeModule.default = nodeModule;
  var nodeWorkerThreads = {
    isMainThread: true, parentPort: null, workerData: null, threadId: 0,
    Worker: unsupported('worker_threads.Worker', 'iOS 内嵌引擎不支持 worker 线程'),
    MessageChannel: function () { this.port1 = emitters(); this.port2 = emitters(); },
    MessagePort: function () {},
  };
  var nodeReadline = {
    createInterface: function (opts) {
      var rl = emitters();
      rl.question = function (q, cb) { if (typeof cb === 'function') cb(''); };
      rl.write = function () {}; rl.pause = function () { return rl; }; rl.resume = function () { return rl; }; rl.close = function () {};
      rl.setPrompt = function () {}; rl.prompt = function () {};
      rl[Symbol.asyncIterator] = function () { return { next: function () { return Promise.resolve({ done: true, value: undefined }); } }; };
      return rl;
    },
  };
  var nodeStreamPromises = {
    pipeline: function () { return Promise.reject(new Error('stream/promises.pipeline not supported in embedded QuickJS engine')); },
    finished: function () { return Promise.resolve(); },
  };
  var nodeAssert = function assertFn(value, message) { if (!value) throw new Error(message || 'assertion failed'); };
  nodeAssert.ok = nodeAssert; nodeAssert.equal = function (a, b) { if (a != b) throw new Error('assert.equal'); };
  nodeAssert.strictEqual = function (a, b) { if (a !== b) throw new Error('assert.strictEqual'); };
  nodeAssert.notStrictEqual = function (a, b) { if (a === b) throw new Error('assert.notStrictEqual'); };
  nodeAssert.deepStrictEqual = function (a, b) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error('assert.deepStrictEqual'); };
  nodeAssert.deepEqual = nodeAssert.deepStrictEqual;
  nodeAssert.throws = function (fn) { var threw = false; try { fn(); } catch (e) { threw = true; } if (!threw) throw new Error('assert.throws'); };
  nodeAssert.rejects = function (p) { return Promise.resolve(p).then(function () { throw new Error('assert.rejects'); }, function () {}); };
  nodeAssert.fail = function (m) { throw new Error(m || 'assert.fail'); };
  nodeAssert.strict = nodeAssert;
  nodeAssert.default = nodeAssert;
  var nodePerfHooks = { performance: { now: function () { return Date.now(); }, timeOrigin: Date.now() }, PerformanceObserver: function () {} };
  nodePerfHooks.default = nodePerfHooks;
  function StringDecoderE(enc) { this.enc = enc || 'utf8'; }
  StringDecoderE.prototype.write = function (buf) { return g.__a2a_utf8decode ? g.__a2a_utf8decode(buf) : String(buf); };
  StringDecoderE.prototype.end = function (buf) { return buf ? this.write(buf) : ''; };
  var nodeStringDecoder = { StringDecoder: StringDecoderE };
  var nodeVm = { runInNewContext: unsupported('vm.runInNewContext'), runInThisContext: unsupported('vm.runInThisContext'), Script: function () {} };
  var nodeDnsPromises = {
    lookup: function () { return Promise.reject(new Error('dns.lookup not supported in embedded QuickJS engine')); },
    resolve: function () { return Promise.reject(new Error('dns.resolve not supported in embedded QuickJS engine')); },
  };
  var nodeOpenCodePlugin = { tool: function (spec) { return spec; }, default: null };
  nodeOpenCodePlugin.default = nodeOpenCodePlugin;
  var NODE_MODULES = {
    "node:crypto": nodeCrypto, "crypto": nodeCrypto,
    "node:path": nodePath, "path": nodePath,
    "node:url": nodeUrl, "url": nodeUrl,
    "node:os": nodeOs, "os": nodeOs,
    "node:events": nodeEvents, "events": nodeEvents,
    "node:async_hooks": nodeAsyncHooks, "async_hooks": nodeAsyncHooks,
    "node:fs": nodeFs, "fs": nodeFs,
    "node:fs/promises": nodeFsPromises, "fs/promises": nodeFsPromises,
    "node:stream": nodeStream, "stream": nodeStream,
    "node:net": nodeNet, "net": nodeNet,
    "node:tls": nodeTls, "tls": nodeTls,
    "node:http2": nodeHttp2, "http2": nodeHttp2,
    "node:child_process": nodeChildProcess, "child_process": nodeChildProcess,
    "node:buffer": { Buffer: BufferE }, "buffer": { Buffer: BufferE },
    "node:timers": nodeTimers, "timers": nodeTimers,
    "node:http": nodeHttp, "http": nodeHttp,
    "node:https": nodeHttps, "https": nodeHttps,
    "node:zlib": nodeZlib, "zlib": nodeZlib,
    "node:module": nodeModule, "module": nodeModule,
    "node:worker_threads": nodeWorkerThreads, "worker_threads": nodeWorkerThreads,
    "node:readline": nodeReadline, "readline": nodeReadline,
    "node:stream/promises": nodeStreamPromises, "stream/promises": nodeStreamPromises,
    "node:assert": nodeAssert, "assert": nodeAssert, "node:assert/strict": nodeAssert, "assert/strict": nodeAssert,
    "node:perf_hooks": nodePerfHooks, "perf_hooks": nodePerfHooks,
    "node:string_decoder": nodeStringDecoder, "string_decoder": nodeStringDecoder,
    "node:vm": nodeVm, "vm": nodeVm,
    "node:dns/promises": nodeDnsPromises, "dns/promises": nodeDnsPromises,
    "@opencode-ai/plugin": nodeOpenCodePlugin,
    "node:timers/promises": nodeTimersPromises, "timers/promises": nodeTimersPromises,
    "node:util": { inspect: function (x) { try { return JSON.stringify(x); } catch (e) { return String(x); } }, format: function () { return Array.prototype.slice.call(arguments).map(String).join(" "); }, promisify: function (fn) { return fn; } },
    "node:assert": { ok: function (v, m) { if (!v) throw new Error(m || "assertion failed"); }, equal: function (a, b) { if (a != b) throw new Error("assert.equal"); }, strictEqual: function (a, b) { if (a !== b) throw new Error("assert.strictEqual"); } },
  };
  for (var nmk in NODE_MODULES) {
    if (hasOwn(NODE_MODULES, nmk)) {
      var nmod = NODE_MODULES[nmk];
      if (nmod && typeof nmod === "object" && nmod.default === undefined) nmod.default = nmod;
    }
  }
  g.__a2a_require = function (spec) {
    if (hasOwn(NODE_MODULES, spec)) return NODE_MODULES[spec];
    // A2A-QJS-LOADER-COMPAT-FIX：部分内置模块只登记了 node:* 键（如 util），裸名回退到同源模块。
    if (typeof spec === "string" && spec.indexOf("node:") !== 0 && hasOwn(NODE_MODULES, "node:" + spec)) return NODE_MODULES["node:" + spec];
    throw Object.assign(new Error("Cannot find module '" + spec + "'"), { code: "MODULE_NOT_FOUND" });
  };

  // ────────────────────────────────────────────────────────────────
  // 10. Bun 最小桩（嵌入式没有 Bun；host 只在局部提供商/子进程路径碰它）
  // ────────────────────────────────────────────────────────────────
  var bunStub = g.Bun || {};
  if (!bunStub.which) bunStub.which = function () { return null; };
  if (!bunStub.spawn) bunStub.spawn = function (cmd) { throw new Error("Bun.spawn 在 iOS 内置脚本引擎不可用（不允许子进程）" + (cmd ? "：" + String(cmd) : "")); };
  if (!bunStub.spawnSync) bunStub.spawnSync = bunStub.spawn;
  if (!bunStub.$) bunStub.$ = function (strings) { var tag = Array.isArray(strings) ? strings.join("") : String(strings || ""); throw new Error("Bun.$ 在 iOS 内置脚本引擎不可用（不允许子进程）：" + tag); };
  if (!bunStub.version) bunStub.version = "0.0.0-qjs";
  if (!bunStub.revision) bunStub.revision = "qjs";
  if (!bunStub.env) bunStub.env = proc.env;
  if (!bunStub.file) bunStub.file = function (p) { return { text: function () { return Promise.resolve(nodeFs.readFileSync(p, "utf8")); }, arrayBuffer: function () { return Promise.resolve(nodeFs.readFileSync(p)); }, exists: function () { return Promise.resolve(nodeFs.existsSync(p)); }, delete: function () { return Promise.resolve(nodeFs.unlinkSync(p)); }, writer: function () { throw new Error("Bun.file().writer unsupported"); } }; };
  if (!bunStub.write) bunStub.write = function (p, data) { try { nodeFs.writeFileSync(String(p), data); return Promise.resolve(typeof data === "string" ? data.length : (data && data.byteLength) || 0); } catch (e) { return Promise.reject(e); } };
  if (!bunStub.sleep) bunStub.sleep = function (ms) { return new Promise(function (r) { g.setTimeout(r, ms || 0); }); };
  g.Bun = bunStub;

  // ────────────────────────────────────────────────────────────────
  // 11. 帧通道（网关 ↔ JS）
  // ────────────────────────────────────────────────────────────────
  var queue = []; var waiters = [];
  g.__a2a_deliver = function (json) {
    // 一帧 JSON 文本（或已解析对象）
    var text = typeof json === "string" ? json : JSON.stringify(json);
    if (waiters.length) waiters.shift()(text); else queue.push(text);
  };
  g.__a2a_take = function () {
    if (queue.length) return Promise.resolve(queue.shift());
    return new Promise(function (resolve) { waiters.push(resolve); });
  };
  g.__a2a_boot_error = function (e) {
    // main.mjs 启动失败：走 console.error（console 已被 main 重写成 send log 帧）→ 引擎 loop 记日志；再标记 fatal 由 loop 上报。
    try { console.error("Script host boot failed: " + (e && e.stack || e)); } catch (_) {}
    g.__a2a_boot_failed = String(e && e.message || e);
  };
  g.__a2a_ready = g.__a2a_ready || undefined;

  // ────────────────────────────────────────────────────────────────
  // 12. 用户插件模块加载器（__a2a_user_import）
  // ────────────────────────────────────────────────────────────────
  // Rust 注入：__a2a_user_load(url, fromDir) -> JSON 文本 { ok:true, code, here } | { ok:false, code:"unsupported"|"notfound", error }
  // code 是经 __a2a_user_rewrite 改写后的函数体（`(function(module,exports,__require,__import,__here){ ... })`），
  // here 是模块所在目录。这里执行它并缓存 exports。
  var userCache = {};
  var userPathCache = {};
  var userNode = { __proto__: null };
  // A2A-QJS-LOADER-COMPAT-FIX：内置模块列表与 NODE_MODULES 键一致，静态 require 与动态 import() 共用。
  function isUserBuiltin(spec) {
    return typeof spec === "string" && (spec.indexOf("node:") === 0 || spec === "fs" || spec === "fs/promises" || spec === "path" || spec === "url" || spec === "os" || spec === "crypto" || spec === "events" || spec === "async_hooks" || spec === "stream" || spec === "stream/promises" || spec === "net" || spec === "tls" || spec === "http2" || spec === "http" || spec === "https" || spec === "zlib" || spec === "child_process" || spec === "buffer" || spec === "util" || spec === "assert" || spec === "assert/strict" || spec === "timers" || spec === "timers/promises" || spec === "module" || spec === "worker_threads" || spec === "readline" || spec === "perf_hooks" || spec === "string_decoder" || spec === "vm" || spec === "dns/promises");
  }
  function userRequireFor(fromDir) {
    return function (spec) {
      if (isUserBuiltin(spec)) return g.__a2a_require(spec);
      return userImportSync(spec, fromDir);
    };
  }
  function userImportSync(spec, fromDir) {
    spec = String(spec);
    if (isUserBuiltin(spec)) return g.__a2a_require(spec);
    var key = (fromDir || "") + "|" + spec;
    if (hasOwn(userCache, key)) return userCache[key].exports;
    var resText = globalThis.__a2a_user_load(spec, String(fromDir || ""));
    var res = JSON.parse(resText);
    if (!res.ok) { var err = new Error(res.error || ("cannot load user module " + spec)); err.code = res.code || "MODULE_NOT_FOUND"; throw err; }
    var pathKey = res.path ? String(res.path) : "";
    // A2A-QJS-LOADER-COMPAT-FIX：同一真实文件经不同写法（扩展名省略、..、包名/相对路径）命中同一模块实例。
    if (pathKey && hasOwn(userPathCache, pathKey)) {
      var known = userPathCache[pathKey];
      userCache[key] = known;
      return known.exports;
    }
    var module = { exports: {} };
    // 缓存模块记录而不是 exports 快照：CJS 执行中重赋 module.exports 后，循环依赖读到最新值。
    userCache[key] = module;
    if (pathKey) userPathCache[pathKey] = module;
    try {
      // JSON modules (`import data from "./package.json"` / `with { type: "json" }`): parse directly, no JS rewrite.
      if (/\.json$/i.test(String(res.path || spec))) {
        module.exports = JSON.parse(String(res.source || "null"));
        return module.exports;
      }
      // A2A-BUN-IOS-FIX (v2-r2)：先入缓存再执行（CJS 式循环依赖）—— 否则 A→B→A 的 ESM 环会无限递归
      // `Maximum call stack size exceeded`（gemini-acp-auth 等插件就是环）。
      var code = res.code;
      if (!code && typeof res.source === "string") {
        try { code = globalThis.__a2a_user_rewrite(res.source); }
        catch (e) { var werr = new Error((e && e.message) || String(e)); werr.code = (e && e.code) || "unsupported"; throw werr; }
      }
      if (typeof code !== "string") throw new Error("user module loader returned no code for " + spec);
      var here = res.here || fromDir || "";
      var fn = new Function("return (" + code + ");")();
      fn(module, module.exports, userRequireFor(here), function (s2) { return userImport(s2, here); }, here, res.path || "");
      return module.exports;
    } catch (e) {
      if (userCache[key] === module) delete userCache[key];
      if (pathKey && userPathCache[pathKey] === module) delete userPathCache[pathKey];
      throw e;
    }
  }
  function userImport(spec, fromDir) {
    // 异步形态：返回 Promise（动态 import() / __import() 的形态）
    return new Promise(function (resolve, reject) { try { resolve(userImportSync(spec, fromDir)); } catch (e) { reject(e); } });
  }
  g.__a2a_user_import = userImport;
  g.__a2a_user_import_sync = userImportSync;
  // 顶层 `await import(X)` 改写后的同步版（node:* 内建 / 宿主 bundle 模块 / 用户模块）
  // 可同步取值、又可 await / .then().catch() 链式调用的 thenable 包装（顶层 await readFile 改写用）
  g.__a2a_read_file_sync = function (p, enc) {
    var wrap = function (value) {
      return {
        then: function (onFulfilled, onRejected) {
          try {
            var r = typeof onFulfilled === "function" ? onFulfilled(value) : value;
            if (r && typeof r.then === "function") return r;
            return wrap(r);
          } catch (e) { if (typeof onRejected === "function") return wrap(onRejected(e)); throw e; }
        },
        catch: function (onRejected) { return wrap(value); },
        finally: function (fn) { if (typeof fn === "function") fn(); return wrap(value); },
      };
    };
    try { return wrap(nodeFs.readFileSync(p, (enc && typeof enc === "object") ? enc.encoding : enc)); }
    catch (e) {
      return {
        then: function (onFulfilled, onRejected) { if (typeof onRejected === "function") { var r = onRejected(e); return (r && typeof r.then === "function") ? r : wrap(r); } throw e; },
        catch: function (onRejected) { var r = typeof onRejected === "function" ? onRejected(e) : undefined; return (r && typeof r.then === "function") ? r : wrap(r); },
        finally: function (fn) { if (typeof fn === "function") fn(); return this; },
      };
    }
  };
  g.__a2a_import_sync = function (spec) {
    if (typeof spec !== "string") return spec;
    if (spec.indexOf("node:") === 0) return g.__a2a_require(spec);
    if (g.__modules && hasOwn(g.__modules, spec)) return g.__require(spec);
    var key = spec.indexOf("./") === 0 ? spec.slice(2) : spec;
    if (g.__modules && hasOwn(g.__modules, key)) return g.__require(spec);
    return userImportSync(spec, "");
  };
  // A2A-QJS-IMPORT-BASE-FIX：`await import("./x.mjs")` 被重写成 __a2a_import_sync(spec) 时是全局调用，
  // 拿不到当前模块目录（__here），相对路径会落到插件根而不是模块所在目录（maas-browser 等插件报
  // "script-plugins/lib/maas-browser.mjs" 不存在）。这里给每个用户模块生成一个绑定 __here 的局部实现。
  g.__a2a_make_import_sync = function (hereDir) {
    var here = String(hereDir || "");
    return function (spec) {
      if (typeof spec !== "string") return spec;
      if (spec.indexOf("node:") === 0) return g.__a2a_require(spec);
      if (g.__modules && hasOwn(g.__modules, spec)) return g.__require(spec);
      var key = spec.indexOf("./") === 0 ? spec.slice(2) : spec;
      if (g.__modules && hasOwn(g.__modules, key)) return g.__require(spec);
      return userImportSync(spec, here);
    };
  };
  // bundle 里的 `__import(spec)` 只在宿主模块内用（host/*.mjs 之间），由 bundle 自己实现；用户包里的 `__import()`
  // 也走 quickjs loader：把 bundle 的 `globalThis.__import` 覆盖成“先查内置注册表，再走用户加载器”。
  var bundleImport = g.__import;
  g.__import = function (spec) {
    try { if (g.__modules && hasOwn(g.__modules, spec)) return bundleImport(spec); } catch (e) {}
    if (typeof spec === "string" && (spec.indexOf("file://") === 0 || spec.indexOf("/") === 0 || spec.indexOf("./") === 0 || spec.indexOf("../") === 0)) return userImport(spec, "");
    // 裸包名（node_modules）→ 用户加载器
    return userImport(spec, "");
  };
})(globalThis);

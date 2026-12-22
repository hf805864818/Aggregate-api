// A2A-BUN-IOS-FIX (v2)：iOS 内嵌脚本宿主 —— 用户插件模块加载器的 JS 侧改写器。
//
// 输入：ESM 源码（OpenCode v1 风格插件；单个 .js/.mjs 入口，或 npm 包里 `export default { ... }`）。
// 输出：函数表达式字符串 `(function(module, exports, __require, __import, __here){ ... })`。
//
// 实现方式（token 级改写，不做「标识符全局替换」）：
//   · 词法扫描器把源码切成 token（字符串 / 注释 / 模板字符串 / 正则字面量原样保留）；
//   · `import { a, b as c } from "x"` → `var __umN = __require("x"); var a = __umN["a"]; var c = __umN["b"];`
//     —— 生成真正的局部变量绑定，因此对象简写 `{ a }`、`typeof a`、解构等原样合法；
//   · `export function/const/...` → 去掉 export 关键字，结尾追加 `exports.name = name;`；
//   · `export default EXPR` → `const __default__ = (EXPR);` + 结尾 `exports.default = __default__;`；
//   · `export { a, b as c } [from "x"]`、`export * from "x"` 同理；
//   · 动态 `import(` → `__import(`；`import.meta.url` → `("file://" + __here)`。
// 不支持的语法（TypeScript 类型注解 / 装饰器 / import 断言等）→ 抛 `code: "unsupported"` 的错误。
(function (globalThis) {
  'use strict';
  var WRAPPER_HEAD = '(function(module, exports, __require, __import, __here, __file){\n' +
    'var __import_meta = { url: "file://" + (__file || (__here + "/")), dirname: __here, filename: "file://" + (__file || ""), resolve: function (s) { return String(s); } };\n' +
    'var __a2a_import_sync = globalThis.__a2a_make_import_sync ? globalThis.__a2a_make_import_sync(__here) : globalThis.__a2a_import_sync;\n';
  var WRAPPER_TAIL = '\n})';
  // hq_tests (host_qjs.rs::user_rewriter_exported) 依赖的字面量标记：exports.default = __default__;
  var DEFAULT_EXPORT_MARK = 'exports.default = __default__;';

  var REGEX_BEFORE = ['return', 'throw', 'case', 'delete', 'void', 'typeof', 'instanceof', 'in', 'of', 'new', 'await', 'yield', 'else', 'do', 'extends'];
  var MULTI_OPS = ['>>>=', '===', '!==', '>>>', '**=', '&&=', '||=', '??=', '...', '<<=', '>>=', '?.', '=>', '==', '!=', '<=', '>=', '&&', '||', '??', '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '**', '<<', '>>'];

  function tokenize(src) {
    var tokens = [];
    var i = 0, n = src.length;
    var lastKind = null, lastText = null;
    function push(kind, text) {
      tokens.push([kind, text]);
      if (kind !== 'ws' && kind !== 'comment') { lastKind = kind; lastText = text; }
    }
    function isIdentStart(c) { return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_' || c === '$'; }
    function isIdentPart(c) { return isIdentStart(c) || (c >= '0' && c <= '9'); }
    var tplStack = [];
    function scanTemplate(start, prefix) {
      var j = start;
      var buf = prefix || '';
      while (j < n) {
        var ch = src[j];
        if (ch === '\\') { buf += src.slice(j, j + 2); j += 2; continue; }
        if (ch === '`') { buf += '`'; j++; tokens.push(['tpl', buf]); lastKind = 'tpl'; lastText = buf; i = j; return; }
        if (ch === '$' && src[j + 1] === '{') {
          j += 2;
          tokens.push(['tpl', buf]);
          tokens.push(['punct', '${']);
          tplStack.push(0);
          lastKind = 'punct'; lastText = '${';
          i = j; return;
        }
        buf += ch; j++;
      }
      throw new Error('unterminated template literal');
    }
    while (i < n) {
      var c = src[i];
      if (c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === '\f' || c === '\v' || c === '\u00a0') {
        var w = i + 1;
        while (w < n && ' \t\r\n\f\v\u00a0'.indexOf(src[w]) >= 0) w++;
        push('ws', src.slice(i, w)); i = w; continue;
      }
      if (c === '/' && src[i + 1] === '/') {
        var e = src.indexOf('\n', i); if (e < 0) e = n;
        push('comment', src.slice(i, e)); i = e; continue;
      }
      if (c === '/' && src[i + 1] === '*') {
        var e2 = src.indexOf('*/', i + 2); if (e2 < 0) throw new Error('unterminated block comment');
        push('comment', src.slice(i, e2 + 2)); i = e2 + 2; continue;
      }
      if (c === '"' || c === "'") {
        var q = c, j = i + 1;
        while (j < n) {
          if (src[j] === '\\') { j += 2; continue; }
          if (src[j] === q) { j++; break; }
          j++;
        }
        push('str', src.slice(i, j)); i = j; continue;
      }
      if (c === '`') { scanTemplate(i + 1, '`'); continue; }
      if (c === '/' && regexAllowed()) {
        var k = i + 1, inClass = false, ok = false;
        while (k < n) {
          var rc = src[k];
          if (rc === '\\') { k += 2; continue; }
          if (rc === '\n') break;
          if (rc === '[') inClass = true;
          else if (rc === ']') inClass = false;
          else if (rc === '/' && !inClass) {
            k++;
            while (k < n && /[a-z]/i.test(src[k])) k++;
            ok = true; break;
          }
          k++;
        }
        if (ok) { push('regex', src.slice(i, k)); i = k; continue; }
      }
      if (isIdentStart(c)) {
        var j2 = i + 1;
        while (j2 < n && isIdentPart(src[j2])) j2++;
        push('ident', src.slice(i, j2)); i = j2; continue;
      }
      if (c >= '0' && c <= '9') {
        var j3 = i + 1;
        while (j3 < n && /[0-9a-zA-Z._]/.test(src[j3])) j3++;
        push('num', src.slice(i, j3)); i = j3; continue;
      }
      if (c === '{') { if (tplStack.length) tplStack[tplStack.length - 1]++; push('punct', '{'); i++; continue; }
      if (c === '}') {
        if (tplStack.length && tplStack[tplStack.length - 1] > 0) { tplStack[tplStack.length - 1]--; push('punct', '}'); i++; continue; }
        if (tplStack.length && tplStack[tplStack.length - 1] === 0) { tplStack.pop(); push('punct', '}'); scanTemplate(i + 1, ''); continue; }
        push('punct', '}'); i++; continue;
      }
      var multi = null;
      for (var m = 0; m < MULTI_OPS.length; m++) { if (src.substr(i, MULTI_OPS[m].length) === MULTI_OPS[m]) { multi = MULTI_OPS[m]; break; } }
      if (multi) { push('punct', multi); i += multi.length; continue; }
      push('punct', c); i++;
    }
    function regexAllowed() {
      if (lastKind === null) return true;
      if (lastKind === 'ident') return REGEX_BEFORE.indexOf(lastText) >= 0;
      if (lastKind === 'num' || lastKind === 'str' || lastKind === 'tpl' || lastKind === 'regex') return false;
      if (lastKind === 'punct') return [')', ']', '}', '++', '--'].indexOf(lastText) < 0;
      return true;
    }
    return tokens;
  }

  function unquote(text) {
    if (text[0] === '"') { try { return JSON.parse(text); } catch (e) { /* fallthrough */ } }
    return text.slice(1, -1).replace(/\\'/g, "'").replace(/\\\\/g, '\\').replace(/\\n/g, '\n').replace(/\\r/g, '\r').replace(/\\t/g, '\t');
  }

  function rewrite(originalSrc) {
    // strip UTF-8 BOM and hashbang line (#!...) — hashbang is only valid at module start, not inside a function body
    var cleanedSrc = String(originalSrc);
    if (cleanedSrc.charCodeAt(0) === 0xFEFF) cleanedSrc = cleanedSrc.slice(1);
    if (cleanedSrc.indexOf('#!') === 0) { var hbNl = cleanedSrc.indexOf('\n'); cleanedSrc = hbNl < 0 ? '//' : '//' + cleanedSrc.slice(2); }
    var tokens = tokenize(cleanedSrc);
    var sig = [];
    for (var si = 0; si < tokens.length; si++) if (tokens[si][0] !== 'ws' && tokens[si][0] !== 'comment') sig.push(si);

    function tok(sp) { return sp >= 0 && sp < sig.length ? tokens[sig[sp]] : null; }
    function id(sp) { var t = tok(sp); return t && t[0] === 'ident' ? t[1] : null; }
    function isP(sp, text) { var t = tok(sp); return !!t && t[0] === 'punct' && t[1] === text; }
    function isI(sp, text) { var t = tok(sp); return !!t && t[0] === 'ident' && (text === undefined || t[1] === text); }
    // A2A-QJS-LOADER-COMPAT-FIX：插件自己声明了 require/__filename/__dirname 时（如 createRequire 写法）
    // 不再注入同名别名，避免 const/let 重声明 SyntaxError；只在源码没有该绑定时补 CommonJS 兼容变量。
    function declaresBinding(name) {
      for (var q = 0; q < sig.length; q++) {
        if (id(q) !== name) continue;
        var pv = q > 0 ? tok(q - 1) : null;
        if (pv && pv[0] === 'ident' && (pv[1] === 'var' || pv[1] === 'let' || pv[1] === 'const' || pv[1] === 'function' || pv[1] === 'class')) return true;
        if (pv && pv[0] === 'punct' && pv[1] === '*' && q > 1 && isI(q - 2, 'function')) return true;
        if (pv && pv[0] === 'punct' && (pv[1] === '{' || pv[1] === ',' || pv[1] === ':')) {
          for (var b = q - 1; b >= 0 && b >= q - 40; b--) {
            var bt = tok(b);
            if (!bt) continue;
            if (bt[0] === 'punct' && (bt[1] === ';' || bt[1] === '}')) break;
            if (bt[0] === 'ident' && (bt[1] === 'const' || bt[1] === 'let' || bt[1] === 'var' || bt[1] === 'function' || bt[1] === 'class')) return true;
          }
        }
      }
      return false;
    }
    var tokenOffsets = [];
    (function () { var acc = 0; for (var oi = 0; oi < tokens.length; oi++) { tokenOffsets.push(acc); acc += tokens[oi][1].length; } })();
    function textRange(a, b) {
      var startOff = tokenOffsets[sig[a]];
      var endTok = sig[b];
      var endOff = tokenOffsets[endTok] + tokens[endTok][1].length;
      return cleanedSrc.slice(startOff, endOff);
    }

    var prelude = [];
    var tail = [];
    var varSeq = 0;
    function newVar() { return '__um' + (varSeq++); }

    // replacement overrides: token index => text (replace single token)  OR  ranges in sig-space
    var tokenOverride = {};
    var rangeList = []; // {a, b, text} in sig-space inclusive
    var insertAfter = {}; // actual token index => text appended after that token (after range replacement)

    // find last sig index of statement/expression starting at sig index `start`
    function scanExprEnd(start) {
      var n = sig.length;
      var k = start;
      if (id(k) === 'async') k++;
      var kw = id(k);
      if (kw === 'function' || kw === 'class') {
        var depth = 0, seen = false;
        for (var i = start; i < n; i++) {
          var t = tok(i);
          if (t[0] !== 'punct') continue;
          if (t[1] === '(' || t[1] === '[' || t[1] === '{' || t[1] === '${') { depth++; if (t[1] === '{' || t[1] === '${') seen = true; }
          else if (t[1] === ')' || t[1] === ']' || t[1] === '}') { depth--; if (seen && depth === 0 && t[1] === '}') return i; }
        }
        return n - 1;
      }
      var paren = 0, brace = 0, bracket = 0;
      var i2 = start;
      while (i2 < n) {
        var tk = tok(i2);
        if (tk[0] === 'punct') {
          var p = tk[1];
          if (p === '(') paren++; else if (p === ')') { if (paren === 0) break; paren--; }
          else if (p === '{' || p === '${') brace++; else if (p === '}') { if (brace === 0) break; brace--; }
          else if (p === '[') bracket++; else if (p === ']') { if (bracket === 0) break; bracket--; }
          else if (p === ';' && paren === 0 && brace === 0 && bracket === 0) break;
        }
        if (i2 > start && paren === 0 && brace === 0 && bracket === 0) {
          // newline boundary → stop if next token looks like a new statement
          var prevTokI = sig[i2 - 1], curTokI = sig[i2];
          var between = '';
          for (var b = prevTokI + 1; b < curTokI; b++) between += tokens[b][1];
          if (between.indexOf('\n') >= 0) {
            var pt = tokens[prevTokI];
            var startsStmt = tk[0] === 'ident' && ['export', 'import', 'const', 'let', 'var', 'function', 'class', 'async'].indexOf(tk[1]) >= 0;
            var prevEnds = pt[0] !== 'punct' || [')', ']', '}', '++', '--'].indexOf(pt[1]) >= 0;
            // also stop if current line starts a new identifier call/assign at column 0 (heuristic: only keywords above)
            if (startsStmt && prevEnds) break;
          }
        }
        i2++;
      }
      return Math.max(start, i2 - 1);
    }

    var depth = 0, sp = 0;
    while (sp < sig.length) {
      var tk = tok(sp);
      if (tk[0] === 'punct') {
        if (tk[1] === '{' || tk[1] === '(' || tk[1] === '[' || tk[1] === '${') depth++;
        else if (tk[1] === '}' || tk[1] === ')' || tk[1] === ']') depth--;
        sp++; continue;
      }
      // `await import(X)` → `__a2a_import_sync(X)`：QuickJS 里 node:* 与宿主模块的 __import 实质同步，
      // 这样带顶层 await import 的插件（catpaw-auth 等）无需真正的异步模块链接也能加载。
      if (tk[0] === 'ident' && tk[1] === 'await' && isI(sp + 1, 'import') && isP(sp + 2, '(')) {
        tokenOverride[sig[sp]] = '';
        tokenOverride[sig[sp + 1]] = '__a2a_import_sync';
        sp += 2; continue;
      }
      // dynamic import() / import.meta can appear at ANY depth (inside functions, arrow bodies…)
      if (tk[0] === 'ident' && tk[1] === 'import' && isP(sp + 1, '(')) { tokenOverride[sig[sp]] = '__import'; sp++; continue; }
      if (tk[0] === 'ident' && tk[1] === 'import' && isP(sp + 1, '.') && isI(sp + 2, 'meta')) {
        rangeList.push({ a: sp, b: sp + 2, text: '__import_meta' });
        sp += 3; continue;
      }
      if (depth !== 0) { sp++; continue; }

      // top-level `await readFile(...)` (gcp-ai-auth) → sync fs bridge
      if (tk[0] === 'ident' && tk[1] === 'await' && isI(sp + 1, 'readFile') && isP(sp + 2, '(')) {
        tokenOverride[sig[sp]] = '';
        tokenOverride[sig[sp + 1]] = '__a2a_read_file_sync';
        sp += 2; continue;
      }
      if (tk[0] === 'ident' && tk[1] === 'import') {
        if (isP(sp + 1, '(')) { tokenOverride[sig[sp]] = '__import'; sp++; continue; }
        if (isP(sp + 1, '.')) {
          if (isI(sp + 2, 'meta')) { rangeList.push({ a: sp, b: sp + 2, text: '__import_meta' }); sp += 3; continue; }
          sp++; continue;
        }
        if (tok(sp + 1) && tok(sp + 1)[0] === 'str') {
          var spec0 = unquote(tok(sp + 1)[1]);
          prelude.push('var ' + newVar() + ' = __require(' + JSON.stringify(spec0) + ');');
          var e0 = sp + 1;
          if (isP(e0 + 1, ';')) e0++;
          rangeList.push({ a: sp, b: e0, text: '/*import*/' });
          sp = e0 + 1; continue;
        }
        var cur = sp + 1, clause = [], fromSp = -1;
        while (cur < sig.length) {
          var t2 = tok(cur);
          if (t2[0] === 'ident' && t2[1] === 'from' && cur + 1 < sig.length && tok(cur + 1)[0] === 'str') { fromSp = cur; break; }
          clause.push(t2); cur++;
        }
        if (fromSp < 0) throw new Error('unsupported import statement');
        var spec = unquote(tok(fromSp + 1)[1]);
        var v = newVar();
        var lines = ['var ' + v + ' = __require(' + JSON.stringify(spec) + ');'];
        var p = 0;
        while (p < clause.length) {
          var ct = clause[p];
          if (ct[0] === 'punct' && ct[1] === '{') {
            p++;
            while (p < clause.length && !(clause[p][0] === 'punct' && clause[p][1] === '}')) {
              if (clause[p][0] === 'ident') {
                var imp = clause[p][1], loc = imp;
                if (p + 2 < clause.length && clause[p + 1][0] === 'ident' && clause[p + 1][1] === 'as' && clause[p + 2][0] === 'ident') { loc = clause[p + 2][1]; p += 3; }
                else { p += 1; }
                if (imp === 'default') lines.push('var ' + loc + ' = ((' + v + ' && Object.prototype.hasOwnProperty.call(' + v + ', "default")) ? ' + v + '.default : ' + v + ');');
                else lines.push('var ' + loc + ' = ' + v + '[' + JSON.stringify(imp) + '];');
              } else if (clause[p][0] === 'punct' && clause[p][1] === ',') p++;
              else throw new Error('unsupported import specifier near ' + clause[p][1]);
            }
            p++;
            if (p < clause.length && clause[p][0] === 'punct' && clause[p][1] === ',') p++;
          } else if (ct[0] === 'punct' && ct[1] === '*') {
            if (!(p + 2 < clause.length && clause[p + 1][0] === 'ident' && clause[p + 1][1] === 'as' && clause[p + 2][0] === 'ident')) throw new Error('unsupported namespace import');
            lines.push('var ' + clause[p + 2][1] + ' = ' + v + ';');
            p += 3;
            if (p < clause.length && clause[p][0] === 'punct' && clause[p][1] === ',') p++;
          } else if (ct[0] === 'ident') {
            lines.push('var ' + ct[1] + ' = ((' + v + ' && Object.prototype.hasOwnProperty.call(' + v + ', "default")) ? ' + v + '.default : ' + v + ');');
            p++;
            if (p < clause.length && clause[p][0] === 'punct' && clause[p][1] === ',') p++;
          } else throw new Error('unsupported import clause token ' + ct[1]);
        }
        var eSp = fromSp + 1;
        if (eSp + 1 < sig.length && (isI(eSp + 1, 'with') || isI(eSp + 1, 'assert')) && isP(eSp + 2, '{')) {
          var attrDepth = 0, attrI = eSp + 2;
          for (; attrI < sig.length; attrI++) {
            if (isP(attrI, '{')) attrDepth++;
            else if (isP(attrI, '}')) { attrDepth--; if (attrDepth === 0) break; }
          }
          eSp = attrI;
        }
        if (isP(eSp + 1, ';')) eSp++;
        rangeList.push({ a: sp, b: eSp, text: '/*import*/' });
        for (var li = 0; li < lines.length; li++) prelude.push(lines[li]);
        sp = eSp + 1; continue;
      }

      if (tk[0] === 'ident' && tk[1] === 'export') {
        var nx = tok(sp + 1);
        if (!nx) throw new Error('dangling export');
        if (nx[0] === 'ident' && nx[1] === 'default') {
          var after = sp + 2;
          if (after >= sig.length) throw new Error('dangling export default');
          // named function/class default export: keep it a *declaration* so the name is in module scope
          // (`export default async function foo() {}` + later `const X = foo` must resolve foo).
          var declAt = after;
          if (isI(declAt, 'async')) declAt++;
          if ((isI(declAt, 'function') || isI(declAt, 'class')) && id(declAt + 1) && isI(declAt + 1) !== null) {
            var nmDefault = id(declAt + 1);
            if (nmDefault !== 'function' && nmDefault !== 'class') {
              // A2A-QJS-LOADER-COMPAT-FIX：只去掉 export/default 两个 token，声明体继续走正常扫描，
              // 这样默认导出函数/类体内的 import()、import.meta、await import 也会被改写。
              tokenOverride[sig[sp]] = '';
              tokenOverride[sig[sp + 1]] = '';
              tail.push('exports.default = ' + nmDefault + ';');
              sp += 2;
              continue;
            }
          }
          var end = scanExprEnd(after);
          // A2A-QJS-LOADER-COMPAT-FIX：不再整段复制原始表达式，保留 token 流以继续改写 import.meta/import()。
          tokenOverride[sig[sp]] = 'const __default__ = (';
          tokenOverride[sig[sp + 1]] = '';
          insertAfter[sig[end]] = ')';
          tail.push(DEFAULT_EXPORT_MARK);
          sp += 2;
          continue;
        }
        if (nx[0] === 'ident' && nx[1] === 'async' && isI(sp + 2, 'function')) {
          tokenOverride[sig[sp]] = '';
          var ni = sp + 3;
          if (isP(ni, '*')) ni++;
          var nmAsync = id(ni);
          tail.push('exports.' + nmAsync + ' = ' + nmAsync + ';');
          sp++; continue;
        }
        if (nx[0] === 'ident' && nx[1] === 'function') {
          tokenOverride[sig[sp]] = '';
          var ni2 = sp + 2;
          if (isP(ni2, '*')) ni2++;
          var nmFn = id(ni2);
          tail.push('exports.' + nmFn + ' = ' + nmFn + ';');
          sp++; continue;
        }
        if (nx[0] === 'ident' && nx[1] === 'class') {
          tokenOverride[sig[sp]] = '';
          var nmCls = id(sp + 2);
          tail.push('exports.' + nmCls + ' = ' + nmCls + ';');
          sp++; continue;
        }
        if (nx[0] === 'ident' && (nx[1] === 'const' || nx[1] === 'let' || nx[1] === 'var')) {
          tokenOverride[sig[sp]] = '';
          var j = sp + 2;
          var names = [];
          var expectName = true, br = 0, pa = 0, ba = 0;
          while (j < sig.length) {
            var tj = tok(j);
            if (tj[0] === 'punct') {
              var pp = tj[1];
              if (pp === '{' || pp === '${') br++; else if (pp === '}') { if (br === 0) break; br--; }
              else if (pp === '(') pa++; else if (pp === ')') { if (pa === 0) break; pa--; }
              else if (pp === '[') ba++; else if (pp === ']') { if (ba === 0) break; ba--; }
              else if (pp === ';' && br === 0 && pa === 0 && ba === 0) break;
              else if (pp === ',' && br === 0 && pa === 0 && ba === 0) { expectName = true; j++; continue; }
            }
            if (tj[0] === 'ident' && expectName && br === 0 && pa === 0 && ba === 0) {
              var nt = tok(j + 1);
              var isKey = nt && nt[0] === 'punct' && nt[1] === ':';
              if (!isKey) names.push(tj[1]);
              expectName = false;
            }
            if (tj[0] === 'ident' && !expectName && br === 0 && pa === 0 && ba === 0) {
              // identifier followed by '='? keep scanning
            }
            j++;
          }
          for (var q = 0; q < names.length; q++) tail.push('exports.' + names[q] + ' = ' + names[q] + ';');
          sp++; continue;
        }
        if (nx[0] === 'punct' && nx[1] === '{') {
          var k2 = sp + 2, items = [];
          while (k2 < sig.length && !(tok(k2)[0] === 'punct' && tok(k2)[1] === '}')) {
            var tkk = tok(k2);
            if (tkk[0] === 'ident') {
              var local = tkk[1], exported = local;
              if (tok(k2 + 1) && tok(k2 + 1)[0] === 'ident' && tok(k2 + 1)[1] === 'as') { exported = id(k2 + 2); k2 += 3; }
              else k2++;
              items.push([local, exported]);
              if (isP(k2, ',')) k2++;
            } else if (tkk[0] === 'punct' && tkk[1] === ',') k2++;
            else throw new Error('unsupported export list token ' + tkk[1]);
          }
          var closeSp = k2;
          var afterSp = closeSp + 1;
          if (tok(afterSp) && tok(afterSp)[0] === 'ident' && tok(afterSp)[1] === 'from') {
            var spec2 = unquote(tok(afterSp + 1)[1]);
            var v2 = newVar();
            prelude.push('var ' + v2 + ' = __require(' + JSON.stringify(spec2) + ');');
            for (var it = 0; it < items.length; it++) {
              tail.push('exports.' + items[it][1] + ' = ((' + v2 + ' && Object.prototype.hasOwnProperty.call(' + v2 + ', ' + JSON.stringify(items[it][0]) + ')) ? ' + v2 + '[' + JSON.stringify(items[it][0]) + '] : undefined);');
            }
            var eSp2 = afterSp + 1;
            if (isP(eSp2 + 1, ';')) eSp2++;
            rangeList.push({ a: sp, b: eSp2, text: '/*export*/' });
            sp = eSp2 + 1; continue;
          }
          for (var it2 = 0; it2 < items.length; it2++) tail.push('exports.' + items[it2][1] + ' = ' + items[it2][0] + ';');
          var eSp3 = closeSp;
          if (isP(eSp3 + 1, ';')) eSp3++;
          rangeList.push({ a: sp, b: eSp3, text: '/*export*/' });
          sp = eSp3 + 1; continue;
        }
        if (nx[0] === 'punct' && nx[1] === '*') {
          var k3 = sp + 2, nsName = null;
          if (isI(k3, 'as')) { nsName = id(k3 + 1); k3 += 2; }
          if (!(isI(k3, 'from') && tok(k3 + 1) && tok(k3 + 1)[0] === 'str')) throw new Error('unsupported export *');
          var spec3 = unquote(tok(k3 + 1)[1]);
          var v3 = newVar();
          prelude.push('var ' + v3 + ' = __require(' + JSON.stringify(spec3) + ');');
          if (nsName) tail.push('exports.' + nsName + ' = ' + v3 + ';'); else tail.push('__reexport(exports, ' + v3 + ');');
          var eSp4 = k3 + 1;
          if (isP(eSp4 + 1, ';')) eSp4++;
          rangeList.push({ a: sp, b: eSp4, text: '/*export*/' });
          sp = eSp4 + 1; continue;
        }
        throw new Error('unsupported export form');
      }
      sp++;
    }

    // conservative TypeScript smell check on tokens (skip comments/strings; avoid false positives on ordinary JS)
    var tsHit = false;
    for (var ci = 0; ci < sig.length && !tsHit; ci++) {
      var ct = tok(ci);
      if (!ct) continue;
      if (ct[0] === 'ident' && (ct[1] === 'interface' || ct[1] === 'enum') && tok(ci + 1) && tok(ci + 1)[0] === 'ident') {
        var cp = ci > 0 ? tok(ci - 1) : null;
        if (!cp || (cp[0] === 'punct' && (cp[1] === ';' || cp[1] === '}' || cp[1] === '{')) || (cp[0] === 'ident' && (cp[1] === 'export' || cp[1] === 'declare'))) tsHit = true;
      }
      if (ct[0] === 'ident' && ct[1] === 'type' && tok(ci + 1) && tok(ci + 1)[0] === 'ident' && isP(ci + 2, '=')) {
        var cp2 = ci > 0 ? tok(ci - 1) : null;
        if (!cp2 || (cp2[0] === 'punct' && (cp2[1] === ';' || cp2[1] === '}' || cp2[1] === '{')) || (cp2[0] === 'ident' && (cp2[1] === 'export' || cp2[1] === 'declare'))) tsHit = true;
      }
      if (ct[0] === 'punct' && ct[1] === ':' && ci > 0 && isP(ci - 1, ')') && tok(ci + 1) && tok(ci + 1)[0] === 'ident'
          && ['string', 'number', 'boolean', 'void', 'any', 'unknown'].indexOf(tok(ci + 1)[1]) >= 0
          && tok(ci + 2) && tok(ci + 2)[0] === 'punct' && ['{', ';', '=', '|', ')', ','].indexOf(tok(ci + 2)[1]) >= 0) tsHit = true;
    }
    if (tsHit) {
      var terr = new Error('unsupported: TypeScript syntax in user plugin (no transpiler in iOS engine)');
      terr.code = 'unsupported';
      throw terr;
    }

    // build output preserving whitespace/comments between excluded tokens
    var out = '';
    var skipUntilTok = -1;
    for (var t = 0; t < tokens.length; t++) {
      if (t <= skipUntilTok) {
        if (Object.prototype.hasOwnProperty.call(insertAfter, t)) out += insertAfter[t];
        continue;
      }
      // does a range start at this token (which is a sig token)?
      var r = null;
      for (var rx = 0; rx < rangeList.length; rx++) { if (sig[rangeList[rx].a] === t) { r = rangeList[rx]; break; } }
      if (r) {
        out += r.text;
        var rangeLastTok = sig[r.b];
        for (var it = t; it <= rangeLastTok; it++) { if (Object.prototype.hasOwnProperty.call(insertAfter, it)) out += insertAfter[it]; }
        skipUntilTok = rangeLastTok;
        continue;
      }
      if (tokenOverride[t] !== undefined) { out += tokenOverride[t]; if (Object.prototype.hasOwnProperty.call(insertAfter, t)) out += insertAfter[t]; continue; }
      out += tokens[t][1];
      if (Object.prototype.hasOwnProperty.call(insertAfter, t)) out += insertAfter[t];
    }
    // A2A-QJS-LOADER-COMPAT-FIX：补齐 CommonJS 常用全局；插件自己声明同名绑定时不注入。
    var compatHead = '';
    if (!declaresBinding('require')) compatHead += 'var require = __require;\n';
    if (!declaresBinding('__filename')) compatHead += 'var __filename = __file || "";\n';
    if (!declaresBinding('__dirname')) compatHead += 'var __dirname = __here;\n';
    var prologue = prelude.length ? prelude.join('\n') + '\n' : '';
    var epilogue = tail.length ? '\n' + tail.join('\n') : '';
    return WRAPPER_HEAD + compatHead + prologue + out + epilogue + WRAPPER_TAIL;
  }

  globalThis.__a2a_user_rewrite = function (src) { return rewrite(src); };
})(globalThis);

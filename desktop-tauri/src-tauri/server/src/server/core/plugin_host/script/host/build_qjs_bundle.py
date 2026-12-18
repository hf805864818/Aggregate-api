#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
build_qjs_bundle.py — rebuild qjs_host_bundle.js from the upstream host/*.mjs modules.

The iOS embedded script host (Rust `host_qjs.rs`, rquickjs) has no filesystem module
loader: `HOST_BUNDLE` is a single CJS-style registry (`__define(name, factory)` /
`__require(name)`) that is evaluated after `qjs_prelude.js` and booted with
`__require("main.mjs")`.

This script converts every host/*.mjs (ESM) into that registry format:
  * `import { a, b as c } from "x"`  -> `const __mN = __require("x");` + reference rewrite
  * `import d from "x"`              -> reference rewrite to `__mN.default`
  * `export function/const/...`      -> `exports.name = name;` at the tail of the async IIFE
  * `export { a, b }` / `export { a, b } from "x"` -> explicit `exports.<out> = ...;`
  * `import("x")`                    -> `__import("x")` (only dynamic import keyword,
                                        never `.import(...)` property calls)
  * identifier rewrite skips strings / comments / template text / regex literals /
    property accesses (`x.rpc`) / object keys (`{ rpc: ... }`) and respects local
    block shadowing of an imported name (`const answer = ...`, `for (let start = ...)`).

Two runtime-specific source patches are applied before conversion (the upstream
host/*.mjs files stay untouched):
  1. wire.mjs: `send`/`listen` are switched from process.stdout / process.stdin to the
     in-process frame channel (`globalThis.__a2a_send(text)`, `globalThis.__a2a_take()`
     via `__a2a_process_line`), keeping the v3.7.2 frame handling (rpc replies,
     credit, abort, handler dispatch) intact.
  2. fetch.mjs: when the request body is a FormData (images.mjs edit upload), set the
     multipart/form-data boundary header if the caller did not set content-type.
     The prelude supplies FormData + Response/body serialization.

Usage:
    python build_qjs_bundle.py            # regenerate qjs_host_bundle.js in this dir
    python build_qjs_bundle.py --audit    # also print non-rewritten binding idents
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
OUT_NAME = "qjs_host_bundle.js"

BUNDLE_HEADER = """(function(){
const __modules = {}; const __cache = {};
globalThis.__modules = __modules;
globalThis.__define = function(name, fn){ __modules[name] = fn; };
globalThis.__reexport = function(exports, mod){ for (const k in mod) { if (k !== "default" && !(k in exports)) exports[k] = mod[k]; } };
globalThis.__require = function(name){
  const key = typeof name === "string" && name.indexOf("./") === 0 ? name.slice(2) : name;
  if (Object.prototype.hasOwnProperty.call(__cache, key)) return __cache[key];
  const fn = __modules[key];
  if (!fn) {
    if (typeof globalThis.__a2a_require === "function") return globalThis.__a2a_require(name);
    throw new Error("module not found: " + name);
  }
  const module = { exports: {} }; __cache[key] = module.exports;
  try { fn(module, module.exports, globalThis.__require); } catch (e) { delete __cache[key]; throw e; }
  __cache[key] = module.exports; return __cache[key];
};
const __preludeImport = globalThis.__import;
globalThis.__import = function(spec){ return Promise.resolve().then(function(){
  if (typeof spec === "string") {
    const key = spec.indexOf("./") === 0 ? spec.slice(2) : spec;
    if (spec.indexOf("node:") === 0 || Object.prototype.hasOwnProperty.call(__modules, key)) {
      const m = __require(spec); return m && m.__esModule ? m : Object.assign({ default: m }, m);
    }
  }
  if (typeof __preludeImport === "function") return __preludeImport(spec);
  const m = __require(spec); return m && m.__esModule ? m : Object.assign({ default: m }, m);
}); };
"""

BUNDLE_FOOTER = "})();"

KEYWORDS_BEFORE_REGEX = {
    "return", "throw", "case", "delete", "void", "typeof", "instanceof", "in", "of",
    "new", "await", "yield", "else", "do", "extends",
}

MULTI_PUNCT = [
    ">>>=", "===", "!==", ">>>", "**=", "&&=", "||=", "??=", "...", "<<=", ">>=",
    "?.", "=>", "==", "!=", "<=", ">=", "&&", "||", "??", "++", "--", "+=", "-=",
    "*=", "/=", "%=", "&=", "|=", "^=", "**", "<<", ">>",
]


def tokenize(src: str):
    """Return a list of [kind, text] tokens whose concatenation is exactly src.

    kinds: ws, comment, string, template, regex, ident, num, punct
    Template literals are split into `template` chunks and `punct` tokens for
    `${` / `}` so expressions inside `${...}` are tokenized (and rewritten) as code
    while raw template text is never touched.
    """
    tokens = []
    i = 0
    n = len(src)
    last_kind = None
    last_text = None
    template_stack = []  # brace depth inside each active `${ ... }` expression

    def emit(kind, text):
        nonlocal last_kind, last_text
        tokens.append([kind, text])
        if kind not in ("ws", "comment"):
            last_kind, last_text = kind, text

    def prev_allows_regex():
        if last_kind is None:
            return True
        if last_kind in ("num", "string", "template", "regex"):
            return False
        if last_kind == "ident":
            return last_text in KEYWORDS_BEFORE_REGEX
        if last_kind == "punct":
            return last_text not in (")", "]", "}", "++", "--")
        return True

    def scan_template(start, is_head):
        """Scan template text starting at start (after ` or after }); emit tokens."""
        nonlocal i
        j = start
        buf = "`" if is_head else ""
        while j < n:
            ch = src[j]
            if ch == "\\":
                buf += src[j:j + 2]
                j += 2
                continue
            if ch == "`":
                buf += "`"
                emit("template", buf)
                i = j + 1
                return
            if ch == "$" and j + 1 < n and src[j + 1] == "{":
                emit("template", buf)
                emit("punct", "${")
                template_stack.append(0)
                i = j + 2
                return
            buf += ch
            j += 1
        raise ValueError("unterminated template literal")

    while i < n:
        ch = src[i]
        # whitespace
        if ch in " \t\r\n\f\v\u00a0":
            j = i + 1
            while j < n and src[j] in " \t\r\n\f\v\u00a0":
                j += 1
            emit("ws", src[i:j])
            i = j
            continue
        # comments
        if ch == "/" and i + 1 < n and src[i + 1] == "/":
            j = src.find("\n", i)
            if j < 0:
                j = n
            emit("comment", src[i:j])
            i = j
            continue
        if ch == "/" and i + 1 < n and src[i + 1] == "*":
            j = src.find("*/", i + 2)
            if j < 0:
                raise ValueError("unterminated block comment")
            j += 2
            emit("comment", src[i:j])
            i = j
            continue
        # strings
        if ch in ("'", '"'):
            j = i + 1
            while j < n:
                if src[j] == "\\":
                    j += 2
                    continue
                if src[j] == ch:
                    j += 1
                    break
                j += 1
            else:
                raise ValueError("unterminated string literal")
            emit("string", src[i:j])
            i = j
            continue
        # template literal start
        if ch == "`":
            scan_template(i + 1, True)
            continue
        # regex literal (heuristic: only where a regex can start)
        if ch == "/" and prev_allows_regex():
            j = i + 1
            in_class = False
            ok = False
            while j < n:
                c = src[j]
                if c == "\\":
                    j += 2
                    continue
                if c == "\n":
                    break
                if c == "[":
                    in_class = True
                elif c == "]":
                    in_class = False
                elif c == "/" and not in_class:
                    j += 1
                    while j < n and (src[j].isalpha()):
                        j += 1
                    ok = True
                    break
                j += 1
            if ok:
                emit("regex", src[i:j])
                i = j
                continue
            # not a valid regex: treat as punct below
        # identifiers
        if ch.isalpha() or ch in "_$":
            j = i + 1
            while j < n and (src[j].isalnum() or src[j] in "_$"):
                j += 1
            emit("ident", src[i:j])
            i = j
            continue
        # numbers
        if ch.isdigit():
            j = i + 1
            while j < n and (src[j].isalnum() or src[j] in "._"):
                j += 1
            emit("num", src[i:j])
            i = j
            continue
        # braces interacting with template expressions
        if ch == "{":
            if template_stack:
                template_stack[-1] += 1
            emit("punct", "{")
            i += 1
            continue
        if ch == "}":
            if template_stack and template_stack[-1] > 0:
                template_stack[-1] -= 1
                emit("punct", "}")
                i += 1
                continue
            if template_stack and template_stack[-1] == 0:
                template_stack.pop()
                emit("punct", "}")
                scan_template(i + 1, False)
                continue
            emit("punct", "}")
            i += 1
            continue
        # multi-char punctuation
        matched = None
        for op in MULTI_PUNCT:
            if src.startswith(op, i):
                matched = op
                break
        if matched:
            emit("punct", matched)
            i += len(matched)
            continue
        emit("punct", ch)
        i += 1
    return tokens


def next_sig(tokens, i):
    j = i + 1
    while j < len(tokens) and tokens[j][0] in ("ws", "comment"):
        j += 1
    return j


def prev_sig(tokens, i):
    j = i - 1
    while j >= 0 and tokens[j][0] in ("ws", "comment"):
        j -= 1
    return j


def unquote_js(text):
    if len(text) < 2:
        raise ValueError("bad string literal")
    body = text[1:-1]
    if text[0] == '"':
        return json.loads(text)
    # single-quoted: decode the common escapes
    return body.replace("\\'", "'").replace("\\\\", "\\").replace("\\n", "\n").replace("\\r", "\r").replace("\\t", "\t")


def find_block_end(tokens, open_idx):
    """Given index of a `{` (or `${`) token, return index of matching `}` token."""
    depth = 0
    j = open_idx
    while j < len(tokens):
        kind, text = tokens[j]
        if kind == "punct":
            if text in ("{", "${"):
                depth += 1
            elif text == "}":
                depth -= 1
                if depth == 0:
                    return j
        j += 1
    raise ValueError("unbalanced braces")


def enclosing_block_open(tokens, idx):
    """Return index of the nearest unmatched `{` before idx, or -1."""
    depth = 0
    j = idx - 1
    while j >= 0:
        kind, text = tokens[j]
        if kind == "punct":
            if text == "}":
                depth += 1
            elif text in ("{", "${"):
                if depth == 0:
                    return j
                depth -= 1
        j -= 1
    return -1


def match_paren(tokens, open_idx):
    depth = 0
    j = open_idx
    while j < len(tokens):
        kind, text = tokens[j]
        if kind == "punct":
            if text == "(":
                depth += 1
            elif text == ")":
                depth -= 1
                if depth == 0:
                    return j
        j += 1
    raise ValueError("unbalanced parens")


def parse_binding_names_from_pattern(tokens, start, end):
    """Collect identifiers bound by a simple/destructuring declarator or param."""
    names = []
    j = start
    while j < end:
        kind, text = tokens[j]
        if kind == "ident":
            # property key in { a: b } : skip if preceded by '{' or ',' and followed by ':'
            nxt = next_sig(tokens, j)
            if nxt < end and tokens[nxt][0] == "punct" and tokens[nxt][1] == ":":
                # in destructuring `{ a: b }`, `a` is the source key, `b` is bound
                j = nxt + 1
                continue
            # default value expression: stop at '=' at depth 0 (relative)
            names.append(text)
            # skip rest of default value until ',' or end at depth 0
            nxt = next_sig(tokens, j)
            if nxt < end and tokens[nxt][0] == "punct" and tokens[nxt][1] == "=":
                # skip until ',' or '}' / ']' / end at balanced depth
                depth = 0
                k = nxt + 1
                while k < end:
                    if tokens[k][0] == "punct":
                        t = tokens[k][1]
                        if t in ("(", "[", "{", "${"):
                            depth += 1
                        elif t in (")", "]", "}"):
                            if depth == 0:
                                break
                            depth -= 1
                        elif t == "," and depth == 0:
                            break
                    k += 1
                j = k
                continue
            j = nxt
            continue
        if kind == "punct" and text in ("...",):
            j += 1
            continue
        j += 1
    return names


def collect_shadow_ranges(tokens, binding_names):
    """Find local declarations that shadow an imported binding; return (start, end, name).

    token index range is [start, end] inclusive. Only declarations inside nested
    scopes matter (top-level redeclaration of an import is illegal ESM).
    """
    ranges = []
    if not binding_names:
        return ranges

    def add_range(start_idx, end_idx, name):
        ranges.append((start_idx, end_idx, name))

    sig_indices = [k for k, t in enumerate(tokens) if t[0] not in ("ws", "comment")]
    n = len(tokens)

    # 1. function/class declaration names colliding with bindings
    for k in sig_indices:
        kind, text = tokens[k]
        if kind == "ident" and text in ("function", "class"):
            name_idx = next_sig(tokens, k)
            if tokens[name_idx][0] == "ident" and tokens[name_idx][1] in binding_names:
                name = tokens[name_idx][1]
                bopen = enclosing_block_open(tokens, k)
                if bopen >= 0:
                    bend = find_block_end(tokens, bopen)
                    add_range(bopen, bend, name)

    # 2. const/let/var declarations
    for k in sig_indices:
        kind, text = tokens[k]
        if kind != "ident" or text not in ("const", "let", "var"):
            continue
        # determine declaration end: semicolon at depth 0, or `in`/`of` / `)` for for-header
        j = next_sig(tokens, k)
        decl_start = j
        depth = 0
        end = j
        while end < n:
            tk, tt = tokens[end]
            if tk == "punct":
                if tt in ("(", "[", "{", "${"):
                    depth += 1
                elif tt in (")", "]", "}"):
                    if depth == 0:
                        break
                    depth -= 1
                elif tt == ";" and depth == 0:
                    break
            if tk == "ident" and tt in ("in", "of") and depth == 0:
                break
            end += 1
        # parse declared names in decl_start..end without crossing depth-1 commas
        j = decl_start
        part_start = j
        depth = 0
        parts = []
        while j < end:
            tk, tt = tokens[j]
            if tk == "punct":
                if tt in ("(", "[", "{", "${"):
                    depth += 1
                elif tt in (")", "]", "}"):
                    depth -= 1
                elif tt == "," and depth == 0:
                    parts.append((part_start, j))
                    part_start = next_sig(tokens, j)
            j += 1
        if part_start < end:
            parts.append((part_start, end))
        declared = []
        for ps, pe in parts:
            if ps >= pe:
                continue
            # skip leading ws already via sig; collect binding names from pattern
            names = parse_binding_names_from_pattern(tokens, ps, pe)
            if names:
                declared.append(names[0])
        hits = [nm for nm in declared if nm in binding_names]
        if not hits:
            continue
        # find if inside a for(...) header
        # scan back for nearest unmatched '(' and see if preceded by 'for'
        dp = 0
        pidx = -1
        m = k - 1
        while m >= 0:
            if tokens[m][0] == "punct":
                if tokens[m][1] == ")":
                    dp += 1
                elif tokens[m][1] == "(":
                    if dp == 0:
                        pidx = m
                        break
                    dp -= 1
            m -= 1
        for_idx = -1
        if pidx >= 0:
            before = prev_sig(tokens, pidx)
            if before >= 0 and tokens[before][0] == "ident" and tokens[before][1] == "for":
                for_idx = before
        if for_idx >= 0:
            pclose = match_paren(tokens, pidx)
            nxt = next_sig(tokens, pclose)
            if nxt < n and tokens[nxt][0] == "punct" and tokens[nxt][1] == "{":
                body_end = find_block_end(tokens, nxt)
            else:
                # single-statement loop body: until ';'
                body_end = nxt
                d2 = 0
                while body_end < n:
                    tk, tt = tokens[body_end]
                    if tk == "punct":
                        if tt in ("(", "[", "{", "${"):
                            d2 += 1
                        elif tt in (")", "]", "}"):
                            d2 -= 1
                        elif tt == ";" and d2 == 0:
                            break
                    body_end += 1
            for nm in hits:
                add_range(for_idx, body_end, nm)
        else:
            bopen = enclosing_block_open(tokens, k)
            if bopen >= 0:
                bend = find_block_end(tokens, bopen)
                for nm in hits:
                    add_range(bopen, bend, nm)

    # 3. function parameters named like a binding (detect & shadow body)
    for k in sig_indices:
        if tokens[k][0] != "punct" or tokens[k][1] != "(":
            continue
        before = prev_sig(tokens, k)
        if before >= 0 and tokens[before][0] == "ident" and tokens[before][1] in (
            "if", "while", "for", "switch", "catch", "with",
        ):
            continue
        pclose = match_paren(tokens, k)
        after = next_sig(tokens, pclose)
        if after >= n:
            continue
        is_arrow = tokens[after][0] == "punct" and tokens[after][1] == "=>"
        is_body = tokens[after][0] == "punct" and tokens[after][1] == "{"
        if not (is_arrow or is_body):
            continue
        param_names = parse_binding_names_from_pattern(tokens, k + 1, pclose)
        hits = set(param_names) & set(binding_names)
        if not hits:
            continue
        # body range
        if is_arrow and not is_body:
            # expression body until comma/semicolon at depth 0
            bend = after
            d = 0
            while bend < n:
                tk, tt = tokens[bend]
                if tk == "punct":
                    if tt in ("(", "[", "{", "${"):
                        d += 1
                    elif tt in (")", "]", "}"):
                        if d == 0:
                            break
                        d -= 1
                    elif tt in (",", ";") and d == 0:
                        break
                bend += 1
        else:
            bend = find_block_end(tokens, after)
        # params themselves + body
        for nm in hits:
            add_range(k, bend, nm)

    return ranges


def parse_and_convert(mod_name: str, src: str, audit=False):
    tokens = tokenize(src)
    bindings = {}          # local name -> expression string
    spec_vars = {}         # spec -> __mN variable name
    requires = []          # [(var, spec)] in order
    exports = []           # [(exported_name, ("local"|"binding_or_local"|"expr", value))]
    stars = []             # [(var, ns_or_None)]
    out = []

    def alloc_var(spec):
        if spec in spec_vars:
            return spec_vars[spec]
        var = "__m%d" % len(requires)
        spec_vars[spec] = var
        requires.append((var, spec))
        return var

    i = 0
    depth = 0
    ntok = len(tokens)
    while i < ntok:
        kind, text = tokens[i]
        if kind in ("ws", "comment"):
            out.append(tokens[i])
            i += 1
            continue
        if kind == "ident" and text == "import" and depth == 0:
            j = next_sig(tokens, i)
            if j < ntok and tokens[j][0] == "punct" and tokens[j][1] in ("(", "."):
                out.append(tokens[i])
                i += 1
                continue
            # side-effect import
            if tokens[j][0] == "string":
                spec = unquote_js(tokens[j][1])
                alloc_var(spec)
                end = j
                ns = next_sig(tokens, end)
                if ns < ntok and tokens[ns][0] == "punct" and tokens[ns][1] == ";":
                    end = ns
                i = end + 1
                continue
            # find `from "spec"`
            cur = j
            clause = []
            from_idx = -1
            spec_idx = -1
            while cur < ntok:
                tk, tt = tokens[cur]
                if tk in ("ws", "comment"):
                    cur += 1
                    continue
                if tk == "ident" and tt == "from":
                    nx = next_sig(tokens, cur)
                    if nx < ntok and tokens[nx][0] == "string":
                        from_idx = cur
                        spec_idx = nx
                        break
                clause.append(tokens[cur])
                cur = next_sig(tokens, cur)
            if from_idx < 0:
                raise ValueError("%s: cannot parse import near token %d" % (mod_name, i))
            spec = unquote_js(tokens[spec_idx][1])
            var = alloc_var(spec)
            # parse clause tokens
            p = 0
            while p < len(clause):
                tk, tt = clause[p]
                if tt == "{":
                    p += 1
                    while p < len(clause) and clause[p][1] != "}":
                        if clause[p][0] == "ident":
                            imp = clause[p][1]
                            loc = imp
                            if p + 2 < len(clause) and clause[p + 1][0] == "ident" and clause[p + 1][1] == "as" and clause[p + 2][0] == "ident":
                                loc = clause[p + 2][1]
                                p += 3
                            else:
                                p += 1
                            if imp == "default":
                                bindings[loc] = var + ".default"
                            else:
                                bindings[loc] = var + "[" + json.dumps(imp) + "]"
                        elif clause[p][1] == ",":
                            p += 1
                        else:
                            raise ValueError("%s: bad import clause %r" % (mod_name, clause[p]))
                    p += 1  # skip }
                    if p < len(clause) and clause[p][1] == ",":
                        p += 1
                elif tt == "*":
                    if not (p + 2 < len(clause) and clause[p + 1][1] == "as" and clause[p + 2][0] == "ident"):
                        raise ValueError("%s: bad namespace import" % mod_name)
                    bindings[clause[p + 2][1]] = var
                    p += 3
                    if p < len(clause) and clause[p][1] == ",":
                        p += 1
                elif tk == "ident":
                    bindings[tt] = var + ".default"
                    p += 1
                    if p < len(clause) and clause[p][1] == ",":
                        p += 1
                else:
                    raise ValueError("%s: bad import clause token %r" % (mod_name, clause[p]))
            end = spec_idx
            ns = next_sig(tokens, end)
            if ns < ntok and tokens[ns][0] == "punct" and tokens[ns][1] == ";":
                end = ns
            i = end + 1
            continue

        if kind == "ident" and text == "export" and depth == 0:
            nxt = next_sig(tokens, i)
            if nxt >= ntok:
                raise ValueError("%s: dangling export" % mod_name)
            tk, tt = tokens[nxt]
            if tt == "default":
                # not used by host modules; support named function/class declarations only
                k = next_sig(tokens, nxt)
                if tokens[k][0] == "ident" and tokens[k][1] == "async":
                    k = next_sig(tokens, k)
                if tokens[k][0] == "ident" and tokens[k][1] in ("function", "class"):
                    k = next_sig(tokens, k)
                    if tokens[k][0] == "punct" and tokens[k][1] == "*":
                        k = next_sig(tokens, k)
                    if tokens[k][0] == "ident":
                        exports.append(("default", ("local", tokens[k][1])))
                        i = nxt + 1
                        continue
                raise ValueError("%s: unsupported export default form" % mod_name)
            if tk == "ident" and tt in ("function", "async", "class", "const", "let", "var"):
                k = nxt
                if tokens[k][1] == "async":
                    k = next_sig(tokens, k)
                if tokens[k][1] == "function":
                    k = next_sig(tokens, k)
                    if tokens[k][0] == "punct" and tokens[k][1] == "*":
                        k = next_sig(tokens, k)
                    name_idx = k
                elif tokens[k][1] == "class":
                    name_idx = next_sig(tokens, k)
                else:
                    name_idx = next_sig(tokens, k)
                if tokens[name_idx][0] != "ident":
                    raise ValueError("%s: unsupported export declaration" % mod_name)
                declared = tokens[name_idx][1]
                exports.append((declared, ("local", declared)))
                # remove the export keyword (and the following same-line space)
                i += 1
                if i < ntok and tokens[i][0] == "ws" and "\n" not in tokens[i][1]:
                    i += 1
                continue
            if tt == "{":
                k = nxt + 1
                items = []
                while k < ntok and tokens[k][1] != "}":
                    tk2, tt2 = tokens[k]
                    if tk2 in ("ws", "comment") or tt2 == ",":
                        k += 1
                        continue
                    if tk2 != "ident":
                        raise ValueError("%s: bad export list token %r" % (mod_name, tokens[k]))
                    local = tt2
                    exported = local
                    k2 = next_sig(tokens, k)
                    if k2 < ntok and tokens[k2][0] == "ident" and tokens[k2][1] == "as":
                        k3 = next_sig(tokens, k2)
                        exported = tokens[k3][1]
                        k = next_sig(tokens, k3)
                    else:
                        k = k2
                    items.append((local, exported))
                close_idx = k
                after = next_sig(tokens, close_idx)
                if after < ntok and tokens[after][0] == "ident" and tokens[after][1] == "from":
                    spec_idx = next_sig(tokens, after)
                    spec = unquote_js(tokens[spec_idx][1])
                    var = alloc_var(spec)
                    for local, exported in items:
                        expr = var + ".default" if local == "default" else var + "[" + json.dumps(local) + "]"
                        exports.append((exported, ("expr", expr)))
                    end = spec_idx
                else:
                    for local, exported in items:
                        exports.append((exported, ("binding_or_local", local)))
                    end = close_idx
                ns = next_sig(tokens, end)
                if ns < ntok and tokens[ns][0] == "punct" and tokens[ns][1] == ";":
                    end = ns
                i = end + 1
                continue
            if tt == "*":
                # export * [as ns] from "spec"
                k = next_sig(tokens, nxt)
                ns_name = None
                if tokens[k][0] == "ident" and tokens[k][1] == "as":
                    k = next_sig(tokens, k)
                    ns_name = tokens[k][1]
                    k = next_sig(tokens, k)
                if not (tokens[k][0] == "ident" and tokens[k][1] == "from"):
                    raise ValueError("%s: bad export *" % mod_name)
                spec_idx = next_sig(tokens, k)
                spec = unquote_js(tokens[spec_idx][1])
                var = alloc_var(spec)
                stars.append((var, ns_name))
                end = spec_idx
                ns = next_sig(tokens, end)
                if ns < ntok and tokens[ns][0] == "punct" and tokens[ns][1] == ";":
                    end = ns
                i = end + 1
                continue
            raise ValueError("%s: unsupported export form near token %d" % (mod_name, i))

        # normal token: track bracket depth
        if kind == "punct":
            if text in ("{", "(", "[", "${"):
                depth += 1
            elif text in ("}", ")", "]"):
                depth -= 1
        out.append(tokens[i])
        i += 1

    binding_names = set(bindings.keys())
    shadow_ranges = collect_shadow_ranges(out, binding_names)

    def shadowed(idx, name):
        for s, e, nm in shadow_ranges:
            if nm == name and s <= idx <= e:
                return True
        return False

    # precompute nearest enclosing bracket opener for each token (for shorthand detection)
    parent_opener = []
    bracket_stack = []
    for tok in out:
        parent_opener.append(bracket_stack[-1] if bracket_stack else None)
        if tok[0] == "punct":
            t = tok[1]
            if t in ("{", "(", "[", "${"):
                bracket_stack.append(t)
            elif t in ("}", ")", "]") and bracket_stack:
                bracket_stack.pop()

    # identifier rewrite + dynamic import rewrite
    audit_leftovers = []
    for idx, tok in enumerate(out):
        if tok[0] != "ident":
            continue
        text = tok[1]
        if text == "import":
            nx = next_sig(out, idx)
            pv = prev_sig(out, idx)
            if nx < len(out) and out[nx][0] == "punct" and out[nx][1] == "(" and not (pv >= 0 and out[pv][0] == "punct" and out[pv][1] in (".", "?.")):
                tok[0], tok[1] = "raw", "__import"
            elif nx < len(out) and out[nx][0] == "punct" and out[nx][1] == ".":
                raise ValueError("%s: import.meta is not supported" % mod_name)
            continue
        if text in bindings:
            pv = prev_sig(out, idx)
            if pv >= 0 and out[pv][0] == "punct" and out[pv][1] in (".", "?."):
                continue
            nx = next_sig(out, idx)
            if nx < len(out) and out[nx][0] == "punct" and out[nx][1] == ":":
                # object literal key (not shorthand)
                continue
            if nx < len(out) and out[nx][0] == "punct" and out[nx][1] == "(":
                # object/class method key: `async start(controller) { ... }`
                close = match_paren(out, nx)
                after = next_sig(out, close)
                method_prev = pv >= 0 and (
                    (out[pv][0] == "punct" and out[pv][1] in ("{", ",", "*"))
                    or (out[pv][0] == "ident" and out[pv][1] in ("async", "get", "set", "static"))
                )
                if method_prev and after < len(out) and out[after][0] == "punct" and out[after][1] == "{":
                    continue
            if pv >= 0 and nx < len(out) and out[pv][0] == "punct" and out[nx][0] == "punct" \
                    and out[pv][1] in ("{", ",") and out[nx][1] in (",", "}") \
                    and parent_opener[idx] == "{":
                # object literal shorthand property: `{ pluginHeaders, ... }` -> `{ pluginHeaders: __mN["pluginHeaders"], ... }`
                if shadowed(idx, text):
                    continue
                tok[0], tok[1] = "raw", text + ": " + bindings[text]
                continue
            if shadowed(idx, text):
                continue
            if audit:
                audit_leftovers.append(None)
            tok[0], tok[1] = "raw", bindings[text]

    # build export tail
    tail = []
    for exported, (kindx, value) in exports:
        if kindx == "local":
            expr = value
        elif kindx == "binding_or_local":
            expr = bindings.get(value, value)
        else:
            expr = value
        tail.append("exports.%s = %s;" % (exported, expr))
    for var, ns_name in stars:
        if ns_name:
            tail.append("exports.%s = %s;" % (ns_name, var))
        else:
            tail.append("__reexport(exports, %s);" % var)

    body = "".join(tok[1] for tok in out)
    if not body.endswith("\n"):
        body += "\n"
    lines = ["__define(%s, function(module, exports, __require){" % json.dumps(mod_name)]
    for var, spec in requires:
        lines.append("const %s = __require(%s);" % (var, json.dumps(spec)))
    lines.append("return (async function(){")
    text = "\n".join(lines) + body + "exports.__esModule = true;\n"
    if tail:
        text += "\n".join(tail) + "\n"
    text += "})();\n});\n"
    return text, bindings, shadow_ranges, out


def replace_function_source(src, func_name, new_text):
    """Replace `[export] [async] function <func_name>(...) { ... }` body with new_text.

    Keeps a leading `export ` (if present) so later ESM->CJS conversion still exports it.
    """
    tokens = tokenize(src)
    ntok = len(tokens)
    for i in range(ntok):
        if tokens[i][0] == "ident" and tokens[i][1] == func_name:
            # verify followed by '(' and preceded by function/async
            nx = next_sig(tokens, i)
            if not (nx < ntok and tokens[nx][0] == "punct" and tokens[nx][1] == "("):
                continue
            pv = prev_sig(tokens, i)
            if pv < 0 or tokens[pv][1] not in ("function",):
                continue
            # find opening brace after params
            pclose = match_paren(tokens, nx)
            bopen = next_sig(tokens, pclose)
            if not (tokens[bopen][0] == "punct" and tokens[bopen][1] == "{"):
                continue
            bend = find_block_end(tokens, bopen)
            # compute char offsets
            offs = [0]
            for t in tokens:
                offs.append(offs[-1] + len(t[1]))
            # splice from start of `function` keyword (keep export/async? We replace from function token)
            # actual start: find start offset of `function` token (or async if present)
            fstart = offs[pv]
            fend = offs[bend + 1]
            # preserve `export ` and `async ` if they precede function
            prefix = ""
            if pv >= 1:
                pv2 = prev_sig(tokens, pv)
                if pv2 >= 0 and tokens[pv2][0] == "ident" and tokens[pv2][1] == "async":
                    prefix = "async "
                    pv2b = prev_sig(tokens, pv2)
                    if pv2b >= 0 and tokens[pv2b][0] == "ident" and tokens[pv2b][1] == "export":
                        prefix = "export async "
                        fstart = offs[pv2b]
                    else:
                        fstart = offs[pv2]
                elif pv2 >= 0 and tokens[pv2][0] == "ident" and tokens[pv2][1] == "export":
                    prefix = "export "
                    fstart = offs[pv2]
            replacement = prefix + new_text
            return src[:fstart] + replacement + src[fend:]
    raise ValueError("function %s not found" % func_name)


WIRE_LISTEN_REPLACEMENT = '''function listen(handler) {
  globalThis.__a2a_handler = handler
  if (globalThis.__a2a_ready) globalThis.__a2a_ready()
  for (;;) {
    const text = await globalThis.__a2a_take()
    await __a2a_process_line(text, handler)
  }
}

async function __a2a_process_line(text, handler) {
  const raw = Buffer.from(typeof text === "string" ? text : String(text), "utf8")
  if (!raw.length) return
  const bytes = raw[raw.length - 1] === 10 ? raw : Buffer.concat([raw, Buffer.from("\\n")])
  let start = 0
  for (;;) {
    const end = bytes.indexOf(10, start)
    if (end < 0) break
    if (end - start + 1 > MAX_LINE) throw new Error("Plugin input exceeded its limit")
    const line = bytes.subarray(start, end)
    start = end + 1
    if (!line.length) continue
    const frame = JSON.parse(line.toString("utf8"))
    if (!frame.method) {
      const callback = pending.get(frame.id)
      if (!callback) continue
      pending.delete(frame.id); clearTimeout(callback.timer)
      if (frame.error) callback.reject(Object.assign(new Error(frame.error.message), { code: frame.error.code }))
      else callback.resolve(frame.result)
      continue
    }
    if (frame.method === "credit") {
      const call = calls.get(frame.params?.id)
      if (call && Number.isSafeInteger(frame.params?.n) && frame.params.n > 0) {
        call.credit = Math.min(WINDOW, call.credit + frame.params.n)
        for (const resume of call.waiters.splice(0)) resume()
      }
      continue
    }
    if (frame.method === "abort") {
      cancel(frame.params?.id)
      await send({ id: frame.id, result: null })
      continue
    }
    try {
      const result = handler(frame)
      if (result && typeof result.catch === "function") void result.catch(() => {})
    } catch {}
  }
}
'''


def patch_wire_source(src: str) -> str:
    pat = re.compile(r'if \(!process\.stdout\.write\(text\)\) await once\(process\.stdout, "drain"\)')
    src, n = pat.subn("globalThis.__a2a_send(text)", src)
    if n != 1:
        raise ValueError("wire.mjs: expected exactly one process.stdout.write send block, found %d" % n)
    if "for await (const bytes of process.stdin)" not in src:
        raise ValueError("wire.mjs: process.stdin listen loop not found (upstream changed?)")
    src = replace_function_source(src, "listen", WIRE_LISTEN_REPLACEMENT)
    if "for await (const bytes of process.stdin)" in src:
        raise ValueError("wire.mjs: process.stdin listen loop still present after patch")
    return src


def patch_fetch_source(src: str) -> str:
    anchor = "function headersOf(input, init) {\n  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))\n"
    if anchor not in src:
        raise ValueError("fetch.mjs: headersOf anchor not found (upstream changed?)")
    addition = (
        '  const outgoingBody = init?.body !== undefined ? init.body : (input instanceof Request ? input._body : undefined)\n'
        '  if (outgoingBody instanceof FormData && !headers.has("content-type")) headers.set("content-type", "multipart/form-data; boundary=" + outgoingBody._boundary)\n'
    )
    return src.replace(anchor, anchor + addition, 1)


def build(audit=False):
    sources = sorted(p for p in HERE.glob("*.mjs") if p.is_file())
    if not sources:
        raise SystemExit("no host/*.mjs found in %s" % HERE)
    module_texts = []
    report = {}
    for p in sources:
        src = p.read_text(encoding="utf-8")
        name = p.name
        if name == "wire.mjs":
            src = patch_wire_source(src)
        elif name == "fetch.mjs":
            src = patch_fetch_source(src)
        text, bindings, shadow, out = parse_and_convert(name, src, audit=audit)
        module_texts.append(text)
        if audit:
            # list remaining occurrences of binding names in code tokens for manual check
            remain = []
            for idx, tok in enumerate(out):
                if tok[0] == "ident" and tok[1] in bindings:
                    pv = prev_sig(out, idx)
                    nx = next_sig(out, idx)
                    ctx = "".join(t[1] for t in out[max(0, idx - 6):min(len(out), idx + 7)]).replace("\n", " ")
                    remain.append((idx, ctx[:120]))
            report[name] = {"bindings": len(bindings), "shadow_ranges": len(shadow), "remaining_idents": remain}
    bundle = BUNDLE_HEADER + "".join(module_texts) + BUNDLE_FOOTER
    if audit:
        for k, v in report.items():
            if v["remaining_idents"]:
                print("=== %s bindings=%d shadow=%d remaining=%d ===" % (k, v["bindings"], v["shadow_ranges"], len(v["remaining_idents"])))
                for idx, ctx in v["remaining_idents"]:
                    print("  %4d: %s" % (idx, ctx))
    return bundle, [p.name for p in sources]


if __name__ == "__main__":
    audit = "--audit" in sys.argv[1:]
    bundle, names = build(audit=audit)
    out_path = HERE / OUT_NAME
    out_path.write_text(bundle, encoding="utf-8", newline="\n")
    print("wrote %s (%d bytes, %d modules)" % (out_path, len(bundle.encode("utf-8")), len(names)))
    print("modules: " + ", ".join(names))

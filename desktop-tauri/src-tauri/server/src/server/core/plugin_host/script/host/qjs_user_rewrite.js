// A2A-BUN-IOS-FIX (v2)：iOS 内嵌脚本宿主 —— 用户插件模块加载器的 JS 侧改写器（与 Rust 侧 `USER_ESM_TO_CJS` 同源）。
// 输入：ESM 源码（OpenCode v1 风格插件，通常是单个 .js/.mjs，或 npm 包里 `export default { ... }`）。
// 输出：函数体字符串，签名 `function(module, exports, __require, __import)`。
// 规则是"轻量正则 + 状态扫描"，覆盖插件里实际出现的语法：import/export 声明、默认导出对象、动态 import()、
// import.meta.url。不支持的语法（TS 类型注解、装饰器等）→ 抛出带 `unsupported` 的 Error 由调用方上报。
(function(globalThis){
  const WRAPPER = "(function(module, exports, __require, __import, __here){\n";
  function splitTop(text, sep){ // depth-0 split respecting quotes/braces
    const out=[]; let buf=[], depth=0, i=0, q=null; const n=text.length;
    while(i<n){ const c=text[i];
      if(q){ buf.push(c); if(c==="\\"){ buf.push(text[i+1]||""); i+=2; continue; } if(c===q) q=null; i++; continue; }
      if(c==="'"||c==='"'||c==='`'){ q=c; buf.push(c); i++; continue; }
      if(c==='('||c==='['||c==='{') depth++; else if(c===')'||c===']'||c==='}') depth--;
      if(c===sep && depth===0){ out.push(buf.join("")); buf=[]; i++; continue; }
      buf.push(c); i++;
    }
    out.push(buf.join("")); return out;
  }
  function parseClause(clause){
    // returns [defaultName|null, nsName|null, [[imported, local], ...]]
    clause = clause.trim(); const named=[];
    if(clause.startsWith("{")) return [null,null, splitTop(clause.slice(1, clause.lastIndexOf("}")), ",").filter(s=>s.trim()).map(s=>{ s=s.trim(); const m=/^([\w$]+)\s+as\s+([\w$]+)$/.exec(s); return m ? [m[1],m[2]] : [s,s]; })];
    if(clause.startsWith("*")){ const m=/\*\s+as\s+([\w$]+)/.exec(clause); return [null, m?m[1]:null, []]; }
    const parts=splitTop(clause, ",").map(s=>s.trim());
    const def = (parts[0] && !parts[0].startsWith("{") && !parts[0].startsWith("*")) ? parts[0] : null;
    let ns=null;
    for(const p of parts){ if(p.startsWith("{")) { for(const s of splitTop(p.slice(1,p.lastIndexOf("}")), ",")){ if(!s.trim()) continue; const m=/^([\w$]+)\s+as\s+([\w$]+)$/.exec(s.trim()); named.push(m?[m[1],m[2]]:[s.trim(),s.trim()]); } } else if(p.startsWith("*")){ const m=/\*\s+as\s+([\w$]+)/.exec(p); if(m) ns=m[1]; } }
    return [def, ns, named];
  }
  function rewrite(src){
    let s = String(src);
    // imports
    const imports=[]; let re=/^[ \t]*import\s+(\*(?:\s+as\s+[\w$]+)?|\{(?:[^}]*)\}|[\w$]+(?:\s*,\s*(?:\{[^}]*\}|\*\s+as\s+[\w$]+))?)\s+from\s+(["'])(.+?)\2[ \t]*;?[ \t]*$/gm;
    s = s.replace(re, (m, clause, q, spec)=>{ imports.push([spec, ...parseClause(clause)]); return ""; });
    s = s.replace(/^[ \t]*import\s+(["'])(.+?)\1[ \t]*;?[ \t]*$/gm, (m,q,spec)=>{ imports.push([spec,null,null,[]]); return ""; });
    // exports declarations
    const expDecl=[]; const declRe=/\bexport\s+((?:async\s+)?function\s*\*?\s*|class\s+)([\w$]+)/g; let dm;
    while((dm=declRe.exec(s))) expDecl.push(dm[2]);
    s = s.replace(/\bexport\s+((?:async\s+)?function\s*\*?\s*|class\s+)([\w$]+)/g, "$1$2");
    // export const/let/var (simple: single name up to '=')
    const expVars=[]; s = s.replace(/\bexport\s+(const|let|var)\s+([\w$]+)/g, (m,kw,nm)=>{ expVars.push(nm); return kw+" "+nm; });
    // export default EXPR  → const __default__ = (EXPR)   (expression runs to end of statement)
    let hasDefault=false;
    const defIdx = findExportDefault(s);
    if(defIdx>=0){ hasDefault=true; const head=s.slice(0,defIdx); const rest=s.slice(defIdx).replace(/^export\s+default/, "");
      // "export default {" → `const __default__ = { ... }`; other expressions (function/ class/ arrow) → `= ( ... )`.
      const isFunctionOrClass = /^\s*(?:async\s+)?(?:function|class)\b/.test(rest);
      let end = statementEnd(rest, isFunctionOrClass ? "function" : isObjectOrExpr(rest) ? "object" : "expr");
      let expr=rest.slice(0,end).trim().replace(/;$/,"");
      if(isFunctionOrClass) s = head + "const __default__ = " + expr + ";" + rest.slice(end);
      else s = head + "const __default__ = (" + expr + ");" + rest.slice(end); }
    // export { a, b as c } [from]
    const expList=[]; s = s.replace(/\bexport\s*\{([^}]*)\}\s*(?:from\s*["'][^"']+["'])?\s*;?/g, (m,body)=>{ for(const p of splitTop(body, ",")){ const t=p.trim(); if(!t) continue; const mm=/^([\w$]+)(?:\s+as\s+([\w$]+))?$/.exec(t); if(mm) expList.push(mm[2]||mm[1]); } return ""; });
    const stars=[]; s = s.replace(/\bexport\s+\*\s+from\s+(["'])([^"']+)\1\s*;?/g, (m,q,spec)=>{ stars.push(spec); return ""; });
    // dynamic import & meta
    s = s.replace(/\bimport\s*\(/g, "__import(");
    s = s.replace(/import\.meta\.url/g, '"file://" + __here');
    if(/\bexport\s+(?:async\s+)?(?:function|class|const|let|var|default)\b/.test(s)) throw Object.assign(new Error("unsupported: module syntax not handled"), { code: "unsupported" });
    // TS type annotation smell → unsupported
    if(/(?:\)|\w)\s*:\s*(?:string|number|boolean|any|unknown|void|Promise<|Record<|Array<)[\s,;)=]/i.test(s)) throw Object.assign(new Error("unsupported: TypeScript syntax in user plugin (no transpiler in iOS engine)"), { code: "unsupported" });
    // prologue
    const pro=[]; const bind={}; let tmp=0;
    const esc=JSON.stringify;
    for(const [spec, d, ns, named] of imports){
      const t="__u"+(tmp++); pro.push("const "+t+" = __require("+esc(spec)+");");
      if(d) bind[d]=t+".default"; if(ns) bind[ns]=t;
      for(const [imp, loc] of named) bind[loc] = imp==="default" ? t+".default" : t+"["+esc(imp)+"]";
    }
    // bind names substitution (word boundary, skip strings/comments is too heavy for plugin size → use regex with guards)
    if(Object.keys(bind).length){
      const names=Object.keys(bind).sort((a,b)=>b.length-a.length);
      const pat=new RegExp("(?<![\\w$.])("+names.map(n=>n.replace(/\$/g,"\\$")).join("|")+")(?![\\w$])","g");
      // protect string literals: walk the source, rewrite identifiers only outside quotes
      const segRe=/(["'`])((?:\\.|(?!\1)[^\\])*?)\1/g; let out="", last=0, mm2;
      while((mm2=segRe.exec(s))){
        out += s.slice(last, mm2.index).replace(pat, (m)=>bind[m]||m);
        out += mm2[0]; last = mm2.index + mm2[0].length;
      }
      out += s.slice(last).replace(pat, (m)=>bind[m]||m);
      s = out;
    }
    const tail=["exports.__esModule = true;"];
    for(const nm of new Set(expDecl.concat(expVars, expList))) tail.push("exports."+nm+" = "+nm+";");
    if(hasDefault) tail.push("exports.default = __default__;");
    for(const spec of stars) tail.push("__reexport(exports, __require("+esc(spec)+"));");
    return WRAPPER + pro.join("\n") + "\n" + s + "\n" + tail.join("\n") + "\n})";
  }
  function isObjectOrExpr(rest){ return /^\s*\{/.test(rest); }
  function statementEnd(text, kind){
    let i=0, depth=0, q=null; const n=text.length;
    while(i<n){ const c=text[i];
      if(q){ if(c==="\\"){ i+=2; continue; } if(c===q) q=null; i++; continue; }
      if(c==="'"||c==='"'||c==='`'){ q=c; i++; continue; }
      if(c==='('||c==='['||c==='{'){ depth++; i++; continue; }
      if(c===')'||c===']'||c==='}'){ depth--; i++; continue; }
      if(depth===0 && c===';') return i+1;
      if(depth===0 && c==='\n'){ const rest=text.slice(i+1);
        if(kind==="object"){ // closing '}' already seen at depth 0 transition → we return right after the closing brace
          // handled below when depth drops to 0 on '}'
          }
        if(/^\s*(?:const|let|var|function|class|export)\b/.test(rest)) return i; }
      if(c==='}' && depth===1){ // closing of first block/object at top level: for object literal this is the end
        // continue: for object literal, end is at this '}' (or following ;)
        if(kind==="object" && /^\s*\{/.test(text)) { let j=i+1; if(text[j]===';') j++; return j; }
      }
      i++;
    }
    return n;
  }
  function findExportDefault(s){
    // find top-level `export default` (not in string/comment)
    let i=0, q=null; const n=s.length;
    while(i<n){ const c=s[i];
      if(q){ if(c==="\\"){ i+=2; continue; } if(c===q) q=null; i++; continue; }
      if(c==="'"||c==='"'||c==='`'){ q=c; i++; continue; }
      if(s.startsWith("export default", i)) return i;
      i++;
    }
    return -1;
  }
  globalThis.__a2a_user_rewrite = function(src){ return rewrite(src); };
})(globalThis);

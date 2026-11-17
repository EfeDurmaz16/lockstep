// Read a Python SDK into callable methods with the routes they send. Like the route reader,
// it only parses: python3 -I, ast.parse on file text, nothing imported or run.
import { spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { extractRoutes, sourceFiles } from "../routes/extract.js";
import { pathShape } from "../routes/normalize.js";
import type { RouteExtraction } from "../routes/types.js";
import type { BodySource, CtorArg, MethodParam, ParamRef, RouteBinding, SdkEntry, SdkMethod, SdkRoute } from "./types.js";
import { holesFromPieces } from "./read-js.js";

const READER = String.raw`
import ast, json, sys

def params_of(fn, static):
    args = list(fn.args.posonlyargs) + list(fn.args.args)
    if not static and args and args[0].arg in ("self", "cls"):
        args = args[1:]
    elif static == "classmethod" and args:
        args = args[1:]
    defaults = len(fn.args.defaults)
    out = []
    for i, a in enumerate(args):
        out.append({"name": a.arg, "optional": i >= len(args) - defaults})
    if fn.args.vararg:
        out.append({"name": fn.args.vararg.arg, "optional": True, "rest": True})
    for i, a in enumerate(fn.args.kwonlyargs):
        out.append({"name": a.arg, "optional": fn.args.kw_defaults[i] is not None, "keywordOnly": True})
    return out

def decorator_kind(fn):
    for d in fn.decorator_list:
        name = d.id if isinstance(d, ast.Name) else d.attr if isinstance(d, ast.Attribute) else ""
        if name in ("classmethod", "staticmethod"):
            return name
    return None

def param_index(fn_params, name):
    for i, p in enumerate(fn_params):
        if p["name"] == name:
            return i
    return None

def assigned(fn, name, before):
    best = None
    for node in ast.walk(fn):
        if isinstance(node, ast.Assign) and node.lineno <= before:
            for target in node.targets:
                if isinstance(target, ast.Name) and target.id == name:
                    if best is None or node.lineno > best.lineno:
                        best = node
    return best.value if best is not None else None

def ref(node, fn, fn_params, line, depth=0):
    if node is None or depth > 8:
        return None
    if isinstance(node, ast.Name):
        i = param_index(fn_params, node.id)
        if i is not None:
            return {"param": i, "path": []}
        value = assigned(fn, node.id, line)
        return ref(value, fn, fn_params, line, depth + 1) if value is not None else None
    if isinstance(node, ast.Subscript):
        base = ref(node.value, fn, fn_params, line, depth + 1)
        s = node.slice
        if base is not None and isinstance(s, ast.Constant) and isinstance(s.value, str):
            return {"param": base["param"], "path": base["path"] + [s.value]}
        return None
    if isinstance(node, ast.Attribute):
        base = ref(node.value, fn, fn_params, line, depth + 1)
        if base is not None:
            return {"param": base["param"], "path": base["path"] + [node.attr]}
        return None
    if isinstance(node, ast.Call):
        callee = node.func.id if isinstance(node.func, ast.Name) else node.func.attr if isinstance(node.func, ast.Attribute) else ""
        if callee in ("str", "int", "quote", "quote_plus", "cast", "dict") and node.args:
            return ref(node.args[-1] if callee == "cast" else node.args[0], fn, fn_params, line, depth + 1)
        if callee == "get" and isinstance(node.func, ast.Attribute) and node.args and isinstance(node.args[0], ast.Constant):
            base = ref(node.func.value, fn, fn_params, line, depth + 1)
            if base is not None:
                return {"param": base["param"], "path": base["path"] + [node.args[0].value]}
        return None
    if isinstance(node, ast.FormattedValue):
        return ref(node.value, fn, fn_params, line, depth + 1)
    if isinstance(node, ast.BoolOp) and node.values:
        for value in node.values:
            r = ref(value, fn, fn_params, line, depth + 1)
            if r is not None:
                return r
    if isinstance(node, ast.IfExp):
        return ref(node.orelse, fn, fn_params, line, depth + 1) or ref(node.body, fn, fn_params, line, depth + 1)
    return None

def pieces(node, fn, fn_params, line, depth=0):
    if node is None or depth > 8:
        return None
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return [node.value]
    if isinstance(node, ast.Name):
        value = assigned(fn, node.id, line)
        return pieces(value, fn, fn_params, line, depth + 1) if value is not None else None
    if isinstance(node, ast.JoinedStr):
        out = []
        for value in node.values:
            if isinstance(value, ast.Constant):
                out.append(str(value.value))
            else:
                out.append({"ref": ref(value, fn, fn_params, line)})
        return out
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add):
        l = pieces(node.left, fn, fn_params, line, depth + 1) or [{"ref": ref(node.left, fn, fn_params, line)}]
        r = pieces(node.right, fn, fn_params, line, depth + 1) or [{"ref": ref(node.right, fn, fn_params, line)}]
        return l + r
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Mod):
        template = pieces(node.left, fn, fn_params, line, depth + 1)
        if template is None or not all(isinstance(p, str) for p in template):
            return None
        text = "".join(template)
        values = node.right.elts if isinstance(node.right, ast.Tuple) else [node.right]
        out, i, n = [], 0, 0
        buf = ""
        while i < len(text):
            if text[i] == "%" and i + 1 < len(text) and text[i + 1] != "%":
                j = i + 1
                while j < len(text) and not text[j].isalpha():
                    j += 1
                out.append(buf); buf = ""
                out.append({"ref": ref(values[n], fn, fn_params, line) if n < len(values) else None})
                n += 1; i = j + 1; continue
            buf += text[i]; i += 1
        out.append(buf)
        return out
    if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == "format":
        template = pieces(node.func.value, fn, fn_params, line, depth + 1)
        if template is None or not all(isinstance(p, str) for p in template):
            return None
        text = "".join(template)
        kw = {k.arg: k.value for k in node.keywords if k.arg}
        out, buf, i, n = [], "", 0, 0
        while i < len(text):
            if text[i] == "{":
                j = text.find("}", i)
                if j == -1:
                    return None
                key = text[i + 1:j].split(":")[0].split("!")[0]
                out.append(buf); buf = ""
                if key == "" or key.isdigit():
                    idx = int(key) if key.isdigit() else n
                    n += 1
                    out.append({"ref": ref(node.args[idx], fn, fn_params, line) if idx < len(node.args) else None})
                else:
                    out.append({"ref": ref(kw.get(key), fn, fn_params, line)})
                i = j + 1; continue
            buf += text[i]; i += 1
        out.append(buf)
        return out
    if isinstance(node, ast.IfExp):
        return pieces(node.orelse, fn, fn_params, line, depth + 1) or pieces(node.body, fn, fn_params, line, depth + 1)
    if isinstance(node, ast.Call) and node.args:
        callee = node.func.attr if isinstance(node.func, ast.Attribute) else getattr(node.func, "id", "")
        if "path" in callee.lower() or "url" in callee.lower():
            return pieces(node.args[0], fn, fn_params, line, depth + 1)
    return None

def body_of(node, fn, fn_params, line):
    if node is None or (isinstance(node, ast.Constant) and node.value is None):
        return None
    if isinstance(node, ast.Call):
        callee = node.func.id if isinstance(node.func, ast.Name) else node.func.attr if isinstance(node.func, ast.Attribute) else ""
        if callee in ("cast", "dumps") and node.args:
            return body_of(node.args[-1] if callee == "cast" else node.args[0], fn, fn_params, line)
    if isinstance(node, ast.Name):
        r = ref(node, fn, fn_params, line)
        if r is not None:
            return {"kind": "param", "ref": r}
        value = assigned(fn, node.id, line)
        return body_of(value, fn, fn_params, line) if value is not None and value is not node else None
    if isinstance(node, ast.Dict):
        fields, sub = [], []
        for key, value in zip(node.keys, node.values):
            if not (isinstance(key, ast.Constant) and isinstance(key.value, str)):
                continue
            r = ref(value, fn, fn_params, line)
            if r is None:
                continue
            if r["path"]:
                sub.append({"wire": key.value, "from": r["path"][-1], "param": r["param"]})
            else:
                fields.append({"wire": key.value, "param": r["param"]})
        if fields:
            return {"kind": "params", "fields": fields}
        if sub:
            return {"kind": "fields", "ref": {"param": sub[0]["param"], "path": []}, "fields": [{"wire": f["wire"], "from": f["from"]} for f in sub if f["param"] == sub[0]["param"]], "rest": False}
        return None
    r = ref(node, fn, fn_params, line)
    return {"kind": "param", "ref": r} if r is not None else None

BODY_KW = ("json", "data", "body", "payload")
QUERY_KW = ("params", "query", "query_params", "qs")

def bind(fn, fn_params, call, verb, expected_shape):
    values = list(call.args) + [k.value for k in call.keywords]
    best = None
    for idx, value in enumerate(values):
        if isinstance(value, ast.Constant) and isinstance(value.value, str) and value.value.upper() in ("GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"):
            continue
        p = pieces(value, fn, fn_params, call.lineno)
        if p is not None:
            best = (idx, p)
            break
    out = {"pieces": best[1] if best else None, "body": None, "query": None}
    if best is None:
        return out
    path_index = best[0]
    positional = list(call.args)
    for k in call.keywords:
        if k.arg in BODY_KW and verb not in ("GET", "HEAD"):
            out["body"] = body_of(k.value, fn, fn_params, call.lineno)
        if k.arg in QUERY_KW:
            if verb in ("GET", "HEAD", "DELETE"):
                r = ref(k.value, fn, fn_params, call.lineno)
                if r is not None:
                    out["query"] = r
            elif out["body"] is None:
                out["body"] = body_of(k.value, fn, fn_params, call.lineno)
    if out["body"] is None and verb not in ("GET", "HEAD") and path_index < len(positional) - 1:
        out["body"] = body_of(positional[path_index + 1], fn, fn_params, call.lineno)
    return out

def self_calls(fn, names):
    out = []
    for node in ast.walk(fn):
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and isinstance(node.func.value, ast.Name) and node.func.value.id in ("self", "cls") and node.func.attr in names:
            out.append(node.func.attr)
    return sorted(set(out))

req = json.loads(sys.stdin.read())
result = {"classes": [], "exports": {}, "moduleAttrs": [], "sites": []}
for entry in req["files"]:
    path, rel = entry["path"], entry["rel"]
    try:
        tree = ast.parse(open(path, encoding="utf-8", errors="replace").read())
    except Exception:
        continue
    if rel == req.get("top"):
        for node in tree.body:
            if isinstance(node, ast.ImportFrom) and node.level >= 1:
                for alias in node.names:
                    result["exports"][alias.asname or alias.name] = alias.name
            if isinstance(node, (ast.Assign, ast.AnnAssign)):
                targets = node.targets if isinstance(node, ast.Assign) else [node.target]
                for target in targets:
                    if isinstance(target, ast.Name):
                        result["moduleAttrs"].append(target.id)
    for node in ast.walk(tree):
        if not isinstance(node, ast.ClassDef):
            continue
        methods = []
        names = [item.name for item in node.body if isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef))]
        children = {}
        init_params = None
        for item in node.body:
            if not isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef)):
                continue
            kind = decorator_kind(item)
            if item.name == "__init__":
                init_params = params_of(item, None)
                for sub in ast.walk(item):
                    if isinstance(sub, ast.Assign):
                        for target in sub.targets:
                            if isinstance(target, ast.Attribute) and isinstance(target.value, ast.Name) and target.value.id == "self" and isinstance(sub.value, ast.Call):
                                func = sub.value.func
                                cname = func.id if isinstance(func, ast.Name) else func.attr if isinstance(func, ast.Attribute) else None
                                if cname and cname[:1].isupper() and not target.attr.startswith("_"):
                                    children[target.attr] = cname
                continue
            if item.name.startswith("_"):
                continue
            methods.append({
                "name": item.name,
                "line": item.lineno,
                "params": params_of(item, kind),
                "static": kind is not None,
                "async": isinstance(item, ast.AsyncFunctionDef),
                "delegates": self_calls(item, names),
            })
        result["classes"].append({"name": node.name, "file": rel, "methods": methods, "children": children, "init": init_params})
    wanted = [s for s in req["sites"] if s["file"] == rel]
    if not wanted:
        continue
    funcs = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.ClassDef):
            for item in node.body:
                if isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    funcs[node.name + "." + item.name] = item
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            funcs.setdefault(node.name, node)
    for site in wanted:
        fn = funcs.get(site["method"])
        if fn is None:
            continue
        fn_params = params_of(fn, decorator_kind(fn))
        call = None
        want = site["callee"].split(".")[-1]
        for node in ast.walk(fn):
            if isinstance(node, ast.Call) and node.lineno == site["line"]:
                func = node.func
                while isinstance(func, ast.Subscript):
                    func = func.value
                name = func.attr if isinstance(func, ast.Attribute) else func.id if isinstance(func, ast.Name) else ""
                if name == want:
                    call = node
                    break
                if call is None and (node.args or node.keywords):
                    call = node
        if call is None:
            continue
        bound = bind(fn, fn_params, call, site["verb"], site["shape"])
        result["sites"].append({"id": site["id"], "pieces": bound["pieces"], "body": bound["body"], "query": bound["query"]})
print(json.dumps(result))
`;

interface PyClass {
  name: string;
  file: string;
  methods: { name: string; line: number; params: MethodParam[]; static: boolean; async: boolean; delegates: string[] }[];
  children: Record<string, string>;
  init: MethodParam[] | null;
}

interface PyRead {
  classes: PyClass[];
  exports: Record<string, string>;
  moduleAttrs: string[];
  sites: { id: number; pieces: (string | { ref: ParamRef | null })[] | null; body: BodySource | null; query: ParamRef | null }[];
}

export interface PySurfaceRead {
  methods: SdkMethod[];
  entry: SdkEntry;
  extraction: RouteExtraction;
  /** Module the adapter imports and the folder that must be on sys.path for it. */
  module: string;
  pythonPath: string;
  notes: string[];
}

/**
 * The module the adapter imports a class from, and the folder that goes on sys.path.
 * A root that is itself a package (has __init__.py) is imported by its folder name.
 */
function moduleOf(root: string, classFile: string | undefined): { module: string; pythonPath: string } {
  const absolute = resolve(root);
  const dotted = (file: string): string => file.replace(/\.py$/, "").split("/").filter((part) => part !== "__init__").join(".");
  if (statSync(absolute).isFile()) return { module: basename(absolute).replace(/\.py$/, ""), pythonPath: dirname(absolute) };
  if (existsSync(join(absolute, "__init__.py"))) {
    const inner = classFile ? dotted(classFile) : "";
    return { module: inner ? `${basename(absolute)}.${inner}` : basename(absolute), pythonPath: dirname(absolute) };
  }
  if (classFile) return { module: dotted(classFile) || basename(absolute), pythonPath: absolute };
  return { module: basename(absolute), pythonPath: dirname(absolute) };
}

function ctorArgs(params: MethodParam[]): { args: CtorArg[]; keywords: { token?: string; baseUrl?: string } } {
  const keywords: { token?: string; baseUrl?: string } = {};
  const args = params.map((param): CtorArg => {
    if (/^(base_?url|api_?url|host|endpoint|url|server(_url)?)$/i.test(param.name)) {
      keywords.baseUrl = param.name;
      return { kind: "baseUrl" };
    }
    if (/key|token|secret|auth|credential/i.test(param.name)) {
      keywords.token = param.name;
      return { kind: "token" };
    }
    return { kind: "none" };
  });
  return { args, keywords };
}

/** Read a Python SDK folder (a wheel install, an sdist, or a checkout) into callable methods. */
export function readPySurface(root: string): PySurfaceRead {
  const extraction = extractRoutes(root, { languages: ["python"] });
  const files = sourceFiles(root, ["python"]);
  const absolute = resolve(root);
  const sites = extraction.callSites.map((site, id) => ({ id, file: site.file, line: site.line, method: site.method, verb: site.verb, shape: site.shape, callee: site.callee }));
  // The package's own __init__.py names what `import pkg` exposes; a sub-package's does not.
  const top = existsSync(join(absolute, "__init__.py")) ? "__init__.py" : undefined;
  const result = spawnSync("python3", ["-I", "-c", READER], { input: JSON.stringify({ files, sites, top }), encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  const notes: string[] = [];
  if (result.status !== 0) {
    notes.push(`python3 could not read the SDK: ${String(result.stderr).trim().split("\n").pop() ?? "unknown error"}`);
    return { methods: [], entry: { kind: "module" }, extraction, module: basename(absolute), pythonPath: dirname(absolute), notes };
  }
  const read = JSON.parse(String(result.stdout)) as PyRead;
  const bindings = new Map<number, RouteBinding>();
  for (const site of read.sites) {
    const callSite = extraction.callSites[site.id]!;
    const pieces = site.pieces?.map((piece) => (typeof piece === "string" ? piece : { ...(piece.ref ? { ref: piece.ref } : {}) }));
    const holes = pieces ? holesFromPieces(pieces, pathShape(callSite.path)) : undefined;
    bindings.set(site.id, {
      holes: holes ?? callSite.pathParams.map(() => undefined),
      ...(site.body ? { body: site.body } : {}),
      ...(site.query ? { query: site.query } : {}),
    });
  }
  const sitesByImpl = new Map<string, number[]>();
  extraction.callSites.forEach((site, id) => sitesByImpl.set(site.method, [...(sitesByImpl.get(site.method) ?? []), id]));
  const classes = new Map(read.classes.map((cls) => [cls.name, cls]));

  const routesOf = (cls: PyClass, method: string, seen = new Set<string>()): SdkRoute[] => {
    if (seen.has(method)) return [];
    seen.add(method);
    const info = cls.methods.find((entry) => entry.name === method);
    const own = (sitesByImpl.get(`${cls.name}.${method}`) ?? []).map((id): SdkRoute => {
      const site = extraction.callSites[id]!;
      return { verb: site.verb, path: site.path, shape: site.shape, file: site.file, line: site.line, binding: bindings.get(id) ?? { holes: site.pathParams.map(() => undefined) }, via: [] };
    });
    const delegated = (info?.delegates ?? []).flatMap((name) => routesOf(cls, name, seen).map((route) => ({ ...route, via: [name, ...route.via] })));
    return [...own, ...delegated];
  };
  const unreadOf = (cls: PyClass, method: string) =>
    extraction.unparsed.filter((site) => site.method === `${cls.name}.${method}`).map((site) => ({ file: site.file, line: site.line, reason: site.reason, snippet: site.snippet }));

  const methodsOf = (cls: PyClass, prefix: string, trail: Set<string>): SdkMethod[] => {
    if (trail.has(cls.name) || trail.size > 5) return [];
    const out: SdkMethod[] = [];
    for (const method of cls.methods) {
      out.push({
        path: prefix ? `${prefix}.${method.name}` : method.name,
        impl: `${cls.name}.${method.name}`,
        params: method.params,
        ...(method.static ? { isStatic: true } : {}),
        ...(method.async ? { isAsync: true } : {}),
        routes: routesOf(cls, method.name),
        unread: unreadOf(cls, method.name),
      });
    }
    for (const [attr, child] of Object.entries(cls.children)) {
      const info = classes.get(child);
      if (info) out.push(...methodsOf(info, prefix ? `${prefix}.${attr}` : attr, new Set([...trail, cls.name])));
    }
    return out;
  };

  const routed = (methods: SdkMethod[]): number => methods.filter((method) => method.routes.length > 0).length;
  // Module style (resend): exported resource classes whose methods are classmethods, configured through module globals.
  const exported = Object.entries(read.exports).map(([name, local]) => ({ name, cls: classes.get(local) })).filter((row): row is { name: string; cls: PyClass } => row.cls !== undefined);
  const moduleMethods = exported.flatMap(({ name, cls }) => methodsOf(cls, name, new Set()).filter((method) => method.isStatic));
  const instantiated = new Set(read.classes.flatMap((cls) => Object.values(cls.children)));
  let bestClass: { cls: PyClass; methods: SdkMethod[] } | undefined;
  for (const cls of read.classes) {
    if (instantiated.has(cls.name) || !cls.init) continue;
    const methods = methodsOf(cls, "", new Set()).filter((method) => !method.isStatic);
    if (!bestClass || routed(methods) > routed(bestClass.methods)) bestClass = { cls, methods };
  }
  const tokenAttr = read.moduleAttrs.find((name) => /^(api_key|token|access_token|key)$/.test(name));
  const baseUrlAttr = read.moduleAttrs.find((name) => /^(api_url|base_url|api_base|host|endpoint)$/.test(name));
  if (routed(moduleMethods) > (bestClass ? routed(bestClass.methods) : 0)) {
    const where = moduleOf(root, undefined);
    if (!baseUrlAttr) notes.push("No module-level base URL setting was found; the adapter cannot point this SDK at the audited server.");
    return {
      methods: moduleMethods,
      entry: { kind: "module", ...(tokenAttr ? { tokenAttr } : {}), ...(baseUrlAttr ? { baseUrlAttr } : {}) },
      extraction,
      ...where,
      notes,
    };
  }
  if (!bestClass) {
    notes.push("No client class with an __init__ was found in the source.");
    return { methods: [], entry: { kind: "module" }, extraction, ...moduleOf(root, undefined), notes };
  }
  const where = moduleOf(root, bestClass.cls.file);
  const plan = ctorArgs(bestClass.cls.init ?? []);
  if (!plan.keywords.baseUrl) notes.push(`${bestClass.cls.name}.__init__ takes no base URL argument; the adapter cannot point it at the audited server.`);
  return {
    methods: bestClass.methods,
    entry: { kind: "class", exportName: bestClass.cls.name, args: plan.args, keywords: plan.keywords },
    extraction,
    ...where,
    notes,
  };
}

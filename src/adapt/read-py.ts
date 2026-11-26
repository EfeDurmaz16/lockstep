// Read a Python SDK into callable methods with the routes they send. Like the route reader,
// it only parses: python3 -I, ast.parse on file text, nothing imported or run.
import { spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { extractLegacy, sourceFiles } from "../routes/extract.js";
import { PYTHON_READER_TIMEOUT_MS } from "../routes/extract-python.js";
import { cleanPath, pathShape } from "../match/route.js";
import type { RouteExtraction } from "../routes/types.js";
import type { BodySource, CtorArg, MethodParam, ParamRef, RouteBinding, SdkEntry, SdkMethod, SdkRoute, UnreadSite } from "./types.js";

type Piece = string | { ref?: ParamRef };

/** Render pieces with numbered holes, clean them like the route reader, and return refs in path order. */
function holesFromPieces(pieces: Piece[], expectedShape: string): (ParamRef | undefined)[] | undefined {
  const refs: (ParamRef | undefined)[] = [];
  const raw = pieces.map((piece) => {
    if (typeof piece === "string") return piece;
    refs.push(piece.ref);
    return `{h${refs.length - 1}}`;
  }).join("");
  const cleaned = cleanPath(raw);
  if (!cleaned) return undefined;
  if (pathShape(cleaned.path) !== expectedShape) return undefined;
  return [...cleaned.path.matchAll(/\{h(\d+)\}/g)].map((match) => refs[Number(match[1])]);
}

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
                inner = helper_pieces(value.value, fn, fn_params, line, depth) if isinstance(value, ast.FormattedValue) else None
                if inner is not None:
                    out.extend(inner)
                else:
                    out.append({"ref": ref(value, fn, fn_params, line)})
        return out
    if isinstance(node, ast.Call):
        inner = helper_pieces(node, fn, fn_params, line, depth)
        if inner is not None:
            return inner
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
        # path_template("/models/{model}", model=model): each {name} is the keyword of that name.
        if callee == "path_template" and isinstance(node.args[0], ast.Constant) and isinstance(node.args[0].value, str):
            kw = {k.arg: k.value for k in node.keywords if k.arg}
            out, buf, text, i = [], "", node.args[0].value, 0
            while i < len(text):
                if text[i] == "{":
                    j = text.find("}", i)
                    if j == -1:
                        return None
                    out.append(buf); buf = ""
                    out.append({"ref": ref(kw.get(text[i + 1:j]), fn, fn_params, line)})
                    i = j + 1; continue
                buf += text[i]; i += 1
            out.append(buf)
            return out
        if "path" in callee.lower() or "url" in callee.lower():
            return pieces(node.args[0], fn, fn_params, line, depth + 1)
    return None

# Module-level path helpers from every file: def inbox_path(inbox_id): return f"/inboxes/{quote(inbox_id)}".
HELPERS = {}

def collect_helpers(tree):
    for node in tree.body:
        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) or node.name in HELPERS:
            continue
        returns = [sub.value for sub in ast.walk(node) if isinstance(sub, ast.Return) and sub.value is not None]
        if len(returns) == 1 and isinstance(returns[0], (ast.JoinedStr, ast.Constant)):
            HELPERS[node.name] = (node, returns[0])

def helper_pieces(call, fn, fn_params, line, depth):
    """A helper call's path, with each of the helper's parameters traced to the caller's argument."""
    if not isinstance(call, ast.Call) or depth > 6:
        return None
    callee = call.func.id if isinstance(call.func, ast.Name) else call.func.attr if isinstance(call.func, ast.Attribute) else ""
    found = HELPERS.get(callee)
    if found is None:
        return None
    helper, value = found
    names = [a.arg for a in list(helper.args.posonlyargs) + list(helper.args.args)]
    def outer(node):
        while isinstance(node, ast.Call) and node.args:
            node = node.args[0]
        if isinstance(node, ast.Name) and node.id in names:
            i = names.index(node.id)
            if i < len(call.args):
                return ref(call.args[i], fn, fn_params, line)
            for k in call.keywords:
                if k.arg == node.id:
                    return ref(k.value, fn, fn_params, line)
        return None
    if isinstance(value, ast.Constant):
        return [value.value] if isinstance(value.value, str) and value.value.startswith("/") else None
    out = []
    for part in value.values:
        if isinstance(part, ast.Constant):
            out.append(str(part.value))
        else:
            out.append({"ref": outer(part.value)})
    return out if out and isinstance(out[0], str) and out[0].startswith("/") else None

def body_of(node, fn, fn_params, line):
    if node is None or (isinstance(node, ast.Constant) and node.value is None):
        return None
    if isinstance(node, ast.Call):
        callee = node.func.id if isinstance(node.func, ast.Name) else node.func.attr if isinstance(node.func, ast.Attribute) else ""
        # Stainless: body=maybe_transform({"model": model, ...}, ParamsType) is the dict.
        if callee in ("cast", "dumps", "maybe_transform", "async_maybe_transform", "transform", "strip_not_given", "deepcopy_minimal") and node.args:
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

# form= (urlencoded) and files= (multipart) carry the body too: login(username, password) sends form={...}.
BODY_KW = ("json", "data", "body", "payload", "form", "files", "content")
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

SEND_ATTRS = ("get", "post", "put", "patch", "delete", "head", "options", "request", "send", "stream", "fetch", "urlopen")
SEND_RECEIVER = ("session", "client", "http", "requests", "httpx", "aiohttp", "transport", "conn", "urllib", "api", "pool")

def receiver_text(node):
    parts = []
    while isinstance(node, (ast.Attribute, ast.Call, ast.Subscript)):
        if isinstance(node, ast.Attribute):
            parts.append(node.attr)
            node = node.value
        else:
            node = node.func if isinstance(node, ast.Call) else node.value
    if isinstance(node, ast.Name):
        parts.append(node.id)
    return ".".join(reversed(parts)).lower()

def sends_of(fn):
    """Calls that put a request on the wire: self.session.get(url), requests.post(...), self._client.request(...)."""
    out = []
    for node in ast.walk(fn):
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr in SEND_ATTRS:
            receiver = receiver_text(node.func.value)
            if any(word in receiver for word in SEND_RECEIVER):
                out.append({"line": node.lineno, "text": (receiver + "." + node.func.attr)[:80]})
    return out

def self_calls(fn, names):
    out = []
    for node in ast.walk(fn):
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and isinstance(node.func.value, ast.Name) and node.func.value.id in ("self", "cls") and node.func.attr in names:
            out.append(node.func.attr)
    return sorted(set(out))

req = json.loads(sys.stdin.read())
result = {"classes": [], "exports": {}, "moduleAttrs": [], "sites": []}
trees = {}
for entry in req["files"]:
    try:
        trees[entry["path"]] = ast.parse(open(entry["path"], encoding="utf-8", errors="replace").read())
        collect_helpers(trees[entry["path"]])
    except Exception:
        continue

def class_defs(body, prefix, out):
    for node in body:
        if isinstance(node, ast.ClassDef):
            qual = prefix + node.name
            out.append((qual, node, prefix != ""))
            class_defs(node.body, qual + ".", out)
    return out

def relative_imports(body):
    """from .resources.models import Models: name -> (module, level). Function-local imports count too."""
    out = {}
    for node in body:
        if isinstance(node, ast.ImportFrom) and node.level >= 1:
            for alias in node.names:
                out[alias.asname or alias.name] = (node.module or "", node.level, alias.name)
    return out

def resource_of(item, file_imports):
    """@cached_property def models(self) -> Models: return Models(self). The child class, with where it was imported from."""
    for d in item.decorator_list:
        name = d.id if isinstance(d, ast.Name) else d.attr if isinstance(d, ast.Attribute) else ""
        if name in ("cached_property", "property"):
            break
    else:
        return None
    local = relative_imports(item.body)
    for sub in ast.walk(item):
        if isinstance(sub, ast.Return) and isinstance(sub.value, ast.Call):
            func = sub.value.func
            cname = func.id if isinstance(func, ast.Name) else func.attr if isinstance(func, ast.Attribute) else None
            if cname and cname[:1].isupper():
                found = local.get(cname) or file_imports.get(cname)
                if found:
                    return "@%s|%d|%s" % found
                return cname
    return None

result["imports"] = {}
for entry in req["files"]:
    path, rel = entry["path"], entry["rel"]
    tree = trees.get(path)
    if tree is None:
        continue
    file_imports = relative_imports(tree.body)
    for node in tree.body:
        if isinstance(node, ast.If):
            file_imports.update(relative_imports(node.body))
    result["imports"][rel] = {name: list(value) for name, value in file_imports.items()}
    if rel == req.get("top"):
        for node in tree.body:
            if isinstance(node, ast.ImportFrom) and node.level >= 1:
                for alias in node.names:
                    result["exports"][alias.asname or alias.name] = {"name": alias.name, "module": node.module or "", "level": node.level}
            if isinstance(node, (ast.Assign, ast.AnnAssign)):
                targets = node.targets if isinstance(node, ast.Assign) else [node.target]
                for target in targets:
                    if isinstance(target, ast.Name):
                        result["moduleAttrs"].append(target.id)
    for qual, node, nested in class_defs(tree.body, "", []):
        methods = []
        names = [item.name for item in node.body if isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef))]
        children = {}
        # Class-level resources: a nested class (Automations.Runs) or an alias (Attachments = Attachments).
        aliases = {}
        for item in node.body:
            if isinstance(item, ast.ClassDef) and not item.name.startswith("_"):
                children[item.name] = "#" + qual + "." + item.name
            if isinstance(item, ast.Assign) and isinstance(item.value, ast.Name) and item.value.id[:1].isupper():
                for target in item.targets:
                    if isinstance(target, ast.Name) and not target.id.startswith("_"):
                        aliases[target.id] = item.value.id
        bases = [b.id if isinstance(b, ast.Name) else b.attr for b in node.bases if isinstance(b, (ast.Name, ast.Attribute))]
        init_params = None
        private = []
        for item in node.body:
            if not isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef)):
                continue
            # @overload stubs only describe the signature; the undecorated def that follows is the method.
            if any((d.id if isinstance(d, ast.Name) else d.attr if isinstance(d, ast.Attribute) else "") == "overload" for d in item.decorator_list):
                continue
            kind = decorator_kind(item)
            resource = resource_of(item, file_imports)
            if resource and not item.name.startswith("_"):
                children[item.name] = resource
                continue
            if item.name.startswith("_") and not item.name.startswith("__"):
                private.append({"name": item.name, "line": item.lineno, "delegates": self_calls(item, names), "sends": sends_of(item)})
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
                "sends": sends_of(item),
            })
        result["classes"].append({"name": node.name, "qual": qual, "nested": nested, "file": rel, "methods": methods, "private": private, "children": children, "aliases": aliases, "bases": bases, "init": init_params})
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

/** A call that sends a request: self.session.get(url) at line 83. */
interface PySend {
  line: number;
  text: string;
}

interface PyClass {
  name: string;
  /** Dotted name inside its file: InboxThreads.Emails. */
  qual: string;
  nested: boolean;
  file: string;
  methods: { name: string; line: number; params: MethodParam[]; static: boolean; async: boolean; delegates: string[]; sends: PySend[] }[];
  /** Underscore methods: not callable targets, but public methods reach the wire through them (jikanpy: anime -> _get -> _request). */
  private: { name: string; line: number; delegates: string[]; sends: PySend[] }[];
  /** Attribute to class: a short class name from __init__, or "#Qual" for a nested class of this one. */
  children: Record<string, string>;
  /** Class-level aliases: `Attachments = Attachments` exposes another class under this name. */
  aliases: Record<string, string>;
  bases: string[];
  init: MethodParam[] | null;
}

interface PyRead {
  classes: PyClass[];
  exports: Record<string, { name: string; module: string; level: number }>;
  moduleAttrs: string[];
  /** Per file: name -> [module, level, imported name] of its relative imports. */
  imports: Record<string, Record<string, [string, number, string]>>;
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

/**
 * The one parameter that takes the base URL and the one that takes the token. openai's client
 * has base_url and websocket_base_url, api_key, webhook_secret and _enforce_credentials: only
 * the first of each is the one to pass.
 */
function ctorArgs(params: MethodParam[]): { args: CtorArg[]; keywords: { token?: string; baseUrl?: string } } {
  const usable = (name: string): boolean => !name.startsWith("_") && !/webhook|websocket|admin|proxy/i.test(name);
  const baseScore = (name: string): number =>
    /^base_?url$/i.test(name) ? 5 : /^(api_?base|api_?url|base_?uri|root_?url|server_?url)$/i.test(name) ? 4 : /^(base|host|endpoint|url|server)$/i.test(name) ? 3 : /_base(_?url)?$/i.test(name) ? 2 : 0;
  const tokenScore = (name: string): number =>
    /^api_?key$/i.test(name) ? 5 : /^(token|access_?token|bearer_?token|auth_?token)$/i.test(name) ? 4 : /^(key|secret|auth|credentials?)$/i.test(name) ? 3 : /key|token/i.test(name) ? 2 : 0;
  const best = (score: (name: string) => number): string | undefined =>
    params.filter((param) => usable(param.name) && score(param.name) > 0).sort((a, b) => score(b.name) - score(a.name))[0]?.name;
  const baseUrl = best(baseScore);
  const token = best(tokenScore);
  const keywords: { token?: string; baseUrl?: string } = { ...(token ? { token } : {}), ...(baseUrl ? { baseUrl } : {}) };
  const args = params.map((param): CtorArg => (param.name === baseUrl ? { kind: "baseUrl" } : param.name === token ? { kind: "token" } : { kind: "none" }));
  return { args, keywords };
}

/** Read a Python SDK folder (a wheel install, an sdist, or a checkout) into callable methods. */
export function readPySurface(root: string, options: { exportName?: string } = {}): PySurfaceRead {
  const extraction = extractLegacy(root, { languages: ["python"] });
  const files = sourceFiles(root, ["python"]);
  const absolute = resolve(root);
  const sites = extraction.callSites.map((site, id) => ({ id, file: site.file, line: site.line, method: site.method, verb: site.verb, shape: site.shape, callee: site.callee }));
  // The package's own __init__.py names what `import pkg` exposes; a sub-package's does not.
  const top = existsSync(join(absolute, "__init__.py")) ? "__init__.py" : undefined;
  const result = spawnSync("python3", ["-I", "-c", READER], { input: JSON.stringify({ files, sites, top }), encoding: "utf8", maxBuffer: 256 * 1024 * 1024, timeout: PYTHON_READER_TIMEOUT_MS, killSignal: "SIGKILL" });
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
  // Call sites are named by the innermost class (Runs.list); the file keeps two classes that
  // share a short name apart (top-level Emails and InboxThreads.Emails).
  const sitesByImpl = new Map<string, number[]>();
  extraction.callSites.forEach((site, id) => {
    const key = `${site.file}#${site.method}`;
    sitesByImpl.set(key, [...(sitesByImpl.get(key) ?? []), id]);
  });
  const keyOf = (cls: PyClass): string => `${cls.file}#${cls.qual}`;
  const classes = new Map(read.classes.map((cls) => [keyOf(cls), cls]));
  /** A class by short name, as seen from `from`: same file first, then a top-level class anywhere. */
  const findClass = (name: string, from?: PyClass): PyClass | undefined => {
    const named = read.classes.filter((cls) => cls.name === name);
    return (
      named.find((cls) => from && cls.file === from.file && !cls.nested) ??
      named.find((cls) => from && cls.file === from.file) ??
      named.find((cls) => !cls.nested) ??
      named[0]
    );
  };
  /** The file a relative import names, as seen from `file`: from .resources.models (level 1) in _client.py. */
  const moduleFile = (file: string, module: string, level: number): string | undefined => {
    const parts = file.split("/").slice(0, -1);
    const base = level > 1 ? parts.slice(0, Math.max(0, parts.length - (level - 1))) : parts;
    const stem = [...base, ...module.split(".").filter(Boolean)].join("/");
    const known = new Set(read.classes.map((cls) => cls.file));
    const candidates = [`${stem}.py`, `${stem}/__init__.py`].map((candidate) => candidate.replace(/^\//, ""));
    return candidates.find((candidate) => known.has(candidate) || read.imports[candidate] !== undefined);
  };
  /** A class imported by name, following one re-export in a package __init__.py. */
  const importedClass = (file: string | undefined, name: string, depth = 0): PyClass | undefined => {
    if (!file || depth > 3) return undefined;
    const declared = read.classes.find((cls) => cls.file === file && cls.qual === name);
    if (declared) return declared;
    const again = read.imports[file]?.[name];
    return again ? importedClass(moduleFile(file, again[0], again[1]), again[2], depth + 1) : undefined;
  };
  // "#Qual": a nested class of this one. "@module|level|Name": imported, so two classes named
  // Completions (resources/completions.py and resources/chat/completions/completions.py) stay apart.
  const childClass = (ref: string, from: PyClass): PyClass | undefined => {
    if (ref.startsWith("#")) return classes.get(`${from.file}${ref}`);
    if (ref.startsWith("@")) {
      const [module, level, name] = ref.slice(1).split("|");
      return importedClass(moduleFile(from.file, module ?? "", Number(level)), name ?? "") ?? findClass(name ?? "", from);
    }
    return findClass(ref, from);
  };
  /** The file a relative import names: `from .emails._emails import Emails` in the package __init__.py. */
  const exportedClass = (exported: { name: string; module: string; level: number }): PyClass | undefined => {
    const base = exported.module.split(".").filter(Boolean).join("/");
    const files = [`${base}.py`, `${base}/__init__.py`];
    return read.classes.find((cls) => files.includes(cls.file) && cls.qual === exported.name) ?? findClass(exported.name);
  };

  /** A method by name, public or underscore: delegation reaches the wire through both. */
  const fnOf = (cls: PyClass, method: string): { delegates: string[]; sends: PySend[] } | undefined =>
    cls.methods.find((entry) => entry.name === method) ?? (cls.private ?? []).find((entry) => entry.name === method);
  const routesOf = (cls: PyClass, method: string, seen = new Set<string>()): SdkRoute[] => {
    if (seen.has(method)) return [];
    seen.add(method);
    const info = fnOf(cls, method);
    const own = (sitesByImpl.get(`${cls.file}#${cls.name}.${method}`) ?? []).map((id): SdkRoute => {
      const site = extraction.callSites[id]!;
      return { verb: site.verb, path: site.path, shape: site.shape, file: site.file, line: site.line, binding: bindings.get(id) ?? { holes: site.pathParams.map(() => undefined) }, via: [] };
    });
    const delegated = (info?.delegates ?? []).flatMap((name) => routesOf(cls, name, seen).map((route) => ({ ...route, via: [name, ...route.via] })));
    return [...own, ...delegated];
  };
  const ownUnread = (cls: PyClass, method: string): UnreadSite[] =>
    extraction.unparsed
      .filter((site) => site.file === cls.file && site.method === `${cls.name}.${method}`)
      .map((site) => ({ file: site.file, line: site.line, reason: site.reason, snippet: site.snippet }));
  /**
   * Call sites whose route could not be read. A method that reads no route of its own and
   * reaches a send through methods it calls (anime -> _get -> _request -> session.get(url))
   * is unread too, not silent: "no route" is then a limit of the reader, never evidence that
   * the SDK lacks the operation.
   */
  const unreadOf = (cls: PyClass, method: string, routes: SdkRoute[]): UnreadSite[] => {
    const own = ownUnread(cls, method);
    if (own.length || routes.length) return own;
    const seen = new Set<string>([method]);
    const queue: { name: string; trail: string[] }[] = (fnOf(cls, method)?.delegates ?? []).map((name) => ({ name, trail: [name] }));
    const direct = fnOf(cls, method)?.sends ?? [];
    if (direct.length) {
      const send = direct[0]!;
      return [{ file: cls.file, line: send.line, reason: "unresolved-url", snippet: send.text }];
    }
    while (queue.length) {
      const { name, trail } = queue.shift()!;
      if (seen.has(name) || trail.length > 6) continue;
      seen.add(name);
      const via = `through ${[method, ...trail].map((part) => `${cls.name}.${part}`).join(" -> ")}`;
      const inner = ownUnread(cls, name);
      if (inner.length) return inner.map((site) => ({ ...site, reason: `${site.reason} ${via}` }));
      const sends = fnOf(cls, name)?.sends ?? [];
      if (sends.length) return [{ file: cls.file, line: sends[0]!.line, reason: `unresolved-url ${via}`, snippet: sends[0]!.text }];
      for (const next of fnOf(cls, name)?.delegates ?? []) queue.push({ name: next, trail: [...trail, next] });
    }
    return [];
  };

  /** Own methods, then inherited ones the class does not override: class Emails(InboxThreadEmails): pass. */
  const ownAndInherited = (cls: PyClass, depth = 0): { owner: PyClass; method: PyClass["methods"][number] }[] => {
    const own = cls.methods.map((method) => ({ owner: cls, method }));
    if (depth > 4) return own;
    const names = new Set(cls.methods.map((method) => method.name));
    const inherited = cls.bases
      .map((base) => findClass(base, cls))
      .filter((base): base is PyClass => base !== undefined && base !== cls)
      .flatMap((base) => ownAndInherited(base, depth + 1))
      .filter((row) => !names.has(row.method.name) && (names.add(row.method.name), true));
    return [...own, ...inherited];
  };

  const methodsOf = (cls: PyClass, prefix: string, trail: Set<string>): SdkMethod[] => {
    if (trail.has(keyOf(cls)) || trail.size > 5) return [];
    const out: SdkMethod[] = [];
    for (const { owner, method } of ownAndInherited(cls)) {
      const routes = routesOf(owner, method.name);
      out.push({
        path: prefix ? `${prefix}.${method.name}` : method.name,
        impl: `${owner.name}.${method.name}`,
        params: method.params,
        ...(method.static ? { isStatic: true } : {}),
        ...(method.async ? { isAsync: true } : {}),
        routes,
        unread: unreadOf(owner, method.name, routes),
      });
    }
    const next = new Set([...trail, keyOf(cls)]);
    for (const [attr, ref] of [...Object.entries(cls.children), ...Object.entries(cls.aliases)]) {
      const info = childClass(ref, cls);
      if (info) out.push(...methodsOf(info, prefix ? `${prefix}.${attr}` : attr, next));
    }
    return out;
  };

  const routed = (methods: SdkMethod[]): number => methods.filter((method) => method.routes.length > 0).length;
  // Module style (resend): exported resource classes whose methods are classmethods, configured through module globals.
  const exported = Object.entries(read.exports).map(([name, local]) => ({ name, cls: exportedClass(local) })).filter((row): row is { name: string; cls: PyClass } => row.cls !== undefined);
  const moduleMethods = exported.flatMap(({ name, cls }) => methodsOf(cls, name, new Set()).filter((method) => method.isStatic));
  const instantiated = new Set(read.classes.flatMap((cls) => Object.values(cls.children).map((ref) => childClass(ref, cls)).filter((child): child is PyClass => child !== undefined).map(keyOf)));
  // The client a user constructs: a class the package root exports wins over any other class
  // with an __init__ (openai's _AmbiguousModuleClientUsageError), then more routes read, then
  // more methods that send at all, then one that takes a base URL, then the synchronous one
  // (jikanpy exports Jikan and AioJikan; both send the same routes).
  const rootExports = new Set(Object.values(read.exports).map((exported) => exportedClass(exported)).filter((cls): cls is PyClass => cls !== undefined).map(keyOf));
  const sending = (methods: SdkMethod[]): number => methods.filter((method) => method.routes.length > 0 || method.unread.length > 0).length;
  const isSync = (cls: PyClass, methods: SdkMethod[]): boolean => !(methods.some((method) => method.isAsync) || /^(Async|Aio)/.test(cls.name));
  const rank = (cls: PyClass, methods: SdkMethod[]): number[] => [
    rootExports.has(keyOf(cls)) && sending(methods) > 0 ? 1 : 0,
    // OpenAI over AsyncOpenAI: the async twin routes the same calls, and the adapter runs them synchronously.
    routed(methods) > 0 && isSync(cls, methods) ? 1 : 0,
    routed(methods),
    sending(methods),
    ctorArgs(cls.init ?? []).keywords.baseUrl ? 1 : 0,
    isSync(cls, methods) ? 1 : 0,
  ];
  const better = (a: number[], b: number[]): boolean => {
    for (let index = 0; index < a.length; index += 1) if (a[index] !== b[index]) return a[index]! > b[index]!;
    return false;
  };
  let bestClass: { cls: PyClass; methods: SdkMethod[]; rank: number[] } | undefined;
  for (const cls of read.classes) {
    // --ctor names the client class; nothing else is considered then.
    if (options.exportName ? cls.name !== options.exportName : instantiated.has(keyOf(cls)) || cls.nested || !cls.init) continue;
    const methods = methodsOf(cls, "", new Set()).filter((method) => !method.isStatic);
    const score = rank(cls, methods);
    if (!bestClass || better(score, bestClass.rank)) bestClass = { cls, methods, rank: score };
  }
  const tokenAttr = read.moduleAttrs.find((name) => /^(api_key|token|access_token|key)$/.test(name));
  const baseUrlAttr = read.moduleAttrs.find((name) => /^(api_url|base_url|api_base|host|endpoint)$/.test(name));
  if (!options.exportName && routed(moduleMethods) > (bestClass ? routed(bestClass.methods) : 0)) {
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
    notes.push(options.exportName ? `No class named ${options.exportName} was found.` : "No client class with an __init__ was found in the source.");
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

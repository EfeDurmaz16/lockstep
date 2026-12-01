import { spawn, spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Candidate, FileExtraction } from "./types.js";

// The reader runs under `python3 -I -S` (isolated mode: no user paths, no PYTHON*
// environment; -S: no site module, which also starts about 10 ms sooner) and only
// calls ast.parse on file text. SDK code is never imported or executed.
const READER = String.raw`
import ast, json, sys

VERBS = {"GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"}
NOISE = {"str", "int", "quote", "quote_plus", "urlencode", "format", "self", "cls"}
QUERY_KW = {"params", "query", "query_params", "qs"}
BODY_KW = {"data", "json", "body", "payload", "form", "files"}
VERB_KW = {"method", "verb", "http_method", "http_verb"}
# Only these keywords may carry the path. base_address="api" or api_mode="V1" (pypi:stripe) are not paths.
PATH_KW_WORDS = ("path", "url", "uri", "endpoint", "route", "href")

def hole(node):
    if isinstance(node, ast.Call):
        if node.args:
            return hole(node.args[0])
        if isinstance(node.func, ast.Attribute):
            return hole(node.func.value)
        return "param"
    if isinstance(node, ast.Attribute):
        return node.attr if node.attr not in NOISE else hole(node.value)
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Subscript):
        s = node.slice
        if isinstance(s, ast.Constant) and isinstance(s.value, str):
            return s.value
        return hole(node.value)
    if isinstance(node, ast.FormattedValue):
        return hole(node.value)
    return "param"

def assigned(fn, name, before):
    best = None
    for node in ast.walk(fn):
        if isinstance(node, ast.Assign) and node.lineno <= before:
            for target in node.targets:
                if isinstance(target, ast.Name) and target.id == name:
                    if best is None or node.lineno > best.lineno:
                        best = node
    return best.value if best is not None else None

def fmt_percent(template, values):
    out, i, n = "", 0, 0
    while i < len(template):
        if template[i] == "%" and i + 1 < len(template):
            if template[i + 1] == "%":
                out += "%"; i += 2; continue
            j = i + 1
            while j < len(template) and not template[j].isalpha():
                j += 1
            out += "{" + (hole(values[n]) if n < len(values) else "param") + "}"
            n += 1; i = j + 1; continue
        out += template[i]; i += 1
    return out

def fmt_braces(template, call):
    out, i, n = "", 0, 0
    kw = {k.arg: k.value for k in call.keywords if k.arg}
    while i < len(template):
        if template[i] == "{":
            j = template.find("}", i)
            if j == -1:
                return None
            key = template[i + 1:j].split(":")[0].split("!")[0]
            if key == "" or key.isdigit():
                idx = int(key) if key.isdigit() else n
                n += 1
                out += "{" + (hole(call.args[idx]) if idx < len(call.args) else "param") + "}"
            else:
                out += "{" + (hole(kw[key]) if key in kw else key) + "}"
            i = j + 1; continue
        out += template[i]; i += 1
    return out

def path_of(node, fn, line, depth=0):
    if depth > 4:
        return None
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    if isinstance(node, ast.Name) and fn is not None:
        value = assigned(fn, node.id, line)
        return path_of(value, fn, line, depth + 1) if value is not None else None
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add):
        l, r = path_of(node.left, fn, line, depth + 1), path_of(node.right, fn, line, depth + 1)
        l = l if l is not None else "{" + hole(node.left) + "}"
        r = r if r is not None else "{" + hole(node.right) + "}"
        if not any(ch.isalnum() or ch == "/" for ch in strip_holes(l + r)):
            return None
        return l + r
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Mod):
        template = path_of(node.left, fn, line, depth + 1)
        if template is None:
            return None
        values = node.right.elts if isinstance(node.right, ast.Tuple) else [node.right]
        return fmt_percent(template, values)
    if isinstance(node, ast.JoinedStr):
        out = ""
        for value in node.values:
            if isinstance(value, ast.Constant):
                out += str(value.value)
            else:
                # f"{inbox_path(inbox_id)}/drafts": a module-level helper that returns a path is
                # part of the template, not a parameter.
                inner = helper_path(value.value, depth) if isinstance(value, ast.FormattedValue) else None
                out += inner if inner is not None else "{" + hole(value) + "}"
        return out
    if isinstance(node, ast.Call):
        inner = helper_path(node, depth)
        if inner is not None:
            return inner
    if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == "format":
        template = path_of(node.func.value, fn, line, depth + 1)
        return fmt_braces(template, node) if template is not None else None
    if isinstance(node, ast.IfExp):
        # Inside a larger template a conditional is a value: read it only when both branches agree.
        # A branch that only appends a query string (f"{base}?{qs}" if qs else base) agrees.
        a, b = path_of(node.body, fn, line, depth + 1), path_of(node.orelse, fn, line, depth + 1)
        return a.split("?")[0] if a is not None and b is not None and a.split("?")[0] == b.split("?")[0] else None
    # A path builder that takes the base path first: build_paginated_path(base_path, params).
    if isinstance(node, ast.Call) and node.args:
        callee = node.func.attr if isinstance(node.func, ast.Attribute) else getattr(node.func, "id", "")
        if callee != "format" and ("path" in callee.lower() or "url" in callee.lower()):
            return path_of(node.args[0], fn, line, depth + 1)
    return None

# Module-level functions anywhere in the SDK that return a path: def inbox_path(inbox_id): return
# f"/inboxes/{quote(inbox_id)}". Filled before any file is scanned, so a helper in _query.py is
# seen from _inbox_drafts.py.
PATH_HELPERS = {}

def collect_path_helpers(tree):
    for node in tree.body:
        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) or node.name in PATH_HELPERS:
            continue
        returns = [sub.value for sub in ast.walk(node) if isinstance(sub, ast.Return) and sub.value is not None]
        if len(returns) == 1 and isinstance(returns[0], (ast.JoinedStr, ast.Constant, ast.BinOp)):
            PATH_HELPERS[node.name] = (node, returns[0])

def helper_path(node, depth):
    if not isinstance(node, ast.Call) or depth > 3:
        return None
    callee = node.func.id if isinstance(node.func, ast.Name) else node.func.attr if isinstance(node.func, ast.Attribute) else ""
    found = PATH_HELPERS.get(callee)
    if found is None:
        return None
    fn, value = found
    p = path_of(value, fn, value.lineno, depth + 1)
    # Only a helper whose own text starts the path counts; f"{base}?{qs}" is a query builder.
    return p if p is not None and p.startswith("/") and any(ch.isalpha() for ch in strip_holes(p)) else None

def paths_of(node, fn, line, depth=0):
    """Every path a conditional can produce, one per branch; None when any branch is unreadable."""
    if depth < 4 and isinstance(node, ast.Name) and fn is not None:
        value = assigned(fn, node.id, line)
        if value is not None:
            return paths_of(value, fn, line, depth + 1)
    if depth < 4 and isinstance(node, ast.IfExp):
        a, b = paths_of(node.body, fn, line, depth + 1), paths_of(node.orelse, fn, line, depth + 1)
        if a is None or b is None:
            return None
        return list(dict.fromkeys(a + b))
    p = path_of(node, fn, line, depth)
    return None if p is None else [p]

def strip_holes(text):
    out, depth = "", 0
    for ch in text:
        if ch == "{": depth += 1
        elif ch == "}": depth = max(0, depth - 1)
        elif depth == 0: out += ch
    return out

def dict_keys(node):
    keys, open_ = [], False
    for key in node.keys:
        if isinstance(key, ast.Constant) and isinstance(key.value, str):
            keys.append(key.value)
        else:
            open_ = True
    return keys, open_

def helper_keys(tree_funcs, name):
    fn = tree_funcs.get(name)
    if fn is None:
        return None
    keys = []
    for node in ast.walk(fn):
        if isinstance(node, ast.Dict):
            k, _ = dict_keys(node)
            keys.extend(k)
            if k:
                break
    for node in ast.walk(fn):
        if isinstance(node, ast.Assign):
            for target in node.targets:
                if isinstance(target, ast.Subscript) and isinstance(target.slice, ast.Constant) and isinstance(target.slice.value, str):
                    keys.append(target.slice.value)
    return keys or None

def names_of(node, fn, line, funcs, depth=0):
    """Return (names, evidence, open)."""
    if node is None or depth > 3:
        return [], "none", True
    if isinstance(node, ast.Constant):
        return [], "none", False
    if isinstance(node, ast.Dict):
        keys, open_ = dict_keys(node)
        return keys, "literal", open_
    if isinstance(node, ast.Call):
        callee = node.func.attr if isinstance(node.func, ast.Attribute) else getattr(node.func, "id", "")
        if callee == "dict" and node.keywords:
            return [k.arg for k in node.keywords if k.arg], "literal", any(k.arg is None for k in node.keywords)
        if callee in ("dumps", "urlencode") and node.args:
            return names_of(node.args[0], fn, line, funcs, depth + 1)
        keys = helper_keys(funcs, callee)
        if keys:
            return keys, "helper", False
        return [], "none", True
    if isinstance(node, ast.Name) and fn is not None:
        value = assigned(fn, node.id, line)
        if value is not None:
            names, evidence, open_ = names_of(value, fn, line, funcs, depth + 1)
            extra = []
            for sub in ast.walk(fn):
                if isinstance(sub, ast.Assign):
                    for target in sub.targets:
                        if isinstance(target, ast.Subscript) and isinstance(target.value, ast.Name) and target.value.id == node.id and isinstance(target.slice, ast.Constant) and isinstance(target.slice.value, str):
                            extra.append(target.slice.value)
            if extra and evidence == "none":
                evidence = "literal"
            return names + extra, evidence, open_
        return [], "none", True
    return [], "none", True

TREES = {}

def scan(path, rel):
    out = []
    tree = TREES.pop(path, None) or ast.parse(open(path, encoding="utf-8", errors="replace").read())
    funcs = {}
    owners = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.ClassDef):
            for item in node.body:
                if isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    owners[id(item)] = node.name
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            funcs.setdefault(node.name, node)
    seen = set()
    def visit_calls(scope, fn):
        for call in ast.walk(scope):
            if not isinstance(call, ast.Call) or id(call) in seen:
                continue
            seen.add(id(call))
            func = call.func
            # request.Request[Email](path=..., verb="get"): a generic class subscripted before the call.
            while isinstance(func, ast.Subscript):
                func = func.value
            if isinstance(func, ast.Attribute):
                callee = func.attr
                receiver = hole(func.value) if not isinstance(func.value, ast.Call) else None
            elif isinstance(func, ast.Name):
                callee, receiver = func.id, None
            else:
                continue
            values = list(call.args) + [k.value for k in call.keywords]
            if not values:
                continue
            path_values = list(call.args) + [k.value for k in call.keywords if k.arg and any(w in k.arg.lower() for w in PATH_KW_WORDS)]
            verb, loose = None, False
            for value in call.args:
                if isinstance(value, ast.Constant) and isinstance(value.value, str) and value.value.upper() in VERBS:
                    verb, loose = value.value.upper(), value.value not in VERBS
            for k in call.keywords:
                if k.arg in VERB_KW and isinstance(k.value, ast.Constant) and isinstance(k.value.value, str) and k.value.value.upper() in VERBS:
                    verb, loose = k.value.value.upper(), False
            raw, path_node, alts = None, None, []
            for value in path_values:
                if isinstance(value, ast.Constant) and isinstance(value.value, str) and value.value.upper() in VERBS:
                    continue
                if isinstance(value, (ast.Dict, ast.List, ast.Tuple)):
                    continue
                ps = paths_of(value, fn, call.lineno)
                if ps:
                    raw, alts, path_node = ps[0], ps[1:], value
                    break
            params = set(a.arg for a in (fn.args.args + fn.args.kwonlyargs)) if fn is not None else set()
            first = values[0]
            if verb and isinstance(first, ast.Constant) and isinstance(first.value, str) and first.value.upper() == verb and len(values) > 1:
                first = values[1]
            from_param = raw is None and isinstance(first, ast.Name) and first.id in params and (fn is None or assigned(fn, first.id, call.lineno) is None)
            query, body, payload, evidence, open_ = [], [], [], "literal", False
            order = ["literal", "type", "helper", "scope", "none"]
            if raw is not None:
                def take(node, bucket):
                    nonlocal evidence, open_
                    names, ev, op = names_of(node, fn, call.lineno, funcs)
                    bucket.extend(names)
                    if names and order.index(ev) > order.index(evidence):
                        evidence = ev
                    open_ = open_ or op
                for arg in call.args:
                    if arg is path_node or (isinstance(arg, ast.Constant) and (arg.value is None or isinstance(arg.value, str))):
                        continue
                    take(arg, payload)
                for k in call.keywords:
                    if k.value is path_node or k.arg in VERB_KW or k.arg in ("headers", "timeout", "url", "path", "auth", "verify", "stream", "options"):
                        continue
                    if isinstance(k.value, ast.Constant) and k.value.value is None:
                        continue
                    take(k.value, query if k.arg in QUERY_KW else body if k.arg in BODY_KW else payload)
            owner = owners.get(id(fn)) if fn is not None else None
            method = (owner + "." + fn.name) if owner else (fn.name if fn is not None else "<module>")
            item = {"file": rel, "line": call.lineno, "language": "python", "callee": callee, "method": method,
                    "pathArgText": ast.unparse(first)[:200], "query": query, "body": body, "payload": payload,
                    "paramsEvidence": evidence, "paramsOpen": open_}
            if receiver: item["receiver"] = receiver
            if verb: item["verbLiteral"] = verb
            if verb and loose: item["verbLoose"] = True
            if verb and all(isinstance(v, ast.Constant) and isinstance(v.value, str) and v.value.upper() in VERBS for v in values): item["verbOnly"] = True
            if raw is not None: item["rawPath"] = raw
            if alts: item["altPaths"] = alts
            if from_param: item["pathFromParam"] = True
            if any(k.arg in ("data", "form") for k in call.keywords): item["encoding"] = "form"
            if any(k.arg == "json" for k in call.keywords): item["encoding"] = "json"
            out.append(item)
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            pass
    # Innermost functions first so a call is attributed to the function that holds it.
    fns = [n for n in ast.walk(tree) if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))]
    fns.sort(key=lambda n: -n.lineno)
    for fn in fns:
        visit_calls(fn, fn)
    visit_calls(tree, None)
    return out, public_methods(tree, rel, owners)

HIDDEN_DECORATORS = {"property", "setter", "getter", "deleter", "overload", "abstractmethod", "cached_property"}

def public_methods(tree, rel, owners):
    """Public functions at module level and public methods of top-level and nested classes."""
    out = []
    def decorated_away(fn):
        for d in fn.decorator_list:
            name = d.attr if isinstance(d, ast.Attribute) else getattr(d, "id", None)
            if name in HIDDEN_DECORATORS:
                return True
        return False
    def describe(fn, owner):
        self_calls, has_call = set(), False
        raised = set(id(n.exc) for n in ast.walk(fn) if isinstance(n, ast.Raise) and n.exc is not None)
        for node in ast.walk(fn):
            if isinstance(node, ast.Call) and id(node) not in raised:
                has_call = True
                f = node.func
                if isinstance(f, ast.Name):
                    self_calls.add(f.id)
                elif isinstance(f, ast.Attribute) and isinstance(f.value, ast.Name) and f.value.id in ("self", "cls"):
                    self_calls.add(f.attr)
        out.append({"file": rel, "line": fn.lineno, "method": (owner + "." + fn.name) if owner else fn.name,
                    "selfCalls": sorted(self_calls), "hasCall": has_call, "language": "python"})
    def walk(body, owner):
        for item in body:
            if isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef)):
                if not item.name.startswith("_") and not decorated_away(item):
                    describe(item, owner)
            elif isinstance(item, ast.ClassDef) and not item.name.startswith("_"):
                walk(item.body, item.name)
    walk(tree.body, None)
    return out

result = {"candidates": [], "errors": [], "methods": []}
lines = [line for line in sys.stdin.read().splitlines() if line.strip()]
for line in lines:
    try:
        TREES[line.split("\t")[0]] = ast.parse(open(line.split("\t")[0], encoding="utf-8", errors="replace").read())
        collect_path_helpers(TREES[line.split("\t")[0]])
    except Exception:
        pass
for line in lines:
    path, rel = line.split("\t")
    try:
        found, methods = scan(path, rel)
        result["candidates"].extend(found)
        result["methods"].extend(methods)
    except Exception as error:  # SyntaxError on Python 2 sources, decoding problems
        result["errors"].append({"file": rel, "line": getattr(error, "lineno", 1) or 1, "callee": "", "method": "",
                                 "reason": "parse-error", "snippet": str(error)[:160], "language": "python"})
print(json.dumps(result))
`;

export interface PythonReaderStatus {
  available: boolean;
  detail?: string;
}

/**
 * Longest the python3 reader may run. It runs inside the reader's worker, whose deadline cannot stop a
 * blocked spawnSync, so the child must end on its own before that deadline (60 s by default).
 */
export const PYTHON_READER_TIMEOUT_MS = 45_000;

/** A run of the python3 reader. `stopped` is set when it was killed at the timeout and read nothing. */
export interface PythonExtraction extends FileExtraction {
  stopped?: true;
}

/** Extract candidates from Python files in one subprocess. Returns undefined when python3 is missing. */
export function extractPythonFiles(files: { path: string; rel: string }[]): PythonExtraction | undefined {
  if (files.length === 0) return { candidates: [], errors: [] };
  const run = spawnSync("python3", ["-I", "-S", "-c", READER], {
    input: files.map((file) => `${file.path}\t${file.rel}`).join("\n"),
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    timeout: PYTHON_READER_TIMEOUT_MS,
    killSignal: "SIGKILL",
  });
  if (run.signal === "SIGKILL" || (run.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT") {
    // Killed at the timeout: python3 is there, but it read none of the files.
    return { candidates: [], errors: [], stopped: true };
  }
  if (run.error || run.status !== 0) return undefined;
  const parsed = JSON.parse(run.stdout) as FileExtraction;
  return { candidates: parsed.candidates as Candidate[], errors: parsed.errors, methods: parsed.methods ?? [] };
}

/**
 * extractPythonFiles without blocking the thread: the reader starts python3 before the tree-sitter frontend and
 * the evaluator run, and collects it after, so the two readers of a dual-read Python SDK overlap instead of
 * adding up (algoliasearch-client-python: python3 alone is 2.6 s). Same arguments, limits and answers.
 * `onChild` is told the subprocess pid when it starts and again when it ends.
 */
export function extractPythonFilesAsync(files: { path: string; rel: string }[], onChild?: (pid: number, running: boolean) => void): Promise<PythonExtraction | undefined> {
  if (files.length === 0) return Promise.resolve({ candidates: [], errors: [] });
  // The file list goes in through a file, not a pipe: a pipe is written only when the thread's event loop
  // runs, and the reader keeps the thread busy until it collects the answer, so python3 would wait the whole time.
  const dir = mkdtempSync(join(tmpdir(), "lockstep-py-reader-"));
  const list = join(dir, "files.txt");
  let input: number;
  try {
    writeFileSync(list, files.map((file) => `${file.path}\t${file.rel}`).join("\n"));
    input = openSync(list, "r");
  } catch {
    rmSync(dir, { recursive: true, force: true });
    return Promise.resolve(undefined);
  }
  return new Promise<PythonExtraction | undefined>((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn("python3", ["-I", "-S", "-c", READER], { stdio: [input, "pipe", "ignore"], timeout: PYTHON_READER_TIMEOUT_MS, killSignal: "SIGKILL" });
    } catch {
      resolve(undefined);
      return;
    }
    // The timeout is a timer of this thread's event loop: a read worker ended at its deadline takes it along, so
    // the pid goes to whoever must kill a child left running (isolate.ts).
    const pid = child.pid;
    if (pid !== undefined) {
      onChild?.(pid, true);
      child.on("exit", () => onChild?.(pid, false));
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let failed = false;
    child.stdout!.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_OUTPUT_BYTES) {
        failed = true;
        child.kill("SIGKILL");
        return;
      }
      chunks.push(chunk);
    });
    // python3 missing (ENOENT): "close" may never come.
    child.on("error", () => {
      failed = true;
      resolve(undefined);
    });
    child.on("close", (code, signal) => {
      // Killed at the timeout: python3 is there, but it read none of the files.
      if (signal === "SIGKILL" && size <= MAX_OUTPUT_BYTES) return resolve({ candidates: [], errors: [], stopped: true });
      if (failed || code !== 0) return resolve(undefined);
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as FileExtraction;
        resolve({ candidates: parsed.candidates as Candidate[], errors: parsed.errors, methods: parsed.methods ?? [] });
      } catch {
        resolve(undefined);
      }
    });
  }).finally(() => {
    closeSync(input);
    rmSync(dir, { recursive: true, force: true });
  });
}

/** The maxBuffer extractPythonFiles gives spawnSync. */
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;


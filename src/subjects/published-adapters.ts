/**
 * The wirekit adapter modules of a published SDK: one TypeScript and one Python module, written to
 * scratch per run with the bindings as data (src/subjects/published-bind.ts). Each constructs the
 * package's own client class pointed at the session's base URL with the run's placeholder, and calls
 * the bound method with the operation's inputs. The SDK keeps its own defaults (retries, timeouts):
 * how it retries is part of what is compared.
 *
 * An input the method has no parameter for is refused with a HostArgError the judge reads as a
 * construct the subject cannot send ("<where> parameter <name> has no keyword in the binding"); it is
 * never dropped in silence. A header the method has no parameter for goes through the package's own
 * per-request header option (TypeScript `headers` of the request options; Python `extra_headers`,
 * or `request_options={"additional_headers": ...}`), the way a user sends one.
 */
import type { PublishedCall } from "./published-bind.js";

/** The probe the adapter answers with the operations whose call path resolves on the constructed client. */
export const PUBLISHED_PROBE = "lockstep:bound";

/** Credential option names a TypeScript client class may take; each is set to the placeholder. */
const TS_TOKEN_KEYS = ["token", "apiKey", "bearerToken", "accessToken", "authToken"];
/** Credential keywords a Python client class may take, in order; the first the constructor declares is set. */
const PY_TOKEN_KEYS = ["token", "api_key", "bearer_token", "access_token", "auth_token", "bearer_auth"];

/** Option names for the base URL a TypeScript client class may take, after the ones the reader read off its constructor. */
const TS_BASE_URL_KEYS = ["baseUrl", "baseURL"];

export function tsAdapterSource(entryExport: string | undefined, calls: Record<string, PublishedCall>, keys: { baseUrl: string[]; token: string[] } = { baseUrl: [], token: [] }): string {
  return `// Written by Lockstep for one run: the adapter of a published TypeScript SDK.
const CALLS = ${JSON.stringify(calls)};
const ENTRY = ${JSON.stringify(entryExport ?? null)};
const PROBE = ${JSON.stringify(PUBLISHED_PROBE)};
const TOKEN_KEYS = ${JSON.stringify([...new Set([...keys.token, ...TS_TOKEN_KEYS])])};
const BASE_URL_KEYS = ${JSON.stringify([...new Set([...keys.baseUrl, ...TS_BASE_URL_KEYS])])};
class HostArgError extends Error {
  constructor(message) { super(message); this.name = "HostArgError"; this.lockstepHostArg = true; }
}
function isClass(value) { return typeof value === "function" && typeof value.prototype === "object"; }
function pick(mod) {
  const sources = [mod, mod && mod.default].filter((one) => one && (typeof one === "object" || typeof one === "function"));
  if (ENTRY) for (const one of sources) if (isClass(one[ENTRY])) return one[ENTRY];
  for (const one of sources) for (const [name, value] of Object.entries(one)) if (/Client$/.test(name) && isClass(value)) return value;
  throw new Error("the package exports no client class " + (ENTRY || "ending in Client") + ". Exports: " + Object.keys(mod).join(", "));
}
function resolve(root, path) {
  let owner = undefined;
  let current = root;
  for (const part of path) {
    if (current === null || current === undefined) return undefined;
    owner = current;
    current = current[part];
  }
  return typeof current === "function" ? current.bind(owner) : undefined;
}
export function construct({ module, baseUrl, credentials }) {
  const Client = pick(module);
  // Every spelling of the base URL option is set: a client left on its default URL would send past the recording proxy.
  const options = {};
  for (const key of BASE_URL_KEYS) options[key] = baseUrl;
  for (const key of TOKEN_KEYS) options[key] = credentials.token;
  return new Client(options);
}
function isObject(value) { return typeof value === "object" && value !== null && !Array.isArray(value); }
function requestOptions(options, extraHeaders) {
  const out = {};
  if (options && options.idempotencyKey !== undefined) out.idempotencyKey = options.idempotencyKey;
  if (options && options.maxRetries !== undefined) out.maxRetries = options.maxRetries;
  if (options && options.timeoutMs !== undefined) { out.timeout = options.timeoutMs; out.timeoutInSeconds = options.timeoutMs / 1000; }
  const headers = { ...(options && options.headers ? options.headers : {}), ...extraHeaders };
  if (Object.keys(headers).length) out.headers = headers;
  return Object.keys(out).length ? out : undefined;
}
/**
 * One call's value as a user reads it: a pager the list method hands back (it walks with for await and holds
 * the page it read) is that page; a binary answer handed back unread (a Response-like object) is its bytes.
 */
async function valueOf(value) {
  if (value === null || typeof value !== "object") return value;
  if (typeof value[Symbol.asyncIterator] === "function" && value.response !== null && typeof value.response === "object") return value.response;
  if (typeof value.arrayBuffer === "function" && "bodyUsed" in value) return new Uint8Array(await value.arrayBuffer());
  return value;
}
export async function invoke({ client, opKey, args, mode, options }) {
  const made = call(client, opKey, args, options);
  return mode === "call" ? valueOf(await made) : made;
}
function call(client, opKey, args, options) {
  if (opKey === PROBE) return Promise.resolve({ bound: Object.keys(CALLS).filter((key) => resolve(client, CALLS[key].path) !== undefined), capabilities: null });
  const plan = CALLS[opKey];
  const fn = plan && resolve(client, plan.path);
  if (!fn) throw new HostArgError("no method for " + opKey);
  const extraHeaders = {};
  for (const [wire, value] of Object.entries(args.headers || {})) {
    if (plan.names.header[wire] === undefined) extraHeaders[wire] = value;
  }
  for (const wire of Object.keys(args.cookies || {})) throw new HostArgError("cookie parameter " + wire + " has no keyword in the binding");
  const extra = requestOptions(options, extraHeaders);
  // A JSON-encoded query parameter is handed over as its text, the value a typed method takes for it.
  const query = { ...(args.query || {}) };
  for (const wire of plan.jsonQuery || []) if (query[wire] !== undefined && typeof query[wire] !== "string") query[wire] = JSON.stringify(query[wire]);
  if (plan.style === "object") {
    const request = {};
    for (const [wire, value] of Object.entries(args.path || {})) request[plan.names.path[wire] ?? wire] = value;
    for (const [wire, value] of Object.entries(query)) request[plan.names.query[wire] ?? wire] = value;
    for (const [wire, value] of Object.entries(args.headers || {})) if (plan.names.header[wire] !== undefined) request[plan.names.header[wire]] = value;
    if (args.body !== undefined) {
      if (isObject(args.body) && !plan.bodyKey) for (const [wire, value] of Object.entries(args.body)) request[plan.names.body[wire] ?? wire] = value;
      else request[plan.bodyKey || "body"] = args.body;
    }
    return extra ? fn(request, extra) : fn(request);
  }
  const positions = plan.positions || { path: {} };
  const list = [];
  for (const [wire, value] of Object.entries(args.path || {})) {
    const at = positions.path[wire];
    if (at === undefined) throw new HostArgError("path parameter " + wire + " has no keyword in the binding");
    list[at] = value;
  }
  if (Object.keys(query).length) {
    if (positions.query === undefined) throw new HostArgError("query parameter " + Object.keys(query)[0] + " has no keyword in the binding");
    list[positions.query] = query;
  }
  if (args.body !== undefined) {
    if (typeof plan.bodyParam !== "number") throw new HostArgError("body parameter body has no keyword in the binding");
    list[plan.bodyParam] = args.body;
  }
  // Request options go to their own parameter: an optional query or body left out before it keeps its slot.
  if (extra) list[typeof plan.optionsIndex === "number" ? Math.max(plan.optionsIndex, list.length) : list.length] = extra;
  return fn(...list);
}
`;
}

export function pyAdapterSource(entryClass: string | undefined, calls: Record<string, PublishedCall>): string {
  return `# Written by Lockstep for one run: the adapter of a published Python SDK.
import inspect, json, re, sys
CALLS = json.loads(${JSON.stringify(JSON.stringify(calls))})
ENTRY = ${JSON.stringify(entryClass ?? "")}
PROBE = ${JSON.stringify(PUBLISHED_PROBE)}
TOKEN_KEYS = ${JSON.stringify(PY_TOKEN_KEYS)}
HostArgError = getattr(sys.modules.get("__main__"), "HostArgError", None) or type("HostArgError", (Exception,), {})


def _walk(root, path):
    current = root
    for part in path:
        if current is None:
            return None
        try:
            current = getattr(current, part, None)
        except Exception:
            return None
    return current if callable(current) else None


def _params(fn):
    try:
        return inspect.signature(fn).parameters
    except (TypeError, ValueError):
        return {}


def _snake(name):
    out = re.sub(r"([a-z0-9])([A-Z])", r"\\1_\\2", name)
    return re.sub(r"[^A-Za-z0-9_]", "_", out).lower()


def _environment(default, base_url):
    # A client that takes an environment object (Fern: WhopEnvironment(api=..., vault=...)) gets one whose
    # every URL is the session's base URL. A plain string environment is the URL itself.
    if isinstance(default, str) or default is None:
        return base_url
    kind = type(default)
    try:
        names = [n for n, p in inspect.signature(kind).parameters.items() if p.kind in (p.KEYWORD_ONLY, p.POSITIONAL_OR_KEYWORD)]
        return kind(**{n: base_url for n in names})
    except Exception:
        return base_url


def construct(module, base_url, credentials, options):
    cls = getattr(module, ENTRY, None) if ENTRY else None
    if not isinstance(cls, type):
        found = [v for n, v in vars(module).items() if isinstance(v, type) and n.endswith("Client") and not n.startswith("Async")]
        if not found:
            raise AttributeError("the package exports no client class " + (ENTRY or "ending in Client"))
        cls = found[0]
    params = _params(cls)
    kwargs = {}
    if "base_url" in params:
        kwargs["base_url"] = base_url
    elif "environment" in params:
        kwargs["environment"] = _environment(params["environment"].default, base_url)
    token = credentials.get("token")
    for key in TOKEN_KEYS:
        if key in params:
            kwargs[key] = token
            break
    return cls(**kwargs)


_ISO = re.compile(r"^\\d{4}-\\d{2}-\\d{2}([T ]\\d{2}:\\d{2}(:\\d{2}(\\.\\d+)?)?(Z|[+-]\\d{2}:?\\d{2})?)?$")


def _typed(param, value):
    # A user hands a date-time parameter the SDK's own type, not its wire text: a str the annotation names
    # datetime (or date) is passed as one, so the SDK's serializer gets what its signature asks for.
    if param is None or not isinstance(value, str) or not _ISO.match(value):
        return value
    note = param.annotation if isinstance(param.annotation, str) else repr(param.annotation)
    try:
        import datetime as _dt
        # "datetime.date" is a date; "datetime.datetime", "dt.datetime" or a bare "datetime" is a date-time.
        if re.search(r"(datetime\\.datetime|dt\\.datetime|(^|[^.\\w])datetime(?![.\\w]))", note):
            return _dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
        if re.search(r"(^|[^\\w])date(?!\\w)", note) and len(value) == 10:
            return _dt.date.fromisoformat(value)
    except ValueError:
        return value
    return value


def _keyword(wire, group, names, params, open_kwargs):
    named = names.get(group, {}).get(wire)
    if named:
        return named
    # A wire name that is a Python keyword ("from") is taken as from_, the spelling PEP 8 gives it.
    for candidate in (wire, _snake(wire), wire + "_", _snake(wire) + "_"):
        if candidate in params:
            return candidate
    # require_2fa as require2fa: the one parameter that is the wire name without its separators.
    flat = re.sub(r"[^a-z0-9]", "", wire.lower())
    same = [name for name in params if re.sub(r"[^a-z0-9]", "", name.lower()) == flat]
    if len(same) == 1:
        return same[0]
    if open_kwargs and re.match(r"^[A-Za-z_][A-Za-z0-9_]*$", wire):
        return wire
    return None


def _page(value):
    # One call's value as a user reads it: a pager the list method hands back (iterable, holding the page it
    # read) is that page; a download handed back as a generator of chunks is its bytes, read to the end.
    response = getattr(value, "response", None) if not isinstance(value, (dict, list, str, bytes)) else None
    if response is not None and (hasattr(value, "__iter__") or hasattr(value, "__aiter__")) and hasattr(value, "items"):
        return response
    if inspect.isgenerator(value):
        chunks = list(value)
        if all(isinstance(chunk, (bytes, bytearray)) for chunk in chunks):
            return b"".join(bytes(chunk) for chunk in chunks)
        return chunks
    return value


def invoke(client, key, args, mode, limit, options):
    value = _call(client, key, args, options)
    return _page(value) if mode == "call" and key != PROBE else value


def _call(client, key, args, options):
    if key == PROBE:
        return {"bound": [k for k, plan in CALLS.items() if _walk(client, plan["path"]) is not None], "capabilities": None}
    plan = CALLS.get(key)
    fn = _walk(client, plan["path"]) if plan else None
    if fn is None:
        raise HostArgError("no method for " + key)
    params = _params(fn)
    open_kwargs = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in params.values())
    names = plan["names"]
    kwargs = {}
    query = dict(args.get("query") or {})
    for wire in plan.get("jsonQuery") or []:
        if wire in query and not isinstance(query[wire], str):
            query[wire] = json.dumps(query[wire], separators=(",", ":"))
    for group, values in (("path", args.get("path") or {}), ("query", query), ("cookie", args.get("cookies") or {})):
        for wire, value in values.items():
            name = _keyword(wire, group, names, params, open_kwargs)
            if name is None:
                raise HostArgError(group + " parameter " + wire + " has no keyword in the binding")
            kwargs[name] = value
    extra = {}
    for wire, value in (args.get("headers") or {}).items():
        name = names.get("header", {}).get(wire)
        if name is None:
            for candidate in (_snake(wire),):
                if candidate in params:
                    name = candidate
        if name is None:
            extra[wire] = value
        else:
            kwargs[name] = value
    if "body" in args:
        body = args["body"]
        # A method that takes the whole body as one keyword (request=, a union of bodies): when no field of the
        # body is a keyword of its own and one required keyword is left that no other input took, the body goes there.
        left = [n for n, p in params.items() if n not in kwargs and n != "self" and p.default is p.empty and p.kind in (p.KEYWORD_ONLY, p.POSITIONAL_OR_KEYWORD)]
        free = [_keyword(wire, "body", names, params, False) for wire in body] if isinstance(body, dict) else []
        whole = isinstance(body, dict) and len(body) > 0 and not any(name and name not in kwargs for name in free) and len(left) == 1
        if plan.get("bodyParam"):
            kwargs[plan["bodyParam"]] = body
        elif whole:
            kwargs[left[0]] = body
        elif isinstance(body, dict):
            for wire, value in body.items():
                name = _keyword(wire, "body", names, params, open_kwargs)
                if name is None:
                    raise HostArgError("body parameter " + wire + " has no keyword in the binding")
                kwargs[name] = value
        elif body is not None:
            raise HostArgError("body parameter body has no keyword in the binding")
    options = options or {}
    if options.get("headers"):
        extra.update(options["headers"])
    request_options = {}
    if "maxRetries" in options:
        request_options["max_retries"] = options["maxRetries"]
    if "timeoutMs" in options:
        request_options["timeout_in_seconds"] = options["timeoutMs"] / 1000.0
    if "idempotencyKey" in options:
        extra.setdefault("Idempotency-Key", options["idempotencyKey"])
    if extra:
        if "extra_headers" in params:
            kwargs["extra_headers"] = extra
        elif "request_options" in params:
            request_options["additional_headers"] = extra
        else:
            raise HostArgError("header parameter " + next(iter(extra)) + " has no keyword in the binding")
    if request_options and "request_options" in params:
        kwargs["request_options"] = request_options
    return fn(**{name: _typed(params.get(name), value) for name, value in kwargs.items()})
`;
}

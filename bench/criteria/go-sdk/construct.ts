// How the Go consumer probe builds a client of a module it has never seen. Read from the package's
// exported API by shape, never by subject: the constructor's signature, the option funcs that return
// its variadic option type, config structs those options take (directly or through one producer func),
// and the fields of those structs. Each capability the probe can ask for (base URL, credential,
// credential func, max retries, logger, default header) gets the first route that fits:
//
//   base URL    an option WithBaseURL(string) > a URL field of a config struct > an *http.Client or
//               RoundTripper the SDK takes, with a transport that sends every request to the base URL
//               (path kept) > an option named for URLs that takes only strings
//   credential  an option taking one string named for a key or token > a string constructor param >
//               a key or token field of a config struct
//   retries     an option taking one integer named for retries > a retries field of a config struct
//               (soft: without one the call runs with the SDK's default retries, and a note says so)
//   logger      an option or config field taking *slog.Logger > an slog.Handler > a config field that
//               takes a printf-style logger interface of the package (a generated implementation)
//
// The generated Go is the body of construct() in goprobe.ts. A capability with no route is a setup
// message, which the criterion turns into its verdict; bench never guesses past the shapes above.
import type { GoScan, ScanDecl, ScanField } from "./support.js";

export interface ConstructPlan {
  /** Body of `func construct(c call, logBuf *bytes.Buffer, keyCalls *int) (reflect.Value, string, []string)`. */
  body: string;
  /** Top-level Go declarations the body needs (a printf logger type). */
  decls: string;
  /** How each capability is supplied, for evidence. */
  via: Record<string, string>;
}

const INTS = new Set(["int", "int64", "int32", "uint", "uint64", "uint32"]);
const STRINGISH = new Set(["string", "*string"]);

function q(value: string): string {
  return JSON.stringify(value);
}

function exportedFuncs(scan: GoScan): ScanDecl[] {
  return scan.decls.filter((decl) => decl.kind === "func" && decl.exported);
}

function structOf(scan: GoScan, name: string): ScanDecl | undefined {
  return scan.decls.find((decl) => decl.kind === "type" && decl.exported && decl.name === name && decl.typeKind === "struct");
}

/** Method lines of an interface type expression: name, params text, results text. */
function interfaceMethods(typeExpr: string): Array<{ name: string; params: string; results: string }> {
  const out: Array<{ name: string; params: string; results: string }> = [];
  for (const line of typeExpr.split("\n")) {
    const match = /^\s*([A-Z]\w*)\(([^)]*)\)\s*(.*)$/.exec(line);
    if (match) out.push({ name: match[1]!, params: match[2]!.trim(), results: match[3]!.trim() });
  }
  return out;
}

const PRINTF = /^\w+ string, \w+ \.\.\.(interface\{\}|any)$/;

/** An exported interface of the package whose methods are all printf-style with no result, named for logging. */
function printfLogger(scan: GoScan): { name: string; methods: string[] } | undefined {
  const candidates = scan.decls
    .filter((decl) => decl.kind === "type" && decl.exported && decl.typeKind === "interface" && /Log/.test(decl.name))
    .map((decl) => ({ name: decl.name, methods: interfaceMethods(decl.typeExpr ?? "") }))
    .filter((entry) => entry.methods.length > 0 && entry.methods.every((method) => PRINTF.test(method.params) && method.results === ""));
  candidates.sort((a, b) => b.methods.length - a.methods.length || a.name.localeCompare(b.name));
  const best = candidates[0];
  return best ? { name: best.name, methods: best.methods.map((method) => method.name) } : undefined;
}

type FieldRole = "httpClient" | "baseURL" | "retries" | "slog" | "handler" | "printf" | "apiKey";

/** What a config struct field can carry, by its type and name. */
function fieldRole(field: ScanField, logger: { name: string } | undefined): FieldRole | undefined {
  if (!field.exported || field.embedded) return undefined;
  const type = field.type.replace(/\s+/g, "");
  if (type === "*http.Client") return "httpClient";
  if (STRINGISH.has(type) && /^(Base)?UR[LI]$|BaseURL|Endpoint/i.test(field.name)) return "baseURL";
  if (/Retr/i.test(field.name) && INTS.has(type.replace(/^\*/, ""))) return "retries";
  if (type === "*slog.Logger") return "slog";
  if (type === "slog.Handler") return "handler";
  if (logger && /Log/.test(field.name) && (type === "interface{}" || type === "any" || type === logger.name)) return "printf";
  if (STRINGISH.has(type) && /(Api|API)?Key$|Token$|Secret$/.test(field.name) && !/URL|Agent|Version/i.test(field.name)) return "apiKey";
  return undefined;
}

interface ConfigRoute {
  /** The struct the probe fills: cfg := &sdk.<type>{}. */
  type: string;
  fields: Partial<Record<FieldRole, ScanField>>;
  /** Go expression that turns cfg into an option. */
  wrap: string;
  describe: string;
}

function goAssign(field: ScanField, value: string, valueType: "string" | "int"): string {
  const type = field.type.replace(/\s+/g, "");
  const pointer = type.startsWith("*");
  const bare = type.replace(/^\*/, "");
  if (valueType === "string") return pointer ? `{ v := ${value}; cfg.${field.name} = &v }` : `cfg.${field.name} = ${value}`;
  return pointer ? `{ v := ${bare}(${value}); cfg.${field.name} = &v }` : `cfg.${field.name} = ${bare}(${value})`;
}

/** Plan the construction of a client of the scanned package. */
export function constructPlan(scan: GoScan, constructorName: string): ConstructPlan {
  const via: Record<string, string> = {};
  const ctor = scan.decls.find((decl) => decl.kind === "func" && decl.name === constructorName && !decl.recv);
  if (!ctor) return { body: `\treturn reflect.Value{}, ${q(`the package declares no func ${constructorName}`)}, nil\n`, decls: "", via };
  const params = ctor.params ?? [];
  const variadicType = ctor.variadic && params.length ? params[params.length - 1]!.type.replace(/^\.\.\./, "") : undefined;
  const optType = variadicType && /^\*?[A-Z]\w*$/.test(variadicType) ? variadicType : undefined;
  const positional = ctor.variadic ? params.slice(0, -1) : params;
  const funcs = exportedFuncs(scan);
  const options = optType ? funcs.filter((decl) => (decl.results ?? []).length === 1 && decl.results![0] === optType) : [];
  const one = (decl: ScanDecl): string | undefined => (decl.params?.length === 1 ? decl.params[0]!.type.replace(/\s+/g, " ") : undefined);
  const logger = printfLogger(scan);

  // Option funcs by what their one parameter carries.
  const baseOption = options.find((decl) => one(decl) === "string" && decl.name === "WithBaseURL");
  const keyOption = options.find((decl) => one(decl) === "string" && decl.name === "WithAPIKey") ?? options.find((decl) => one(decl) === "string" && /APIKey|ApiKey|Key$|Token|Auth|Bearer|Secret|Credential/.test(decl.name) && !/URL|Agent|Version|Header|Idempot|Proxy|Base/i.test(decl.name));
  const retriesOption = options.find((decl) => INTS.has(one(decl) ?? "") && decl.name === "WithMaxRetries") ?? options.find((decl) => INTS.has(one(decl) ?? "") && /Retr/i.test(decl.name));
  const httpOption = options.find((decl) => one(decl) === "*http.Client");
  const transportOption = options.find((decl) => one(decl) === "http.RoundTripper");
  const slogOption = options.find((decl) => one(decl) === "*slog.Logger");
  const handlerOption = options.find((decl) => one(decl) === "slog.Handler");
  const headerOption = options.find((decl) => decl.name === "WithHeader" && decl.params?.length === 2 && decl.params.every((param) => param.type === "string")) ?? options.find((decl) => decl.params?.length === 2 && decl.params.every((param) => param.type === "string") && /Header/.test(decl.name));
  const urlOption = options.find((decl) => (decl.params?.length ?? 0) >= 1 && decl.params!.every((param) => STRINGISH.has(param.type)) && /URL|Endpoint/i.test(decl.name) && !/Enterprise|Upload|Proxy|Webhook/i.test(decl.name));
  let keyFunc: { name: string; withContext: boolean } | undefined;
  for (const decl of options) {
    const type = one(decl);
    if (!type) continue;
    if (/^func\((\w+ )?context\.Context\) \(string, error\)$/.test(type)) keyFunc = { name: decl.name, withContext: true };
    else if (!keyFunc && /^func\(\) \(string, error\)$/.test(type)) keyFunc = { name: decl.name, withContext: false };
  }

  // Config structs an option takes, directly or through one producer func.
  const configs: ConfigRoute[] = [];
  let httpProducer: { wrap: string; describe: string } | undefined;
  for (const option of options) {
    const param = one(option);
    if (!param) continue;
    const bare = param.replace(/^\*/, "");
    const direct = structOf(scan, bare);
    const roles = (decl: ScanDecl): Partial<Record<FieldRole, ScanField>> => {
      const out: Partial<Record<FieldRole, ScanField>> = {};
      for (const field of decl.fields ?? []) {
        const role = fieldRole(field, logger);
        if (role && !out[role]) out[role] = field;
      }
      return out;
    };
    if (direct) {
      const fields = roles(direct);
      if (Object.keys(fields).length) configs.push({ type: direct.name, fields, wrap: `sdk.${option.name}(${param.startsWith("*") ? "cfg" : "*cfg"})`, describe: `${option.name}(&${direct.name}{...})` });
    }
    for (const producer of funcs) {
      if ((producer.results ?? [])[0] !== param || producer.params?.length !== 1) continue;
      const input = producer.params[0]!.type;
      if (input === "*http.Client" && !httpProducer) httpProducer = { wrap: `sdk.${option.name}(sdk.${producer.name}(hc))`, describe: `${option.name}(${producer.name}(*http.Client))` };
      const inner = structOf(scan, input.replace(/^\*/, ""));
      if (!inner) continue;
      const fields = roles(inner);
      if (Object.keys(fields).length) configs.push({ type: inner.name, fields, wrap: `sdk.${option.name}(sdk.${producer.name}(${input.startsWith("*") ? "cfg" : "*cfg"}))`, describe: `${option.name}(${producer.name}(&${inner.name}{...}))` });
    }
  }
  configs.sort((a, b) => Object.keys(b.fields).length - Object.keys(a.fields).length);
  const config = configs[0];

  const lines: string[] = [];
  const decls: string[] = [];
  const emit = (line: string) => lines.push(`\t${line}`);
  emit("notes := []string{}");
  emit("var hc *http.Client");
  emit("_ = hc");
  emit("hcUsed := false");
  emit("_ = hcUsed");
  if (optType) emit(`opts := []sdk.${optType}{}`);
  if (config) {
    emit(`cfg := &sdk.${config.type}{}`);
    emit("cfgUsed := false");
  }

  // The *http.Client route, needed only when the base URL goes through a rewriting transport.
  const ctorHTTP = positional.findIndex((param) => param.type === "*http.Client");
  let httpRoute: string | undefined;
  let httpDescribe = "";
  if (httpOption) [httpRoute, httpDescribe] = [`opts = append(opts, sdk.${httpOption.name}(hc))`, `${httpOption.name}(*http.Client)`];
  else if (transportOption) [httpRoute, httpDescribe] = [`opts = append(opts, sdk.${transportOption.name}(hc.Transport))`, `${transportOption.name}(http.RoundTripper)`];
  else if (config?.fields.httpClient) [httpRoute, httpDescribe] = [`cfg.${config.fields.httpClient.name} = hc; cfgUsed = true`, `${config.describe} field ${config.fields.httpClient.name}`];
  else if (httpProducer) [httpRoute, httpDescribe] = [`opts = append(opts, ${httpProducer.wrap})`, httpProducer.describe];
  else if (ctorHTTP >= 0) [httpRoute, httpDescribe] = ["// the constructor takes hc", `${constructorName}(*http.Client)`];
  // What else the client takes, for the config rows (never used to build the probe's client): an HTTP
  // doer interface of the package (an interface with Do(*http.Request)), and a per-attempt timeout.
  const doerOption = options.find((decl) => {
    const type = one(decl)?.replace(/^\*/, "");
    const iface = type ? scan.decls.find((candidate) => candidate.kind === "type" && candidate.name === type && candidate.typeKind === "interface") : undefined;
    return Boolean(iface && interfaceMethods(iface.typeExpr ?? "").some((method) => method.name === "Do" && /\*http\.Request/.test(method.params)));
  });
  via.httpClient = httpRoute ? httpDescribe : doerOption ? `option ${doerOption.name}(${one(doerOption)})` : "none";
  const timeoutOption = options.find((decl) => one(decl) === "time.Duration" && /Timeout/i.test(decl.name));
  const timeoutField = configs.map((route) => ({ route, field: structOf(scan, route.type)?.fields?.find((field) => field.exported && field.type.replace(/^\*/, "") === "time.Duration" && /Timeout/i.test(field.name)) })).find((entry) => entry.field);
  via.timeout = timeoutOption ? `option ${timeoutOption.name}` : timeoutField ? `${timeoutField.route.describe} field ${timeoutField.field!.name}` : "none";
  // A base URL setting the SDK documents, whether or not the probe uses it (go-github's WithURLs wants a
  // trailing slash, so the probe sends through a transport instead).
  via.baseURLSetting = baseOption ? `option ${baseOption.name}` : config?.fields.baseURL ? `${config.describe} field ${config.fields.baseURL.name}` : urlOption ? `option ${urlOption.name}` : "none";

  // Base URL.
  emit("if !c.NoBaseURL {");
  if (baseOption) {
    via.baseURL = `option ${baseOption.name}`;
    emit(`\topts = append(opts, sdk.${baseOption.name}(c.BaseURL))`);
  } else if (config?.fields.baseURL) {
    via.baseURL = `${config.describe} field ${config.fields.baseURL.name}`;
    emit(`\t${goAssign(config.fields.baseURL, "c.BaseURL", "string")}`);
    emit("\tcfgUsed = true");
  } else if (httpRoute) {
    via.baseURL = `a transport that sends every request to the base URL, through ${httpDescribe}`;
    emit("\tbase, err := url.Parse(c.BaseURL)");
    emit("\tif err != nil {");
    emit('\t\treturn reflect.Value{}, "bad base URL: " + err.Error(), notes');
    emit("\t}");
    emit("\thc = &http.Client{Transport: &rewrite{base: base}}");
    if (ctorHTTP < 0) emit(`\t${httpRoute}`);
    emit("\thcUsed = true");
  } else if (urlOption) {
    via.baseURL = `option ${urlOption.name}`;
    const args = urlOption.params!.map((param, index) => (param.type === "string" ? "c.BaseURL" : `&u${index}`));
    urlOption.params!.forEach((param, index) => {
      if (param.type === "*string") emit(`\tu${index} := c.BaseURL`);
    });
    emit(`\topts = append(opts, sdk.${urlOption.name}(${args.join(", ")}))`);
  } else {
    via.baseURL = "none";
    emit('\treturn reflect.Value{}, "bench found no way to point the SDK at a base URL: no base URL option, no URL field in a config struct, and no *http.Client or transport it takes", notes');
  }
  emit("}");

  // Credential.
  const ctorKey = positional.findIndex((param) => param.type === "string");
  emit("key := \"\"");
  emit("_ = key");
  emit("if c.APIKey != nil {");
  emit("\tkey = *c.APIKey");
  if (keyOption) {
    via.apiKey = `option ${keyOption.name}`;
    emit(`\topts = append(opts, sdk.${keyOption.name}(key))`);
  } else if (ctorKey >= 0) {
    via.apiKey = `${constructorName} parameter ${positional[ctorKey]!.name || "key"}`;
  } else if (config?.fields.apiKey) {
    via.apiKey = `${config.describe} field ${config.fields.apiKey.name}`;
    emit(`\t${goAssign(config.fields.apiKey, "key", "string")}`);
    emit("\tcfgUsed = true");
  } else {
    via.apiKey = "none";
    emit('\treturn reflect.Value{}, "the SDK declares no credential option, constructor parameter or config field", notes');
  }
  emit("}");

  // Credential func.
  emit("if len(c.KeyFunc) > 0 {");
  if (keyFunc) {
    via.keyFunc = `option ${keyFunc.name}`;
    emit("\tvalues := c.KeyFunc");
    emit(keyFunc.withContext ? `\topts = append(opts, sdk.${keyFunc.name}(func(ctx context.Context) (string, error) { return pick(values, keyCalls), nil }))` : `\topts = append(opts, sdk.${keyFunc.name}(func() (string, error) { return pick(values, keyCalls), nil }))`);
  } else {
    via.keyFunc = "none";
    emit('\treturn reflect.Value{}, "the SDK declares no credential func option", notes');
  }
  emit("}");

  // Max retries (soft).
  emit("if c.MaxRetries != nil {");
  if (retriesOption) {
    via.retries = `option ${retriesOption.name}`;
    emit(`\topts = append(opts, sdk.${retriesOption.name}(${one(retriesOption)}(*c.MaxRetries)))`);
  } else if (config?.fields.retries) {
    via.retries = `${config.describe} field ${config.fields.retries.name}`;
    emit(`\t${goAssign(config.fields.retries, "*c.MaxRetries", "int")}`);
    emit("\tcfgUsed = true");
  } else {
    via.retries = "none";
    emit('\tnotes = append(notes, "the SDK has no max-retries setting, so the call ran with its default retries")');
  }
  emit("}");

  // Logger.
  emit("if c.Logger {");
  emit("\tlg := slog.New(slog.NewTextHandler(logBuf, &slog.HandlerOptions{Level: slog.LevelDebug}))");
  emit("\t_ = lg");
  if (slogOption) {
    via.logger = `option ${slogOption.name}`;
    emit(`\topts = append(opts, sdk.${slogOption.name}(lg))`);
  } else if (config?.fields.slog) {
    via.logger = `${config.describe} field ${config.fields.slog.name}`;
    emit(`\tcfg.${config.fields.slog.name} = lg`);
    emit("\tcfgUsed = true");
  } else if (handlerOption) {
    via.logger = `option ${handlerOption.name}`;
    emit(`\topts = append(opts, sdk.${handlerOption.name}(lg.Handler()))`);
  } else if (config?.fields.handler) {
    via.logger = `${config.describe} field ${config.fields.handler.name}`;
    emit(`\tcfg.${config.fields.handler.name} = lg.Handler()`);
    emit("\tcfgUsed = true");
  } else if (config?.fields.printf && logger) {
    via.logger = `${config.describe} field ${config.fields.printf.name} (a ${logger.name})`;
    emit(`\tcfg.${config.fields.printf.name} = &benchPrintf{w: logBuf}`);
    emit("\tcfgUsed = true");
    decls.push("type benchPrintf struct{ w *bytes.Buffer }\n");
    for (const method of logger.methods) decls.push(`func (l *benchPrintf) ${method}(format string, v ...interface{}) {\n\tfmt.Fprintf(l.w, ${q(`${method.replace(/f$/, "").toUpperCase()} `)}+format+"\\n", v...)\n}\n`);
  } else {
    via.logger = "none";
    emit('\treturn reflect.Value{}, "the SDK declares no logger option", notes');
  }
  emit("}");

  // Client-level default headers.
  emit("for name, value := range c.Headers {");
  if (headerOption) {
    via.header = `option ${headerOption.name}`;
    emit(`\topts = append(opts, sdk.${headerOption.name}(name, value))`);
  } else {
    via.header = "none";
    emit("\t_ = value");
    emit('\treturn reflect.Value{}, "the SDK declares no default-header option for " + name, notes');
  }
  emit("}");

  // Attempt times, read in the probe's own process: an HTTP client whose transport stamps each attempt,
  // handed to the SDK through the route it takes one by (not used unless the call asks for timing).
  const timingRoute = httpRoute ?? (doerOption ? `opts = append(opts, sdk.${doerOption.name}(hc))` : undefined);
  via.timing = timingRoute ? (httpRoute ? httpDescribe : `option ${doerOption!.name}`) : "none";
  emit("if c.Timing {");
  if (timingRoute) {
    emit("\tif hc == nil {");
    emit("\t\thc = &http.Client{}");
    emit("\t}");
    emit("\thc.Transport = &timing{next: hc.Transport}");
    emit("\tif !hcUsed {");
    emit(`\t\t${timingRoute}`);
    emit("\t}");
  } else emit('\tnotes = append(notes, "the SDK takes no HTTP client, so attempt times are read from the wire")');
  emit("}");

  if (config) {
    emit("if cfgUsed {");
    emit(`\topts = append(opts, ${config.wrap})`);
    emit("}");
  }

  // The constructor call.
  const args: string[] = [];
  for (const [index, param] of positional.entries()) {
    if (param.type === "string" && index === ctorKey) args.push("key");
    else if (param.type === "*http.Client") args.push("hc");
    else if (param.type === "context.Context") args.push("context.Background()");
    else {
      emit(`return reflect.Value{}, ${q(`the constructor takes a ${param.type}, which bench cannot supply`)}, notes`);
      return { body: lines.join("\n") + "\n", decls: "", via };
    }
  }
  if (optType) args.push("opts...");
  const results = ctor.results ?? [];
  if (results.length === 2 && results[1] === "error") {
    emit(`client, err := sdk.${constructorName}(${args.join(", ")})`);
    emit("if err != nil {");
    emit('\treturn reflect.Value{}, "the constructor returned an error: " + err.Error(), notes');
    emit("}");
  } else if (results.length === 1) {
    emit(`client := sdk.${constructorName}(${args.join(", ")})`);
  } else {
    emit(`return reflect.Value{}, ${q(`${constructorName} returns ${results.join(", ") || "nothing"}, not a client`)}, notes`);
    return { body: lines.join("\n") + "\n", decls: decls.join("\n"), via };
  }
  emit("return reflect.ValueOf(client), \"\", notes");
  return { body: lines.join("\n") + "\n", decls: decls.join("\n"), via };
}

#!/usr/bin/env python3
"""MT TS SDK vs spec census. Same method as the lockstep Python runs:
parse (method, path) ops from the published OpenAPI yaml, parse (method, path)
ops the SDK can actually call by grepping resource source for the HTTP-verb
call forms, normalize path params, diff the two sets.

No reusable script was found in oss/lockstep for this step (the census docs
describe the method in prose; the parser itself was not committed). This is a
minimal from-scratch implementation of that same method for the TS SDK,
regex-level, no yaml lib (none installed) -- safe here because the spec's
`paths:` section is consistently `  "path":` at 2-space indent with quoted
keys (verified: 109/109 top-level path keys quoted, no exceptions).
"""
import re
import glob
import json

SPEC_PATH = "mt_openapi_spec_v1.yaml"
SDK_GLOB = "sdk/src/resources/**/*.ts"
CLIENT_TS = "sdk/src/client.ts"

VERBS = ("get", "post", "patch", "put", "delete")


def parse_spec():
    lines = open(SPEC_PATH).read().splitlines()
    start = next(i for i, l in enumerate(lines) if l.startswith("paths:"))
    end = next(i for i, l in enumerate(lines) if l.startswith("components:"))
    block = lines[start:end]
    ops = set()
    path_re = re.compile(r'^  "([^"]+)":\s*$')
    verb_re = re.compile(r'^    (get|post|patch|put|delete):\s*$')
    cur_path = None
    for l in block:
        m = path_re.match(l)
        if m:
            cur_path = m.group(1)
            continue
        m = verb_re.match(l)
        if m and cur_path:
            norm = re.sub(r"\{[^}]+\}", "{param}", cur_path)
            ops.add((m.group(1).upper(), norm))
    return ops


def normalize_ts_path(raw):
    # raw is either a plain JS string literal content, or a `path\`...\`` template body
    # with ${expr} interpolations -> normalize each interpolation to {param}
    raw = re.sub(r"\$\{[^}]*\}", "{param}", raw)
    return raw


def parse_sdk():
    files = glob.glob(SDK_GLOB, recursive=True) + [CLIENT_TS]
    ops = set()
    # this._client.get(path`/a/${id}`, ...)   or  this._client.get('/a', ...)
    # this._client.getAPIList('/a', Page<T>, ...)
    # this.get('/api/ping', ...)   (top-level client method)
    call_re = re.compile(
        r"this(?:\._client)?\.(get|post|patch|put|delete|getAPIList)\(\s*"
        r"(?:path`([^`]*)`|'([^']*)'|\"([^\"]*)\")"
    )
    for fp in files:
        try:
            src = open(fp).read()
        except FileNotFoundError:
            continue
        for m in call_re.finditer(src):
            verb_raw = m.group(1)
            verb = "GET" if verb_raw == "getAPIList" else verb_raw.upper()
            raw_path = next(g for g in m.groups()[1:] if g is not None)
            path = normalize_ts_path(raw_path)
            ops.add((verb, path))
    return ops


def group_of(op):
    verb, path = op
    if path.startswith("/api/cases"):
        return "Cases"
    if path.startswith("/api/journal_sources"):
        return "Journal sources"
    if "ledger_transaction" in path and "versions" in path:
        return "Ledger transaction versions"
    if path.startswith("/api/virtual_account_settings"):
        return "Virtual account settings"
    if path.startswith("/api/legal_entity_associations"):
        return "Legal entity associations"
    if "{documentable_type}" in path:
        return "Nested documents"
    if path.startswith("/api/documents"):
        return "Documents (flat)"
    if path.startswith("/api/transaction_line_items"):
        return "Transaction line items"
    if path == "/api/ping":
        return "Ping"
    if "simulations/legal_entities" in path:
        return "Simulations legal_entities update_status"
    return "Other"


if __name__ == "__main__":
    spec_ops = parse_spec()
    sdk_ops = parse_sdk()

    only_in_spec = sorted(spec_ops - sdk_ops)
    only_in_sdk = sorted(sdk_ops - spec_ops)

    print(f"Spec ops: {len(spec_ops)}")
    print(f"TS SDK ops (parsed): {len(sdk_ops)}")
    print(f"Overlap: {len(spec_ops & sdk_ops)}")
    print(f"In spec, not callable via parsed SDK forms: {len(only_in_spec)}")
    print(f"In parsed SDK forms, not in spec: {len(only_in_sdk)}")
    print()
    print("-- ops in spec but not found in SDK (grouped) --")
    for op in only_in_spec:
        print(f"  [{group_of(op)}] {op[0]} {op[1]}")
    print()
    print("-- ops found in SDK parse but not in spec (check for parser noise) --")
    for op in only_in_sdk:
        print(f"  {op[0]} {op[1]}")

    json.dump(
        {
            "spec_ops": sorted(list(spec_ops)),
            "sdk_ops": sorted(list(sdk_ops)),
            "only_in_spec": only_in_spec,
            "only_in_sdk": only_in_sdk,
        },
        open("census_result.json", "w"),
        indent=2,
    )

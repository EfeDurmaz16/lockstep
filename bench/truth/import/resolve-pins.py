#!/usr/bin/env python3
# One-time pin resolver for bench/data/corpus (B3): for each local spec file, find a URL whose bytes
# have the same sha256, preferring a raw.githubusercontent.com URL at a commit whose blob equals the
# file (blobless clone, git cat-file). Usage: python3 resolve-pins.py jobs.json out.json
# jobs.json: [{key, file, github?: {repo, path}, url?}]. Writes one JSON line per job to stdout.
# For a repo too large to clone (stripe/openapi) the same blob check was made through the GitHub
# contents API on the commits that touched the file.
import hashlib, json, os, subprocess, sys, urllib.request
OUT = os.path.dirname(os.path.abspath(__file__))
def sha(b): return hashlib.sha256(b).hexdigest()
def gitblob(b): return hashlib.sha1(b"blob %d\0" % len(b) + b).hexdigest()
def fetch(url):
    req = urllib.request.Request(url, headers={"User-Agent": "bench-pin-resolver"})
    with urllib.request.urlopen(req, timeout=120) as r: return r.read()
def clone(repo):
    d = os.path.join(OUT, "pins", repo.replace("/", "__"))
    if not os.path.isdir(d):
        subprocess.run(["git", "clone", "--quiet", "--filter=blob:none", "--no-checkout", "--mirror", f"https://github.com/{repo}.git", d], check=True)
    return d
def find_commit(repo, path, blob):
    d = clone(repo)
    revs = subprocess.run(["git", "-C", d, "rev-list", "--all", "--", path], capture_output=True, text=True).stdout.split()
    if not revs: return None
    inp = "".join(f"{r}:{path}\n" for r in revs)
    res = subprocess.run(["git", "-C", d, "cat-file", "--batch-check=%(objectname)"], input=inp, capture_output=True, text=True).stdout.split("\n")
    hits = [revs[i] for i, oid in enumerate(res[:len(revs)]) if oid.strip() == blob]
    return hits[-1] if hits else None   # oldest commit that has exactly these bytes
jobs = json.load(open(sys.argv[1]))
out = []
for job in jobs:
    data = open(job["file"], "rb").read()
    h = sha(data); row = {"key": job["key"], "sha256": h, "bytes": len(data)}
    g = job.get("github")
    if g:
        try:
            c = find_commit(g["repo"], g["path"], gitblob(data))
            if c:
                url = f"https://raw.githubusercontent.com/{g['repo']}/{c}/{g['path']}"
                row.update(pin="commit", commit=c, url=url, repo=g["repo"], path=g["path"])
        except Exception as e: row["error"] = str(e)[:200]
    if "url" not in row and job.get("url"):
        try:
            got = sha(fetch(job["url"]))
            if got == h: row.update(pin="url-sha256", url=job["url"])
            else: row.update(pin="none", note=f"{job['url']} now serves other bytes ({got[:12]})")
        except Exception as e: row.update(pin="none", note=f"fetch failed: {str(e)[:120]}")
    out.append(row); print(json.dumps(row), flush=True)
json.dump(out, open(sys.argv[2], "w"), indent=1)

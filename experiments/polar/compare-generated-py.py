import ast
import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, "/tmp/lockstep-polar-gen")

def load_token() -> str:
    env = os.environ.get("LOCKSTEP_TOKEN") or os.environ.get("POLAR_ACCESS_TOKEN")
    if env:
        return env
    text = (ROOT / ".env").read_text()
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if "=" not in line:
            return line
        key, value = line.split("=", 1)
        if key.strip() in {"LOCKSTEP_TOKEN", "POLAR_ACCESS_TOKEN"}:
            return value.strip().strip('"').strip("'")
    raise SystemExit("missing token")


def main() -> None:
    ast.parse(Path("/tmp/lockstep-polar-gen/sdk.py").read_text())
    from sdk import PolarAPIClient

    token = load_token()
    os.environ["LOCKSTEP_CLIENT_TOKEN"] = token
    client = PolarAPIClient("https://sandbox-api.polar.sh", token)
    value = client.organizations.list(query={"limit": 5})
    keys = list(value.keys())[:8] if isinstance(value, dict) else []
    print(json.dumps({"py_generated_ok": True, "keys": keys, "items": len(value.get("items", [])) if isinstance(value, dict) else None}))


if __name__ == "__main__":
    main()

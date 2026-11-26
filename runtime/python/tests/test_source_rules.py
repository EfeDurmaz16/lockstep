"""Rules the runtime source must keep: vendored byte for byte into kits, Python 3.9, two dependencies."""

from __future__ import annotations

import ast
import re
import subprocess
import sys
from pathlib import Path
from typing import Union

ROOT = Path(__file__).resolve().parent.parent
PACKAGE = ROOT / "lockstep_runtime"
SOURCES = sorted(PACKAGE.rglob("*.py"))
# The standard library modules the runtime may use. A new one is a reviewed change to this list.
STDLIB = {"__future__", "asyncio", "base64", "binascii", "collections", "contextlib", "dataclasses", "email", "hashlib", "hmac", "http", "importlib", "inspect", "json", "logging", "math", "os", "platform", "random", "re", "secrets", "socket", "sys", "threading", "time", "typing", "urllib", "uuid", "warnings"}
THIRD_PARTY = {"httpx", "pydantic", "typing_extensions"}


def _imports(path: Path) -> list[Union[ast.Import, ast.ImportFrom]]:
    tree = ast.parse(path.read_text(encoding="utf-8"))
    return [node for node in ast.walk(tree) if isinstance(node, (ast.Import, ast.ImportFrom))]


def test_imports_are_relative_or_allowed() -> None:
    for path in SOURCES:
        for node in _imports(path):
            if isinstance(node, ast.ImportFrom) and node.level > 0:
                continue
            names = [alias.name for alias in node.names] if isinstance(node, ast.Import) else [node.module or ""]
            for name in names:
                top = name.split(".")[0]
                assert top != "lockstep_runtime", f"{path.name}: absolute import of the runtime itself"
                assert "opentelemetry" not in top, f"{path.name}: imports OpenTelemetry"
                assert top in STDLIB or top in THIRD_PARTY, f"{path.name}: imports {top}"


def test_no_template_interpolation_and_no_kit_values_outside_constants() -> None:
    kit_values = re.compile(r"harbor|8788|x-request-id|retry-after|x-should-retry|x-retry-count", re.IGNORECASE)
    for path in SOURCES:
        text = path.read_text(encoding="utf-8")
        assert "${" not in text, f"{path.name}: template interpolation"
        if path.name != "_constants.py":
            assert not kit_values.search(text), f"{path.name}: a kit or contract value outside the constants module"


def test_the_default_idempotency_header_is_named_once() -> None:
    # The generator-wide name a caller's key goes in when an operation declares none; every other header name
    # the runtime sends comes from the constants module.
    named = [path.name for path in SOURCES if re.search(r"idempotency-key", path.read_text(encoding="utf-8"), re.IGNORECASE) and path.name != "_constants.py"]
    assert named == ["_retry.py"]


def test_one_typing_style_for_python_3_9() -> None:
    union_syntax = re.compile(r"(:|->)[^=\n#]*\w\s*\|\s*(None|\w)")
    for path in SOURCES:
        for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
            code = line.split("#", 1)[0]
            if '"' in code or "'" in code:
                continue
            assert not union_syntax.search(code), f"{path.name}:{number}: PEP 604 union in an annotation"


def test_import_starts_no_thread_and_works_on_this_interpreter() -> None:
    script = "import sys, threading, lockstep_runtime, lockstep_runtime._testing; print(threading.active_count(), any('opentelemetry' in name for name in sys.modules))"
    result = subprocess.run([sys.executable, "-c", script], cwd=ROOT, capture_output=True, text=True, check=True)
    assert result.stdout.strip() == "1 False"


def test_sync_twin_is_current() -> None:
    result = subprocess.run([sys.executable, str(ROOT / "scripts" / "unasync.py"), "--check"], capture_output=True, text=True, check=False)
    assert result.returncode == 0, result.stderr

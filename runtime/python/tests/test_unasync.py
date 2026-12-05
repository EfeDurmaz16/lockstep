"""The unasync rewrite rules on small inputs."""

from __future__ import annotations

import importlib.util
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "unasync.py"
_spec = importlib.util.spec_from_file_location("unasync", SCRIPT)
assert _spec is not None and _spec.loader is not None
unasync = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(unasync)


def test_tokens_are_rewritten_by_the_table_and_strings_are_kept() -> None:
    source = 'async def f(c: httpx.AsyncClient) -> AsyncIterator[int]:\n    async with lock:\n        await asyncio.sleep(1)\n    async for x in c.aiter_lines():\n        yield "AsyncClient await"\n    await c.aclose()\n'
    assert unasync.rewrite_tokens(source) == 'def f(c: httpx.Client) -> Iterator[int]:\n    with lock:\n        time.sleep(1)\n    for x in c.iter_lines():\n        yield "AsyncClient await"\n    c.close()\n'


def test_markers_drop_async_only_and_uncomment_sync_only() -> None:
    source = "a\n    # unasync: async-only\n    b\n    # unasync: end\n    # unasync: sync-only\n    # c = 1\n    #\n    # unasync: end\nd\n"
    assert unasync.apply_markers(source, "x") == "a\n    c = 1\n\nd\n"


def test_unclosed_or_uncommented_markers_fail() -> None:
    with pytest.raises(SystemExit):
        unasync.apply_markers("# unasync: async-only\nx\n", "x")
    with pytest.raises(SystemExit):
        unasync.apply_markers("# unasync: sync-only\nx = 1\n# unasync: end\n", "x")


def test_check_fails_when_a_twin_is_stale(tmp_path: Path) -> None:
    root = tmp_path / "pkg"
    (root / "scripts").mkdir(parents=True)
    (root / "lockstep_runtime" / "_async").mkdir(parents=True)
    (root / "lockstep_runtime" / "_sync").mkdir()
    (root / "scripts" / "unasync.py").write_text(SCRIPT.read_text())
    (root / "lockstep_runtime" / "_async" / "m.py").write_text('"""Doc."""\nasync def f() -> None:\n    await g()\n')
    run = [sys.executable, str(root / "scripts" / "unasync.py")]
    assert subprocess.run([*run, "--check"], check=False).returncode == 1
    assert subprocess.run(run, check=False).returncode == 0
    assert subprocess.run([*run, "--check"], check=False).returncode == 0
    (root / "lockstep_runtime" / "_sync" / "m.py").write_text("edited\n")
    assert subprocess.run([*run, "--check"], capture_output=True, check=False).returncode == 1

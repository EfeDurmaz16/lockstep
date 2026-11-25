"""The constants fixture and the contract: the runtime reads the same values Lockstep renders."""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest

from lockstep_runtime import ERROR_CLASSES, ConstantsError, kit_constants, runtime_contract
from lockstep_runtime._constants import CONSTANTS, CONSTANTS_DATA

ROOT = Path(__file__).resolve().parents[3]


def test_constants_fixture_equals_what_lockstep_renders_for_harbor() -> None:
    node = shutil.which("node")
    if node is None or not (ROOT / "dist" / "src" / "emit" / "contract.js").exists():
        pytest.skip("needs node and a built Lockstep (pnpm build)")
    result = subprocess.run([node, str(ROOT / "scripts" / "pr6" / "kit-constants.mjs"), "python", "examples/harbor"], cwd=ROOT, capture_output=True, text=True, check=True)
    assert json.loads(result.stdout) == CONSTANTS_DATA


def test_the_contract_file_parses_and_names_every_error_class() -> None:
    contract = runtime_contract(json.loads((ROOT / "runtime" / "contract.json").read_text(encoding="utf-8")))
    assert {kind: cls.__name__ for kind, cls in ERROR_CLASSES.items()} == dict(contract.error_names)
    assert CONSTANTS.contract.error_names == contract.error_names


def test_a_bad_constants_value_is_refused_with_its_path() -> None:
    broken = dict(CONSTANTS_DATA)
    del broken["slug"]
    with pytest.raises(ConstantsError, match="constants.slug"):
        kit_constants(broken)
    with pytest.raises(ConstantsError, match="placement"):
        kit_constants({**CONSTANTS_DATA, "authSchemes": [{"id": "x", "env": "X", "placement": {"body": "x"}}]})

# Written for test/read-py-index.test.ts (no upstream repository or sha; this repository's license): a module with a stub next to it.
from typing import Literal

class Client:
    def send(self, *, to: str, priority: Literal["low", "high"] = ...) -> dict: ...

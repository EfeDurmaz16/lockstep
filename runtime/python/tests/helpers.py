"""Builders shared by the tests: kit constants for a loopback server, descriptors, and both clients."""

from __future__ import annotations

import copy
from typing import Any, Dict, Optional

from lockstep_runtime import AsyncAPIClient, KitConstants, OperationDescriptor, SyncAPIClient, kit_constants
from lockstep_runtime._constants import CONSTANTS_DATA


def constants(**changes: Any) -> KitConstants:
    """The Harbor fixture constants with top-level keys replaced (camelCase, as Lockstep renders them)."""
    data: Dict[str, Any] = copy.deepcopy(CONSTANTS_DATA)
    data.update(changes)
    return kit_constants(data)


def op(method: str = "get", path: str = "/v1/items", **fields: Any) -> OperationDescriptor:
    base: Dict[str, Any] = {"id": "items.call", "method": method, "path": path, "fields": [], "response": {"kind": "json"}, "retry": "safe" if method == "get" else "never"}
    base.update(fields)
    return base  # type: ignore[return-value]


def sync_client(base_url: str, kit: Optional[KitConstants] = None, **options: Any) -> SyncAPIClient:
    options.setdefault("api_key", "sk_test")
    return SyncAPIClient(constants=kit or constants(), base_url=base_url, **options)


def async_client(base_url: str, kit: Optional[KitConstants] = None, **options: Any) -> AsyncAPIClient:
    options.setdefault("api_key", "sk_test")
    return AsyncAPIClient(constants=kit or constants(), base_url=base_url, **options)

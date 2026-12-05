"""One logger per kit, named by the kit's slug.

The level comes from the client's `log_level` option, else the kit's log variable (`<PREFIX>_LOG`):
off, error, warn, info or debug. A stderr handler is attached when a client asks for a level and the
logger has none; nothing happens at import. Lines carry the method, the redacted URL, the status and
retry waits; never a header value or a body.
"""

from __future__ import annotations

import logging
from typing import Mapping, Optional

from ._descriptor import KitConstants

LEVELS: Mapping[str, int] = {"off": logging.CRITICAL + 10, "error": logging.ERROR, "warn": logging.WARNING, "warning": logging.WARNING, "info": logging.INFO, "debug": logging.DEBUG}


def kit_logger(constants: KitConstants, level: Optional[str], env: Mapping[str, str]) -> logging.Logger:
    """The kit's logger, set to the level the option or the environment asks for."""
    logger = logging.getLogger(constants.slug)
    chosen = (level or env.get(constants.log_env) or "").strip().lower()
    if chosen:
        if chosen not in LEVELS:
            raise ValueError(f"log level must be one of {', '.join(sorted(LEVELS))}, got {chosen!r}")
        logger.setLevel(LEVELS[chosen])
        if chosen != "off" and not logger.handlers:
            handler = logging.StreamHandler()
            handler.setFormatter(logging.Formatter("[%(asctime)s %(name)s %(levelname)s] %(message)s"))
            logger.addHandler(handler)
    return logger

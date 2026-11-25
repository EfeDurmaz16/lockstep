"""One logger per kit, named by the kit's import name.

Set the kit's log environment variable to "debug" or "info" to print it to stderr. Records
carry the redacted URL, the status and retry waits; never headers or bodies.
"""

from __future__ import annotations

import logging
import os

from ._constants import CONSTANTS

logger = logging.getLogger(CONSTANTS.slug)


def configure_logging() -> None:
    """Attach a stderr handler when the log variable asks for one. Idempotent; starts no thread."""
    level = (os.environ.get(CONSTANTS.log_env) or "").strip().lower()
    if level in ("debug", "info") and not logger.handlers:
        handler = logging.StreamHandler()
        handler.setFormatter(logging.Formatter("[%(asctime)s %(name)s %(levelname)s] %(message)s"))
        logger.addHandler(handler)
        logger.setLevel(logging.DEBUG if level == "debug" else logging.INFO)


configure_logging()

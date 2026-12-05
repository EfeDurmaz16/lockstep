"""A scripted loopback HTTP server for kit tests. Real sockets, no mocked transport.

Each request takes the next scripted reply; every request is recorded. The server thread is
started by `start()` (or `with`), never at import.
"""

from __future__ import annotations

import json
import socket
import threading
import time
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Mapping, Optional, Union


@dataclass
class Reply:
    """One scripted response. `body` is sent as JSON unless it is bytes or str."""

    status: int = 200
    body: Union[bytes, str, object] = b""
    headers: Mapping[str, str] = field(default_factory=lambda: {})
    delay_s: float = 0.0
    # Send the headers (with the full content-length) and only this many body bytes, then drop the connection.
    truncate_after: Optional[int] = None


@dataclass
class Recorded:
    method: str
    path: str
    headers: dict[str, str]
    body: bytes


class ScriptedServer:
    """Serves the scripted replies in order on 127.0.0.1; a request past the script gets a 599."""

    def __init__(self, replies: Optional[list[Reply]] = None) -> None:
        self._replies: list[Reply] = list(replies or [])
        self._lock = threading.Lock()
        self.requests: list[Recorded] = []
        self._server: Optional[ThreadingHTTPServer] = None
        self._thread: Optional[threading.Thread] = None

    @property
    def base_url(self) -> str:
        if self._server is None:
            raise RuntimeError("server is not started")
        host, port = self._server.server_address[:2]
        return f"http://{host!s}:{port}"

    def push(self, *replies: Reply) -> None:
        with self._lock:
            self._replies.extend(replies)

    def take(self, recorded: Recorded) -> Reply:
        with self._lock:
            self.requests.append(recorded)
            if not self._replies:
                return Reply(status=599, body={"error": "script exhausted"})
            return self._replies.pop(0)

    def start(self) -> ScriptedServer:
        owner = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, format: str, *args: object) -> None:
                return

            def _handle(self) -> None:
                length = int(self.headers.get("content-length") or 0)
                body = self.rfile.read(length) if length else b""
                headers = {key.lower(): value for key, value in self.headers.items()}
                reply = owner.take(Recorded(self.command, self.path, headers, body))
                if reply.delay_s:
                    time.sleep(reply.delay_s)
                payload = reply.body if isinstance(reply.body, bytes) else (reply.body.encode() if isinstance(reply.body, str) else json.dumps(reply.body).encode())
                lowered = {key.lower() for key in reply.headers}
                self.send_response(reply.status)
                if "content-type" not in lowered and not isinstance(reply.body, (bytes, str)):
                    self.send_header("content-type", "application/json")
                for key, value in reply.headers.items():
                    self.send_header(key, value)
                self.send_header("content-length", str(len(payload)))
                self.end_headers()
                try:
                    if reply.truncate_after is not None:
                        self.wfile.write(payload[: reply.truncate_after])
                        self.wfile.flush()
                        self.close_connection = True
                        self.connection.shutdown(socket.SHUT_RDWR)
                        return
                    self.wfile.write(payload)
                except (BrokenPipeError, ConnectionResetError, OSError):
                    return

            do_GET = do_POST = do_PUT = do_PATCH = do_DELETE = do_HEAD = do_OPTIONS = _handle

        class Server(ThreadingHTTPServer):
            def handle_error(self, request: object, client_address: object) -> None:
                # A client that gave up (a timeout test) is not a server failure.
                return

        self._server = Server(("127.0.0.1", 0), Handler)
        self._server.daemon_threads = True
        server = self._server
        self._thread = threading.Thread(target=lambda: server.serve_forever(poll_interval=0.02), name="lockstep-scripted-server", daemon=True)
        self._thread.start()
        return self

    def stop(self) -> None:
        server, self._server = self._server, None
        if server is not None:
            server.shutdown()
            server.server_close()
        if self._thread is not None:
            self._thread.join(timeout=5)
            self._thread = None

    def __enter__(self) -> ScriptedServer:
        return self.start()

    def __exit__(self, exc_type: object, exc: object, traceback: object) -> None:
        self.stop()

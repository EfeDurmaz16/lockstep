# Synthetic fixture written for Lockstep after the README pattern of the MCP Python SDK FastMCP (MIT). No vendor text.
import os
import httpx
from mcp.server.fastmcp import FastMCP

mcp = FastMCP("notes")
BASE_URL = os.environ.get("NOTES_BASE_URL", "https://api.notes.example.test")


@mcp.tool()
def get_note(note_id: str) -> str:
    return httpx.get(f"{BASE_URL}/v1/notes/{note_id}").text


@mcp.tool(name="drop_note", description="Delete a note", annotations={"destructiveHint": True})
def delete(note_id: str, force: bool = False) -> str:
    return httpx.delete(f"{BASE_URL}/v1/notes/{note_id}").text


@mcp.tool()
def word_count(text: str) -> int:
    return len(text.split())

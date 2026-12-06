# Synthetic fixture written for Lockstep after the README pattern of jlowin/fastmcp (Apache-2.0). No vendor text.
import requests
from fastmcp import FastMCP

server = FastMCP("tickets")


def _client_get(path):
    return requests.get("https://api.tickets.example.test" + path)


@server.tool
def list_tickets(status: str = "open"):
    return _client_get("/v3/tickets").json()


@server.tool(annotations={"readOnlyHint": True})
def show_ticket(ticket_id: int):
    return requests.get(f"https://api.tickets.example.test/v3/tickets/{ticket_id}").json()

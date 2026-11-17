from urllib.parse import quote


def inbox_path(inbox_id: str) -> str:
    return f"/inboxes/{quote(inbox_id, safe='')}"

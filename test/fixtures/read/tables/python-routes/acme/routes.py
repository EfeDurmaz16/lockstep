# Written for this fixture: no pinned source outside the held-out set was found with these two idioms. A route list
# built with a constructor and keyword arguments, and a dict of verb and path pairs; the request at the end is a
# call, which the evaluator reads, never a table row.
from dataclasses import dataclass


@dataclass
class Route:
    method: str
    path: str
    name: str


ROUTES = [
    Route(method="GET", path="/v1/projects", name="list_projects"),
    Route(method="POST", path="/v1/projects", name="create_project"),
    Route(method="GET", path="/v1/projects/{project_id}", name="get_project"),
    Route(method="PATCH", path="/v1/projects/{project_id}", name="update_project"),
    Route(method="DELETE", path="/v1/projects/{project_id}", name="delete_project"),
]

ENDPOINTS = {
    "list_members": ("GET", "/v1/members"),
    "invite_member": ("POST", "/v1/members"),
    "get_member": ("GET", "/v1/members/{member_id}"),
    "remove_member": ("DELETE", "/v1/members/{member_id}"),
    "list_roles": ("get", "/v1/roles"),
}


def send(client, name):
    verb, path = ENDPOINTS[name]
    print(("GET", "/not/a/row"))
    return client.request("GET", "/v1/health")

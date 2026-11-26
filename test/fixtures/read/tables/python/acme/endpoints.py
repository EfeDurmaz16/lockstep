# Synthetic. A Python endpoint table: dict records with quoted keys, one row whose path is built at run
# time and one whose verb is not an HTTP verb Lockstep compares. "GET /in/a/comment" is not a row.
BASE = "/v2"

ENDPOINTS = {
    "list_projects": {"method": "GET", "path": "/v2/projects", "operation_id": "listProjects"},
    "get_project": {"method": "GET", "path": "/v2/projects/{project_id}"},
    'create_project': {'method': 'POST', 'path': '/v2/projects'},
    "archive_project": {"method": "POST", "path": f"/v2/projects/{project_id}/archive"},
    "search": {"method": "GET", "path": BASE + "/search"},
    "options": {"method": "OPTIONS", "path": "/v2/projects"},
    "delete_project": {
        "method": "DELETE",  # "PUT /not/a/row"
        "path": """/v2/projects/{project_id}""",
    },
}

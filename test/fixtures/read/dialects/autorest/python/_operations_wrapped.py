# Source: https://github.com/digitalocean/pydo at 8858ba18d4d1027a632f9bb69bc75c49eb7876c1, src/pydo/operations/_operations.py
# Lines 4537-4580 copied verbatim. License: Apache-2.0.
def build_apps_get_logs_request(
    app_id: str,
    deployment_id: str,
    component_name: str,
    *,
    follow: Optional[bool] = None,
    type: str = "UNSPECIFIED",
    pod_connection_timeout: Optional[str] = None,
    **kwargs: Any,
) -> HttpRequest:
    _headers = case_insensitive_dict(kwargs.pop("headers", {}) or {})
    _params = case_insensitive_dict(kwargs.pop("params", {}) or {})

    accept = _headers.pop("Accept", "application/json")

    # Construct URL
    _url = (
        "/v2/apps/{app_id}/deployments/{deployment_id}/components/{component_name}/logs"
    )
    path_format_arguments = {
        "app_id": _SERIALIZER.url("app_id", app_id, "str"),
        "deployment_id": _SERIALIZER.url("deployment_id", deployment_id, "str"),
        "component_name": _SERIALIZER.url("component_name", component_name, "str"),
    }

    _url: str = _url.format(**path_format_arguments)  # type: ignore

    # Construct parameters
    if follow is not None:
        _params["follow"] = _SERIALIZER.query("follow", follow, "bool")
    _params["type"] = _SERIALIZER.query("type", type, "str")
    if pod_connection_timeout is not None:
        _params["pod_connection_timeout"] = _SERIALIZER.query(
            "pod_connection_timeout", pod_connection_timeout, "str"
        )

    # Construct headers
    _headers["Accept"] = _SERIALIZER.header("accept", accept, "str")

    return HttpRequest(
        method="GET", url=_url, params=_params, headers=_headers, **kwargs
    )



# Source: https://github.com/digitalocean/pydo at 8858ba18d4d1027a632f9bb69bc75c49eb7876c1, src/pydo/operations/_operations.py
# Lines 57-104 copied verbatim. License: Apache-2.0.
def build_actor_limits_get_request(actor_id: str, **kwargs: Any) -> HttpRequest:
    _headers = case_insensitive_dict(kwargs.pop("headers", {}) or {})

    accept = _headers.pop("Accept", "application/json")

    # Construct URL
    _url = "/v2/action-gateway/actors/{actor_id}/limits"
    path_format_arguments = {
        "actor_id": _SERIALIZER.url(
            "actor_id", actor_id, "str", pattern=r"^[A-Za-z0-9._-]{1,64}$"
        ),
    }

    _url: str = _url.format(**path_format_arguments)  # type: ignore

    # Construct headers
    _headers["Accept"] = _SERIALIZER.header("accept", accept, "str")

    return HttpRequest(method="GET", url=_url, headers=_headers, **kwargs)


def build_actor_limits_delete_request(actor_id: str, **kwargs: Any) -> HttpRequest:
    _headers = case_insensitive_dict(kwargs.pop("headers", {}) or {})

    content_type: Optional[str] = kwargs.pop(
        "content_type", _headers.pop("Content-Type", None)
    )
    accept = _headers.pop("Accept", "application/json")

    # Construct URL
    _url = "/v2/action-gateway/actors/{actor_id}/limits:clear"
    path_format_arguments = {
        "actor_id": _SERIALIZER.url(
            "actor_id", actor_id, "str", pattern=r"^[A-Za-z0-9._-]{1,64}$"
        ),
    }

    _url: str = _url.format(**path_format_arguments)  # type: ignore

    # Construct headers
    if content_type is not None:
        _headers["Content-Type"] = _SERIALIZER.header(
            "content_type", content_type, "str"
        )
    _headers["Accept"] = _SERIALIZER.header("accept", accept, "str")

    return HttpRequest(method="POST", url=_url, headers=_headers, **kwargs)


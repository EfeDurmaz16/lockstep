from __future__ import annotations

# This package ships a sync client and an async client. Sync is the default import.
import asyncio
import json
import os
import random
import socket
import time
import uuid
import urllib.error
import urllib.request
from types import SimpleNamespace
from urllib.parse import quote as _urlquote, urlencode
from typing import Any, Optional, Union, Literal, TypedDict

try:
    from typing import NotRequired
except ImportError:
    from typing_extensions import NotRequired

__doc__ = "Generated HTTP client. Sync is the default import. AsyncPolarSliceClient is the async client. Both share these types."

def _path_seg(value: object) -> str:
    return _urlquote(str(value), safe="-_.!~*'()/")

class Checkout(TypedDict):
    id: str
    status: NotRequired[Literal["open", "confirmed", "expired"]]

class Customer(TypedDict):
    id: str
    email: str
    name: NotRequired[Optional[str]]

class Order(TypedDict):
    id: str
    amount: NotRequired[int]

class Product(TypedDict):
    id: str
    name: str

class ListCustomers(TypedDict):
    items: list[Customer]
    pagination: dict[str, object]

class ListProducts(TypedDict):
    items: list[Product]
    pagination: NotRequired[dict[str, object]]

_BuiltinTimeoutError = TimeoutError


def _error_code(body: object) -> Optional[str]:
    if not isinstance(body, dict):
        return None
    nested = body.get("error") if isinstance(body.get("error"), dict) else body
    value = nested.get("code") if isinstance(nested, dict) else None
    return value if isinstance(value, str) else None


def _error_param(body: object) -> Optional[str]:
    if not isinstance(body, dict):
        return None
    nested = body.get("error") if isinstance(body.get("error"), dict) else body
    value = nested.get("param") if isinstance(nested, dict) else None
    return value if isinstance(value, str) else None


def _retry_after_ms(headers: object) -> Optional[float]:
    get = getattr(headers, "get", None)
    if not callable(get):
        return None
    raw_ms = get("Retry-After-Ms") or get("retry-after-ms")
    if raw_ms is not None:
        try:
            return float(raw_ms)
        except (TypeError, ValueError):
            return None
    raw = get("Retry-After") or get("retry-after")
    if raw is None:
        return None
    try:
        return float(raw) * 1000.0
    except (TypeError, ValueError):
        return None


class ApiError(RuntimeError):
    def __init__(self, status: int, body: object = None, request_id: Optional[str] = None, headers: Optional[dict[str, str]] = None, code: Optional[str] = None, type: Optional[str] = None) -> None:
        self.status = status
        self.body = body
        self.request_id = request_id
        self.headers = headers or {}
        self.code = code if code is not None else _error_code(body)
        self.type = type
        super().__init__(f"{status}" + (f" {request_id}" if request_id else ""))


class AuthenticationError(ApiError):
    def __init__(self, status: int, body: object = None, request_id: Optional[str] = None, headers: Optional[dict[str, str]] = None) -> None:
        super().__init__(status, body, request_id, headers, _error_code(body), "authentication_error")


class RateLimitError(ApiError):
    def __init__(self, status: int, body: object = None, request_id: Optional[str] = None, headers: Optional[dict[str, str]] = None, retry_after: Optional[float] = None) -> None:
        super().__init__(status, body, request_id, headers, _error_code(body), "rate_limit_error")
        self.retry_after = retry_after if retry_after is not None else _retry_after_ms(headers or {})


class BadRequestError(ApiError):
    def __init__(self, status: int, body: object = None, request_id: Optional[str] = None, headers: Optional[dict[str, str]] = None) -> None:
        super().__init__(status, body, request_id, headers, _error_code(body), "invalid_request")
        self.param = _error_param(body)


class TimeoutError(ApiError):
    def __init__(self, status: int = 0, body: object = None, request_id: Optional[str] = None, headers: Optional[dict[str, str]] = None, aborted: bool = False) -> None:
        super().__init__(status, body, request_id, headers, None, "timeout")
        self.aborted = aborted


class NotFoundError(ApiError):
    def __init__(self, status: int, body: object = None, request_id: Optional[str] = None, headers: Optional[dict[str, str]] = None) -> None:
        super().__init__(status, body, request_id, headers, _error_code(body), "not_found")


class ConflictError(ApiError):
    def __init__(self, status: int, body: object = None, request_id: Optional[str] = None, headers: Optional[dict[str, str]] = None) -> None:
        super().__init__(status, body, request_id, headers, _error_code(body), "conflict")


def _error_from_status(status: int, body: object = None, request_id: Optional[str] = None, headers: object = None) -> ApiError:
    hdrs = dict(headers.items()) if headers is not None and hasattr(headers, "items") else {}
    if status in (401, 403):
        return AuthenticationError(status, body, request_id, hdrs)
    if status == 429:
        return RateLimitError(status, body, request_id, hdrs)
    if status in (400, 422):
        return BadRequestError(status, body, request_id, hdrs)
    if status == 404:
        return NotFoundError(status, body, request_id, hdrs)
    if status == 409:
        return ConflictError(status, body, request_id, hdrs)
    return ApiError(status, body, request_id, hdrs)


def _retry_delay(attempt: int, headers: object) -> float:
    get = getattr(headers, "get", None)
    retry_after_ms = get("Retry-After-Ms") if callable(get) else None
    if retry_after_ms is None and callable(get):
        retry_after_ms = get("retry-after-ms")
    retry_after = get("Retry-After") if callable(get) else None
    if retry_after is None and callable(get):
        retry_after = get("retry-after")
    if retry_after_ms is not None:
        try:
            return min(60.0, float(retry_after_ms) / 1000.0)
        except ValueError:
            return 0.0
    if retry_after:
        try:
            return min(60.0, float(retry_after))
        except ValueError:
            return 0.0
    base = min(1.0 * (2 ** attempt), 8.0)
    jitter = random.random() * 0.2 * base
    return max(0.0, base - jitter)


class PolarSliceClient:
    def __init__(self, base_url: str, token: Optional[str] = None, max_retries: Optional[int] = None, timeout: Optional[float] = None) -> None:
        self.base_url = base_url.rstrip("/")
        self.token = token if token is not None else os.environ.get("LOCKSTEP_TOKEN")
        self.max_retries = max_retries
        self.timeout = 80.0 if timeout is None else timeout
        self.last_request = None
        self.last_response = None
        self.checkouts = SimpleNamespace(
            list=self.checkouts_list,
            create=self.checkouts_create,
            paginate=self.paginate_checkouts_list,
            list_all=self.list_all_checkouts_list
        )
        self.customers = SimpleNamespace(
            list=self.customers_list,
            create=self.customers_create,
            get=self.customers_get,
            update=self.customers_update,
            delete=self.customers_delete,
            paginate=self.paginate_customers_list,
            list_all=self.list_all_customers_list
        )
        self.health = SimpleNamespace(
            get=self.health
        )
        self.orders = SimpleNamespace(
            list=self.orders_list,
            get=self.orders_get,
            paginate=self.paginate_orders_list,
            list_all=self.list_all_orders_list
        )
        self.products = SimpleNamespace(
            list=self.products_list,
            create=self.products_create,
            get=self.products_get,
            paginate=self.paginate_products_list,
            list_all=self.list_all_products_list
        )

    def _request(self, method: str, path: str, body: Optional[dict[str, object]] = None, query: Optional[dict[str, object]] = None, retry: bool = False, extra_headers: Optional[dict[str, object]] = None, extra_cookies: Optional[dict[str, object]] = None, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> Any:
        url = self.base_url + path
        if query:
            encoded = urlencode({key: value for key, value in query.items() if value is not None})
            if encoded:
                url = url + ("&" if "?" in url else "?") + encoded
        headers = {"accept": "application/json", "user-agent": "lockstep-generated/0.1"}
        if self.token:
            headers["authorization"] = f"Bearer {self.token}"
        data = None
        if method not in ("GET", "HEAD") and body is not None:
            headers["content-type"] = "application/json"
            data = json.dumps(body).encode()
        if extra_headers:
            for key, value in extra_headers.items():
                if value is not None:
                    headers[str(key)] = str(value)
        if extra_cookies:
            cookie = "; ".join(f"{key}={value}" for key, value in extra_cookies.items() if value is not None)
            if cookie:
                headers["cookie"] = cookie
        unsafe = method != "GET"
        retries = max_retries if max_retries is not None else (self.max_retries if self.max_retries is not None else (2 if (retry or unsafe) else 0))
        if unsafe and (retries > 0 or idempotency_key):
            headers["idempotency-key"] = idempotency_key or headers.get("idempotency-key") or str(uuid.uuid4())
        self.last_request = {"method": method, "url": url, "headers": headers, "body": body}
        timeout_s = self.timeout if timeout is None else timeout
        last: Optional[ApiError] = None
        for attempt in range(retries + 1):
            request = urllib.request.Request(url, data=data, headers=headers, method=method)
            try:
                with urllib.request.urlopen(request, timeout=timeout_s) as response:
                    raw = response.read()
                    request_id = response.headers.get("X-Request-Id") if response.headers else None
                    self.last_response = {"status": int(response.status), "headers": dict(response.headers.items()) if response.headers else {}, "request_id": request_id}
                    if not raw:
                        return {}
                    return json.loads(raw.decode())
            except urllib.error.HTTPError as error:
                raw_error = error.read()
                parsed: object
                try:
                    parsed = json.loads(raw_error.decode()) if raw_error else None
                except Exception:
                    parsed = raw_error.decode() if raw_error else None
                request_id = error.headers.get("X-Request-Id") if error.headers else None
                last = _error_from_status(error.code, parsed, request_id, error.headers)
                retryable = retry or unsafe
                if not retryable or (error.code != 429 and error.code < 500) or attempt >= retries:
                    raise last from error
                retry_after_ms = error.headers.get("Retry-After-Ms") if error.headers else None
                retry_after = error.headers.get("Retry-After") if error.headers else None
                delay = 0.0
                if retry_after_ms is not None:
                    try:
                        delay = min(60.0, float(retry_after_ms) / 1000.0)
                    except ValueError:
                        delay = 0.0
                elif retry_after:
                    try:
                        delay = min(60.0, float(retry_after))
                    except ValueError:
                        delay = 0.0
                else:
                    base = min(1.0 * (2 ** attempt), 8.0)
                    jitter = random.random() * 0.2 * base
                    delay = max(0.0, base - jitter)
                time.sleep(delay)
            except (socket.timeout, _BuiltinTimeoutError) as error:
                raise TimeoutError(0, {"error": "timeout"}) from error
            except urllib.error.URLError as error:
                reason = getattr(error, "reason", error)
                if isinstance(reason, (socket.timeout, _BuiltinTimeoutError)) or "timed out" in str(error).lower():
                    raise TimeoutError(0, {"error": "timeout"}) from error
                raise
        raise last if last else ApiError(0)

    def checkouts_list(self, query: Optional[dict[str, object]] = None, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> dict[str, object]:
        """checkouts.list
        
        Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns items, id, status.
        """
        data = self._request("GET", f"/v1/checkouts/", None, query, True, None, None, max_retries, timeout, idempotency_key)
        return data

    def checkouts_create(self, body: dict[str, object], max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> Checkout:
        """checkouts.create
        
        Create writes a new checkout and returns it. Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns id, status.
        """
        data = self._request("POST", f"/v1/checkouts/", body, None, False, None, None, max_retries, timeout, idempotency_key)
        return data

    def customers_list(self, query: Optional[dict[str, object]] = None, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> ListCustomers:
        """customers.list
        
        Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns items, pagination, id, email, name, total_count, max_page.
        """
        data = self._request("GET", f"/v1/customers/", None, query, True, None, None, max_retries, timeout, idempotency_key)
        return data

    def customers_create(self, body: dict[str, object], max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> Customer:
        """customers.create
        
        Create writes a new customer and returns it. Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns id, email, name.
        """
        data = self._request("POST", f"/v1/customers/", body, None, False, None, None, max_retries, timeout, idempotency_key)
        return data

    def customers_get(self, id: str, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> Customer:
        """customers.get
        
        Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns id, email, name.
        """
        data = self._request("GET", f"/v1/customers/{_path_seg(id)}", None, None, True, None, None, max_retries, timeout, idempotency_key)
        return data

    def customers_update(self, id: str, body: dict[str, object], max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> Customer:
        """customers.update
        
        Update changes the customer and returns it. Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns id, email, name.
        """
        data = self._request("PATCH", f"/v1/customers/{_path_seg(id)}", body, None, False, None, None, max_retries, timeout, idempotency_key)
        return data

    def customers_delete(self, id: str, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> dict[str, object]:
        """customers.delete
        
        Delete removes the customer. Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: The operation response.
        """
        data = self._request("DELETE", f"/v1/customers/{_path_seg(id)}", None, None, True, None, None, max_retries, timeout, idempotency_key)
        return data

    def health(self, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> dict[str, object]:
        """health.action
        
        Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns ok.
        """
        data = self._request("GET", f"/v1/health", None, None, True, None, None, max_retries, timeout, idempotency_key)
        return data

    def orders_list(self, query: Optional[dict[str, object]] = None, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> dict[str, object]:
        """orders.list
        
        Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns items, id, amount.
        """
        data = self._request("GET", f"/v1/orders/", None, query, True, None, None, max_retries, timeout, idempotency_key)
        return data

    def orders_get(self, id: str, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> Order:
        """orders.get
        
        Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns id, amount.
        """
        data = self._request("GET", f"/v1/orders/{_path_seg(id)}", None, None, True, None, None, max_retries, timeout, idempotency_key)
        return data

    def products_list(self, query: Optional[dict[str, object]] = None, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> ListProducts:
        """products.list
        
        Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns items, pagination, id, name, max_page.
        """
        data = self._request("GET", f"/v1/products/", None, query, True, None, None, max_retries, timeout, idempotency_key)
        return data

    def products_create(self, body: dict[str, object], max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> Product:
        """products.create
        
        Create writes a new product and returns it. Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns id, name.
        """
        data = self._request("POST", f"/v1/products/", body, None, False, None, None, max_retries, timeout, idempotency_key)
        return data

    def products_get(self, id: str, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> Product:
        """products.get
        
        Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns id, name.
        """
        data = self._request("GET", f"/v1/products/{_path_seg(id)}", None, None, True, None, None, max_retries, timeout, idempotency_key)
        return data

    def paginate_checkouts_list(self, query: Optional[dict[str, object]] = None):
        q = dict(query or {})
        page_no = 1
        limit = q.get("limit", 100)
        while True:
            page = self.checkouts_list({**q, "page": page_no, "limit": limit})
            rows = page.get("items", []) if isinstance(page, dict) else []
            yield from rows
            if len(rows) < int(limit):
                break
            page_no += 1

    def list_all_checkouts_list(self, query: Optional[dict[str, object]] = None):
        yield from self.paginate_checkouts_list(query)

    def paginate_customers_list(self, query: Optional[dict[str, object]] = None):
        q = dict(query or {})
        page_no = 1
        limit = q.get("limit", 100)
        while True:
            page = self.customers_list({**q, "page": page_no, "limit": limit})
            rows = page.get("items", []) if isinstance(page, dict) else []
            yield from rows
            if len(rows) < int(limit):
                break
            page_no += 1

    def list_all_customers_list(self, query: Optional[dict[str, object]] = None):
        yield from self.paginate_customers_list(query)

    def paginate_orders_list(self, query: Optional[dict[str, object]] = None):
        q = dict(query or {})
        page_no = 1
        limit = q.get("limit", 100)
        while True:
            page = self.orders_list({**q, "page": page_no, "limit": limit})
            rows = page.get("items", []) if isinstance(page, dict) else []
            yield from rows
            if len(rows) < int(limit):
                break
            page_no += 1

    def list_all_orders_list(self, query: Optional[dict[str, object]] = None):
        yield from self.paginate_orders_list(query)

    def paginate_products_list(self, query: Optional[dict[str, object]] = None):
        q = dict(query or {})
        page_no = 1
        limit = q.get("limit", 100)
        while True:
            page = self.products_list({**q, "page": page_no, "limit": limit})
            rows = page.get("items", []) if isinstance(page, dict) else []
            yield from rows
            if len(rows) < int(limit):
                break
            page_no += 1

    def list_all_products_list(self, query: Optional[dict[str, object]] = None):
        yield from self.paginate_products_list(query)


class AsyncPolarSliceClient:
    def __init__(self, base_url: str, token: Optional[str] = None, max_retries: Optional[int] = None, timeout: Optional[float] = None) -> None:
        self.base_url = base_url.rstrip("/")
        self.token = token if token is not None else os.environ.get("LOCKSTEP_TOKEN")
        self.max_retries = max_retries
        self.timeout = 80.0 if timeout is None else timeout
        self.last_request = None
        self.last_response = None
        self.checkouts = SimpleNamespace(
            list=self.checkouts_list,
            create=self.checkouts_create,
            paginate=self.paginate_checkouts_list,
            list_all=self.list_all_checkouts_list
        )
        self.customers = SimpleNamespace(
            list=self.customers_list,
            create=self.customers_create,
            get=self.customers_get,
            update=self.customers_update,
            delete=self.customers_delete,
            paginate=self.paginate_customers_list,
            list_all=self.list_all_customers_list
        )
        self.health = SimpleNamespace(
            get=self.health
        )
        self.orders = SimpleNamespace(
            list=self.orders_list,
            get=self.orders_get,
            paginate=self.paginate_orders_list,
            list_all=self.list_all_orders_list
        )
        self.products = SimpleNamespace(
            list=self.products_list,
            create=self.products_create,
            get=self.products_get,
            paginate=self.paginate_products_list,
            list_all=self.list_all_products_list
        )

    async def _arequest(self, method: str, path: str, body: Optional[dict[str, object]] = None, query: Optional[dict[str, object]] = None, retry: bool = False, extra_headers: Optional[dict[str, object]] = None, extra_cookies: Optional[dict[str, object]] = None, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> Any:
        import httpx
        url = self.base_url + path
        if query:
            encoded = urlencode({key: value for key, value in query.items() if value is not None})
            if encoded:
                url = url + ("&" if "?" in url else "?") + encoded
        headers = {"accept": "application/json", "user-agent": "lockstep-generated/0.1"}
        if self.token:
            headers["authorization"] = f"Bearer {self.token}"
        data = None
        if method not in ("GET", "HEAD") and body is not None:
            headers["content-type"] = "application/json"
            data = json.dumps(body).encode()
        if extra_headers:
            for key, value in extra_headers.items():
                if value is not None:
                    headers[str(key)] = str(value)
        if extra_cookies:
            cookie = "; ".join(f"{key}={value}" for key, value in extra_cookies.items() if value is not None)
            if cookie:
                headers["cookie"] = cookie
        unsafe = method != "GET"
        retries = max_retries if max_retries is not None else (self.max_retries if self.max_retries is not None else (2 if (retry or unsafe) else 0))
        if unsafe and (retries > 0 or idempotency_key):
            headers["idempotency-key"] = idempotency_key or headers.get("idempotency-key") or str(uuid.uuid4())
        self.last_request = {"method": method, "url": url, "headers": headers, "body": body}
        timeout_s = self.timeout if timeout is None else timeout
        last: Optional[ApiError] = None
        timeout_cfg = httpx.Timeout(timeout_s)
        async with httpx.AsyncClient(timeout=timeout_cfg, follow_redirects=True) as session:
            for attempt in range(retries + 1):
                try:
                    response = await session.request(method, url, content=data, headers=headers)
                    request_id = response.headers.get("X-Request-Id") or response.headers.get("x-request-id")
                    self.last_response = {"status": int(response.status_code), "headers": dict(response.headers.items()), "request_id": request_id}
                    if response.status_code >= 400:
                        raw_error = response.content
                        parsed: object
                        try:
                            parsed = json.loads(raw_error.decode()) if raw_error else None
                        except Exception:
                            parsed = raw_error.decode() if raw_error else None
                        last = _error_from_status(response.status_code, parsed, request_id, response.headers)
                        retryable = retry or unsafe
                        if not retryable or (response.status_code != 429 and response.status_code < 500) or attempt >= retries:
                            raise last
                        await asyncio.sleep(_retry_delay(attempt, response.headers))
                        continue
                    raw = response.content
                    if not raw:
                        return {}
                    return json.loads(raw.decode())
                except httpx.TimeoutException as error:
                    raise TimeoutError(0, {"error": "timeout"}) from error
        raise last if last else ApiError(0)

    async def checkouts_list(self, query: Optional[dict[str, object]] = None, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> dict[str, object]:
        """checkouts.list
        
        Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns items, id, status.
        """
        data = await self._arequest("GET", f"/v1/checkouts/", None, query, True, None, None, max_retries, timeout, idempotency_key)
        return data

    async def checkouts_create(self, body: dict[str, object], max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> Checkout:
        """checkouts.create
        
        Create writes a new checkout and returns it. Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns id, status.
        """
        data = await self._arequest("POST", f"/v1/checkouts/", body, None, False, None, None, max_retries, timeout, idempotency_key)
        return data

    async def customers_list(self, query: Optional[dict[str, object]] = None, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> ListCustomers:
        """customers.list
        
        Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns items, pagination, id, email, name, total_count, max_page.
        """
        data = await self._arequest("GET", f"/v1/customers/", None, query, True, None, None, max_retries, timeout, idempotency_key)
        return data

    async def customers_create(self, body: dict[str, object], max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> Customer:
        """customers.create
        
        Create writes a new customer and returns it. Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns id, email, name.
        """
        data = await self._arequest("POST", f"/v1/customers/", body, None, False, None, None, max_retries, timeout, idempotency_key)
        return data

    async def customers_get(self, id: str, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> Customer:
        """customers.get
        
        Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns id, email, name.
        """
        data = await self._arequest("GET", f"/v1/customers/{_path_seg(id)}", None, None, True, None, None, max_retries, timeout, idempotency_key)
        return data

    async def customers_update(self, id: str, body: dict[str, object], max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> Customer:
        """customers.update
        
        Update changes the customer and returns it. Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns id, email, name.
        """
        data = await self._arequest("PATCH", f"/v1/customers/{_path_seg(id)}", body, None, False, None, None, max_retries, timeout, idempotency_key)
        return data

    async def customers_delete(self, id: str, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> dict[str, object]:
        """customers.delete
        
        Delete removes the customer. Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: The operation response.
        """
        data = await self._arequest("DELETE", f"/v1/customers/{_path_seg(id)}", None, None, True, None, None, max_retries, timeout, idempotency_key)
        return data

    async def health(self, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> dict[str, object]:
        """health.action
        
        Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns ok.
        """
        data = await self._arequest("GET", f"/v1/health", None, None, True, None, None, max_retries, timeout, idempotency_key)
        return data

    async def orders_list(self, query: Optional[dict[str, object]] = None, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> dict[str, object]:
        """orders.list
        
        Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns items, id, amount.
        """
        data = await self._arequest("GET", f"/v1/orders/", None, query, True, None, None, max_retries, timeout, idempotency_key)
        return data

    async def orders_get(self, id: str, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> Order:
        """orders.get
        
        Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns id, amount.
        """
        data = await self._arequest("GET", f"/v1/orders/{_path_seg(id)}", None, None, True, None, None, max_retries, timeout, idempotency_key)
        return data

    async def products_list(self, query: Optional[dict[str, object]] = None, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> ListProducts:
        """products.list
        
        Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns items, pagination, id, name, max_page.
        """
        data = await self._arequest("GET", f"/v1/products/", None, query, True, None, None, max_retries, timeout, idempotency_key)
        return data

    async def products_create(self, body: dict[str, object], max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> Product:
        """products.create
        
        Create writes a new product and returns it. Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns id, name.
        """
        data = await self._arequest("POST", f"/v1/products/", body, None, False, None, None, max_retries, timeout, idempotency_key)
        return data

    async def products_get(self, id: str, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> Product:
        """products.get
        
        Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns id, name.
        """
        data = await self._arequest("GET", f"/v1/products/{_path_seg(id)}", None, None, True, None, None, max_retries, timeout, idempotency_key)
        return data

    async def paginate_checkouts_list(self, query: Optional[dict[str, object]] = None):
        q = dict(query or {})
        page_no = 1
        limit = q.get("limit", 100)
        while True:
            page = await self.checkouts_list({**q, "page": page_no, "limit": limit})
            rows = page.get("items", []) if isinstance(page, dict) else []
            for row in rows:
                yield row
            if len(rows) < int(limit):
                break
            page_no += 1

    async def list_all_checkouts_list(self, query: Optional[dict[str, object]] = None):
        async for row in self.paginate_checkouts_list(query):
            yield row

    async def paginate_customers_list(self, query: Optional[dict[str, object]] = None):
        q = dict(query or {})
        page_no = 1
        limit = q.get("limit", 100)
        while True:
            page = await self.customers_list({**q, "page": page_no, "limit": limit})
            rows = page.get("items", []) if isinstance(page, dict) else []
            for row in rows:
                yield row
            if len(rows) < int(limit):
                break
            page_no += 1

    async def list_all_customers_list(self, query: Optional[dict[str, object]] = None):
        async for row in self.paginate_customers_list(query):
            yield row

    async def paginate_orders_list(self, query: Optional[dict[str, object]] = None):
        q = dict(query or {})
        page_no = 1
        limit = q.get("limit", 100)
        while True:
            page = await self.orders_list({**q, "page": page_no, "limit": limit})
            rows = page.get("items", []) if isinstance(page, dict) else []
            for row in rows:
                yield row
            if len(rows) < int(limit):
                break
            page_no += 1

    async def list_all_orders_list(self, query: Optional[dict[str, object]] = None):
        async for row in self.paginate_orders_list(query):
            yield row

    async def paginate_products_list(self, query: Optional[dict[str, object]] = None):
        q = dict(query or {})
        page_no = 1
        limit = q.get("limit", 100)
        while True:
            page = await self.products_list({**q, "page": page_no, "limit": limit})
            rows = page.get("items", []) if isinstance(page, dict) else []
            for row in rows:
                yield row
            if len(rows) < int(limit):
                break
            page_no += 1

    async def list_all_products_list(self, query: Optional[dict[str, object]] = None):
        async for row in self.paginate_products_list(query):
            yield row

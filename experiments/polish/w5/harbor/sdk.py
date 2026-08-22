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

__doc__ = "Generated HTTP client. Sync is the default import. AsyncHarborClient is the async client. Both share these types."

def _path_seg(value: object) -> str:
    return _urlquote(str(value), safe="-_.!~*'()/")

class Customer(TypedDict):
    id: str
    email: str
    name: str
    phone: NotRequired[Optional[str]]
    created_at: str

class Error(TypedDict):
    error: str

class Health(TypedDict):
    ok: bool
    version: str

class LineItem(TypedDict):
    id: str
    order_id: str
    sku: str
    quantity: int

class NewCustomer(TypedDict):
    email: str
    name: str
    phone: NotRequired[Optional[str]]

class NewLineItem(TypedDict):
    sku: str
    quantity: int

class NewOrder(TypedDict):
    customer_id: str
    status: NotRequired[Literal["draft", "paid", "shipped", "cancelled"]]

class NewShipment(TypedDict):
    order_id: str
    carrier: str

class Order(TypedDict):
    id: str
    customer_id: str
    status: Literal["draft", "paid", "shipped", "cancelled"]
    total: int
    created_at: str

class Shipment(TypedDict):
    id: str
    order_id: str
    carrier: str
    tracking: str
    created_at: str

class OrderPage(TypedDict):
    data: list[Order]
    next_cursor: NotRequired[Optional[str]]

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


class HarborClient:
    def __init__(self, base_url: str, token: Optional[str] = None, max_retries: Optional[int] = None, timeout: Optional[float] = None) -> None:
        self.base_url = base_url.rstrip("/")
        self.token = token if token is not None else os.environ.get("LOCKSTEP_TOKEN")
        self.max_retries = max_retries
        self.timeout = 80.0 if timeout is None else timeout
        self.last_request = None
        self.last_response = None
        self.customers = SimpleNamespace(
            list=self.listCustomers,
            create=self.createCustomer,
            get=self.getCustomer,
            update=self.updateCustomer,
            paginate=self.paginate_customers,
            list_all=self.list_all_customers
        )
        self.health = SimpleNamespace(
            get=self.getHealth
        )
        self.orders = SimpleNamespace(
            list=self.listOrders,
            create=self.createOrder,
            get=self.getOrder,
            items=self.addOrderItem,
            paginate=self.paginate_orders,
            list_all=self.list_all_orders
        )
        self.ordersItems = SimpleNamespace(
            list=self.listOrderItems
        )
        self.shipments = SimpleNamespace(
            create=self.createShipment,
            get=self.getShipment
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

    def listCustomers(self, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> list[Customer]:
        """List customers
        
        Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns id, email, name, phone, created_at.
        """
        data = self._request("GET", f"/v1/customers", None, None, True, None, None, max_retries, timeout, idempotency_key)
        return data

    def createCustomer(self, body: NewCustomer, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> Customer:
        """Create a customer
        
        Create writes a new customer and returns it. Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns id, email, name, phone, created_at.
        """
        data = self._request("POST", f"/v1/customers", body, None, False, None, None, max_retries, timeout, idempotency_key)
        return data

    def getCustomer(self, id: str, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> Customer:
        """Fetch a customer
        
        Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns id, email, name, phone, created_at.
        """
        data = self._request("GET", f"/v1/customers/{_path_seg(id)}", None, None, True, None, None, max_retries, timeout, idempotency_key)
        return data

    def updateCustomer(self, id: str, body: NewCustomer, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> Customer:
        """Update a customer
        
        Update changes the customer and returns it. Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns id, email, name, phone, created_at.
        """
        data = self._request("PATCH", f"/v1/customers/{_path_seg(id)}", body, None, False, None, None, max_retries, timeout, idempotency_key)
        return data

    def getHealth(self, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> Health:
        """Liveness
        
        Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns ok, version.
        """
        data = self._request("GET", f"/v1/health", None, None, True, None, None, max_retries, timeout, idempotency_key)
        return data

    def listOrders(self, query: Optional[dict[str, object]] = None, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> OrderPage:
        """List orders
        
        Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns data, next_cursor, id, customer_id, status, total, created_at.
        """
        data = self._request("GET", f"/v1/orders", None, query, True, None, None, max_retries, timeout, idempotency_key)
        return data

    def createOrder(self, body: NewOrder, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> Order:
        """Create an order
        
        Create writes a new order and returns it. Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns id, customer_id, status, total, created_at.
        """
        data = self._request("POST", f"/v1/orders", body, None, False, None, None, max_retries, timeout, idempotency_key)
        return data

    def getOrder(self, id: str, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> Order:
        """Fetch an order
        
        Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns id, customer_id, status, total, created_at.
        """
        data = self._request("GET", f"/v1/orders/{_path_seg(id)}", None, None, True, None, None, max_retries, timeout, idempotency_key)
        return data

    def listOrderItems(self, id: str, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> list[LineItem]:
        """List line items
        
        Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns id, order_id, sku, quantity.
        """
        data = self._request("GET", f"/v1/orders/{_path_seg(id)}/items", None, None, True, None, None, max_retries, timeout, idempotency_key)
        return data

    def addOrderItem(self, id: str, body: NewLineItem, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> LineItem:
        """Add a line item
        
        Create writes a new order and returns it. Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns id, order_id, sku, quantity.
        """
        data = self._request("POST", f"/v1/orders/{_path_seg(id)}/items", body, None, False, None, None, max_retries, timeout, idempotency_key)
        return data

    def createShipment(self, body: NewShipment, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> Shipment:
        """Create a shipment
        
        Create writes a new shipment and returns it. Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns id, order_id, carrier, tracking, created_at.
        """
        data = self._request("POST", f"/v1/shipments", body, None, False, None, None, max_retries, timeout, idempotency_key)
        return data

    def getShipment(self, id: str, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> Shipment:
        """Fetch a shipment
        
        Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns id, order_id, carrier, tracking, created_at.
        """
        data = self._request("GET", f"/v1/shipments/{_path_seg(id)}", None, None, True, None, None, max_retries, timeout, idempotency_key)
        return data

    def paginate_customers(self):
        page = self.listCustomers()
        rows = page if isinstance(page, list) else []
        yield from rows

    def list_all_customers(self):
        yield from self.paginate_customers()

    def paginate_orders(self, query: Optional[dict[str, object]] = None):
        q = dict(query or {})
        cursor = q.get("cursor")
        limit = q.get("limit", 100)
        while True:
            page = self.listOrders({**q, "cursor": cursor, "limit": limit})
            rows = page.get("data", []) if isinstance(page, dict) else []
            yield from rows
            nxt = (page.get("next_cursor") or page.get("cursor")) if isinstance(page, dict) else None
            if not nxt or not rows:
                break
            cursor = nxt

    def list_all_orders(self, query: Optional[dict[str, object]] = None):
        yield from self.paginate_orders(query)


class AsyncHarborClient:
    def __init__(self, base_url: str, token: Optional[str] = None, max_retries: Optional[int] = None, timeout: Optional[float] = None) -> None:
        self.base_url = base_url.rstrip("/")
        self.token = token if token is not None else os.environ.get("LOCKSTEP_TOKEN")
        self.max_retries = max_retries
        self.timeout = 80.0 if timeout is None else timeout
        self.last_request = None
        self.last_response = None
        self.customers = SimpleNamespace(
            list=self.listCustomers,
            create=self.createCustomer,
            get=self.getCustomer,
            update=self.updateCustomer,
            paginate=self.paginate_customers,
            list_all=self.list_all_customers
        )
        self.health = SimpleNamespace(
            get=self.getHealth
        )
        self.orders = SimpleNamespace(
            list=self.listOrders,
            create=self.createOrder,
            get=self.getOrder,
            items=self.addOrderItem,
            paginate=self.paginate_orders,
            list_all=self.list_all_orders
        )
        self.ordersItems = SimpleNamespace(
            list=self.listOrderItems
        )
        self.shipments = SimpleNamespace(
            create=self.createShipment,
            get=self.getShipment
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

    async def listCustomers(self, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> list[Customer]:
        """List customers
        
        Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns id, email, name, phone, created_at.
        """
        data = await self._arequest("GET", f"/v1/customers", None, None, True, None, None, max_retries, timeout, idempotency_key)
        return data

    async def createCustomer(self, body: NewCustomer, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> Customer:
        """Create a customer
        
        Create writes a new customer and returns it. Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns id, email, name, phone, created_at.
        """
        data = await self._arequest("POST", f"/v1/customers", body, None, False, None, None, max_retries, timeout, idempotency_key)
        return data

    async def getCustomer(self, id: str, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> Customer:
        """Fetch a customer
        
        Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns id, email, name, phone, created_at.
        """
        data = await self._arequest("GET", f"/v1/customers/{_path_seg(id)}", None, None, True, None, None, max_retries, timeout, idempotency_key)
        return data

    async def updateCustomer(self, id: str, body: NewCustomer, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> Customer:
        """Update a customer
        
        Update changes the customer and returns it. Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns id, email, name, phone, created_at.
        """
        data = await self._arequest("PATCH", f"/v1/customers/{_path_seg(id)}", body, None, False, None, None, max_retries, timeout, idempotency_key)
        return data

    async def getHealth(self, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> Health:
        """Liveness
        
        Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns ok, version.
        """
        data = await self._arequest("GET", f"/v1/health", None, None, True, None, None, max_retries, timeout, idempotency_key)
        return data

    async def listOrders(self, query: Optional[dict[str, object]] = None, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> OrderPage:
        """List orders
        
        Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns data, next_cursor, id, customer_id, status, total, created_at.
        """
        data = await self._arequest("GET", f"/v1/orders", None, query, True, None, None, max_retries, timeout, idempotency_key)
        return data

    async def createOrder(self, body: NewOrder, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> Order:
        """Create an order
        
        Create writes a new order and returns it. Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns id, customer_id, status, total, created_at.
        """
        data = await self._arequest("POST", f"/v1/orders", body, None, False, None, None, max_retries, timeout, idempotency_key)
        return data

    async def getOrder(self, id: str, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> Order:
        """Fetch an order
        
        Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns id, customer_id, status, total, created_at.
        """
        data = await self._arequest("GET", f"/v1/orders/{_path_seg(id)}", None, None, True, None, None, max_retries, timeout, idempotency_key)
        return data

    async def listOrderItems(self, id: str, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> list[LineItem]:
        """List line items
        
        Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns id, order_id, sku, quantity.
        """
        data = await self._arequest("GET", f"/v1/orders/{_path_seg(id)}/items", None, None, True, None, None, max_retries, timeout, idempotency_key)
        return data

    async def addOrderItem(self, id: str, body: NewLineItem, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> LineItem:
        """Add a line item
        
        Create writes a new order and returns it. Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns id, order_id, sku, quantity.
        """
        data = await self._arequest("POST", f"/v1/orders/{_path_seg(id)}/items", body, None, False, None, None, max_retries, timeout, idempotency_key)
        return data

    async def createShipment(self, body: NewShipment, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> Shipment:
        """Create a shipment
        
        Create writes a new shipment and returns it. Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns id, order_id, carrier, tracking, created_at.
        """
        data = await self._arequest("POST", f"/v1/shipments", body, None, False, None, None, max_retries, timeout, idempotency_key)
        return data

    async def getShipment(self, id: str, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None) -> Shipment:
        """Fetch a shipment
        
        Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
        
        Returns: Returns id, order_id, carrier, tracking, created_at.
        """
        data = await self._arequest("GET", f"/v1/shipments/{_path_seg(id)}", None, None, True, None, None, max_retries, timeout, idempotency_key)
        return data

    async def paginate_customers(self):
        page = await self.listCustomers()
        rows = page if isinstance(page, list) else []
        for row in rows:
            yield row

    async def list_all_customers(self):
        async for row in self.paginate_customers():
            yield row

    async def paginate_orders(self, query: Optional[dict[str, object]] = None):
        q = dict(query or {})
        cursor = q.get("cursor")
        limit = q.get("limit", 100)
        while True:
            page = await self.listOrders({**q, "cursor": cursor, "limit": limit})
            rows = page.get("data", []) if isinstance(page, dict) else []
            for row in rows:
                yield row
            nxt = (page.get("next_cursor") or page.get("cursor")) if isinstance(page, dict) else None
            if not nxt or not rows:
                break
            cursor = nxt

    async def list_all_orders(self, query: Optional[dict[str, object]] = None):
        async for row in self.paginate_orders(query):
            yield row

"""A v1 caller of the native Acme Python SDK (surface-v2). Each line touches one labeled change."""
from typing import Optional

from acme import AcmeClient


def main() -> None:
    c = AcmeClient(base_url="http://localhost")
    page = c.widgets.list(limit=10, status="archived", q="x", offset=5).first_page()  # T05 T06 T07 T08
    for row in c.widgets.paginate():  # T05
        print(row)
        break
    w = c.widgets.create(name="n", color="green", size=1, description="d", tags=["a"])  # T10 T11 T12 T26 T34 T37
    created: str = w.created_at  # T19
    price: Optional[int] = w.price  # T15
    desc: Optional[str] = w.description  # T16
    legacy: Optional[str] = w.legacy_code  # T14a
    print(created, price, desc, legacy, w.state == "deleted")  # T21
    c.widgets.get("id", x_request_id="r")  # T09
    c.widgets.get("id")  # T09
    c.widgets.update("id", description="d")  # T36
    c.widgets.delete("id")  # T28
    c.widgets.events.list("id")  # T23 T29
    c.payments.create(amount=5, currency="EUR", method={"iban": "x"})  # T22 T25
    u = c.users.get(user_id="u1")  # T03 T27
    lc: Optional[str] = u.legacy_code  # T14b
    c.reports.list()  # T04
    c.legacy.export()  # T01
    c.notes.create(text="t")  # T40
    print(page, lc)

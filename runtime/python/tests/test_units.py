"""Pure parts with no socket: models, credentials, errors, retry policy and webhooks."""

from __future__ import annotations

import copy
import pickle
from typing import List, Optional, Union

import pytest
from pydantic import Field
from typing_extensions import Literal

from lockstep_runtime import BaseModel, NotFoundError, ValidationError, construct_type, sign_webhook, validate_type, verify_webhook
from lockstep_runtime._auth import Credentials, option_name, placed
from lockstep_runtime._retry import RetryBudget, mint_key, replayable, retry_delay_ms, status_retryable
from lockstep_runtime._webhooks import WebhookVerificationError

from .helpers import constants, op


class Card(BaseModel):
    type: Literal["card"]
    last4: str


class Bank(BaseModel):
    type: Literal["bank"]
    iban: str


class Customer(BaseModel):
    id: str
    status: Union[Literal["active", "closed"], str]
    method: Optional[Union[Card, Bank]] = None
    tags: List[str] = Field(default_factory=lambda: [])


def test_lenient_construct_keeps_unknown_fields_enum_values_and_misfit_values() -> None:
    built = construct_type({"id": "c1", "status": "paused", "method": {"type": "bank", "iban": "X"}, "tags": "not-a-list", "later": 1}, Customer)
    assert isinstance(built, Customer)
    assert built.status == "paused" and isinstance(built.method, Bank) and built.tags == "not-a-list"  # pyright: ignore[reportUnnecessaryComparison]
    assert built.to_dict()["later"] == 1
    assert construct_type([{"id": "a", "status": "active"}], List[Customer])[0].id == "a"  # type: ignore[index]


def test_strict_validation_raises_the_validation_kind() -> None:
    with pytest.raises(ValidationError):
        validate_type({"id": None, "status": "active"}, Customer)
    assert validate_type({"id": "x", "status": "active"}, Customer).id == "x"  # type: ignore[attr-defined]


def test_repr_is_cut_and_the_model_round_trips_to_json() -> None:
    big = Customer.model_construct(id="x" * 5000, status="active")
    assert len(repr(big)) <= 1024
    assert Customer.model_construct(id="a", status="active").to_json() == '{"id": "a", "status": "active"}'


def test_credentials_take_the_scheme_keyword_then_api_key_then_the_environment() -> None:
    kit = constants(
        authSchemes=[{"id": "bearer", "env": "HARBOR_API_KEY", "placement": "bearer"}, {"id": "tenantKey", "env": "HARBOR_TENANT", "placement": {"header": "X-Tenant"}}, {"id": "basicAuth", "env": "HARBOR_BASIC", "placement": "basic"}],
        defaultAuth=[["basicAuth"], ["bearer", "tenantKey"]],
    )
    assert option_name("tenantKey") == "tenant_key" and option_name("api-key") == "api_key"
    credentials = Credentials(kit, {"api_key": "sk"}, {"HARBOR_TENANT": "t1"})
    plan = credentials.plan(op())
    assert [(item.kind, item.name, item.source) for item in plan] == [("bearer", "", "sk"), ("header", "X-Tenant", "t1")]
    assert placed(plan[1], "t1") == ({"x-tenant": "t1"}, [])
    basic = Credentials(kit, {"username": "u", "password": "p"}, {})
    assert placed(basic.plan(op())[0], ("u", "p"))[0] == {"authorization": "Basic dTpw"}
    assert Credentials(kit, {}, {}).plan(op(auth="none")) == []


def test_errors_survive_copy_and_pickle() -> None:
    error = NotFoundError("404 missing: gone", status=404, code="missing", request_id="r")
    for clone in (copy.copy(error), pickle.loads(pickle.dumps(error))):
        assert isinstance(clone, NotFoundError) and clone.code == "missing" and str(clone) == "404 missing: gone"


def test_retry_policy_from_the_contract() -> None:
    policy = constants().contract.retry
    assert status_retryable(429, {}, policy) and status_retryable(503, {}, policy) and not status_retryable(404, {}, policy)
    assert status_retryable(400, {"X-Should-Retry": "true"}, policy) and not status_retryable(503, {"x-should-retry": "false"}, policy)
    assert retry_delay_ms(0, {}, policy, rand=lambda: 0.0) == policy.initial_delay_ms
    assert retry_delay_ms(9, {"retry-after": "600"}, policy) == policy.retry_after_cap_ms
    assert replayable("safe", False) and replayable("never", True) and not replayable("with-key", False)
    assert mint_key("harbor-retry-").startswith("harbor-retry-") and len(mint_key("p-")) == 38
    budget = RetryBudget(policy)
    assert sum(budget.take() for _ in range(policy.budget_max_retries + 5)) == policy.budget_max_retries


def test_standard_webhooks_verify_and_report_why() -> None:
    secret = "whsec_" + "dGVzdC1rZXktMDEyMzQ1Njc4OWFiY2RlZg=="
    signature = sign_webhook(payload='{"a":1}', webhook_id="m1", timestamp=1000, secret=secret)
    headers = {"webhook-id": "m1", "webhook-timestamp": "1000", "webhook-signature": "v1,AAAA " + signature}
    assert verify_webhook(payload='{"a":1}', headers=headers, secret=secret, now=1100) == {"a": 1}
    for changed, reason in ((dict(headers, **{"webhook-timestamp": "1"}), "timestamp"), ({"webhook-id": "m1"}, "missing-header"), (dict(headers, **{"webhook-id": "m2"}), "signature")):
        with pytest.raises(WebhookVerificationError) as caught:
            verify_webhook(payload='{"a":1}', headers=changed, secret=secret, now=1100)
        assert caught.value.reason == reason


def test_the_log_level_comes_from_the_option_else_the_kit_variable() -> None:
    import logging

    from lockstep_runtime._log import kit_logger

    kit = constants()
    assert kit_logger(kit, None, {"HARBOR_LOG": "debug"}).level == logging.DEBUG
    assert kit_logger(kit, "warn", {"HARBOR_LOG": "debug"}).level == logging.WARNING
    with pytest.raises(ValueError):
        kit_logger(kit, "loud", {})
    logging.getLogger(kit.slug).handlers.clear()

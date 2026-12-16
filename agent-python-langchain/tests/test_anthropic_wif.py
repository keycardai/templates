"""Guards on the two model authentication paths."""

from __future__ import annotations

import asyncio
import json
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from typing import Any

import httpx2
import pytest
from langchain_anthropic import ChatAnthropic

from calendar_agent.anthropic_wif import (
    WIF_ENV_VARS,
    build_model,
    identity_token_provider,
    wif_settings,
)

MockAnthropicHTTP = Callable[[Callable[[httpx2.Request], httpx2.Response]], None]


class FakeMiddleware:
    """A stand-in for KeycardGrantMiddleware that mints numbered tokens."""

    def __init__(self) -> None:
        self.grants: list[list[str]] = []

    @contextmanager
    def grant(self, identity: Any, *, resources: list[str]) -> Iterator[Any]:
        self.grants.append(resources)
        issued = f"zone-token-{len(self.grants)}"

        class Token:
            access_token = issued

        class Access:
            def access(self, resource: str) -> Token:
                return Token()

        yield Access()


@pytest.fixture
def wif_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ANTHROPIC_FEDERATION_RULE_ID", "fedrule_test")
    monkeypatch.setenv(
        "ANTHROPIC_ORGANIZATION_ID", "11111111-2222-3333-4444-555555555555"
    )
    monkeypatch.setenv("ANTHROPIC_SERVICE_ACCOUNT_ID", "svcacct_test")
    monkeypatch.setenv("ANTHROPIC_WORKSPACE_ID", "wrkspc_test")


@pytest.fixture
def mock_anthropic_http(monkeypatch: pytest.MonkeyPatch) -> MockAnthropicHTTP:
    monkeypatch.setenv("ANTHROPIC_API_URL", "https://api.anthropic.com")
    for name in ("ANTHROPIC_CUSTOM_HEADERS", "LANGSMITH_GATEWAY", "LANGSMITH_TRACING"):
        monkeypatch.delenv(name, raising=False)

    def install(handler: Callable[[httpx2.Request], httpx2.Response]) -> None:
        transport = httpx2.MockTransport(handler)

        def send(
            _transport: httpx2.HTTPTransport, request: httpx2.Request
        ) -> httpx2.Response:
            return transport.handle_request(request)

        async def asend(
            _transport: httpx2.AsyncHTTPTransport, request: httpx2.Request
        ) -> httpx2.Response:
            return await transport.handle_async_request(request)

        monkeypatch.setattr(httpx2.HTTPTransport, "handle_request", send)
        monkeypatch.setattr(httpx2.AsyncHTTPTransport, "handle_async_request", asend)

    return install


def message_response(request: httpx2.Request) -> httpx2.Response:
    assert request.url.path == "/v1/messages"
    payload = json.loads(request.content)
    assert payload["model"] == "claude-opus-5"
    assert payload["max_tokens"] == 64
    return httpx2.Response(
        200,
        json={
            "id": "msg_test",
            "type": "message",
            "role": "assistant",
            "model": payload["model"],
            "content": [{"type": "text", "text": "Hello"}],
            "stop_reason": "end_turn",
            "stop_sequence": None,
            "usage": {"input_tokens": 1, "output_tokens": 1},
        },
    )


def test_wif_settings_requires_all_four(
    wif_env: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert wif_settings() == {
        "federation_rule_id": "fedrule_test",
        "organization_id": "11111111-2222-3333-4444-555555555555",
        "service_account_id": "svcacct_test",
        "workspace_id": "wrkspc_test",
    }
    for name in WIF_ENV_VARS:
        monkeypatch.delenv(name)
        assert wif_settings() is None
        monkeypatch.setenv(name, "set-again")


def test_api_key_path_without_wif_env(
    monkeypatch: pytest.MonkeyPatch, mock_anthropic_http: MockAnthropicHTTP
) -> None:
    for name in WIF_ENV_VARS:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("ANTHROPIC_API_KEY", "test-placeholder-never-called")

    def handle(request: httpx2.Request) -> httpx2.Response:
        assert (
            request.headers["authorization"] == "Bearer test-placeholder-never-called"
        )
        return message_response(request)

    mock_anthropic_http(handle)
    keycard = FakeMiddleware()
    model = build_model(keycard, model="claude-opus-5", max_tokens=64)

    assert type(model) is ChatAnthropic
    assert model.invoke("Hello").content == "Hello"
    assert keycard.grants == []


@pytest.mark.parametrize("use_async", [False, True], ids=["sync", "async"])
def test_wif_path_authenticates_and_refreshes(
    wif_env: None,
    monkeypatch: pytest.MonkeyPatch,
    mock_anthropic_http: MockAnthropicHTTP,
    use_async: bool,
) -> None:
    ambient_key = "unused-test-key"
    monkeypatch.setenv("ANTHROPIC_API_KEY", ambient_key)
    keycard = FakeMiddleware()
    assertions: list[str] = []
    authorizations: list[str] = []

    def handle(request: httpx2.Request) -> httpx2.Response:
        assert all(ambient_key not in value for value in request.headers.values()), (
            f"Ambient API key leaked on {request.url.path}"
        )
        assert "x-api-key" not in request.headers
        if request.url.path == "/v1/oauth/token":
            payload = json.loads(request.content)
            assertions.append(payload["assertion"])
            assert payload["federation_rule_id"] == "fedrule_test"
            assert payload["organization_id"] == "11111111-2222-3333-4444-555555555555"
            assert payload["service_account_id"] == "svcacct_test"
            assert payload["workspace_id"] == "wrkspc_test"
            return httpx2.Response(
                200,
                json={
                    "access_token": f"anthropic-token-{len(assertions)}",
                    "expires_in": 0 if len(assertions) == 1 else 3600,
                },
            )
        authorizations.append(request.headers["authorization"])
        return message_response(request)

    mock_anthropic_http(handle)
    model = build_model(keycard, model="claude-opus-5", max_tokens=64)
    assert keycard.grants == []

    async def invoke_async() -> None:
        for _ in range(3):
            assert (await model.ainvoke("Hello")).content == "Hello"

    if use_async:
        asyncio.run(invoke_async())
    else:
        for _ in range(3):
            assert model.invoke("Hello").content == "Hello"

    assert assertions == ["zone-token-1", "zone-token-2"]
    assert authorizations == [
        "Bearer anthropic-token-1",
        "Bearer anthropic-token-2",
        "Bearer anthropic-token-2",
    ]
    assert keycard.grants == [["https://api.anthropic.com"]] * 2
    assert type(model) is ChatAnthropic


def test_identity_token_provider_grants_per_call(wif_env: None) -> None:
    """A fresh Keycard token per exchange, because zone tokens are single use."""
    keycard = FakeMiddleware()

    provider = identity_token_provider(keycard)

    assert provider() == "zone-token-1"
    assert provider() == "zone-token-2"
    assert keycard.grants == [["https://api.anthropic.com"]] * 2

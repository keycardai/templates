"""Model access for the agent: Keycard-brokered Anthropic, or an API key.

Two paths, selected by environment:

- Workload identity federation, when `ANTHROPIC_FEDERATION_RULE_ID`,
  `ANTHROPIC_ORGANIZATION_ID`, `ANTHROPIC_SERVICE_ACCOUNT_ID` and
  `ANTHROPIC_WORKSPACE_ID` are all set. Keycard mints a short-lived zone token
  for the agent's own identity, `anthropic.Anthropic` exchanges it for an
  Anthropic access token, and no model key exists anywhere in the deployment.
- `ANTHROPIC_API_KEY`, when any of those four is missing.

The Anthropic resource identifier is `https://api.anthropic.com`, overridable
with `ANTHROPIC_RESOURCE` for a non-default deployment.
"""

from __future__ import annotations

import os
from collections.abc import Callable

import anthropic
from keycardai.langchain import Access, KeycardGrantMiddleware
from langchain_anthropic import ChatAnthropic
from pydantic import SecretStr

ANTHROPIC_RESOURCE = os.environ.get("ANTHROPIC_RESOURCE", "https://api.anthropic.com")

WIF_ENV_VARS = (
    "ANTHROPIC_FEDERATION_RULE_ID",
    "ANTHROPIC_ORGANIZATION_ID",
    "ANTHROPIC_SERVICE_ACCOUNT_ID",
    "ANTHROPIC_WORKSPACE_ID",
)


def wif_settings() -> dict[str, str] | None:
    """The four federation ids as `WorkloadIdentityCredentials` kwargs.

    `None` means the API key path applies: federation needs all four, and a
    partial set is a misconfiguration rather than a reason to half-enable it.
    """
    values = {name: os.environ.get(name, "").strip() for name in WIF_ENV_VARS}
    if not all(values.values()):
        return None
    return {
        name.removeprefix("ANTHROPIC_").lower(): value for name, value in values.items()
    }


def identity_token_provider(keycard: KeycardGrantMiddleware) -> Callable[[], str]:
    """A callable that returns a fresh Keycard zone token on every invocation.

    The token is the identity assertion Anthropic exchanges for an Anthropic
    access token. It is deliberately not cached here: a zone token carries a
    `jti` and Anthropic enforces single-use exchange, so a reused token fails
    the next exchange. `anthropic.Anthropic` caches the exchanged Anthropic
    token and calls this only when it needs to refresh.
    """

    def provide() -> str:
        with keycard.grant(Access.as_self(), resources=[ANTHROPIC_RESOURCE]) as access:
            return access.access(ANTHROPIC_RESOURCE).access_token

    return provide


def build_model(
    keycard: KeycardGrantMiddleware,
    *,
    model: str,
    max_tokens: int,
) -> ChatAnthropic:
    """The chat model for the agent, on whichever access path is configured.

    With the four federation ids set, the model authenticates with a token
    Keycard mints for the agent application and no `ANTHROPIC_API_KEY` is
    read. Otherwise `ChatAnthropic` reads `ANTHROPIC_API_KEY` as usual.
    """
    settings = wif_settings()
    if settings is None:
        return ChatAnthropic(model=model, max_tokens=max_tokens)

    credentials = anthropic.WorkloadIdentityCredentials(
        identity_token_provider=identity_token_provider(keycard),
        **settings,
    )
    return ChatAnthropic(
        model=model,
        max_tokens=max_tokens,
        # Suppress environment key lookup; LangChain omits an empty key from SDK kwargs.
        api_key=SecretStr(""),
        credentials=credentials,
    )

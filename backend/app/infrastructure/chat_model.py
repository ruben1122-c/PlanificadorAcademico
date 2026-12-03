from typing import Any

from langchain_groq import ChatGroq
from langchain_openai import ChatOpenAI

from app.domain.exceptions import ConfigurationError

OPENAI_TIMEOUT_SECONDS = 60
OPENAI_REASONING_PREFIXES = ("gpt-5", "o1", "o3", "o4")


def is_openai_reasoning_model(model: str) -> bool:
    """Return True for OpenAI reasoning models, which reject a custom temperature."""
    return model.lower().startswith(OPENAI_REASONING_PREFIXES)


def build_chat_model(
    provider: str,
    api_key: str,
    model: str,
    *,
    temperature: float = 0.0,
    timeout: int = 15,
    max_retries: int = 1,
) -> Any:
    """Create the chat model for the configured LLM provider."""
    if provider == "groq":
        return ChatGroq(
            api_key=api_key,
            model=model,
            temperature=temperature,
            timeout=timeout,
            max_retries=max_retries,
        )
    if provider == "openai":
        options: dict[str, Any] = {
            "api_key": api_key,
            "model": model,
            "timeout": max(timeout, OPENAI_TIMEOUT_SECONDS),
            "max_retries": max_retries,
        }
        if is_openai_reasoning_model(model):
            options["reasoning_effort"] = "low"
        else:
            options["temperature"] = temperature
        return ChatOpenAI(**options)
    raise ConfigurationError("LLM_PROVIDER debe ser 'groq' u 'openai'.")

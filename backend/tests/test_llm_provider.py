import os
import unittest
from unittest.mock import patch

from app.domain.exceptions import ConfigurationError
from app.infrastructure.config import get_llm_config
from app.infrastructure.chat_model import build_chat_model
from app.infrastructure.groq_principal import GroqPrincipal
from app.infrastructure.study_planning_graph import StudyPlanningPipeline
from app.infrastructure.syllabus_extraction_graph import SyllabusExtractionPipeline


def env(**values: str):
    return patch.dict(os.environ, values, clear=True)


class LLMConfigTest(unittest.TestCase):
    def test_groq_is_the_default_provider(self):
        with env(GROQ_API_KEY="gk"):
            config = get_llm_config()
        self.assertEqual(
            (config.provider, config.api_key, config.model),
            ("groq", "gk", "openai/gpt-oss-20b"),
        )

    def test_groq_requires_its_key(self):
        with env(LLM_PROVIDER="groq"):
            with self.assertRaisesRegex(ConfigurationError, "GROQ_API_KEY"):
                get_llm_config()

    def test_openai_reads_gpt_apikey_and_defaults_to_gpt_5_mini(self):
        with env(LLM_PROVIDER="OpenAI", GPT_APIKEY=" sk-test "):
            config = get_llm_config()
        self.assertEqual(
            (config.provider, config.api_key, config.model),
            ("openai", "sk-test", "gpt-5-mini"),
        )

    def test_openai_accepts_the_standard_key_name_and_a_custom_model(self):
        with env(LLM_PROVIDER="openai", OPENAI_API_KEY="sk-std", OPENAI_MODEL="gpt-5"):
            config = get_llm_config()
        self.assertEqual((config.api_key, config.model), ("sk-std", "gpt-5"))

    def test_openai_requires_a_key(self):
        with env(LLM_PROVIDER="openai", GROQ_API_KEY="gk"):
            with self.assertRaisesRegex(ConfigurationError, "GPT_APIKEY"):
                get_llm_config()

    def test_unknown_provider_is_rejected(self):
        with env(LLM_PROVIDER="otro", GROQ_API_KEY="gk"):
            with self.assertRaisesRegex(ConfigurationError, "LLM_PROVIDER"):
                get_llm_config()


class BuildChatModelTest(unittest.TestCase):
    def test_groq_keeps_the_existing_settings(self):
        with patch("app.infrastructure.chat_model.ChatGroq") as groq:
            model = build_chat_model("groq", "gk", "m", temperature=0.0, timeout=15)
        self.assertIs(model, groq.return_value)
        groq.assert_called_once_with(
            api_key="gk", model="m", temperature=0.0, timeout=15, max_retries=1
        )

    def test_gpt_5_omits_temperature_and_uses_low_reasoning_and_a_longer_timeout(self):
        with patch("app.infrastructure.chat_model.ChatOpenAI") as openai:
            model = build_chat_model("openai", "sk", "gpt-5-mini", temperature=0.0, timeout=15)
        self.assertIs(model, openai.return_value)
        openai.assert_called_once_with(
            api_key="sk", model="gpt-5-mini", timeout=60, max_retries=1,
            reasoning_effort="low",
        )

    def test_non_reasoning_openai_models_keep_temperature_and_skip_reasoning(self):
        with patch("app.infrastructure.chat_model.ChatOpenAI") as openai:
            build_chat_model("openai", "sk", "gpt-4.1-mini", temperature=0.0, timeout=15)
        openai.assert_called_once_with(
            api_key="sk", model="gpt-4.1-mini", temperature=0.0, timeout=60, max_retries=1
        )

    def test_unknown_provider_is_rejected(self):
        with self.assertRaises(ConfigurationError):
            build_chat_model("otro", "k", "m")


class PipelinesUseTheSelectedProviderTest(unittest.TestCase):
    def test_every_consumer_builds_an_openai_model_when_selected(self):
        with patch("app.infrastructure.chat_model.ChatOpenAI") as openai, patch(
            "app.infrastructure.chat_model.ChatGroq"
        ) as groq:
            SyllabusExtractionPipeline("sk", "gpt-5-mini", provider="openai")
            StudyPlanningPipeline("sk", "gpt-5-mini", provider="openai")
            GroqPrincipal("sk", "gpt-5-mini", provider="openai")
        self.assertEqual(openai.call_count, 3)
        groq.assert_not_called()

import logging

from langchain_core.exceptions import OutputParserException
from langchain_core.messages import HumanMessage, SystemMessage
from pydantic import BaseModel, ValidationError as SchemaValidationError

from app.application.principal import Workflow
from app.domain.exceptions import ExternalServiceError
from app.infrastructure.chat_model import build_chat_model

logger = logging.getLogger(__name__)


class Delegation(BaseModel):
    subagent: Workflow


class GroqPrincipal:
    """Principal agent; it uses Groq unless another provider is configured."""

    def __init__(self, api_key: str, model: str, provider: str = "groq") -> None:
        self._model = build_chat_model(
            provider, api_key, model, temperature=0, timeout=15, max_retries=1
        ).with_structured_output(Delegation, method="json_schema")

    def delegate(self, workflow: Workflow) -> None:
        goal = (
            "Extraer actividades y evidencias por página de un sílabo."
            if workflow == "documental"
            else "Proponer bloques de estudio para actividades confirmadas."
        )
        try:
            decision = self._model.invoke([
                SystemMessage(content=(
                    "Eres el agente principal. Selecciona el especialista para el objetivo. "
                    "documental extrae actividades y evidencias de PDF. "
                    "planificador propone bloques de estudio para actividades confirmadas."
                )),
                HumanMessage(content=goal),
            ])
        except (OutputParserException, SchemaValidationError) as exc:
            # The caller already selected and authorized the workflow.
            logger.warning(
                "Principal response could not be parsed (%s); continuing with %s",
                type(exc).__name__,
                workflow,
            )
            return
        except Exception as exc:
            raise ExternalServiceError("Falló la delegación del agente principal.") from exc
        if not isinstance(decision, Delegation) or decision.subagent != workflow:
            raise ExternalServiceError("La delegación no coincide con la operación autorizada.")

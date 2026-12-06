import json
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch
from uuid import uuid4

import httpx
import pymupdf
from groq import APITimeoutError, RateLimitError
from langchain_groq import ChatGroq
from langchain_openai import ChatOpenAI
from openai import RateLimitError as OpenAIRateLimitError

from app.domain.exceptions import ExternalServiceError
from app.infrastructure.config import LLMConfig
from app.infrastructure.groq_principal import Delegation, GroqPrincipal
from app.domain.planning_rules import PlanningActivity, StudyWindow
from app.infrastructure.study_planning_graph import (
    ProposedBlockSchema,
    StudyPlanningPipeline,
    StudyPlanOutput,
)

from app.infrastructure.syllabus_extraction_graph import (
    ExtractedActivitySchema,
    PageExtractionOutput,
    SyllabusExtractionPipeline,
)


class PrincipalTest(unittest.TestCase):
    def test_accepts_authorized_route_and_rejects_wrong_specialist(self):
        with patch("app.infrastructure.chat_model.ChatGroq") as groq:
            model = groq.return_value.with_structured_output.return_value
            principal = GroqPrincipal("test", "test")
            model.invoke.return_value = Delegation(subagent="documental")
            principal.delegate("documental")
            with self.assertRaises(ExternalServiceError):
                principal.delegate("planificador")
            self.assertEqual(model.invoke.call_count, 2)


class DocumentalTest(unittest.TestCase):
    def test_exam_end_requires_literal_evidence(self):
        quote = "Examen final. Fecha 12/12/2026 a las 13:00. Fin: 14:30 (prueba)."
        raw = {"source_page": 1, "title": "Examen final", "activity_type": "exam",
               "evidence_quote": quote, "due_date": datetime(2026, 12, 12).date(),
               "due_time": "13:00", "extracted_end_time": "14:30", "confidence": 0.9}
        state = {"pages": [{"page_number": 1, "text": quote}], "raw_extractions": [raw], "conflicts": []}
        result = SyllabusExtractionPipeline._validate_evidence(state)
        self.assertEqual(result["validated_activities"][0]["extracted_end_time"], "14:30")
        raw["extracted_end_time"] = "15:30"
        result = SyllabusExtractionPipeline._validate_evidence(state)
        self.assertIsNone(result["validated_activities"][0]["extracted_end_time"])

    def test_presentation_end_can_be_extracted_with_literal_evidence(self):
        quote = "Exposición. Fecha 03/12/2026 a las 19:40. Fin: 20:10 (prueba)."
        raw = {"source_page": 1, "title": "Sustentación", "activity_type": "presentation",
               "evidence_quote": quote, "due_date": datetime(2026, 12, 3).date(),
               "due_time": "19:40", "extracted_end_time": "20:10", "confidence": 0.9}
        state = {"pages": [{"page_number": 1, "text": quote}], "raw_extractions": [raw], "conflicts": []}
        result = SyllabusExtractionPipeline._validate_evidence(state)
        self.assertEqual(result["validated_activities"][0]["extracted_end_time"], "20:10")

    def test_conditional_weight_is_not_treated_as_fixed(self):
        quote = "Laboratorio 01. Aporte condicionado a la selección de notas."
        result = SyllabusExtractionPipeline._validate_evidence({
            "pages": [{"page_number": 1, "text": quote}],
            "raw_extractions": [{
                "source_page": 1, "title": "Laboratorio 01", "activity_type": "lab",
                "evidence_quote": quote, "weight_percentage": 3.0,
            }],
        })
        self.assertTrue(result["validated_activities"][0]["evidence_valid"])
        self.assertIsNone(result["validated_activities"][0]["weight_percentage"])

    def test_generic_weight_rule_is_not_an_additional_delivery(self):
        rule = "Cada entrega del proyecto vale 10 %."
        dated = "Entrega 1 del proyecto integrador. Fecha: 16/09/2026."
        with pymupdf.open() as pdf:
            pdf.new_page().insert_text((54, 72), rule)
            pdf.new_page().insert_text((54, 72), dated)
            pdf_bytes = pdf.tobytes()
        with patch("app.infrastructure.chat_model.ChatGroq") as groq:
            model = groq.return_value.with_structured_output.return_value
            model.invoke.side_effect = [
                PageExtractionOutput(activities=[ExtractedActivitySchema(
                    title="Entrega del proyecto", activity_type="project",
                    evidence_quote=rule, weight_percentage=10,
                )]),
                PageExtractionOutput(activities=[ExtractedActivitySchema(
                    title="Entrega 1 del proyecto integrador", activity_type="project",
                    evidence_quote=dated, due_date="2026-09-16", weight_percentage=10,
                )]),
            ]
            result = SyllabusExtractionPipeline("test", "test").run(pdf_bytes, "IF0702", "Sistemas")
        self.assertEqual([item["title"] for item in result["activities"]],
                         ["Entrega 1 del proyecto integrador"])
        self.assertEqual(result["activities"][0]["due_date"].isoformat(), "2026-09-16")
        self.assertNotIn("weight_overflow", {c["conflict_type"] for c in result["conflicts"]})

    def test_unnumbered_specific_delivery_is_preserved(self):
        quote = "Entrega del proyecto final: 20 de diciembre de 2026."
        result = SyllabusExtractionPipeline._detect_conflicts({
            "validated_activities": [{
                "title": "Entrega del proyecto final", "activity_type": "project",
                "source_page": 1, "evidence_quote": quote, "evidence_valid": True,
                "due_date": datetime(2026, 12, 20).date(),
            }],
        })
        self.assertEqual(len(result["validated_activities"]), 1)

    def test_reconciles_assessments_across_evaluation_and_schedule_pages(self):
        statistic = "Prueba de bondad de ajuste chi-cuadrado"
        practice = "Prueba calificada 1"
        exams = "Los exámenes parcial y final se realizarán en las semanas 8 y 16."
        examples = "La evaluación incluye ejemplos tales\ncomo: laboratorios, talleres y proyectos."
        partial = "Examen Parcial: PAR1"
        final = "Examen Final: FIN1"
        practice_group = "Prácticas Calificadas: PRT"
        summary = "Promedio Final: PF"
        with pymupdf.open() as pdf:
            pdf.new_page().insert_text(
                (54, 72), f"{statistic}\nIntroducción al método.\n{practice}\nExamen Parcial."
            )
            pdf.new_page().insert_text((54, 72), f"IX.\nEVALUACIÓN\n{examples}\n{exams}")
            pdf.new_page().insert_text(
                (54, 72), f"{partial}\n{final}\n{practice_group}\n{summary}\n"
                "PF = PAR1 + FIN1 + PRT1 + PRT2\n"
                "X. REFERENCIAS BIBLIOGRÁFICAS\nBibliografía"
            )
            pdf_bytes = pdf.tobytes()
        candidates = [
            [(statistic, "exam", statistic), (practice, "assignment", practice),
             ("Examen Parcial. Retroalimentación.", "exam", "Examen Parcial.")],
            [("Examen parcial", "exam", exams), ("Examen final", "exam", exams),
             ("Laboratorio", "lab", "laboratorios")],
            [("PAR1", "exam", "PF = PAR1 + FIN1"), ("FIN1", "exam", final),
             ("Prácticas Calificadas (PRT)", "assignment", practice_group),
             ("Promedio Final (PF)", "other", summary)],
        ]
        with patch("app.infrastructure.chat_model.ChatGroq") as groq:
            model = groq.return_value.with_structured_output.return_value
            model.invoke.side_effect = [
                PageExtractionOutput(activities=[
                    ExtractedActivitySchema(title=title, activity_type=kind, evidence_quote=quote)
                    for title, kind, quote in page
                ])
                for page in candidates
            ]
            result = SyllabusExtractionPipeline("test", "test").run(pdf_bytes, "ARQ", "Arquitectura")

        activities = result["activities"]
        self.assertEqual(
            [row["title"] for row in activities],
            [practice, "Examen Parcial (PAR1)", "Examen Final (FIN1)"],
        )
        self.assertTrue(all(row["evidence_valid"] and row["due_date"] is None for row in activities))
        self.assertEqual([row["source_page"] for row in activities], [1, 2, 2])
        self.assertNotIn("duplicate_activity", {c["conflict_type"] for c in result["conflicts"]})
        messages, = model.invoke.call_args_list[2].args
        self.assertIn("continuación del apartado de Evaluación", messages[-1].content)

    def test_an_explicitly_graded_statistical_test_remains_an_activity(self):
        quote = "Prueba de normalidad calificada"
        result = SyllabusExtractionPipeline._detect_conflicts({
            "validated_activities": [{
                "title": "Prueba de normalidad", "activity_type": "assignment",
                "source_page": 1, "evidence_quote": quote, "evidence_valid": True,
            }],
        })
        self.assertEqual(len(result["validated_activities"]), 1)

    def test_table_keeps_distinct_evaluations_and_validates_evidence_in_row_order(self):
        with pymupdf.open() as pdf:
            page = pdf.new_page()
            page.insert_text((48, 55), "Las filas son evaluaciones del curso.")
            for x in (48, 290, 460):
                page.draw_line((x, 72), (x, 168))
            for y in (72, 96, 120, 144, 168):
                page.draw_line((48, y), (460, y))
            for y, value in zip((88, 112, 136, 160), (
                "Evaluacion", "Practica de taller", "Practica de taller", "Hito integrador",
            )):
                page.insert_text((54, y), value)
            for y, value in zip((88, 112, 136, 160), (
                "Codigo y fecha", "PTL1 18/12/2026", "PTL2", "HIT1",
            )):
                page.insert_text((296, y), value)
            pdf_bytes = pdf.tobytes()

        expected = [
            ("Practica de taller (PTL1)", "assignment", "Practica de taller PTL1 18/12/2026", "2026-12-18"),
            ("Practica de taller (PTL2)", "assignment", "Practica de taller PTL2", None),
            ("Hito integrador (HIT1)", "other", "Hito integrador HIT1", None),
        ]
        with patch("app.infrastructure.chat_model.ChatGroq") as groq:
            llm = groq.return_value.with_structured_output.return_value
            llm.invoke.return_value = PageExtractionOutput(activities=[
                ExtractedActivitySchema(
                    title=title, activity_type=category, evidence_quote=quote, due_date=due,
                )
                for title, category, quote, due in expected
            ])
            result = SyllabusExtractionPipeline("test", "test").run(
                pdf_bytes, "ARQ", "Arquitectura"
            )

        messages, = llm.invoke.call_args.args
        self.assertIn("usa other", messages[0].content)
        prompt = messages[1].content
        self.assertIn('["Practica de taller", "PTL1 18/12/2026"]', prompt)
        self.assertIn('["Practica de taller", "PTL2"]', prompt)
        self.assertIn('["Hito integrador", "HIT1"]', prompt)
        self.assertIn("Las filas son evaluaciones del curso.", prompt)
        self.assertEqual(prompt.count("PTL1"), 1)
        self.assertEqual([row["title"] for row in result["activities"]], [r[0] for r in expected])
        self.assertTrue(all(row["evidence_valid"] for row in result["activities"]))
        self.assertEqual(result["activities"][0]["due_date"], datetime(2026, 12, 18).date())
        self.assertIsNone(result["activities"][-1]["due_date"])

    def test_real_quote_does_not_validate_unrelated_proposed_date(self):
        quote = "Proyecto final: entrega el 18 de diciembre de 2026"
        result = SyllabusExtractionPipeline._validate_evidence({
            "pages": [{"page_number": 1, "text": quote}],
            "raw_extractions": [{
                "source_page": 1, "title": "Proyecto final", "activity_type": "project",
                "evidence_quote": quote, "due_date": datetime(2026, 12, 20).date(),
            }],
        })
        activity, = result["validated_activities"]
        self.assertTrue(activity["evidence_valid"])
        self.assertIsNone(activity["due_date"])
        self.assertIn("unverified_due_date", {item["conflict_type"] for item in result["conflicts"]})

    def test_keeps_an_activity_without_a_calendar_date(self):
        quote = "Exposicion del proyecto final durante la semana 14"
        with pymupdf.open() as pdf:
            pdf.new_page().insert_text((54, 72), quote)
            pdf_bytes = pdf.tobytes()
        with patch("app.infrastructure.chat_model.ChatGroq") as groq:
            llm = groq.return_value.with_structured_output.return_value
            llm.invoke.return_value = PageExtractionOutput(
                activities=[ExtractedActivitySchema(
                    title="Exposición del proyecto",
                    activity_type="project",
                    evidence_quote=quote,
                )]
            )
            result = SyllabusExtractionPipeline("test", "test").run(
                pdf_bytes, "ARQ", "Arquitectura"
            )
        activity, = result["activities"]
        self.assertIsNone(activity["due_date"])
        self.assertEqual(activity["evidence_quote"], quote)
        self.assertIn("missing_due_date", {c["conflict_type"] for c in result["conflicts"]})

    @staticmethod
    def syllabus_pdf() -> bytes:
        with pymupdf.open() as pdf:
            for day in (18, 20):
                pdf.new_page().insert_text(
                    (54, 72),
                    f"Proyecto final: entrega el {day} de diciembre de 2026",
                )
            return pdf.tobytes()

    def test_conflicting_dates_keep_both_pages(self):
        with patch("app.infrastructure.chat_model.ChatGroq") as groq:
            llm = groq.return_value.with_structured_output.return_value
            llm.invoke.side_effect = [
                PageExtractionOutput(activities=[
                    ExtractedActivitySchema(
                        title="Proyecto final", activity_type="project",
                        due_date=f"{day} de diciembre de 2026",
                        evidence_quote=f"Proyecto final: entrega el {day} de diciembre de 2026",
                    )
                ])
                for day in (18, 20)
            ]
            result = SyllabusExtractionPipeline("test", "test").run(
                self.syllabus_pdf(), "ARQ", "Arquitectura"
            )
        self.assertEqual([a["source_page"] for a in result["activities"]], [1, 2])
        self.assertTrue(all(a["evidence_valid"] for a in result["activities"]))
        self.assertIn("contradictory_due_dates", {c["conflict_type"] for c in result["conflicts"]})
        groq.return_value.with_structured_output.assert_called_once_with(
            PageExtractionOutput, method="json_schema"
        )

    def test_provider_failure_is_reported_as_extraction_error(self):
        with patch("app.infrastructure.chat_model.ChatGroq") as groq:
            invoke = groq.return_value.with_structured_output.return_value.invoke
            invoke.side_effect = APITimeoutError(httpx.Request("POST", "https://example.test"))
            with self.assertRaises(ExternalServiceError):
                SyllabusExtractionPipeline("test", "test").run(
                    self.syllabus_pdf(), "ARQ", "Arquitectura"
                )
        self.assertEqual(invoke.call_count, 2)
        self.assertEqual(groq.call_args.kwargs["max_retries"], 0)

    def test_fallback_sends_only_the_failed_page_and_resumes_groq(self):
        requests: list[tuple[str, str]] = []

        def reply(request: httpx.Request) -> httpx.Response:
            payload = json.loads(request.content)
            prompt = payload["messages"][-1]["content"]
            provider = "groq" if request.url.host == "api.groq.com" else "openai"
            if provider == "groq":
                self.assertEqual(payload["reasoning_effort"], "low")
                response_schema = payload["response_format"]["json_schema"]
                self.assertTrue(response_schema["strict"])
                activity_schema = response_schema["schema"]["$defs"]["ExtractedActivitySchema"]
                self.assertFalse(activity_schema["additionalProperties"])
                self.assertIn("due_date", activity_schema["required"])
                self.assertNotIn("default", activity_schema["properties"]["due_date"])
            requests.append((provider, prompt))
            if len(requests) == 1:
                return httpx.Response(400, json={"error": {"code": "json_validate_failed"}})
            if len(requests) == 2:
                return httpx.Response(429, json={"error": {"message": "Rate limit"}})
            day = 18 if provider == "openai" else 20
            extracted = PageExtractionOutput(activities=[
                ExtractedActivitySchema(
                    title="Proyecto final", activity_type="project",
                    due_date=f"2026-12-{day}",
                    evidence_quote=f"Proyecto final: entrega el {day} de diciembre de 2026",
                )
            ])
            return httpx.Response(200, json={
                "id": "completion", "object": "chat.completion", "created": 0,
                "model": payload["model"], "choices": [{
                    "index": 0, "finish_reason": "stop",
                    "message": {"role": "assistant", "content": extracted.model_dump_json()},
                }],
            })

        with httpx.Client(transport=httpx.MockTransport(reply)) as client, patch(
            "app.infrastructure.chat_model.ChatGroq",
            side_effect=lambda **kwargs: ChatGroq(http_client=client, **kwargs),
        ), patch(
            "app.infrastructure.chat_model.ChatOpenAI",
            side_effect=lambda **kwargs: ChatOpenAI(http_client=client, **kwargs),
        ):
            result = SyllabusExtractionPipeline(
                "test", "openai/gpt-oss-20b", fallback=LLMConfig("openai", "test", "gpt-5-mini")
            ).run(self.syllabus_pdf(), "ARQ", "Arquitectura")

        self.assertEqual([provider for provider, _ in requests], ["groq", "groq", "openai", "groq"])
        self.assertEqual(requests[0][1], requests[1][1])
        self.assertEqual(requests[1][1], requests[2][1])
        self.assertIn("Página 2", requests[3][1])
        self.assertEqual([activity["source_page"] for activity in result["activities"]], [1, 2])
        self.assertTrue(all(activity["evidence_valid"] for activity in result["activities"]))

    def test_groq_retry_honors_retry_after_then_continues_without_openai(self):
        response = httpx.Response(
            429, headers={"Retry-After": "3"},
            request=httpx.Request("POST", "https://example.test"),
        )
        with patch("app.infrastructure.chat_model.ChatGroq") as groq, patch(
            "app.infrastructure.chat_model.ChatOpenAI"
        ) as openai, patch("app.infrastructure.syllabus_extraction_graph.time.sleep") as sleep:
            groq.return_value.with_structured_output.return_value.invoke.side_effect = [
                RateLimitError("Rate limit", response=response, body=None),
                PageExtractionOutput(),
                PageExtractionOutput(),
            ]
            pipeline = SyllabusExtractionPipeline(
                "test", "test", fallback=LLMConfig("openai", "test", "gpt-5-mini")
            )
            pipeline.run(self.syllabus_pdf(), "ARQ", "Arquitectura")
            sleep.assert_called_once_with(3)
            openai.return_value.with_structured_output.return_value.invoke.assert_not_called()

    @staticmethod
    def _rate_limit(error_class, retry_after: str):
        response = httpx.Response(
            429, headers={"Retry-After": retry_after},
            request=httpx.Request("POST", "https://example.test"),
        )
        return error_class("Rate limit", response=response, body=None)

    def test_groq_gets_a_last_try_after_waiting_when_openai_is_also_rate_limited(self):
        with patch("app.infrastructure.chat_model.ChatGroq") as groq, patch(
            "app.infrastructure.chat_model.ChatOpenAI"
        ) as openai, patch("app.infrastructure.syllabus_extraction_graph.time.sleep") as sleep:
            groq_invoke = groq.return_value.with_structured_output.return_value.invoke
            groq_invoke.side_effect = [
                self._rate_limit(RateLimitError, "7"),
                self._rate_limit(RateLimitError, "7"),
                PageExtractionOutput(),
                PageExtractionOutput(),
            ]
            openai_invoke = openai.return_value.with_structured_output.return_value.invoke
            openai_invoke.side_effect = self._rate_limit(OpenAIRateLimitError, "1")
            SyllabusExtractionPipeline(
                "test", "test", fallback=LLMConfig("openai", "test", "gpt-5-mini")
            ).run(self.syllabus_pdf(), "ARQ", "Arquitectura")
        self.assertEqual([call.args[0] for call in sleep.call_args_list], [7, 7])
        self.assertEqual(groq_invoke.call_count, 4)
        self.assertEqual(openai_invoke.call_count, 1)

    def test_no_last_groq_try_when_the_wait_exceeds_the_time_left(self):
        with patch("app.infrastructure.chat_model.ChatGroq") as groq, patch(
            "app.infrastructure.chat_model.ChatOpenAI"
        ) as openai, patch("app.infrastructure.syllabus_extraction_graph.time.sleep") as sleep:
            groq_invoke = groq.return_value.with_structured_output.return_value.invoke
            groq_invoke.side_effect = [
                self._rate_limit(RateLimitError, "0"),
                self._rate_limit(RateLimitError, "9999"),
            ]
            openai.return_value.with_structured_output.return_value.invoke.side_effect = (
                self._rate_limit(OpenAIRateLimitError, "1")
            )
            with self.assertRaises(ExternalServiceError):
                SyllabusExtractionPipeline(
                    "test", "test", fallback=LLMConfig("openai", "test", "gpt-5-mini")
                ).run(self.syllabus_pdf(), "ARQ", "Arquitectura")
        self.assertEqual(groq_invoke.call_count, 2)
        sleep.assert_not_called()


class PlannerTest(unittest.TestCase):
    def test_planner_uses_openai_after_groq_413_and_validates_blocks(self):
        start = datetime(2026, 12, 15, 14, tzinfo=timezone.utc)
        end = start + timedelta(hours=1)
        item = PlanningActivity(uuid4(), end, 60)
        slot = StudyWindow(start, end)
        with patch("app.infrastructure.chat_model.ChatGroq") as groq, patch(
            "app.infrastructure.chat_model.ChatOpenAI"
        ) as openai:
            primary = groq.return_value.with_structured_output.return_value
            backup = openai.return_value.with_structured_output.return_value
            primary.invoke.side_effect = httpx.HTTPStatusError(
                "payload too large", request=httpx.Request("POST", "https://example.test"),
                response=httpx.Response(413),
            )
            backup.invoke.return_value = StudyPlanOutput(summary="Plan", blocks=[
                ProposedBlockSchema(activity_id=str(item.activity_id),
                                    start_at=start.isoformat(), end_at=end.isoformat()),
            ])
            result = StudyPlanningPipeline(
                "test", "test", fallback=LLMConfig("openai", "test", "gpt-5-mini")
            ).run(activities=[item], availability=[slot], horizon=slot)
            self.assertEqual(len(result["accepted_blocks"]), 1)
            self.assertFalse(result["pending"])
            primary.invoke.assert_called_once()
            backup.invoke.assert_called_once()
            self.assertEqual(primary.invoke.call_args, backup.invoke.call_args)

    def test_planner_uses_local_allocation_when_both_providers_fail(self):
        start = datetime(2026, 12, 15, 14, tzinfo=timezone.utc)
        slot = StudyWindow(start, start + timedelta(hours=1))
        item = PlanningActivity(uuid4(), slot.end, 60)
        with patch("app.infrastructure.chat_model.ChatGroq") as groq, patch(
            "app.infrastructure.chat_model.ChatOpenAI"
        ) as openai:
            groq.return_value.with_structured_output.return_value.invoke.side_effect = RuntimeError("failed")
            openai.return_value.with_structured_output.return_value.invoke.side_effect = RuntimeError("failed")
            result = StudyPlanningPipeline(
                "test", "test", fallback=LLMConfig("openai", "test", "gpt-5-mini")
            ).run(activities=[item], availability=[slot], horizon=slot)
            self.assertEqual(len(result["accepted_blocks"]), 1)
            self.assertFalse(result["pending"])
            self.assertIn("local", result["planner_summary"])

    def test_weekly_batches_track_remaining_and_skip_empty_weeks(self):
        start = datetime(2026, 12, 7, 14, tzinfo=timezone.utc)
        slots = [StudyWindow(start, start + timedelta(hours=1)),
                 StudyWindow(start + timedelta(days=14), start + timedelta(days=14, hours=1)),
                 StudyWindow(start + timedelta(days=21), start + timedelta(days=21, hours=1))]
        item = PlanningActivity(uuid4(), start + timedelta(days=30), 120)
        with patch("app.infrastructure.chat_model.ChatGroq") as groq:
            model = groq.return_value.with_structured_output.return_value
            model.invoke.return_value = StudyPlanOutput(summary="Plan", blocks=[])
            result = StudyPlanningPipeline("test", "test").run(
                activities=[item], availability=slots,
                horizon=StudyWindow(start, start + timedelta(days=31)),
            )
            self.assertEqual(model.invoke.call_count, 2)
            self.assertEqual(len(result["accepted_blocks"]), 2)
            self.assertFalse(result["pending"])
            self.assertIn("estimated_minutes=60", model.invoke.call_args_list[0].args[0][1].content)
            self.assertIn("estimated_minutes=60", model.invoke.call_args_list[1].args[0][1].content)

    def test_week_boundary_and_expired_activity_remain_valid(self):
        start = datetime(2026, 12, 13, 23, 30, tzinfo=timezone.utc)
        slot = StudyWindow(start, start + timedelta(hours=2))
        expired = PlanningActivity(uuid4(), start, 60)
        future = PlanningActivity(uuid4(), slot.end, 120)
        with patch("app.infrastructure.chat_model.ChatGroq") as groq:
            groq.return_value.with_structured_output.return_value.invoke.return_value = StudyPlanOutput(
                summary="", blocks=[]
            )
            result = StudyPlanningPipeline("test", "test").run(
                activities=[expired, future], availability=[slot], horizon=slot
            )
        self.assertEqual(sum((block.window.end - block.window.start).total_seconds()
                             for block in result["accepted_blocks"]), 7200)
        self.assertEqual(result["pending"], {expired.activity_id: "INSUFFICIENT_AVAILABILITY"})

    def test_equal_coverage_prefers_less_concentrated_days(self):
        start = datetime(2026, 12, 7, 12, tzinfo=timezone.utc)
        slots = [StudyWindow(start, start + timedelta(hours=2)),
                 StudyWindow(start + timedelta(days=1), start + timedelta(days=1, hours=2))]
        item = PlanningActivity(uuid4(), start + timedelta(days=2), 120, "Proyecto final", "project", "IF1")
        with patch("app.infrastructure.chat_model.ChatGroq") as groq:
            llm = groq.return_value.with_structured_output.return_value
            llm.invoke.return_value = StudyPlanOutput(summary="", blocks=[
                ProposedBlockSchema(activity_id=str(item.activity_id), start_at=start.isoformat(),
                                    end_at=(start + timedelta(hours=2)).isoformat())
            ])
            result = StudyPlanningPipeline("test", "test").run(
                activities=[item], availability=slots, horizon=StudyWindow(start, start + timedelta(days=2))
            )
            prompt = llm.invoke.call_args.args[0][1].content
        self.assertIn("title=Proyecto final | type=project | course=IF1", prompt)
        self.assertEqual(len({block.window.start.date() for block in result["accepted_blocks"]}), 2)

    def test_graph_validates_provider_blocks(self):
        start = datetime(2026, 12, 15, 14, tzinfo=timezone.utc)
        end = start + timedelta(hours=1)
        item = PlanningActivity(uuid4(), end, 90)
        slot = StudyWindow(start, end)
        with patch("app.infrastructure.chat_model.ChatGroq") as groq:
            llm = groq.return_value.with_structured_output.return_value
            llm.invoke.return_value = StudyPlanOutput(
                summary="Bloque de estudio",
                blocks=[
                    ProposedBlockSchema(
                        activity_id=str(item.activity_id),
                        start_at=start.isoformat(),
                        end_at=proposed_end.isoformat(),
                    )
                    for proposed_end in (end, end + timedelta(minutes=30))
                ],
            )
            result = StudyPlanningPipeline("test", "test").run(
                activities=[item], availability=[slot], horizon=slot
            )
        groq.return_value.with_structured_output.assert_called_once_with(
            StudyPlanOutput, method="json_schema"
        )
        self.assertEqual(len(result["accepted_blocks"]), 1)
        self.assertEqual(result["pending"], {item.activity_id: "INSUFFICIENT_AVAILABILITY"})

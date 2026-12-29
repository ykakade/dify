from collections.abc import Mapping
from unittest.mock import patch

import pytest
from pydantic import BaseModel

from controllers.common.fields import (
    BlockingMetadataResponse,
    ChatBlockingResponse,
    CompletionBlockingResponse,
    Parameters,
    Site,
    WorkflowBlockingResponse,
)
from core.app.app_config.common.parameters_mapping import get_parameters_from_feature_dict
from core.app.apps.advanced_chat.generate_response_converter import AdvancedChatAppGenerateResponseConverter
from core.app.apps.completion.generate_response_converter import CompletionAppGenerateResponseConverter
from core.app.apps.workflow.generate_response_converter import WorkflowAppGenerateResponseConverter
from core.app.entities.task_entities import (
    AdvancedChatPausedBlockingResponse,
    AnnotationReply,
    AnnotationReplyAccount,
    ChatbotAppBlockingResponse,
    CompletionAppBlockingResponse,
    HumanInputRequiredPauseReasonPayload,
    TaskStateMetadata,
    WorkflowAppBlockingResponse,
    WorkflowAppPausedBlockingResponse,
)
from core.workflow.nodes.human_input.pause_reason import serialize_workflow_pause_reason
from graphon.entities.pause_reason import ExternalWait, SchedulingPause
from graphon.enums import WorkflowExecutionStatus
from graphon.model_runtime.entities.llm_entities import LLMUsage
from libs.helper import compact_generate_response
from models.model import IconType
from services.external_agents.contracts import EXTERNAL_AGENT_WAIT_TYPE
from services.knowledge.entities.citation import RetrievalSourceMetadata

_UUID = "00000000-0000-4000-8000-000000000001"


def _message_metadata() -> dict[str, object]:
    usage = LLMUsage.empty_usage().model_copy(update={"time_to_first_token": 0.25, "time_to_generate": 1.5})
    return TaskStateMetadata(
        annotation_reply=AnnotationReply(id=_UUID, account=AnnotationReplyAccount(id=_UUID, name="Annotator")),
        usage=usage,
        reasoning={"llm-1": "Compare both options."},
    ).model_dump()


def _pause_reasons() -> list[dict[str, object]]:
    """Return one serialized reason of every kind that can pause a blocking run."""
    return [
        HumanInputRequiredPauseReasonPayload(
            form_version="2",
            form_id=_UUID,
            node_execution_id="form-execution",
            node_id="form-node",
            node_title="Approval",
            form_content="Approve?",
            expiration_time=1_700_000_000,
        ).model_dump(mode="json"),
        serialize_workflow_pause_reason(SchedulingPause(message="Paused by the scheduler")),
        serialize_workflow_pause_reason(
            ExternalWait(
                wait_type=EXTERNAL_AGENT_WAIT_TYPE,
                wait_id="wait-1",
                node_id="agent-node",
                node_title="External Agent",
                node_execution_id="agent-execution",
                frame_id="frame-1",
            )
        ),
    ]


def _assert_schema_declares_payload(schema: type[BaseModel], payload: Mapping[str, object]) -> None:
    """Check that the public schema declares and preserves every field of the body the Service API sends."""
    body = compact_generate_response(payload).get_json()

    assert schema.model_validate(body, extra="forbid").model_dump(mode="json", exclude_unset=True) == body


def test_chat_blocking_schema_declares_every_emitted_field() -> None:
    message: dict[str, object] = {
        "id": _UUID,
        "mode": "advanced-chat",
        "conversation_id": _UUID,
        "message_id": _UUID,
        "answer": "Hello",
        "metadata": _message_metadata(),
        "created_at": 1_700_000_000,
    }
    completed = ChatbotAppBlockingResponse(task_id=_UUID, data=ChatbotAppBlockingResponse.Data.model_validate(message))
    paused = AdvancedChatPausedBlockingResponse(
        task_id=_UUID,
        data=AdvancedChatPausedBlockingResponse.Data.model_validate(
            message
            | {
                "workflow_run_id": _UUID,
                "paused_nodes": ["form-node", "agent-node"],
                "reasons": _pause_reasons(),
                "status": WorkflowExecutionStatus.PAUSED,
                "elapsed_time": 1.5,
                "total_tokens": 3,
                "total_steps": 2,
            }
        ),
    )

    for response in (completed, paused):
        _assert_schema_declares_payload(
            ChatBlockingResponse, AdvancedChatAppGenerateResponseConverter.convert_blocking_full_response(response)
        )


def test_completion_blocking_schema_declares_every_emitted_field() -> None:
    response = CompletionAppBlockingResponse(
        task_id=_UUID,
        data=CompletionAppBlockingResponse.Data(
            id=_UUID,
            mode="completion",
            message_id=_UUID,
            answer="Hello",
            metadata=_message_metadata(),
            created_at=1_700_000_000,
        ),
    )

    _assert_schema_declares_payload(
        CompletionBlockingResponse, CompletionAppGenerateResponseConverter.convert_blocking_full_response(response)
    )


def test_workflow_blocking_schema_declares_every_emitted_field() -> None:
    run: dict[str, object] = {
        "id": _UUID,
        "workflow_id": _UUID,
        "outputs": {"answer": "Hello"},
        "elapsed_time": 1.5,
        "total_tokens": 3,
        "total_steps": 2,
        "created_at": 1_700_000_000,
    }
    finished = WorkflowAppBlockingResponse(
        task_id=_UUID,
        workflow_run_id=_UUID,
        data=WorkflowAppBlockingResponse.Data.model_validate(
            run | {"status": WorkflowExecutionStatus.SUCCEEDED, "finished_at": 1_700_000_002}
        ),
    )
    paused = WorkflowAppPausedBlockingResponse(
        task_id=_UUID,
        workflow_run_id=_UUID,
        data=WorkflowAppPausedBlockingResponse.Data.model_validate(
            run
            | {
                "status": WorkflowExecutionStatus.PAUSED,
                "finished_at": None,
                "paused_nodes": ["form-node", "agent-node"],
                "reasons": _pause_reasons(),
            }
        ),
    )

    for response in (finished, paused):
        _assert_schema_declares_payload(
            WorkflowBlockingResponse, WorkflowAppGenerateResponseConverter.convert_blocking_full_response(response)
        )


def test_blocking_schemas_drop_undeclared_fields() -> None:
    metadata = BlockingMetadataResponse.model_validate(
        {"internal_only": "private", "usage": {"total_tokens": 3, "internal_only": "private"}}
    )

    assert metadata.model_dump(mode="json", exclude_unset=True) == {"usage": {"total_tokens": 3}}


def test_blocking_metadata_preserves_citations_and_drops_unknown_resource_fields() -> None:
    source = RetrievalSourceMetadata(
        position=1,
        retriever_from="api",
        page=2,
        title="Manual",
        doc_metadata={"section": {"tags": ["setup", None]}},
        files=[
            {
                "id": "file-1",
                "name": "diagram.png",
                "extension": "png",
                "mime_type": None,
                "source_url": "https://example.com/diagram.png",
                "size": 256,
            }
        ],
        document_asset_id="asset-1",
        document_revision=3,
        document_version=4,
    )
    resource = source.model_dump(mode="json") | {"id": "resource-1", "message_id": "message-1", "created_at": 123}
    metadata = BlockingMetadataResponse.model_validate(
        {"retriever_resources": [resource | {"internal_only": "private"}]}
    )

    assert metadata.model_dump(mode="json")["retriever_resources"] == [resource]


def test_parameters_model_round_trip() -> None:
    parameters = get_parameters_from_feature_dict(features_dict={}, user_input_form=[])

    model = Parameters.model_validate(parameters)

    assert model.model_dump(mode="json") == parameters


@pytest.mark.parametrize("enabled", [False, True])
def test_parameters_serializes_show_thoughts(enabled: bool) -> None:
    parameters = get_parameters_from_feature_dict(
        features_dict={"show_thoughts": {"enabled": enabled}}, user_input_form=[]
    )

    assert Parameters.model_validate(parameters).model_dump(mode="json")["show_thoughts"] == {"enabled": enabled}


def test_parameters_defaults_show_thoughts_for_legacy_payload() -> None:
    parameters = dict(get_parameters_from_feature_dict(features_dict={}, user_input_form=[]))
    parameters.pop("show_thoughts")

    assert Parameters.model_validate(parameters).model_dump(mode="json")["show_thoughts"] == {"enabled": False}


def test_site_icon_url_uses_signed_url_for_image_icon() -> None:
    site = Site(
        title="Example",
        chat_color_theme=None,
        chat_color_theme_inverted=False,
        icon_type=IconType.IMAGE,
        icon="file-id",
        icon_background=None,
        description=None,
        copyright=None,
        privacy_policy=None,
        custom_disclaimer=None,
        default_language="en-US",
        show_workflow_steps=True,
        use_icon_as_answer_icon=False,
    )

    with patch("controllers.common.fields.file_helpers.get_signed_file_url", return_value="signed") as mock_helper:
        model = Site.model_validate(site)

        assert model.icon_url == "signed"
        mock_helper.assert_called_once_with("file-id")


def test_site_icon_url_is_none_for_non_image_icon() -> None:
    site = Site(
        title="Example",
        chat_color_theme=None,
        chat_color_theme_inverted=False,
        icon_type=IconType.EMOJI,
        icon="file-id",
        icon_background=None,
        description=None,
        copyright=None,
        privacy_policy=None,
        custom_disclaimer=None,
        default_language="en-US",
        show_workflow_steps=True,
        use_icon_as_answer_icon=False,
    )

    with patch("controllers.common.fields.file_helpers.get_signed_file_url") as mock_helper:
        model = Site.model_validate(site)

        assert model.icon_url is None
        mock_helper.assert_not_called()

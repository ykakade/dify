"""Run real Agent App turns up to the worker thread and check which published version they use."""

import json
import logging
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import Decimal
from types import SimpleNamespace

import pytest
from dify_agent.protocol.snapshot import SessionSnapshot
from pytest_mock import MockerFixture
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from core.app.apps.agent_app import app_generator as module
from core.app.apps.agent_app.app_generator import AgentAppGenerator, AgentAppGeneratorError
from core.app.apps.agent_app.session_store import AgentAppSessionScope, AgentAppWorkspaceStore
from core.app.entities.app_invoke_entities import AgentAppGenerateEntity, InvokeFrom
from models.agent import (
    Agent,
    AgentConfigRevision,
    AgentConfigRevisionOperation,
    AgentConfigSnapshot,
    AgentConfigVersionKind,
    AgentScope,
    AgentSource,
    AgentWorkspace,
    AgentWorkspaceBinding,
    AgentWorkspaceOwnerType,
)
from models.agent_config_entities import AgentSoulConfig
from models.enums import ConversationFromSource, MessageStatus
from models.model import App, AppMode, Conversation, EndUser, Message
from tests.helpers.unit.core.model_fixtures import make_model_config
from tests.helpers.unit.model_factories import make_app, make_conversation, make_end_user, make_message

_CREATED_AT = datetime(2026, 12, 1)
_HISTORY = {"messages": []}
_SESSION = SessionSnapshot(
    layers={
        "history": _HISTORY,
        "config": {"initialized": True, "pulled_skill_outputs": {"refund": "old skill"}, "pulled_file_outputs": {}},
        "shell": {"initialized": True, "job_ids": [], "job_offsets": {}},
    }
).model_dump_json()


@dataclass(frozen=True)
class Turns:
    """A conversation bound to version ``snap-a`` of an Agent whose active version is ``snap-b``."""

    session: Session
    app: App
    agent: Agent
    user: EndUser
    conversation: Conversation
    binding: AgentWorkspaceBinding
    entities: list[AgentAppGenerateEntity]

    def send(self, *, new_conversation: bool = False) -> AgentAppGenerateEntity:
        """Send one Web App message and return what its worker was started with."""
        args: dict[str, object] = {"query": "And the refund?", "inputs": {}}
        if not new_conversation:
            args["conversation_id"] = self.conversation.id
        AgentAppGenerator().generate(
            app_model=self.app, user=self.user, args=args, invoke_from=InvokeFrom.WEB_APP, session=self.session
        )
        return self.entities[-1]

    def message_count(self) -> int:
        return self.session.scalar(select(func.count(Message.id))) or 0


def _snapshot(snapshot_id: str, *, version: int, model: str) -> AgentConfigSnapshot:
    soul = {"prompt": {"system_prompt": snapshot_id}}
    soul["model"] = {"plugin_id": "langgenius/openai", "model_provider": "openai", "model": model}
    return AgentConfigSnapshot(
        id=snapshot_id,
        tenant_id="tenant-1",
        agent_id="agent-1",
        version=version,
        config_snapshot=AgentSoulConfig.model_validate(soul),
        home_snapshot_id="home-1",
    )


def _stored_message(
    *,
    metadata: dict[str, object] | None,
    status: MessageStatus = MessageStatus.NORMAL,
    message_id: str = "message-1",
    created_at: datetime = _CREATED_AT,
) -> Message:
    message = make_message(
        message_id=message_id,
        inputs={},
        query="Refund?",
        message="",
        answer="" if metadata is None else "Yes",
        status=status,
        message_unit_price=Decimal(0),
        answer_unit_price=Decimal(0),
        currency="USD",
        from_source=ConversationFromSource.API,
        created_at=created_at,
    )
    message.message_metadata = None if metadata is None else json.dumps(metadata)
    return message


@pytest.fixture
def turns(sqlite_session: Session, mocker: MockerFixture) -> Turns:
    app = make_app(tenant_id="tenant-1", mode=AppMode.AGENT)
    agent = Agent(
        id="agent-1",
        tenant_id="tenant-1",
        name="Agent",
        scope=AgentScope.ROSTER,
        source=AgentSource.AGENT_APP,
        app_id=app.id,
        active_config_snapshot_id="snap-b",
        active_config_has_model=True,
        active_config_is_published=True,
        follow_latest_version=True,
    )
    user = make_end_user(tenant_id="tenant-1")
    conversation = make_conversation(
        mode=AppMode.AGENT,
        inputs={},
        from_source=ConversationFromSource.API,
        from_end_user_id=user.id,
        is_deleted=False,
        agent_workspace_binding_id="binding-1",
    )
    binding = AgentWorkspaceBinding(
        id="binding-1",
        tenant_id="tenant-1",
        app_id=app.id,
        workspace_id="workspace-1",
        agent_id=agent.id,
        base_home_snapshot_id="home-1",
        agent_config_version_id="snap-a",
        agent_config_version_kind=AgentConfigVersionKind.SNAPSHOT,
        backend_binding_ref="backend-binding-1",
        session_snapshot=_SESSION,
    )
    workspace = AgentWorkspace(
        id="workspace-1",
        tenant_id="tenant-1",
        app_id=app.id,
        owner_type=AgentWorkspaceOwnerType.CONVERSATION,
        owner_id=conversation.id,
        owner_scope_key="root",
        backend_workspace_ref="backend-workspace-1",
    )
    sqlite_session.add_all(
        [
            app,
            agent,
            user,
            conversation,
            binding,
            workspace,
            _snapshot("snap-a", version=1, model="old-model"),
            _snapshot("snap-b", version=2, model="new-model"),
            AgentConfigRevision(
                tenant_id="tenant-1",
                agent_id=agent.id,
                current_snapshot_id="snap-b",
                revision=2,
                operation=AgentConfigRevisionOperation.PUBLISH_DRAFT,
            ),
            _stored_message(metadata={"usage": {}}),
        ]
    )
    sqlite_session.commit()

    entities: list[AgentAppGenerateEntity] = []

    def start_worker(**thread: dict[str, object]) -> SimpleNamespace:
        entity = thread["kwargs"]["application_generate_entity"]
        assert isinstance(entity, AgentAppGenerateEntity)
        return SimpleNamespace(start=lambda: entities.append(entity))

    # The model catalog, the worker thread and the response stream need other services.
    mocker.patch.object(module.threading, "Thread", start_worker)
    mocker.patch.object(module, "current_app")
    mocker.patch.object(module, "MessageBasedAppQueueManager")
    mocker.patch.object(module, "create_trace_scope", return_value=None)
    mocker.patch.object(
        module.ModelConfigConverter,
        "convert",
        return_value=make_model_config(provider="openai", model="new-model", mode="chat"),
    )
    mocker.patch.object(AgentAppGenerator, "_handle_response", return_value={})
    mocker.patch.object(module.AgentAppGenerateResponseConverter, "convert", return_value={})
    return Turns(sqlite_session, app, agent, user, conversation, binding, entities)


# spec: agent-v2-conversation-runtime/move-an-idle-conversation-on-its-next-turn
def test_idle_conversation_moves_to_the_latest_version_and_keeps_its_session(turns: Turns) -> None:
    entity = turns.send()

    assert entity.agent_config_snapshot_id == "snap-b"
    assert entity.agent_session_scope_config_version_id == "snap-b"
    assert entity.conversation_id == turns.conversation.id
    turns.session.expire_all()
    assert turns.conversation.agent_workspace_binding_id == "binding-1"
    assert turns.binding.agent_config_version_id == "snap-b"
    assert (turns.binding.workspace_id, turns.binding.backend_binding_ref) == ("workspace-1", "backend-binding-1")
    # The new version pulls its own Skills and installs its own tools.
    assert turns.binding.session_snapshot is not None
    assert SessionSnapshot.model_validate_json(turns.binding.session_snapshot).layers == {"history": _HISTORY}


def test_worker_reopens_the_moved_binding(turns: Turns) -> None:
    entity = turns.send()

    stored = AgentAppWorkspaceStore().load_or_create(_scope(entity.agent_config_snapshot_id))

    assert stored.binding_id == "binding-1"
    assert stored.session_snapshot is not None
    assert "history" in stored.session_snapshot.layers


# spec: agent-v2-conversation-runtime/continue-a-conversation-after-publishing-a-new-version
def test_conversation_stays_pinned_by_default_while_new_ones_use_the_latest_version(turns: Turns) -> None:
    turns.agent.follow_latest_version = False
    turns.session.commit()

    assert turns.send().agent_config_snapshot_id == "snap-a"
    assert turns.binding.agent_config_version_id == "snap-a"
    assert turns.binding.session_snapshot == _SESSION
    assert turns.send(new_conversation=True).agent_config_snapshot_id == "snap-b"


@pytest.mark.parametrize(
    ("block", "reason"),
    [
        pytest.param(
            lambda turns: turns.session.add(
                _stored_message(metadata=None, message_id="message-2", created_at=_CREATED_AT + timedelta(minutes=1))
            ),
            "previous_turn_unfinished",
            id="running",
        ),
        pytest.param(
            lambda turns: turns.session.add(
                _stored_message(
                    metadata={"agent_stop_requested": True},
                    message_id="message-2",
                    created_at=_CREATED_AT + timedelta(minutes=1),
                )
            ),
            "previous_turn_unfinished",
            id="stopping",
        ),
        pytest.param(
            lambda turns: turns.session.add(
                _stored_message(
                    metadata={},
                    status=MessageStatus.PAUSED,
                    message_id="message-2",
                    created_at=_CREATED_AT + timedelta(minutes=1),
                )
            ),
            "previous_turn_unfinished",
            id="paused",
        ),
        pytest.param(lambda turns: setattr(turns.binding, "pending_form_id", "form-1"), "input_pending", id="form"),
        pytest.param(
            lambda turns: setattr(turns.binding, "pending_tool_call_id", "call-1"), "input_pending", id="tool-call"
        ),
        pytest.param(
            lambda turns: setattr(turns.session.get(AgentConfigSnapshot, "snap-b"), "home_snapshot_id", "home-2"),
            "home_changed",
            id="home",
        ),
    ],
)
# spec: agent-v2-conversation-runtime/stay-on-the-current-version-while-the-conversation-cannot-move-safely
def test_conversation_that_cannot_move_safely_stays_on_its_version(
    turns: Turns, caplog: pytest.LogCaptureFixture, block: Callable[[Turns], None], reason: str
) -> None:
    block(turns)
    turns.session.commit()

    with caplog.at_level(logging.INFO, logger=module.__name__):
        entity = turns.send()

    assert entity.agent_config_snapshot_id == "snap-a"
    assert turns.binding.agent_config_version_id == "snap-a"
    assert turns.binding.session_snapshot == _SESSION
    assert f"reason={reason}" in caplog.text


def test_failed_previous_turn_does_not_block_the_move(turns: Turns) -> None:
    turns.session.add(
        _stored_message(
            metadata=None,
            status=MessageStatus.ERROR,
            message_id="message-2",
            created_at=_CREATED_AT + timedelta(minutes=1),
        )
    )
    turns.session.commit()

    assert turns.send().agent_config_snapshot_id == "snap-b"


# spec: agent-v2-conversation-runtime/another-turn-changes-the-conversation-first
def test_turn_fails_cleanly_when_another_turn_starts_before_it_is_recorded(
    turns: Turns, monkeypatch: pytest.MonkeyPatch
) -> None:
    def prepare_while_another_turn_starts(*_args: object, **_kwargs: object) -> dict[str, object]:
        turns.session.add(
            _stored_message(metadata=None, message_id="message-2", created_at=_CREATED_AT + timedelta(minutes=1))
        )
        turns.session.commit()
        return {}

    monkeypatch.setattr(AgentAppGenerator, "_prepare_user_inputs", prepare_while_another_turn_starts)

    with pytest.raises(AgentAppGeneratorError, match="Another turn of this conversation is in progress"):
        turns.send()

    turns.session.rollback()
    assert turns.binding.agent_config_version_id == "snap-a"
    assert turns.binding.session_snapshot == _SESSION
    assert turns.message_count() == 2
    assert turns.entities == []


def test_version_change_rolls_back_when_the_message_cannot_be_recorded(
    turns: Turns, monkeypatch: pytest.MonkeyPatch
) -> None:
    def fail_after_flush(*_args: object, **_kwargs: object) -> None:
        raise RuntimeError("database unavailable")

    monkeypatch.setattr(turns.session, "refresh", fail_after_flush)

    with pytest.raises(RuntimeError, match="database unavailable"):
        turns.send()

    assert turns.binding.agent_config_version_id == "snap-a"
    assert turns.binding.session_snapshot == _SESSION


def _scope(version_id: str) -> AgentAppSessionScope:
    return AgentAppSessionScope(
        tenant_id="tenant-1",
        app_id="app-1",
        conversation_id="conversation-1",
        agent_id="agent-1",
        agent_config_snapshot_id=version_id,
        home_snapshot_id="home-1",
    )


def test_late_save_of_the_old_version_does_not_restore_its_setup_state(turns: Turns) -> None:
    """The client can send the next message before the previous worker has saved its session."""
    turns.send()
    late = SessionSnapshot.model_validate_json(_SESSION)
    late = SessionSnapshot(layers={**late.layers, "history": {"messages": [{"kind": "late"}]}})

    AgentAppWorkspaceStore().save_active_snapshot(scope=_scope("snap-a"), binding_id="binding-1", snapshot=late)

    turns.session.expire_all()
    assert turns.binding.session_snapshot is not None
    assert SessionSnapshot.model_validate_json(turns.binding.session_snapshot).layers == {
        "history": {"messages": [{"kind": "late"}]}
    }

    AgentAppWorkspaceStore().save_active_snapshot(scope=_scope("snap-b"), binding_id="binding-1", snapshot=late)
    turns.session.expire_all()
    assert "config" in SessionSnapshot.model_validate_json(turns.binding.session_snapshot).layers

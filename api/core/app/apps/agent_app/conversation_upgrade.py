"""Decide when a published conversation may leave the Agent version it is pinned to.

Invariant: a conversation changes version only between turns, and only when its
Workspace, materialized Home and message history stay valid for the new version.
If any check fails the existing binding is left untouched.
"""

import json
from enum import StrEnum

from dify_agent.protocol.snapshot import SessionSnapshot
from sqlalchemy import select
from sqlalchemy.orm import Session

from models.agent import AgentWorkspaceBinding
from models.enums import MessageStatus
from models.model import Message

# These modules cache work done for one config version: pulled Skills and files,
# and installed CLI tools. Their ``initialized`` flag would suppress the new
# version's setup, so they start empty after a move.
_VERSION_SCOPED_LAYERS = frozenset({"config", "shell"})


class ConversationUpgradeBlocker(StrEnum):
    """Why a conversation has to stay on its current version for this turn."""

    HOME_CHANGED = "home_changed"
    INPUT_PENDING = "input_pending"
    PREVIOUS_TURN_UNFINISHED = "previous_turn_unfinished"


def find_upgrade_blocker(
    *, session: Session, binding: AgentWorkspaceBinding, conversation_id: str, target_home_snapshot_id: str | None
) -> ConversationUpgradeBlocker | None:
    """Return the first reason that keeps the binding on its version, or None if it may move.

    The binding is the active participant of ``conversation_id``, and
    ``target_home_snapshot_id`` is the Home of the version it would move to. This
    function only reads.
    """
    # Sandbox backends that keep Home and Workspace in one resource cannot attach
    # a different Home to an existing Workspace, so the files would be lost.
    if target_home_snapshot_id != binding.base_home_snapshot_id:
        return ConversationUpgradeBlocker.HOME_CHANGED
    if binding.pending_form_id is not None or binding.pending_tool_call_id is not None:
        return ConversationUpgradeBlocker.INPUT_PENDING
    latest = session.execute(
        select(Message.status, Message.message_metadata)
        .where(Message.conversation_id == conversation_id)
        .order_by(Message.created_at.desc(), Message.id.desc())
        .limit(1)
    ).first()
    if latest is not None and not _turn_finished(latest.status, latest.message_metadata):
        return ConversationUpgradeBlocker.PREVIOUS_TURN_UNFINISHED
    return None


def _turn_finished(status: MessageStatus, message_metadata: str | None) -> bool:
    """Tell whether a stored message belongs to a run that can no longer touch the session.

    Metadata is first written with the final answer, so a message without it is
    still running. A stop request is not an outcome either: the worker saves the
    session after the backend confirms the cancellation.
    """
    if status == MessageStatus.ERROR:
        return True
    if status == MessageStatus.PAUSED or not message_metadata:
        return False
    metadata = json.loads(message_metadata)
    return not (isinstance(metadata, dict) and metadata.get("agent_stop_requested"))


def reset_version_scoped_state(session_snapshot: str) -> str:
    """Drop setup state of the old version and keep everything else, including the message history.

    Accept a stored session in any supported schema version. Raise a validation
    error for an invalid one instead of discarding the history.
    """
    snapshot = SessionSnapshot.model_validate_json(session_snapshot)
    layers = {name: state for name, state in snapshot.layers.items() if name not in _VERSION_SCOPED_LAYERS}
    return SessionSnapshot(layers=layers).model_dump_json()


__all__ = ["ConversationUpgradeBlocker", "find_upgrade_blocker", "reset_version_scoped_state"]

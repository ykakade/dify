# Agent V2 Conversation Runtime

## Purpose

Define configuration selection and conversation ownership for standalone Agent V2 chat in Console Preview, the published Web App, and the Service API. Workflow nodes are covered by [Workflow Execution](../agent-v2-workflow-execution/spec.md). This spec does not define the standalone Agent backend protocol. See [Lifecycle](../agent-v2-lifecycle/spec.md#terminology) for draft and snapshot terminology.

For standalone backend behavior, see [Backend Run](../agent-v2-backend-run/spec.md) and [Backend Session](../agent-v2-backend-session/spec.md).

## Requirements

### Requirement: Select Published Configuration for Public Conversations

The Web App and Service API SHALL require a published Agent configuration for public generation. A new conversation SHALL use the active published snapshot, not unpublished shared or personal draft edits. When an existing conversation already owns a workspace binding, generation SHALL use the immutable snapshot associated with that binding, except when the conversation moves under [Follow the Latest Published Version](#requirement-follow-the-latest-published-version). Generation SHALL NOT substitute the latest active snapshot if the binding or its generation is unavailable or invalid.

#### Scenario: Start a conversation while newer draft changes are pending

- **GIVEN** the Agent has published configuration A and unpublished draft configuration B
- **WHEN** a caller starts a new Web App or Service API conversation
- **THEN** the conversation runs with A, not B

#### Scenario: Continue a conversation after publishing a new version

- **GIVEN** an existing conversation is bound to published configuration A and configuration B is now active
- **AND** the Agent does not follow the latest published version
- **WHEN** its owner continues that conversation and its binding is valid
- **THEN** it runs with A
- **AND** a new conversation runs with B

#### Scenario: Reject an unavailable conversation binding

- **GIVEN** an existing conversation has a binding reference that cannot be resolved or does not match its recorded generation
- **WHEN** its owner requests another turn
- **THEN** generation fails without switching the conversation to the current active snapshot

### Requirement: Follow the Latest Published Version

An Agent SHALL have a setting that lets its existing published conversations follow the latest published version. The setting SHALL be off by default. When it is on, a conversation bound to an earlier version SHALL move to the active version at the start of its next turn, and only when all of these conditions are true:

- its previous turn has finished and no stop request for that turn is still being processed;
- it is not waiting for human input or for a tool result;
- both versions use the same base Home.

A move SHALL keep the conversation, its message history and its workspace files, and SHALL set up the Skills, files and command-line tools of the new version. When a condition is not true, the turn SHALL run on the earlier version, and the system SHALL record the reason for the operator. The setting SHALL NOT affect Console Preview, Build chat, or Workflow nodes. Turning it off SHALL NOT return a moved conversation to its earlier version.

#### Scenario: Move an idle conversation on its next turn

- **GIVEN** the setting is on, a conversation is bound to version A, and version B is now active with the same base Home
- **WHEN** its owner sends a message after the previous turn has finished
- **THEN** the turn runs with B and keeps the message history and workspace of the conversation

#### Scenario: Stay on the current version while the conversation cannot move safely

- **GIVEN** the setting is on and version B is active
- **WHEN** a conversation bound to version A gets a message while its previous turn is unfinished, an input is pending, or B uses a different base Home
- **THEN** the turn runs with A and the binding does not change

#### Scenario: Another turn changes the conversation first

- **GIVEN** a turn has selected version B for a conversation bound to version A
- **WHEN** another turn starts on A before the first one is recorded
- **THEN** the first turn fails without recording a message or changing the binding

### Requirement: Keep Console Preview Separate from Build and Published Chat

Console Preview SHALL be available on Cloud and Enterprise and SHALL use the shared draft, not the personal build draft or published snapshot. Preview conversations SHALL be scoped to the workspace, Agent, and account. A request with no conversation ID SHALL start a new conversation; a supplied ID SHALL identify the caller's current Preview conversation in that scope.

#### Scenario: Preview distinct shared and personal drafts

- **GIVEN** Preview is available and the shared draft and caller's personal build draft have different instructions
- **WHEN** the caller sends a message in Console Preview
- **THEN** Preview runs against the shared draft rather than the personal build draft

#### Scenario: Reject a non-current or unowned conversation

- **WHEN** a caller sends a Preview message with a conversation ID other than their current Preview conversation for that Agent
- **THEN** the system reports the conversation as not found without invoking generation

#### Scenario: Attempt Preview on Community Edition

- **WHEN** a caller requests Console Preview generation on Community Edition
- **THEN** the API responds with `403 agent_preview_unavailable` before creating a Preview conversation

## Verification References

- [Agent app generator tests](../../../api/tests/unit_tests/core/app/apps/agent_app/test_app_generator.py) cover published snapshot selection and rejection of an unavailable or mismatched existing conversation binding.
- [Conversation upgrade tests](../../../api/tests/unit_tests/core/app/apps/agent_app/test_conversation_upgrade.py) cover the move to the latest published version and the conditions that prevent it.
- [Console Agent API tests](../../../api/tests/unit_tests/controllers/console/agent/test_api_access.py) cover Preview over SSE, conversation ownership checks, and deployment gating. Published Web App and Service API happy paths are executable examples in [Lifecycle](../agent-v2-lifecycle/spec.md) and [Access](../agent-v2-access/spec.md).

"""Agent conversation version policy endpoints and contracts."""

from http import HTTPStatus
from uuid import UUID

from flask_restx import Resource
from pydantic import BaseModel, Field

from controllers.common.rbac import AgentId, RBACCheck
from controllers.common.schema import register_response_schema_models, register_schema_models
from controllers.console import console_ns
from controllers.console.flask_admission import console_account_admission
from controllers.console.wraps import RBACPermission, model_validate
from extensions.ext_application_services import application_services
from libs.external_api import error_responses
from machinery.context import RequestContext
from models.account import TenantAccountRole
from services.agent.agent_app_contracts import AgentAppNotFoundError
from services.agent.errors import AgentNotFoundError


class AgentConversationVersionPayload(BaseModel):
    follow_latest: bool = Field(
        ..., description="Move existing conversations to the latest published version on their next safe turn"
    )


class AgentConversationVersionResponse(BaseModel):
    follow_latest: bool


register_schema_models(console_ns, AgentConversationVersionPayload)
register_response_schema_models(console_ns, AgentConversationVersionResponse)


@console_ns.route("/agent/<uuid:agent_id>/conversation-version")
class AgentConversationVersionApi(Resource):
    @error_responses(AgentNotFoundError)
    @console_ns.response(
        HTTPStatus.OK,
        "Agent conversation version policy",
        console_ns.models[AgentConversationVersionResponse.__name__],
    )
    @console_account_admission(rbac_checks=[RBACCheck(RBACPermission.AGENT_ACCESS_POINT_VIEW, AgentId())])
    def get(self, request_context: RequestContext, agent_id: UUID) -> dict[str, object]:
        """Return the version policy of an Agent visible to the admitted account."""
        try:
            policy = application_services().agent_apps.conversation_version.get(request_context, str(agent_id))
        except AgentAppNotFoundError as exc:
            raise AgentNotFoundError from exc
        return AgentConversationVersionResponse(follow_latest=policy.follow_latest).model_dump(mode="json")

    @error_responses(AgentNotFoundError)
    @console_ns.expect(console_ns.models[AgentConversationVersionPayload.__name__])
    @console_ns.response(
        HTTPStatus.OK,
        "Agent conversation version policy updated",
        console_ns.models[AgentConversationVersionResponse.__name__],
    )
    @console_ns.response(HTTPStatus.FORBIDDEN, "Insufficient permissions")
    @console_account_admission(
        allowed_roles=frozenset({TenantAccountRole.ADMIN, TenantAccountRole.OWNER}),
        rbac_checks=[RBACCheck(RBACPermission.AGENT_ACCESS_POINT_MANAGE, AgentId())],
    )
    @model_validate(AgentConversationVersionPayload)
    def put(
        self, req_data: AgentConversationVersionPayload, request_context: RequestContext, agent_id: UUID
    ) -> dict[str, object]:
        """Change the version policy and return the committed state."""
        try:
            policy = application_services().agent_apps.conversation_version.set_follow_latest(
                request_context, str(agent_id), req_data.follow_latest
            )
        except AgentAppNotFoundError as exc:
            raise AgentNotFoundError from exc
        return AgentConversationVersionResponse(follow_latest=policy.follow_latest).model_dump(mode="json")

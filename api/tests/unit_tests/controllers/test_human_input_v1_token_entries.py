"""Route Console, Backstage and public V1 form tokens through their real HTTP and authorization boundaries."""

from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import uuid4

import pytest
from flask import Response, g
from flask.testing import FlaskClient
from sqlalchemy.orm import Session, sessionmaker

from controllers.console import human_input_form as console_controller
from controllers.web import human_input_form as web_controller
from core.db.session_factory import session_factory
from core.workflow.nodes.human_input.entities import FormDefinition, ParagraphInputConfig, UserActionConfig
from core.workflow.nodes.human_input.enums import HumanInputFormStatus
from dify_app import DifyApp
from enums import DeploymentEdition
from extensions.ext_login import DifyLoginManager
from libs.external_api import ExternalApi
from models.account import Account, TenantAccountJoin, TenantAccountRole
from models.human_input import HumanInputForm, HumanInputFormRecipient, RecipientType
from tests.helpers.unit.config_override import apply_config_overrides
from tests.helpers.unit.model_factories import make_account, make_tenant

# The database stores naive UTC, so a non-UTC server must not shift the timestamp.
_EXPIRES_AT = datetime(2099, 1, 1)
_SUBMISSION = {"inputs": {"note": "Looks good"}, "action": "approve"}


@dataclass
class FormEntries:
    console: FlaskClient
    public: FlaskClient
    sessions: sessionmaker[Session]
    form_id: str
    foreign_form_id: str
    actor: Account | None

    def console_path(self, recipient_type: RecipientType) -> str:
        return f"/console/api/form/human_input/{_token(self.form_id, recipient_type)}"

    def public_path(self, recipient_type: RecipientType) -> str:
        return f"/api/form/human_input/{_token(self.form_id, recipient_type)}"

    def assert_untouched(self) -> None:
        with self.sessions() as session:
            form = session.get(HumanInputForm, self.form_id)
            assert form is not None
            assert form.status == HumanInputFormStatus.WAITING
            assert form.submitted_at is None
            assert form.submitted_data is None


def _token(form_id: str, recipient_type: RecipientType) -> str:
    # access_token holds at most 32 characters.
    return f"{recipient_type.value[:12]}-{form_id[-12:]}"


def _add_form(session: Session, *, tenant_id: str) -> str:
    form_id = str(uuid4())
    definition = FormDefinition(
        form_content="Review {{#start.title#}} {{#$output.note#}}",
        inputs=[ParagraphInputConfig(output_variable_name="note")],
        user_actions=[UserActionConfig(id="approve", title="Approve")],
        rendered_content="Review the budget {{#$output.note#}}",
        expiration_time=_EXPIRES_AT,
        default_values={"note": "Draft"},
        node_title="Approval",
        display_in_ui=True,
    )
    session.add(
        HumanInputForm(
            id=form_id,
            tenant_id=tenant_id,
            app_id=str(uuid4()),
            workflow_run_id=None,
            node_id="approval",
            form_definition=definition.model_dump_json(),
            rendered_content=definition.rendered_content,
            expiration_time=_EXPIRES_AT,
        )
    )
    session.add_all(
        HumanInputFormRecipient(
            form_id=form_id,
            delivery_id=str(uuid4()),
            recipient_type=recipient_type,
            recipient_payload="{}",
            access_token=_token(form_id, recipient_type),
        )
        for recipient_type in (RecipientType.CONSOLE, RecipientType.BACKSTAGE, RecipientType.STANDALONE_WEB_APP)
    )
    return form_id


@pytest.fixture(scope="module")
def console_app() -> DifyApp:
    """Mount the Console namespace once; requests act as the member stored by the running test."""
    app = DifyApp(__name__)
    manager = DifyLoginManager(app)

    @manager.unauthorized_handler
    def unauthorized() -> Response:
        return Response(
            '{"code":"unauthorized","message":"Login required","status":401}', status=401, mimetype="application/json"
        )

    @app.before_request
    def load_session_actor() -> None:
        g._login_user = app.extensions["test_form_entries"].actor

    ExternalApi(app).add_namespace(console_controller.console_ns, path="/console/api")
    return app


@pytest.fixture(scope="module")
def public_app() -> DifyApp:
    app = DifyApp(__name__)
    ExternalApi(app).add_namespace(web_controller.web_ns, path="/api")
    return app


@pytest.fixture
def entries(
    console_app: DifyApp,
    public_app: DifyApp,
    sqlite_session_factory: sessionmaker[Session],
    monkeypatch: pytest.MonkeyPatch,
) -> FormEntries:
    tenant = make_tenant(tenant_id=str(uuid4()))
    account = make_account(account_id=str(uuid4()), tenant=tenant, role=TenantAccountRole.OWNER)
    with sqlite_session_factory.begin() as session:
        session.add_all(
            [
                tenant,
                account,
                TenantAccountJoin(tenant_id=tenant.id, account_id=account.id, role=TenantAccountRole.OWNER),
            ]
        )
        form_id = _add_form(session, tenant_id=tenant.id)
        foreign_form_id = _add_form(session, tenant_id=str(uuid4()))
    apply_config_overrides(
        monkeypatch, DEPLOYMENT_EDITION=DeploymentEdition.CLOUD, LOGIN_DISABLED=False, RBAC_ENABLED=False
    )
    monkeypatch.setattr(session_factory, "get_session_maker", lambda: sqlite_session_factory)
    # Isolate CSRF and Redis; keep login, recipient and role admission real.
    monkeypatch.setattr("libs.login.check_csrf_token", lambda _request, _user_id: None)
    for limiter in ("_FORM_SUBMIT_RATE_LIMITER", "_FORM_ACCESS_RATE_LIMITER", "_FORM_UPLOAD_TOKEN_RATE_LIMITER"):
        monkeypatch.setattr(f"controllers.web.human_input_form.{limiter}.is_rate_limited", lambda _ip: False)
        monkeypatch.setattr(f"controllers.web.human_input_form.{limiter}.increment_rate_limit", lambda _ip: None)
    scenario = FormEntries(
        console_app.test_client(), public_app.test_client(), sqlite_session_factory, form_id, foreign_form_id, account
    )
    monkeypatch.setitem(console_app.extensions, "test_form_entries", scenario)
    return scenario


@pytest.mark.parametrize(
    ("recipient_type", "role"),
    [
        (RecipientType.CONSOLE, TenantAccountRole.NORMAL),
        (RecipientType.BACKSTAGE, TenantAccountRole.ADMIN),
        (RecipientType.BACKSTAGE, TenantAccountRole.OWNER),
    ],
)
def test_console_api_reads_and_submits_signed_in_forms(
    entries: FormEntries, recipient_type: RecipientType, role: TenantAccountRole
) -> None:
    assert entries.actor is not None
    entries.actor.role = role
    path = entries.console_path(recipient_type)

    definition = entries.console.get(path)

    assert definition.status_code == 200
    assert definition.json is not None
    assert definition.json["rendered_content"] == "Review the budget {{#$output.note#}}"
    assert definition.json["default_values"] == {"note": "Draft"}
    assert definition.json["user_actions"] == [{"id": "approve", "title": "Approve", "button_style": "default"}]
    assert [item["output_variable_name"] for item in definition.json["inputs"]] == ["note"]
    assert definition.json["expiration_time"] == int(_EXPIRES_AT.replace(tzinfo=UTC).timestamp())
    entries.assert_untouched()

    assert entries.console.post(path, json=_SUBMISSION).status_code == 200
    with entries.sessions() as session:
        form = session.get(HumanInputForm, entries.form_id)
        assert form is not None
        assert form.status == HumanInputFormStatus.SUBMITTED
        assert form.submission_user_id == entries.actor.id
        assert form.completed_by_recipient_id is not None
        recipient = session.get(HumanInputFormRecipient, form.completed_by_recipient_id)
        assert recipient is not None
        assert recipient.recipient_type == recipient_type

    assert entries.console.get(path).status_code == 412


def test_console_api_requires_owner_or_admin_for_backstage_tokens(
    entries: FormEntries, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert entries.actor is not None
    path = entries.console_path(RecipientType.BACKSTAGE)
    # RBAC opens the legacy role helpers to every member; Backstage must still check the role.
    for rbac_enabled in (False, True):
        apply_config_overrides(monkeypatch, RBAC_ENABLED=rbac_enabled)
        for role in (TenantAccountRole.EDITOR, TenantAccountRole.NORMAL, TenantAccountRole.DATASET_OPERATOR):
            entries.actor.role = role
            for response in (entries.console.get(path), entries.console.post(path, json=_SUBMISSION)):
                assert response.status_code == 403
                assert response.json is not None
                assert response.json["code"] == "forbidden"
                assert "budget" not in response.text
    entries.assert_untouched()


def test_console_api_hides_public_foreign_and_unknown_tokens(entries: FormEntries) -> None:
    for path in (
        entries.console_path(RecipientType.STANDALONE_WEB_APP),
        f"/console/api/form/human_input/{_token(entries.foreign_form_id, RecipientType.CONSOLE)}",
        f"/console/api/form/human_input/{_token(entries.foreign_form_id, RecipientType.BACKSTAGE)}",
        "/console/api/form/human_input/unknown",
    ):
        assert entries.console.get(path).status_code == 404
        assert entries.console.post(path, json=_SUBMISSION).status_code == 404
    entries.assert_untouched()


def test_console_api_requires_login(entries: FormEntries) -> None:
    entries.actor = None
    for recipient_type in (RecipientType.CONSOLE, RecipientType.BACKSTAGE):
        path = entries.console_path(recipient_type)
        assert entries.console.get(path).status_code == 401
        assert entries.console.post(path, json=_SUBMISSION).status_code == 401
    entries.assert_untouched()


def test_public_api_rejects_signed_in_tokens(entries: FormEntries, monkeypatch: pytest.MonkeyPatch) -> None:
    def refuse_upload_token() -> None:
        pytest.fail("a rejected token must not reach the upload service")

    monkeypatch.setattr(web_controller, "application_services", refuse_upload_token)
    for recipient_type in (RecipientType.CONSOLE, RecipientType.BACKSTAGE):
        path = entries.public_path(recipient_type)
        for response in (
            entries.public.get(path),
            entries.public.post(path, json=_SUBMISSION),
            entries.public.post(f"{path}/upload-token"),
        ):
            assert response.status_code == 404
            assert "budget" not in response.text
    entries.assert_untouched()

    # The form's own public token still works.
    public_path = entries.public_path(RecipientType.STANDALONE_WEB_APP)
    assert entries.public.post(public_path, json=_SUBMISSION).status_code == 200

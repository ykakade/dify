from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any, NamedTuple

from core.workflow.nodes.human_input.entities import FormInputConfig, SelectInputConfig
from core.workflow.nodes.human_input.enums import ValueSourceType
from core.workflow.nodes.human_input.pause_reason import (
    DifyHITLEventType,
    HumanInputRequired,
    PauseReason,
)
from enums.human_input import HumanInputSurface
from graphon.runtime.runtime_state_protocol import ReadOnlyVariablePool
from graphon.variables import ArrayStringSegment
from models.human_input import ApprovalChannel, RecipientType

# Each surface acts on exactly one recipient type, so a missing token is never
# replaced by another recipient's token. CONSOLE is ordinary debugger and Explore
# interaction; BACKSTAGE is the administrative link in run logs and pause details.
# The public form endpoint also accepts email links; its admission rules are separate.
ALLOWED_RECIPIENT_TYPES_BY_SURFACE: dict[HumanInputSurface, frozenset[RecipientType]] = {
    HumanInputSurface.SERVICE_API: frozenset({RecipientType.STANDALONE_WEB_APP}),
    HumanInputSurface.CONSOLE: frozenset({RecipientType.CONSOLE}),
    HumanInputSurface.BACKSTAGE: frozenset({RecipientType.BACKSTAGE}),
    HumanInputSurface.OPENAPI: frozenset({RecipientType.STANDALONE_WEB_APP}),
    HumanInputSurface.WEB_APP: frozenset({RecipientType.STANDALONE_WEB_APP}),
}


def is_recipient_type_allowed_for_surface(
    recipient_type: RecipientType | None,
    surface: HumanInputSurface,
) -> bool:
    if recipient_type is None:
        return False
    return recipient_type in ALLOWED_RECIPIENT_TYPES_BY_SURFACE[surface]


class FormDisposition(NamedTuple):
    """How a paused form resolves for one API surface.

    A form's recipients split into those the surface may act on (yielding a resume
    `form_token`) and those it may not (their channels named in `approval_channels`
    so the caller is told where approval actually happens instead).
    """

    form_token: str | None
    approval_channels: list[ApprovalChannel]


def disposition_for_surface(
    recipients: Sequence[tuple[RecipientType, str]],
    *,
    surface: HumanInputSurface,
) -> FormDisposition:
    """Select from existing recipients for an explicit response entry, without I/O.

    Only nonempty tokens allowed by the surface are actionable; an empty allowed
    subset yields no token. Other recipients contribute approval channels, except
    channels the caller can already act on: Console and Backstage share one channel,
    so a form with both recipients does not send a Console caller back to Console.
    """
    allowed = ALLOWED_RECIPIENT_TYPES_BY_SURFACE[surface]
    actionable = [(recipient_type, token) for recipient_type, token in recipients if recipient_type in allowed]
    form_token = next((token for _, token in actionable if token), None)
    covered_channels = {recipient_type.approval_channel for recipient_type, token in actionable if token}
    return FormDisposition(
        form_token=form_token,
        approval_channels=sorted(
            {recipient_type.approval_channel for recipient_type, _ in recipients if recipient_type not in allowed}
            - covered_channels
        ),
    )


def enrich_human_input_pause_reasons(
    reasons: Sequence[Mapping[str, Any]],
    *,
    dispositions_by_form_id: Mapping[str, FormDisposition],
    expiration_times_by_form_id: Mapping[str, int],
) -> list[dict[str, Any]]:
    enriched: list[dict[str, Any]] = []
    for reason in reasons:
        updated = dict(reason)
        if updated.get("TYPE") == DifyHITLEventType.HUMAN_INPUT_REQUIRED:
            form_id = updated.get("form_id")
            if isinstance(form_id, str):
                disposition = dispositions_by_form_id.get(form_id)
                updated["form_token"] = disposition.form_token if disposition else None
                updated["approval_channels"] = list(disposition.approval_channels) if disposition else []
                expiration_time = expiration_times_by_form_id.get(form_id)
                if expiration_time is not None:
                    updated["expiration_time"] = expiration_time
        enriched.append(updated)
    return enriched


def resolve_variable_select_input_options(
    inputs: Sequence[FormInputConfig],
    *,
    variable_pool: ReadOnlyVariablePool | None,
) -> list[FormInputConfig]:
    """Resolve variable-backed select options to runtime values."""

    # Convert variable-backed options into a self-contained constant source so
    # downstream callers do not need the runtime variable pool or selector.
    resolved_inputs: list[FormInputConfig] = []

    if variable_pool is None:
        return list(inputs)

    for form_input in inputs:
        if not isinstance(form_input, SelectInputConfig):
            resolved_inputs.append(form_input)
            continue

        option_source = form_input.option_source
        if option_source.type != ValueSourceType.VARIABLE:
            resolved_inputs.append(form_input)
            continue

        option_values = variable_pool.get(option_source.selector)
        if option_values is None:
            resolved_inputs.append(form_input)
            continue
        if not isinstance(option_values, ArrayStringSegment):
            raise TypeError(f"expected ArrayStringSegment, got {type(option_values)}")

        updated_option_source = option_source.model_copy(
            update={
                "type": ValueSourceType.CONSTANT,
                "selector": (),
                "value": option_values.value,
            }
        )
        resolved_inputs.append(
            form_input.model_copy(
                update={"option_source": updated_option_source},
            )
        )
    return resolved_inputs


def resolve_human_input_pause_reason_inputs(
    reasons: Sequence[PauseReason],
    *,
    variable_pool: ReadOnlyVariablePool | None,
) -> list[PauseReason]:
    if variable_pool is None:
        return list(reasons)

    resolved_reasons: list[PauseReason] = []
    for reason in reasons:
        if not isinstance(reason, HumanInputRequired):
            resolved_reasons.append(reason)
            continue
        resolved_inputs = resolve_variable_select_input_options(
            reason.inputs,
            variable_pool=variable_pool,
        )
        resolved_reasons.append(reason.model_copy(update={"inputs": resolved_inputs}))
    return resolved_reasons

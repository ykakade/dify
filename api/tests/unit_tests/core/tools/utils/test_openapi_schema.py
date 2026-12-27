from collections.abc import Mapping
from copy import deepcopy

import pytest

from core.tools.utils.openapi_schema import resolve_body_schema, resolve_reference, resolve_schema


def _document(**schemas: object) -> dict[str, object]:
    return {"components": {"schemas": schemas}}


def _ref(name: str) -> dict[str, str]:
    return {"$ref": f"#/components/schemas/{name}"}


@pytest.mark.parametrize(
    ("reference", "expected"),
    [
        ("#/paths/~1pets~1{id}/get/parameters/1", {"name": "second"}),
        ("#/paths/~1pets~1%7Bid%7D/get/parameters/0", {"name": "first"}),
        ("#/components/schemas/a~0b", {"type": "string"}),
    ],
)
def test_resolve_reference_decodes_pointer_tokens(reference: str, expected: dict[str, str]) -> None:
    document = {
        "paths": {"/pets/{id}": {"get": {"parameters": [{"name": "first"}, {"name": "second"}]}}},
        "components": {"schemas": {"a~b": {"type": "string"}}},
    }

    assert resolve_reference(document, reference) == expected


@pytest.mark.parametrize(
    "reference",
    [
        "#/components/schemas/Missing",
        "#/components/schemas/Pet/type/deeper",
        "#/components/list/1",
        "#/components/list/-1",
        "https://example.invalid/pets.yaml#/components/schemas/Pet",
        "Pet",
    ],
)
def test_resolve_reference_rejects_missing_and_external_targets(reference: str) -> None:
    document = {"components": {"schemas": {"Pet": {"type": "string"}}, "list": ["only"]}}

    with pytest.raises(LookupError, match="Cannot resolve reference"):
        resolve_reference(document, reference)


@pytest.mark.parametrize(
    ("schema", "expected"),
    [
        pytest.param(_ref("Limit"), {"type": "integer", "default": 20, "description": "Limit"}, id="ref"),
        pytest.param(_ref("Alias"), {"type": "integer", "default": 20, "description": "Limit"}, id="ref-chain"),
        pytest.param(
            {**_ref("Limit"), "default": 0, "description": "Offset"},
            {"type": "integer", "default": 0, "description": "Offset"},
            id="ref-siblings-win",
        ),
        pytest.param(
            {"description": "Own", "allOf": [_ref("Limit"), {"default": 5, "maximum": 9}]},
            {"description": "Own", "type": "integer", "default": 20, "maximum": 9},
            id="own-keywords-then-earlier-members-win",
        ),
        pytest.param(
            {"allOf": [{"allOf": [_ref("Alias")]}]},
            {"type": "integer", "default": 20, "description": "Limit"},
            id="nested-all-of",
        ),
        pytest.param(
            {"type": "array", "items": _ref("Upload")},
            {"type": "array", "items": {"type": "string", "format": "binary"}},
            id="array-items",
        ),
        pytest.param(
            {"type": ["integer", "null"], "allOf": [{"type": "integer"}]},
            {"type": ["integer", "null"]},
            id="type-unions-are-not-concatenated",
        ),
        pytest.param(
            {"required": ["a"], "enum": [1], "allOf": [{"required": ["a", "b"], "enum": [1, 2]}]},
            {"required": ["a", "b"], "enum": [1, 2]},
            id="required-and-enum-are-united",
        ),
        pytest.param(True, {}, id="boolean-schema"),
    ],
)
def test_resolve_schema_merges_composition(schema: object, expected: dict[str, object]) -> None:
    document = _document(
        Limit={"type": "integer", "default": 20, "description": "Limit"},
        Alias=_ref("Limit"),
        Upload={"type": "string", "format": "binary"},
    )

    assert resolve_schema(document, schema) == expected


@pytest.mark.parametrize(
    "schema",
    [_ref("Missing"), {"$ref": "other.yaml#/Pet"}, {"type": "array", "items": _ref("Missing")}],
)
def test_resolve_schema_keeps_unresolvable_references(schema: dict[str, object]) -> None:
    assert resolve_schema(_document(), schema) == schema


def test_resolve_schema_terminates_on_cycles() -> None:
    document = _document(
        Loop=_ref("Pool"),
        Pool={"description": "Pool", "allOf": [_ref("Loop")]},
        Tree={"type": "array", "items": _ref("Tree")},
    )

    assert resolve_schema(document, _ref("Loop")) == {"description": "Pool"}
    assert resolve_schema(document, _ref("Tree")) == {
        "type": "array",
        "items": {"type": "array", "items": _ref("Tree")},
    }


def test_resolve_schema_follows_shared_ancestors_once() -> None:
    """Each level refers to the next one twice, which would take 2**60 steps if every path were expanded."""
    schemas: dict[str, object] = {f"L{i}": {"allOf": [_ref(f"L{i + 1}"), _ref(f"L{i + 1}")]} for i in range(60)}

    assert resolve_schema(_document(**schemas, L60={"type": "integer"}), _ref("L0")) == {"type": "integer"}


def test_resolve_body_schema_combines_composed_properties_without_modifying_the_document() -> None:
    document = _document(
        Base={
            "type": "object",
            "required": ["id"],
            "properties": {"id": _ref("Id"), "size": {"type": "integer", "description": "Base size"}},
        },
        Id={"type": "integer", "description": "Identifier"},
    )
    original = deepcopy(document)
    schema = {
        "allOf": [
            {"required": ["name"], "properties": {"name": {"type": "string"}, "size": {"description": "Own size"}}},
            _ref("Base"),
        ]
    }

    assert resolve_body_schema(document, schema) == {
        "type": "object",
        "required": ["name", "id"],
        "properties": {
            "name": {"type": "string"},
            "size": {"type": "integer", "description": "Own size"},
            "id": {"type": "integer", "description": "Identifier"},
        },
    }
    assert document == original


@pytest.mark.parametrize(
    ("schema", "expected"),
    [
        pytest.param(_ref("Status"), {"enum": ["open"], **_ref("Status")}, id="untyped-component"),
        pytest.param(_ref("Missing"), _ref("Missing"), id="missing-component"),
        pytest.param({**_ref("Missing"), "type": "integer"}, {"type": "integer"}, id="typed-next-to-missing"),
        pytest.param(_ref("Optional"), {"anyOf": [{"type": "integer"}, {"type": "null"}]}, id="any-of"),
    ],
)
def test_resolve_body_schema_keeps_a_property_ref_only_without_a_type(
    schema: Mapping[str, object], expected: dict[str, object]
) -> None:
    document = _document(
        Status={"enum": ["open"]},
        Optional={"anyOf": [{"type": "integer"}, {"type": "null"}]},
    )

    assert resolve_body_schema(document, {"properties": {"value": schema}}) == {"properties": {"value": expected}}


def test_resolve_body_schema_rejects_an_unresolvable_body() -> None:
    with pytest.raises(LookupError, match="#/components/schemas/Missing"):
        resolve_body_schema(_document(), _ref("Missing"))

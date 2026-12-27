"""Resolve local ``$ref`` and ``allOf`` composition in OpenAPI schemas.

Custom tools read ``type``, ``default``, ``description``, ``format`` and ``items`` straight from a schema, both when
a tool is imported and when it is invoked. These functions expose those keywords at the top level of a schema.

Invariants:

- The source document is never modified. A component can be shared by many operations.
- Expansion is finite. A reference is followed at most once per schema, and nested object properties stay as
  written, so recursive components terminate and the result can be serialized as JSON.
- Only references inside the document are followed. Nothing is fetched.
"""

from collections.abc import Mapping
from typing import Any
from urllib.parse import unquote


def resolve_reference(document: Mapping[str, Any], reference: str) -> Any:
    """Return the node that a local JSON Pointer reference such as ``#/components/schemas/Pet`` points to.

    ``~1``, ``~0`` and percent escapes are decoded, and decimal tokens index into arrays. The returned node belongs
    to ``document`` and must not be modified. Raises ``LookupError`` for external references and missing targets.
    """
    error = LookupError(f"Cannot resolve reference {reference}")
    if not reference.startswith("#/"):
        raise error
    node: Any = document
    for token in reference[2:].split("/"):
        key = unquote(token).replace("~1", "/").replace("~0", "~")
        if isinstance(node, Mapping) and key in node:
            node = node[key]
        elif isinstance(node, list) and key.isdecimal() and int(key) < len(node):
            node = node[int(key)]
        else:
            raise error
    return node


def resolve_schema(document: Mapping[str, Any], schema: Any) -> dict[str, Any]:
    """Return ``schema`` as a new dict with its ``$ref``, its ``allOf`` and those of its array ``items`` merged in.

    Keywords next to a ``$ref`` or ``allOf`` win over the referenced ones, and earlier ``allOf`` members win over
    later ones. ``required`` and ``enum`` are united, and a property declared more than once becomes an ``allOf`` of
    its declarations. A reference that cannot be resolved is kept as ``$ref``. A ``schema`` that is not a mapping,
    such as the boolean schema ``true``, has no keywords and yields an empty dict.
    """
    resolved = _merge_schemas(_flatten_schema(document, schema, set()))
    if "items" in resolved:
        resolved["items"] = _merge_schemas(_flatten_schema(document, resolved["items"], set()))
    return resolved


def resolve_body_schema(document: Mapping[str, Any], schema: Mapping[str, Any]) -> dict[str, Any]:
    """Return a request body schema with the schema itself and each of its direct properties resolved.

    Raises ``LookupError`` when ``schema`` is itself a reference that cannot be resolved, because the tool would
    otherwise silently lose its whole body. Unresolvable references in properties are kept.
    """
    if "$ref" in schema:
        resolve_reference(document, schema["$ref"])
    resolved = resolve_schema(document, schema)
    properties = resolved.get("properties")
    if isinstance(properties, Mapping):
        resolved["properties"] = {name: _resolve_property(document, value) for name, value in properties.items()}
    return resolved


def _resolve_property(document: Mapping[str, Any], schema: Any) -> dict[str, Any]:
    """Resolve a body property, keeping ``$ref`` only when no ``type`` or ``anyOf`` tells how to convert its value.

    ``ApiTool`` sends the value of a property that has a ``$ref`` unconverted. That stays correct for a component
    without a type, such as a bare ``enum``, but would skip the conversion of a typed one.
    """
    resolved = resolve_schema(document, schema)
    if "type" in resolved or "anyOf" in resolved:
        resolved.pop("$ref", None)
    elif isinstance(schema, Mapping) and "$ref" in schema:
        resolved["$ref"] = schema["$ref"]
    return resolved


def _flatten_schema(document: Mapping[str, Any], schema: Any, seen: set[str]) -> list[dict[str, Any]]:
    """List the schemas that ``schema`` combines through ``$ref`` and ``allOf``, highest precedence first.

    ``seen`` collects the references already followed. Repeating a schema in a conjunction adds nothing, so each one
    is followed once; this also ends cycles and keeps the work linear for components that share ancestors.
    """
    if not isinstance(schema, Mapping):
        return []
    schemas = [{key: value for key, value in schema.items() if key not in ("$ref", "allOf")}]
    reference = schema.get("$ref")
    if isinstance(reference, str) and reference not in seen:
        seen.add(reference)
        try:
            target = resolve_reference(document, reference)
        except LookupError:
            schemas.append({"$ref": reference})
        else:
            schemas.extend(_flatten_schema(document, target, seen))
    members = schema.get("allOf")
    if isinstance(members, list):
        for member in members:
            schemas.extend(_flatten_schema(document, member, seen))
    return schemas


def _merge_schemas(schemas: list[dict[str, Any]]) -> dict[str, Any]:
    """Merge flattened schemas into a new dict without modifying them; see ``resolve_schema`` for the precedence."""
    merged: dict[str, Any] = {}
    for schema in schemas:
        for key, value in schema.items():
            current = merged.get(key)
            if key not in merged:
                merged[key] = value
            elif key == "properties" and isinstance(current, Mapping) and isinstance(value, Mapping):
                shared = {name: {"allOf": [current[name], value[name]]} for name in value if name in current}
                merged[key] = {**current, **value, **shared}
            elif key in ("required", "enum") and isinstance(current, list) and isinstance(value, list):
                merged[key] = [*current, *(item for item in value if item not in current)]
    return merged

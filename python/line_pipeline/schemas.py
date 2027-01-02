"""
Canonical Capybara schema definitions extracted from OCR_FINAL.ipynb (Cell 5).

Uses real Pydantic v2 whenever installed (production requirement listed in
python/requirements.txt). When Pydantic is not installed in a minimal local
environment, exposes an explicit strict stdlib compatibility layer with the
same field names, Literal constraints, extra='forbid', and confidence bounds,
while reporting PYDANTIC_AVAILABLE = False honestly.
"""

from __future__ import annotations

import json
import math
from typing import Any, Literal

ALLOWED_PARAMETER_STATUSES = (
    "given",
    "calculated",
    "derived",
    "unknown",
    "ambiguous",
)
ALLOWED_CONSTRAINT_KINDS = (
    "equality",
    "inequality",
    "perpendicular",
    "parallel",
    "incidence",
    "other",
)
ALLOWED_MODULES = (
    "straight_lines",
    "planes",
    "solids",
    "isometric",
    "orthographic",
    "unknown",
)
ALLOWED_CALCULATION_STATUSES = (
    "not_started",
    "partial",
    "complete",
    "blocked",
)

try:
    from pydantic import (  # type: ignore[import-not-found]
        BaseModel,
        ConfigDict,
        Field,
        ValidationError as SchemaValidationError,
        field_validator,
    )

    PYDANTIC_AVAILABLE = True
    SCHEMA_BACKEND = "pydantic"

    class Parameter(BaseModel):
        model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

        value: float | str | None = None
        unit: str | None = None
        status: Literal[
            "given", "calculated", "derived", "unknown", "ambiguous"
        ]
        source_text: str | None = None
        confidence: float | None = Field(default=None, ge=0, le=1)

        @field_validator("value", mode="before")
        @classmethod
        def _reject_invalid_value(cls, v: Any) -> Any:
            if v is None or isinstance(v, str):
                return v
            if isinstance(v, bool):
                raise ValueError("Boolean is not a valid float or string.")
            if isinstance(v, (int, float)):
                if isinstance(v, float) and not math.isfinite(v):
                    raise ValueError("Non-finite float is not permitted.")
                return v
            raise ValueError(
                "Input should be a valid number, string, or None."
            )

        @field_validator("confidence", mode="before")
        @classmethod
        def _reject_invalid_confidence(cls, v: Any) -> Any:
            if v is None:
                return None
            if isinstance(v, bool) or not isinstance(v, (int, float)):
                raise ValueError("Input should be a valid number or None.")
            if isinstance(v, float) and not math.isfinite(v):
                raise ValueError("Non-finite float is not permitted.")
            return v

    class Constraint(BaseModel):
        model_config = ConfigDict(extra="forbid")

        description: str
        kind: Literal[
            "equality",
            "inequality",
            "perpendicular",
            "parallel",
            "incidence",
            "other",
        ] = "other"

    class CapybaraProblem(BaseModel):
        model_config = ConfigDict(extra="forbid")

        schema_version: str = "1.0"
        module: Literal[
            "straight_lines",
            "planes",
            "solids",
            "isometric",
            "orthographic",
            "unknown",
        ] = "unknown"
        raw_text: str
        object_type: str = "unknown"
        parameters: dict[str, Parameter] = Field(default_factory=dict)
        constraints: list[Constraint] = Field(default_factory=list)
        requested_outputs: list[str] = Field(default_factory=list)
        ambiguities: list[str] = Field(default_factory=list)
        calculation_status: Literal[
            "not_started", "partial", "complete", "blocked"
        ] = "not_started"

except ModuleNotFoundError:
    PYDANTIC_AVAILABLE = False
    SCHEMA_BACKEND = "stdlib_compat"

    class SchemaValidationError(ValueError):  # type: ignore[no-redef]
        """Validation error raised when pydantic is unavailable."""

    def _reject_extra_keys(
        data: dict[str, Any], allowed: set[str], model_name: str
    ) -> None:
        extras = sorted(set(data.keys()) - allowed)
        if extras:
            raise SchemaValidationError(
                f"{model_name}: Extra inputs are not permitted: {extras}"
            )

    def _as_optional_str(value: Any, field_name: str) -> str | None:
        if value is None:
            return None
        if isinstance(value, str):
            return value
        raise SchemaValidationError(
            f"{field_name}: Input should be a valid string or None."
        )

    def _as_required_str(value: Any, field_name: str) -> str:
        if isinstance(value, str):
            return value
        raise SchemaValidationError(
            f"{field_name}: Input should be a valid string."
        )

    def _as_param_value(value: Any) -> float | str | None:
        if value is None:
            return None
        if isinstance(value, bool):
            raise SchemaValidationError(
                "Parameter.value: Boolean is not a valid float or string."
            )
        if isinstance(value, (int, float)):
            fval = float(value)
            if not math.isfinite(fval):
                raise SchemaValidationError(
                    "Parameter.value: Non-finite float is not permitted."
                )
            return fval
        if isinstance(value, str):
            return value
        raise SchemaValidationError(
            "Parameter.value: Input should be a valid number, string, or None."
        )

    def _as_confidence(value: Any) -> float | None:
        if value is None:
            return None
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise SchemaValidationError(
                "Parameter.confidence: Input should be a valid number or None."
            )
        fval = float(value)
        if not math.isfinite(fval) or not (0.0 <= fval <= 1.0):
            raise SchemaValidationError(
                "Parameter.confidence: Input should be between 0 and 1."
            )
        return fval

    def _validate_literal(
        value: Any, allowed: tuple[str, ...], field_name: str
    ) -> str:
        if value not in allowed:
            raise SchemaValidationError(
                f"{field_name}: Input should be one of {allowed}, got {value!r}."
            )
        return str(value)

    class _CompatBaseModel:
        _allowed_fields: set[str] = set()

        def model_dump(self, mode: str = "python") -> dict[str, Any]:
            raise NotImplementedError

        def model_dump_json(self, indent: int | None = None) -> str:
            return json.dumps(
                self.model_dump(mode="json"),
                indent=indent,
                allow_nan=False,
            )

        @classmethod
        def model_validate(cls, data: Any):
            if isinstance(data, cls):
                return data
            if not isinstance(data, dict):
                raise SchemaValidationError(
                    f"{cls.__name__}: Input should be a dictionary."
                )
            return cls(**data)

        def __eq__(self, other: object) -> bool:
            if not isinstance(other, type(self)):
                return False
            return self.model_dump() == other.model_dump()

        def __repr__(self) -> str:
            fields = ", ".join(
                f"{k}={v!r}" for k, v in self.model_dump().items()
            )
            return f"{type(self).__name__}({fields})"

    class Parameter(_CompatBaseModel):  # type: ignore[no-redef]
        _allowed_fields = {
            "value",
            "unit",
            "status",
            "source_text",
            "confidence",
        }

        def __init__(self, **data: Any) -> None:
            _reject_extra_keys(data, self._allowed_fields, "Parameter")
            if "status" not in data:
                raise SchemaValidationError("Parameter.status: Field required.")
            self.value = _as_param_value(data.get("value"))
            self.unit = _as_optional_str(data.get("unit"), "Parameter.unit")
            self.status = _validate_literal(
                data.get("status"),
                ALLOWED_PARAMETER_STATUSES,
                "Parameter.status",
            )
            self.source_text = _as_optional_str(
                data.get("source_text"), "Parameter.source_text"
            )
            self.confidence = _as_confidence(data.get("confidence"))

        def model_dump(self, mode: str = "python") -> dict[str, Any]:
            return {
                "value": self.value,
                "unit": self.unit,
                "status": self.status,
                "source_text": self.source_text,
                "confidence": self.confidence,
            }

    class Constraint(_CompatBaseModel):  # type: ignore[no-redef]
        _allowed_fields = {"description", "kind"}

        def __init__(self, **data: Any) -> None:
            _reject_extra_keys(data, self._allowed_fields, "Constraint")
            if "description" not in data:
                raise SchemaValidationError(
                    "Constraint.description: Field required."
                )
            self.description = _as_required_str(
                data.get("description"), "Constraint.description"
            )
            self.kind = _validate_literal(
                data.get("kind", "other"),
                ALLOWED_CONSTRAINT_KINDS,
                "Constraint.kind",
            )

        def model_dump(self, mode: str = "python") -> dict[str, Any]:
            return {
                "description": self.description,
                "kind": self.kind,
            }

    class CapybaraProblem(_CompatBaseModel):  # type: ignore[no-redef]
        _allowed_fields = {
            "schema_version",
            "module",
            "raw_text",
            "object_type",
            "parameters",
            "constraints",
            "requested_outputs",
            "ambiguities",
            "calculation_status",
        }

        def __init__(self, **data: Any) -> None:
            _reject_extra_keys(data, self._allowed_fields, "CapybaraProblem")
            if "raw_text" not in data:
                raise SchemaValidationError(
                    "CapybaraProblem.raw_text: Field required."
                )

            self.schema_version = _as_required_str(
                data.get("schema_version", "1.0"),
                "CapybaraProblem.schema_version",
            )
            self.module = _validate_literal(
                data.get("module", "unknown"),
                ALLOWED_MODULES,
                "CapybaraProblem.module",
            )
            self.raw_text = _as_required_str(
                data.get("raw_text"), "CapybaraProblem.raw_text"
            )
            self.object_type = _as_required_str(
                data.get("object_type", "unknown"),
                "CapybaraProblem.object_type",
            )

            raw_params = data.get("parameters", {})
            if not isinstance(raw_params, dict):
                raise SchemaValidationError(
                    "CapybaraProblem.parameters: Input should be a dictionary."
                )
            validated_params: dict[str, Parameter] = {}
            for key, value in raw_params.items():
                if not isinstance(key, str):
                    raise SchemaValidationError(
                        "CapybaraProblem.parameters: Keys must be strings."
                    )
                validated_params[key] = Parameter.model_validate(value)
            self.parameters = validated_params

            raw_constraints = data.get("constraints", [])
            if not isinstance(raw_constraints, list):
                raise SchemaValidationError(
                    "CapybaraProblem.constraints: Input should be a list."
                )
            self.constraints = [
                Constraint.model_validate(item) for item in raw_constraints
            ]

            for field_name in ("requested_outputs", "ambiguities"):
                raw_list = data.get(field_name, [])
                if not isinstance(raw_list, list):
                    raise SchemaValidationError(
                        f"CapybaraProblem.{field_name}: Input should be a list."
                    )
                if not all(isinstance(item, str) for item in raw_list):
                    raise SchemaValidationError(
                        f"CapybaraProblem.{field_name}: Items must be strings."
                    )
                setattr(self, field_name, list(raw_list))

            self.calculation_status = _validate_literal(
                data.get("calculation_status", "not_started"),
                ALLOWED_CALCULATION_STATUSES,
                "CapybaraProblem.calculation_status",
            )

        def model_dump(self, mode: str = "python") -> dict[str, Any]:
            return {
                "schema_version": self.schema_version,
                "module": self.module,
                "raw_text": self.raw_text,
                "object_type": self.object_type,
                "parameters": {
                    k: v.model_dump(mode=mode)
                    for k, v in self.parameters.items()
                },
                "constraints": [
                    c.model_dump(mode=mode) for c in self.constraints
                ],
                "requested_outputs": list(self.requested_outputs),
                "ambiguities": list(self.ambiguities),
                "calculation_status": self.calculation_status,
            }

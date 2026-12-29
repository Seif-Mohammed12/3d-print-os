"""Turn the settings out of an uploaded OrcaSlicer file into profiles we can slice with.

Sliced G-code and saved projects (.3mf) both carry every setting, flat, with nothing inherited.
Only settings known from `orca_base.json` (plus `_EXTRA`) are kept, so uploaded G-code snippets,
post-processing scripts, printer addresses and keys never reach the slicer.
"""

import json
import re
from functools import lru_cache
from pathlib import Path
from typing import Any, Optional, Union

from pydantic import BaseModel

from app.slicing.config_builder import SliceConfigError

_BASE = Path(__file__).with_name("orca_base.json")

RawValue = Union[str, list[str]]
Profile = dict[str, dict[str, Any]]

# Settings that change a slice but aren't in the base. True: one value per filament/extruder.
_EXTRA: dict[str, dict[str, bool]] = {
    "machine": {},
    "process": {
        "seam_position": False,
        "align_infill_direction_to_model": False,
        "extra_solid_infills": False,
        "sparse_infill_rotate_template": False,
        "solid_infill_rotate_template": False,
        "small_area_infill_flow_compensation_model": True,
    },
    # A filament's own retraction settings replace the printer's.
    "filament": {
        key: True
        for key in (
            "filament_retraction_length",
            "filament_retraction_speed",
            "filament_deretraction_speed",
            "filament_retraction_minimum_travel",
            "filament_retract_when_changing_layer",
            "filament_retract_restart_extra",
            "filament_retract_before_wipe",
            "filament_retract_lift_above",
            "filament_retract_lift_below",
            "filament_retract_lift_enforce",
            "filament_wipe",
            "filament_wipe_distance",
            "filament_z_hop",
            "filament_z_hop_types",
            "textured_plate_temp",
            "textured_plate_temp_initial_layer",
        )
    },
}

_REQUIRED = (
    "nozzle_diameter",
    "printable_area",
    "printable_height",
    "layer_height",
    "wall_loops",
    "sparse_infill_density",
    "outer_wall_speed",
    "machine_max_acceleration_x",
    "filament_density",
    "filament_flow_ratio",
)
# Bambu Studio and PrusaSlicer files share many names with Orca but miss far more than this.
_MAX_MISSING_SHARE = 0.25
_MAX_VALUE_CHARS = 20_000
_CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f]")


class ProfileSummary(BaseModel):
    printer_name: str
    process_name: str
    filament_name: str
    filament_type: str
    nozzle_diameter_mm: float
    bed_x_mm: float
    bed_y_mm: float
    max_height_mm: float
    layer_height_mm: float
    infill_percent: float
    wall_count: int
    top_layers: int
    bottom_layers: int
    nozzle_temp_c: int
    bed_temp_c: int
    density_g_cm3: float
    supports_enabled: bool


class ReadProfile(BaseModel):
    profile: Profile
    summary: ProfileSummary


@lru_cache(maxsize=1)
def base_profile() -> Profile:
    """The shop settings used when no profile has been uploaded. Copy before changing."""
    return json.loads(_BASE.read_text(encoding="utf-8"))


def _split(raw: str) -> list[str]:
    """One G-code setting line into its values: `a,b`, or `"a";"b"` for text."""
    if '"' in raw:
        quoted = re.findall(r'"((?:[^"\\]|\\.)*)"|([^;]+)', raw)
        return [
            re.sub(r"\\(.)", lambda m: {"n": "\n"}.get(m[1], m[1]), a) if a or not b else b
            for a, b in quoted
        ]
    return raw.split(";" if ";" in raw else ",")


def _clean(key: str, raw: RawValue, as_list: bool) -> Any:
    parts = [raw] if isinstance(raw, str) else raw
    if any(len(p) > _MAX_VALUE_CHARS or _CONTROL.search(p) for p in parts):
        raise SliceConfigError(f"Setting '{key}' in that file could not be read")
    if as_list:
        return _split(raw) if isinstance(raw, str) else list(raw)
    return raw if isinstance(raw, str) else ",".join(raw)


def _number(section: dict[str, Any], key: str, low: float, high: float) -> float:
    value = section.get(key)
    text = str(value[0] if isinstance(value, list) and value else value).strip().rstrip("%")
    try:
        number = float(text)
    except ValueError:
        number = float("nan")
    if not low <= number <= high:
        raise SliceConfigError(f"Setting '{key}' in that file is not usable ({text[:40]})")
    return number


def bed_size(machine: dict[str, Any]) -> tuple[float, float, float]:
    try:
        points = [tuple(float(v) for v in p.split("x")) for p in machine["printable_area"]]
        xs, ys = zip(*points)
        x, y = max(xs) - min(xs), max(ys) - min(ys)
    except (KeyError, ValueError) as exc:
        raise SliceConfigError("The bed size in that file could not be read") from exc
    if not (0 < x <= 2000 and 0 < y <= 2000):
        raise SliceConfigError("The bed size in that file is not usable")
    return x, y, _number(machine, "printable_height", 1, 2000)


def keep_known(profile: dict[str, dict[str, RawValue]]) -> Profile:
    """A profile with only known settings, on top of the base for any it doesn't mention."""
    result: Profile = {}
    for section, base in base_profile().items():
        given = profile.get(section, {})
        result[section] = {
            key: _clean(key, given[key], isinstance(default, list)) if key in given else default
            for key, default in base.items()
        }
        for key, as_list in _EXTRA[section].items():
            if key in given:
                result[section][key] = _clean(key, given[key], as_list)
    return result


def _name(settings: dict[str, RawValue], key: str) -> str:
    raw: Optional[RawValue] = settings.get(key)
    if raw is None:
        return ""
    values = _split(raw) if isinstance(raw, str) else raw
    return _CONTROL.sub("", values[0]).strip()[:120] if values else ""


def read_profile(settings: dict[str, RawValue]) -> ReadProfile:
    """Profiles and a summary from the flat settings of a sliced G-code or project file."""
    base = base_profile()
    known = [key for section in base.values() for key in section]
    missing = [key for key in known if key not in settings]
    if [k for k in _REQUIRED if k not in settings] or len(missing) > len(
        known
    ) * _MAX_MISSING_SHARE:
        raise SliceConfigError(
            "That file doesn't hold a full OrcaSlicer profile. Slice any model in a current "
            "OrcaSlicer with your settings, export the G-code and upload that"
        )

    profile = keep_known({section: settings for section in base})
    machine, process, filament = (profile[k] for k in ("machine", "process", "filament"))
    if len(machine["nozzle_diameter"]) > 1:
        raise SliceConfigError("Profiles for printers with several nozzles are not supported")
    # Projects list every loaded filament; the first one is the profile's.
    for key, value in filament.items():
        if isinstance(value, list):
            filament[key] = value[:1]

    bed_x, bed_y, height = bed_size(machine)
    nozzle = _number(machine, "nozzle_diameter", 0.1, 2.0)
    plate = {
        "Cool Plate": "cool_plate_temp",
        "Engineering Plate": "eng_plate_temp",
        "Textured PEI Plate": "textured_plate_temp",
    }.get(process["curr_bed_type"], "hot_plate_temp")
    summary = ProfileSummary(
        printer_name=_name(settings, "printer_settings_id"),
        process_name=_name(settings, "print_settings_id"),
        filament_name=_name(settings, "filament_settings_id"),
        filament_type=_name(settings, "filament_type"),
        nozzle_diameter_mm=nozzle,
        bed_x_mm=bed_x,
        bed_y_mm=bed_y,
        max_height_mm=height,
        layer_height_mm=_number(process, "layer_height", 0.04, nozzle * 0.8 + 1e-9),
        infill_percent=_number(process, "sparse_infill_density", 0, 100),
        wall_count=int(_number(process, "wall_loops", 0, 100)),
        top_layers=int(_number(process, "top_shell_layers", 0, 1000)),
        bottom_layers=int(_number(process, "bottom_shell_layers", 0, 1000)),
        nozzle_temp_c=int(_number(filament, "nozzle_temperature", 100, 500)),
        bed_temp_c=int(_number(filament, plate, 0, 200)) if plate in filament else 0,
        density_g_cm3=_number(filament, "filament_density", 0.3, 10),
        supports_enabled=process["enable_support"] == "1",
    )
    _number(filament, "filament_flow_ratio", 0.3, 3)
    _number(filament, "filament_diameter", 1, 3.5)
    return ReadProfile(profile=profile, summary=summary)

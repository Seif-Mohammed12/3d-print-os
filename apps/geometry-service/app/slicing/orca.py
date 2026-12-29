"""Slice with OrcaSlicer instead of PrusaSlicer.

With an uploaded profile (`settings.orca_profile`) quotes follow it exactly; the caller only sets
layer height, infill and whether supports are allowed.

Without one, quotes follow `orca_base.json`, a copy of settings the shop once printed with (no
G-code, hosts or scripts). The caller then also sets the printer's size and limits, and the
material. Its speeds, shells, patterns, support style and brim are ignored; `overrides` apply.

Orientation is chosen exactly as for PrusaSlicer. Orca's own `--orient` is quicker but was dearer
than the best of four by over 3% on a third of real models above the minimum price.
"""

import copy
import json
import os
import tempfile
from typing import Any

import trimesh

from app.slicing.config_builder import (
    SliceConfigError,
    validate_override,
)
from app.slicing.engine import PrusaSlicerEngine, SliceOutput
from app.slicing.models import (
    MachineSettings,
    OrientationMode,
    OrientationRequest,
    SelectionWeights,
    SliceResponse,
    SliceSettings,
    SlicerInfo,
    SupportMode,
)
from app.slicing.orca_profile import (
    RawValue,
    ReadProfile,
    base_profile,
    bed_size,
    keep_known,
    read_profile,
)

# Caller override -> (section, Orca keys). Anything else allowed for PrusaSlicer has no exact
# Orca equivalent and is refused rather than quietly mispriced.
_OVERRIDES: dict[str, tuple[str, tuple[str, ...]]] = {
    "slowdown_below_layer_time": ("filament", ("slow_down_layer_time",)),
    "min_print_speed": ("filament", ("slow_down_min_speed",)),
    "cooling": ("filament", ("slow_down_for_layer_cooling",)),
    "filament_max_volumetric_speed": ("filament", ("filament_max_volumetric_speed",)),
    "extrusion_multiplier": ("filament", ("filament_flow_ratio",)),
    "default_acceleration": ("process", ("default_acceleration",)),
    "perimeter_acceleration": ("process", ("inner_wall_acceleration",)),
    "external_perimeter_acceleration": ("process", ("outer_wall_acceleration",)),
    "infill_acceleration": ("process", ("sparse_infill_acceleration",)),
    "solid_infill_acceleration": ("process", ("internal_solid_infill_acceleration",)),
    "top_solid_infill_acceleration": ("process", ("top_surface_acceleration",)),
    "bridge_acceleration": ("process", ("bridge_acceleration",)),
    "first_layer_acceleration": ("process", ("initial_layer_acceleration",)),
    "travel_acceleration": ("process", ("travel_acceleration",)),
    "small_perimeter_speed": ("process", ("small_perimeter_speed",)),
    "gap_fill_speed": ("process", ("gap_infill_speed",)),
    "ironing_speed": ("process", ("ironing_speed",)),
    "extrusion_width": ("process", ("line_width",)),
    "perimeter_extrusion_width": ("process", ("inner_wall_line_width",)),
    "external_perimeter_extrusion_width": ("process", ("outer_wall_line_width",)),
    "infill_extrusion_width": ("process", ("sparse_infill_line_width",)),
    "solid_infill_extrusion_width": ("process", ("internal_solid_infill_line_width",)),
    "support_material_extrusion_width": ("process", ("support_line_width",)),
    "fill_angle": ("process", ("infill_direction",)),
    "support_material_interface_layers": ("process", ("support_interface_top_layers",)),
    "support_material_contact_distance": ("process", ("support_top_z_distance",)),
    "support_material_spacing": ("process", ("support_base_pattern_spacing",)),
    "support_material_interface_spacing": ("process", ("support_interface_spacing",)),
    "thick_bridges": ("process", ("thick_bridges",)),
    "avoid_crossing_perimeters": ("process", ("reduce_crossing_wall",)),
    "spiral_vase": ("process", ("spiral_mode",)),
    "machine_max_jerk_x": ("machine", ("machine_max_jerk_x",)),
    "machine_max_jerk_y": ("machine", ("machine_max_jerk_y",)),
    "machine_max_jerk_z": ("machine", ("machine_max_jerk_z",)),
    "machine_max_acceleration_retracting": ("machine", ("machine_max_acceleration_retracting",)),
    "retract_length": ("machine", ("retraction_length",)),
    "retract_speed": ("machine", ("retraction_speed",)),
    "retract_lift": ("machine", ("z_hop",)),
    "wipe": ("machine", ("wipe",)),
}


def _fmt(value: float) -> str:
    return f"{value:.6g}"


def _use_shop_printer_and_material(
    machine: dict[str, Any], filament: dict[str, Any], settings: SliceSettings
) -> None:
    m, f = settings.machine, settings.filament
    machine["gcode_flavor"] = m.gcode_flavor.value
    if "max_acceleration_mm_s2" in m.model_fields_set:
        for axis in ("x", "y", "extruding", "travel"):
            machine[f"machine_max_acceleration_{axis}"] = [_fmt(m.max_acceleration_mm_s2)] * 2
    if "max_feedrate_xy_mm_s" in m.model_fields_set:
        for axis in "xy":
            machine[f"machine_max_speed_{axis}"] = [_fmt(m.max_feedrate_xy_mm_s)] * 2
    if "max_feedrate_z_mm_s" in m.model_fields_set:
        machine["machine_max_speed_z"] = [_fmt(m.max_feedrate_z_mm_s)] * 2

    if "diameter_mm" in f.model_fields_set:
        filament["filament_diameter"] = [_fmt(f.diameter_mm)]
    if "density_g_cm3" in f.model_fields_set:
        filament["filament_density"] = [_fmt(f.density_g_cm3)]
    if "nozzle_temp_c" in f.model_fields_set:
        for key in ("nozzle_temperature", "nozzle_temperature_initial_layer"):
            filament[key] = [str(f.nozzle_temp_c)]
    if "bed_temp_c" in f.model_fields_set:
        for plate in ("hot", "textured", "cool", "eng"):
            for suffix in ("plate_temp", "plate_temp_initial_layer"):
                filament[f"{plate}_{suffix}"] = [str(f.bed_temp_c)]


def build_orca_profiles(settings: SliceSettings) -> dict[str, dict[str, Any]]:
    """The machine, process and filament profiles for one slice."""
    uploaded = settings.orca_profile is not None
    profiles = copy.deepcopy(
        keep_known(settings.orca_profile) if settings.orca_profile else base_profile()
    )
    machine, process, filament = (profiles[k] for k in ("machine", "process", "filament"))
    m, p = settings.machine, settings.process

    nozzle = float(machine["nozzle_diameter"][0])
    if not uploaded and abs(m.nozzle_diameter_mm - nozzle) > 1e-6:
        raise SliceConfigError(
            f"The Orca settings are for a {_fmt(nozzle)} mm nozzle, not "
            f"{_fmt(m.nozzle_diameter_mm)} mm"
        )
    max_layer = nozzle * 0.8
    if p.layer_height_mm > max_layer + 1e-9:
        raise SliceConfigError(
            f"Layer height {_fmt(p.layer_height_mm)} mm is too thick for a "
            f"{_fmt(nozzle)} mm nozzle (max {_fmt(max_layer)} mm)"
        )

    bx, by = _fmt(m.bed_x_mm), _fmt(m.bed_y_mm)
    machine.update(
        {
            "printable_area": ["0x0", f"{bx}x0", f"{bx}x{by}", f"0x{by}"],
            "printable_height": _fmt(m.max_height_mm),
            "use_relative_e_distances": "1",
            # Absent from the base; the limits then count towards time, not towards G-code.
            "emit_machine_limits_to_gcode": "0",
        }
    )
    if not uploaded:
        _use_shop_printer_and_material(machine, filament, settings)

    process["layer_height"] = _fmt(p.layer_height_mm)
    if p.first_layer_height_mm is not None:
        process["initial_layer_print_height"] = _fmt(p.first_layer_height_mm)
    if "infill_percent" in p.model_fields_set:
        process["sparse_infill_density"] = f"{_fmt(p.infill_percent)}%"
    process["enable_support"] = "0" if p.supports == SupportMode.OFF else "1"
    if not uploaded or p.supports == SupportMode.BUILDPLATE_ONLY:
        process["support_on_build_plate_only"] = (
            "1" if p.supports == SupportMode.BUILDPLATE_ONLY else "0"
        )
    # "manual" supports only appear where someone painted them, and nobody has here.
    process["support_type"] = process["support_type"].replace("(manual)", "(auto)")

    for key, value in settings.overrides.items():
        text = validate_override(key, value)  # refuses anything that isn't allowlisted
        if key not in _OVERRIDES:
            raise SliceConfigError(f"Slicer setting '{key}' is not supported by OrcaSlicer")
        section, orca_keys = _OVERRIDES[key]
        for orca_key in orca_keys:
            if section == "process":
                profiles[section][orca_key] = text
            else:
                profiles[section][orca_key] = text.split(",")

    for name, profile in profiles.items():
        profile.update(
            {"type": name, "name": f"quote-{name}", "from": "system", "instantiation": "true"}
        )
        if name != "machine":
            profile["compatible_printers"] = ["quote-machine"]
    machine.update(printer_model="quote", printer_variant=_fmt(nozzle))
    return profiles


class OrcaSlicerEngine(PrusaSlicerEngine):
    def _prepare(self, settings: SliceSettings) -> Any:
        return build_orca_profiles(settings)

    def slice(
        self,
        mesh: trimesh.Trimesh,
        settings: SliceSettings,
        orientation: OrientationRequest,
        selection: SelectionWeights,
    ) -> SliceResponse:
        if settings.orca_profile:
            # The size Orca itself would allow on this printer.
            x, y, height = bed_size(keep_known(settings.orca_profile)["machine"])
            machine = settings.machine.model_copy(
                update={"bed_x_mm": x, "bed_y_mm": y, "max_height_mm": height}
            )
            settings = settings.model_copy(update={"machine": machine})
        return super().slice(mesh, settings, orientation, selection)

    def check_profile(self, raw: dict[str, RawValue]) -> ReadProfile:
        """Read an uploaded profile and prove it works by slicing a small cube with it."""
        read = read_profile(raw)
        summary = read.summary
        settings = SliceSettings(
            machine=MachineSettings(
                bed_x_mm=summary.bed_x_mm,
                bed_y_mm=summary.bed_y_mm,
                max_height_mm=summary.max_height_mm,
            ),
            orca_profile=read.profile,
        )
        settings.process.layer_height_mm = summary.layer_height_mm
        self.slice(
            trimesh.creation.box((20, 20, 10)),
            settings,
            OrientationRequest(mode=OrientationMode.AS_IS),
            SelectionWeights(),
        )
        return read

    @staticmethod
    def _predict(mesh, results, jobs, settings, selection):  # type: ignore[no-untyped-def]
        # Rank poses by the support angle Orca will really use.
        profile = settings.orca_profile or base_profile()
        angle = float(profile["process"]["support_threshold_angle"])
        process = settings.process.model_copy(update={"support_threshold_deg": angle})
        settings = settings.model_copy(update={"process": process})
        return PrusaSlicerEngine._predict(mesh, results, jobs, settings, selection)

    def _run(
        self,
        mesh: trimesh.Trimesh,
        config: dict[str, dict[str, Any]],
        bed_center: tuple[float, float],
    ) -> SliceOutput:
        placed = mesh.copy()
        middle = placed.bounds.mean(axis=0)
        placed.apply_translation([bed_center[0] - middle[0], bed_center[1] - middle[1], 0.0])

        with tempfile.TemporaryDirectory(prefix="slice-") as workdir:
            paths = {}
            for name, profile in config.items():
                paths[name] = os.path.join(workdir, f"{name}.json")
                with open(paths[name], "w", encoding="utf-8") as handle:
                    json.dump(profile, handle)
            datadir = os.path.join(workdir, "datadir")
            os.mkdir(datadir)
            model_path = os.path.join(workdir, "model.stl")
            gcode_path = os.path.join(workdir, "plate_1.gcode")
            placed.export(model_path, file_type="stl")

            command = [
                self.executable,
                # Isolate from any user-level slicer configuration on the host.
                "--datadir",
                datadir,
                "--load-settings",
                f"{paths['machine']};{paths['process']}",
                "--load-filaments",
                paths["filament"],
                "--ensure-on-bed",
                "--orient",
                "0",
                "--arrange",
                "0",
                "--slice",
                "0",
                "--outputdir",
                workdir,
                model_path,
            ]
            self._execute(command, gcode_path)
            estimate, slicer, version = self._parse(gcode_path)
            return SliceOutput(estimate, SlicerInfo(name=slicer, version=version))

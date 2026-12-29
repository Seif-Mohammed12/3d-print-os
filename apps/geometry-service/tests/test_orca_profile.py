import copy

import pytest
import trimesh
from fastapi.testclient import TestClient

from app.api import slicing_routes
from app.exceptions import SlicingFailedError
from app.main import app
from app.slicing.config_builder import SliceConfigError
from app.slicing.models import (
    MachineSettings,
    OrientationMode,
    OrientationRequest,
    ProcessSettings,
    SelectionWeights,
    SliceSettings,
    SupportMode,
)
from app.slicing.orca import OrcaSlicerEngine, build_orca_profiles
from app.slicing.orca_profile import base_profile, read_profile
from tests.test_orca import ORCA


def _project(**changes) -> dict:
    """Settings the way a saved project holds them: flat, per-filament values in lists."""
    settings: dict = {}
    for section in base_profile().values():
        settings.update(copy.deepcopy(section))
    settings.update(
        printer_settings_id="My Ender",
        print_settings_id="My 0.2",
        filament_settings_id=["My PLA"],
        nozzle_diameter=["0.4"],
        line_width="0.42",
        printable_area=["0x0", "230x0", "230x230", "0x230"],
        machine_max_acceleration_x=["3000", "500"],
        filament_density=["1.3"],
    )
    settings.update(changes)
    return settings


def _gcode(**changes) -> dict:
    """The same settings the way G-code comments hold them: text, lists joined."""
    text = ("filament_settings_id", "filament_type", "filament_ramming_parameters")
    return {
        key: value
        if isinstance(value, str)
        else ";".join(f'"{v}"' for v in value)
        if key in text
        else ",".join(value)
        for key, value in _project(**changes).items()
    }


def _slice_settings(profile, **process) -> SliceSettings:
    return SliceSettings(
        machine=MachineSettings(
            bed_x_mm=100,
            bed_y_mm=100,
            max_height_mm=100,
            nozzle_diameter_mm=0.6,
            max_acceleration_mm_s2=9999,
        ),
        process=ProcessSettings(**process),
        filament={"density_g_cm3": 2.5},
        orca_profile=profile,
    )


class TestReadProfile:
    def test_summary(self):
        summary = read_profile(_project()).summary
        assert (summary.printer_name, summary.process_name, summary.filament_name) == (
            "My Ender",
            "My 0.2",
            "My PLA",
        )
        assert (summary.nozzle_diameter_mm, summary.bed_x_mm, summary.bed_y_mm) == (0.4, 230, 230)
        assert summary.density_g_cm3 == 1.3

    def test_gcode_and_project_read_the_same(self):
        assert read_profile(_gcode()) == read_profile(_project())

    def test_only_known_settings_are_kept(self):
        kept = read_profile(
            _project(post_process=["rm -rf /"], machine_start_gcode="G28", print_host="10.0.0.1")
        ).profile
        keys = {key for section in kept.values() for key in section}
        assert not keys & {"post_process", "machine_start_gcode", "print_host"}

    def test_first_filament_of_several_is_used(self):
        read = read_profile(_project(filament_density=["1.3", "1.1"]))
        assert read.profile["filament"]["filament_density"] == ["1.3"]

    def test_filament_retraction_overrides_are_kept(self):
        read = read_profile(_project(filament_retraction_length=["0.8"]))
        assert read.profile["filament"]["filament_retraction_length"] == ["0.8"]

    @pytest.mark.parametrize(
        "changes",
        [
            {"nozzle_diameter": ["0.4", "0.4"]},
            {"layer_height": "9"},
            {"layer_height": "abc"},
            {"filament_density": ["0"]},
            {"printable_area": ["nonsense"]},
            {"seam_position": "a\x00b"},
        ],
    )
    def test_unusable_values_are_refused(self, changes):
        with pytest.raises(SliceConfigError):
            read_profile(_project(**changes))

    def test_partial_settings_are_refused(self):
        with pytest.raises(SliceConfigError, match="full OrcaSlicer profile"):
            read_profile({"layer_height": "0.2"})


class TestUploadedProfile:
    def test_it_wins_over_the_shop_printer_and_material(self):
        read = read_profile(_project())
        built = build_orca_profiles(_slice_settings(read.profile))
        assert built["machine"]["machine_max_acceleration_x"] == ["3000", "500"]
        assert built["machine"]["nozzle_diameter"] == ["0.4"]
        assert built["filament"]["filament_density"] == ["1.3"]
        assert built["process"]["line_width"] == "0.42"

    def test_layer_infill_and_supports_still_come_from_the_quote(self):
        read = read_profile(_project(support_type="tree(manual)"))
        built = build_orca_profiles(
            _slice_settings(
                read.profile, layer_height_mm=0.12, infill_percent=40, supports=SupportMode.OFF
            )
        )["process"]
        assert (built["layer_height"], built["sparse_infill_density"]) == ("0.12", "40%")
        assert built["enable_support"] == "0"
        assert built["support_type"] == "tree(auto)"

    def test_unknown_settings_cannot_be_slipped_in_when_slicing(self):
        profile = read_profile(_project()).profile
        profile["process"]["post_process"] = "rm -rf /"
        assert "post_process" not in build_orca_profiles(_slice_settings(profile))["process"]


def test_endpoint_needs_orca(monkeypatch):
    from app.slicing.engine import PrusaSlicerEngine

    monkeypatch.setattr(slicing_routes, "engine", PrusaSlicerEngine("none", 1, 1))
    response = TestClient(app).post("/api/v1/slice/orca-profile", json={"settings": _project()})
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "invalid_orca_profile"


@pytest.mark.skipif(ORCA is None, reason="OrcaSlicer not installed")
class TestRealOrca:
    engine = OrcaSlicerEngine(executable=ORCA or "", timeout_s=120, max_parallel=2)

    def test_endpoint_reads_and_test_slices(self, monkeypatch):
        monkeypatch.setattr(slicing_routes, "engine", self.engine)
        response = TestClient(app).post(
            "/api/v1/slice/orca-profile", json={"settings": _gcode()}
        )
        assert response.status_code == 200, response.text
        assert response.json()["summary"]["nozzle_diameter_mm"] == 0.4

    def test_the_profile_bed_decides_what_fits(self):
        profile = read_profile(_project()).profile
        for side, too_big in ((200, False), (240, True)):
            result = self.engine.slice(
                trimesh.creation.box((side, 50, 10)),
                _slice_settings(profile),
                OrientationRequest(mode=OrientationMode.AS_IS),
                SelectionWeights(),
            )
            assert result.exceeds_build_volume is too_big
            assert result.build_volume_mm == [230, 230, 250]

    def test_oversized_model_is_priced_whole_and_flagged(self):
        result = self.engine.slice(
            trimesh.creation.box((300, 40, 10)),
            _slice_settings(read_profile(_project()).profile),
            OrientationRequest(),
            SelectionWeights(),
        )
        assert result.exceeds_build_volume
        assert max(result.orientation.size_mm) == 300
        assert result.estimate.filament_g > 10
        assert any("split" in warning for warning in result.warnings)

    def test_absurd_size_is_still_refused(self):
        with pytest.raises(SlicingFailedError, match="units") as info:
            self.engine.slice(
                trimesh.creation.box((5000, 40, 10)),
                _slice_settings(read_profile(_project()).profile),
                OrientationRequest(),
                SelectionWeights(),
            )
        assert info.value.code == "model_too_large"

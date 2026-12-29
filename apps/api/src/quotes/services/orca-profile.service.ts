import { Injectable } from '@nestjs/common';

import { PrinterService } from '../../printers/services/printer.service';
import {
  type OrcaProfileSummary,
  type OrcaSettings,
  SlicerClientService,
} from './slicer-client.service';

/** What the printer page may show of a stored profile: names, not the settings themselves. */
export type OrcaProfileSource = {
  printer_name: string;
  process_name: string;
  filament_name: string;
  uploaded_at: string;
};

const clampInt = (value: number, min: number, max: number) =>
  Math.min(Math.max(Math.round(value), min), max);

/** Uploaded OrcaSlicer profiles: quotes for that printer and material are sliced with them. */
@Injectable()
export class OrcaProfileService {
  constructor(
    private readonly slicer: SlicerClientService,
    private readonly printers: PrinterService,
  ) {}

  /** Read the file's settings and test-slice with them, without saving anything. */
  async check(
    printerId: string,
    tenantId: string,
    settings: OrcaSettings,
  ): Promise<OrcaProfileSummary> {
    await this.printers.findById(printerId, tenantId);
    return (await this.slicer.checkOrcaProfile(settings)).summary;
  }

  /**
   * Use the profile for this printer and material from now on. The printer takes the profile's
   * nozzle and bed size, and the profile row its headline settings, so every screen agrees with
   * what is sliced.
   */
  async save(
    printerId: string,
    tenantId: string,
    userId: string,
    input: { materialType: string; settings: OrcaSettings },
  ): Promise<OrcaProfileSummary> {
    // Also proves the printer belongs to this tenant.
    const profiles = await this.printers.getProfilesByPrinter(printerId, tenantId);
    const { profile, summary } = await this.slicer.checkOrcaProfile(input.settings);

    const type = input.materialType.toLowerCase();
    // The same choice QuoteService makes when it prices.
    const existing = profiles.find((p) => p.is_active && p.material_type.toLowerCase() === type);
    const source: OrcaProfileSource = {
      printer_name: summary.printer_name,
      process_name: summary.process_name,
      filament_name: summary.filament_name,
      uploaded_at: new Date().toISOString(),
    };
    const values = {
      layer_height_mm: summary.layer_height_mm,
      infill_percentage: clampInt(summary.infill_percent, 0, 100),
      wall_count: Math.max(summary.wall_count, 1),
      top_layers: Math.max(summary.top_layers, 1),
      bottom_layers: Math.max(summary.bottom_layers, 1),
      nozzle_temperature_celsius: summary.nozzle_temp_c,
      bed_temperature_celsius: summary.bed_temp_c,
    };
    const row =
      existing ??
      (await this.printers.createProfile(
        printerId,
        {
          ...values,
          name: summary.process_name.slice(0, 100) || `${input.materialType} (OrcaSlicer)`,
          description: null,
          material_type: input.materialType,
          chamber_temperature_celsius: null,
          print_speed_mm_per_min: null,
          travel_speed_mm_per_min: null,
          retraction_distance_mm: null,
          retraction_speed_mm_per_min: null,
          support_enabled: summary.supports_enabled,
          support_type: null,
          support_density_percentage: null,
          support_angle_degrees: null,
          post_process_steps: [],
          is_default: false,
          is_active: true,
        },
        tenantId,
      ));
    await this.printers.updateProfile(
      row.id,
      { ...values, orca_profile: { source, ...profile } },
      tenantId,
    );
    await this.printers.update(
      printerId,
      {
        nozzle_diameter_mm: summary.nozzle_diameter_mm,
        build_volume_x_mm: summary.bed_x_mm,
        build_volume_y_mm: summary.bed_y_mm,
        build_volume_z_mm: summary.max_height_mm,
        updated_by: userId,
      },
      tenantId,
    );
    return summary;
  }

  /** Go back to the profile row's own settings. */
  async remove(profileId: string, tenantId: string): Promise<void> {
    await this.printers.updateProfile(profileId, { orca_profile: null }, tenantId);
  }
}

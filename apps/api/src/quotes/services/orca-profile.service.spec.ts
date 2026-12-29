import { describe, expect, it, vi } from 'vitest';

import type { PrinterService } from '../../printers/services/printer.service';
import { OrcaProfileService } from './orca-profile.service';
import type { OrcaProfileSummary, SlicerClientService } from './slicer-client.service';

const TENANT = 't-1';
const settings = { layer_height: '0.2' };
const profile = { machine: { a: '1' }, process: { b: '2' }, filament: { c: ['3'] } };
const summary: OrcaProfileSummary = {
  printer_name: 'Ender-3 S1 0.4',
  process_name: '0.20mm Standard',
  filament_name: 'Patron PLA Matte',
  filament_type: 'PLA',
  nozzle_diameter_mm: 0.4,
  bed_x_mm: 230,
  bed_y_mm: 230,
  max_height_mm: 250,
  layer_height_mm: 0.2,
  infill_percent: 15,
  wall_count: 2,
  top_layers: 0,
  bottom_layers: 3,
  nozzle_temp_c: 210,
  bed_temp_c: 60,
  density_g_cm3: 1.24,
  supports_enabled: false,
};

function build(rows: Array<{ id: string; material_type: string; is_active: boolean }>) {
  const printers = {
    findById: vi.fn(async () => ({ id: 'p-1' })),
    getProfilesByPrinter: vi.fn(async () => rows),
    createProfile: vi.fn(async () => ({ id: 'new' })),
    updateProfile: vi.fn(async () => ({})),
    update: vi.fn(async () => ({})),
  };
  const slicer = { checkOrcaProfile: vi.fn(async () => ({ profile, summary })) };
  const service = new OrcaProfileService(
    slicer as unknown as SlicerClientService,
    printers as unknown as PrinterService,
  );
  return { service, printers, slicer };
}

describe('OrcaProfileService', () => {
  it('checks a file without saving anything', async () => {
    const { service, printers } = build([]);
    expect(await service.check('p-1', TENANT, settings)).toEqual(summary);
    expect(printers.updateProfile).not.toHaveBeenCalled();
    expect(printers.update).not.toHaveBeenCalled();
  });

  it('replaces the settings of the profile quotes already use for the material', async () => {
    const { service, printers } = build([
      { id: 'old', material_type: 'PLA', is_active: false },
      { id: 'pla', material_type: 'pla', is_active: true },
    ]);
    await service.save('p-1', TENANT, 'u-1', { materialType: 'PLA', settings });
    expect(printers.createProfile).not.toHaveBeenCalled();
    expect(printers.updateProfile).toHaveBeenCalledWith(
      'pla',
      expect.objectContaining({
        layer_height_mm: 0.2,
        infill_percentage: 15,
        orca_profile: expect.objectContaining({
          ...profile,
          source: expect.objectContaining({ filament_name: 'Patron PLA Matte' }),
        }),
      }),
      TENANT,
    );
  });

  it('gives the printer the nozzle and bed the profile was made for', async () => {
    const { service, printers } = build([]);
    await service.save('p-1', TENANT, 'u-1', { materialType: 'PETG', settings });
    expect(printers.createProfile).toHaveBeenCalledWith(
      'p-1',
      expect.objectContaining({ material_type: 'PETG', top_layers: 1 }),
      TENANT,
    );
    expect(printers.update).toHaveBeenCalledWith(
      'p-1',
      expect.objectContaining({ nozzle_diameter_mm: 0.4, build_volume_x_mm: 230 }),
      TENANT,
    );
  });

  it('saves nothing when the profile is refused', async () => {
    const { service, printers, slicer } = build([]);
    slicer.checkOrcaProfile.mockRejectedValue(new Error('refused'));
    await expect(
      service.save('p-1', TENANT, 'u-1', { materialType: 'PLA', settings }),
    ).rejects.toThrow('refused');
    expect(printers.createProfile).not.toHaveBeenCalled();
    expect(printers.update).not.toHaveBeenCalled();
  });
});

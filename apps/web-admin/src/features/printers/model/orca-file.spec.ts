import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';

import { readOrcaFile, settingsFromGcode, settingsFromProject } from './orca-file';

const GCODE = [
  'G1 X1 Y1 E1',
  '; CONFIG_BLOCK_START',
  '; layer_height = 0.2',
  '; filament_settings_id = "Patron PLA Matte"',
  '; machine_start_gcode = START_PRINT',
  '; print_host = 192.168.1.5',
  '; printhost_apikey = secret',
  '; printable_area = 0x0,230x0,230x230,0x230',
  '; CONFIG_BLOCK_END',
  '',
].join('\n');

const project = (settings: unknown) =>
  zipSync({
    '3D/3dmodel.model': strToU8('<model/>'),
    'Metadata/project_settings.config': strToU8(JSON.stringify(settings)),
  });

describe('reading OrcaSlicer files', () => {
  it('reads every setting from the end of a G-code file', () => {
    expect(settingsFromGcode(GCODE)).toEqual({
      layer_height: '0.2',
      filament_settings_id: '"Patron PLA Matte"',
      printable_area: '0x0,230x0,230x230,0x230',
    });
  });

  it('reads Windows line endings the same way', () => {
    expect(settingsFromGcode(GCODE.replace(/\n/g, '\r\n'))).toEqual(settingsFromGcode(GCODE));
  });

  it('reads a saved project and leaves out scripts, hosts and keys', () => {
    expect(
      settingsFromProject(
        project({
          layer_height: '0.2',
          nozzle_diameter: ['0.4'],
          post_process: ['rm -rf /'],
          printhost_apikey: 'secret',
          change_filament_gcode: 'M600',
        }),
      ),
    ).toEqual({ layer_height: '0.2', nozzle_diameter: ['0.4'] });
  });

  it('only needs the end of a big G-code file', async () => {
    const file = new File(['G1 X1\n'.repeat(400_000), GCODE], 'part.GCODE');
    expect(await readOrcaFile(file)).toHaveProperty('layer_height', '0.2');
  });

  it.each([
    ['part.gcode', 'G1 X1', /No OrcaSlicer settings/],
    ['part.3mf', 'not a zip', /could not be opened/],
    ['preset.json', '{}', /only holds part/],
    ['part.stl', 'solid', /\.gcode or \.3mf/],
  ])('explains what is wrong with %s', async (name, body, message) => {
    await expect(readOrcaFile(new File([body], name))).rejects.toThrow(message);
  });

  it('explains a 3MF without settings', () => {
    expect(() => settingsFromProject(zipSync({ 'a.txt': strToU8('a') }))).toThrow(
      /no slicer settings/,
    );
  });
});

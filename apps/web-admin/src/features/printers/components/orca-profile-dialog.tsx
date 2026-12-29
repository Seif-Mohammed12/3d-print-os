import { useEffect, useRef, useState } from 'react';
import { FileUp } from 'lucide-react';

import { getErrorMessage } from '../../../shared/api/api-error-handler';
import { formatNumber } from '../../../shared/lib/format';
import { Button, DetailList, Dialog, ErrorNotice, Field, Select } from '../../../shared/ui';
import { MATERIAL_TYPES } from '../../materials/model/material-types';
import { useCheckOrcaProfile, useSaveOrcaProfile } from '../hooks/use-printers';
import { type OrcaSettings, readOrcaFile } from '../model/orca-file';
import type { Printer } from '../model/printer-types';

const TYPES = MATERIAL_TYPES.filter((type) => type !== 'Resin');

function changed(before: number | string | null, after: number, digits: number) {
  const next = formatNumber(after, digits);
  return before !== null && Math.abs(Number(before) - after) > 1e-6
    ? `${next} mm (was ${formatNumber(before, digits)} mm)`
    : `${next} mm`;
}

/** Upload an OrcaSlicer file, check what was read from it, then quote with it. */
export function OrcaProfileDialog({
  open,
  onClose,
  printer,
}: {
  open: boolean;
  onClose: () => void;
  printer: Printer;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const check = useCheckOrcaProfile(printer.id);
  const save = useSaveOrcaProfile(printer.id);
  const [settings, setSettings] = useState<OrcaSettings | null>(null);
  const [fileError, setFileError] = useState<unknown>(null);
  const [materialType, setMaterialType] = useState<string>('PLA');

  useEffect(() => {
    if (open) {
      check.reset();
      save.reset();
      setSettings(null);
      setFileError(null);
    }
  }, [open]);

  const read = async (file: File | undefined) => {
    if (!file) {
      return;
    }
    check.reset();
    save.reset();
    setSettings(null);
    setFileError(null);
    try {
      const found = await readOrcaFile(file);
      const summary = await check.mutateAsync(found);
      const type = TYPES.find((t) => t.toLowerCase() === summary.filament_type.toLowerCase());
      if (type) {
        setMaterialType(type);
      }
      setSettings(found);
    } catch (error) {
      setFileError(error);
    }
  };

  const submit = async () => {
    if (settings) {
      await save.mutateAsync({ materialType, settings });
      onClose();
    }
  };

  const summary = settings ? check.data : undefined;
  const error = fileError ?? save.error;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="lg"
      title="Upload OrcaSlicer profile"
      description="Quotes for this printer and material are then sliced with your own settings."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            disabled={!summary}
            loading={save.isPending}
            onClick={() => void submit().catch(() => undefined)}
          >
            Use this profile
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Choose any G-code you sliced in OrcaSlicer with the settings you print with, or a saved
          project (.3mf). Only the settings are read. The model, start G-code and printer address
          are not uploaded.
        </p>
        <Button loading={check.isPending} onClick={() => inputRef.current?.click()}>
          <FileUp className="h-4 w-4" />
          {summary ? 'Choose another file' : 'Choose file'}
        </Button>
        <input
          ref={inputRef}
          type="file"
          className="sr-only"
          aria-label="OrcaSlicer G-code or project file"
          onChange={(event) => {
            void read(event.target.files?.[0]);
            event.target.value = '';
          }}
        />
        {check.isPending && (
          <p className="text-sm text-muted-foreground">Checking it with a small test slice…</p>
        )}
        {error ? <ErrorNotice message={getErrorMessage(error)} /> : null}
        {summary && (
          <>
            <Field label="Use for material type">
              {(props) => (
                <Select
                  {...props}
                  value={materialType}
                  onChange={(e) => setMaterialType(e.target.value)}
                >
                  {TYPES.map((type) => (
                    <option key={type} value={type}>
                      {type}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <DetailList
              items={[
                { label: 'Printer', value: summary.printer_name || '—' },
                { label: 'Process', value: summary.process_name || '—' },
                { label: 'Filament', value: summary.filament_name || '—' },
                {
                  label: 'Nozzle',
                  value: changed(printer.nozzle_diameter_mm, summary.nozzle_diameter_mm, 2),
                },
                {
                  label: 'Bed width',
                  value: changed(printer.build_volume_x_mm, summary.bed_x_mm, 0),
                },
                {
                  label: 'Bed depth',
                  value: changed(printer.build_volume_y_mm, summary.bed_y_mm, 0),
                },
                {
                  label: 'Max height',
                  value: changed(printer.build_volume_z_mm, summary.max_height_mm, 0),
                },
                { label: 'Layer height', value: `${formatNumber(summary.layer_height_mm, 2)} mm` },
                { label: 'Infill', value: `${formatNumber(summary.infill_percent)}%` },
                { label: 'Walls', value: summary.wall_count },
                {
                  label: 'Filament density',
                  value: `${formatNumber(summary.density_g_cm3, 2)} g/cm³`,
                },
              ]}
            />
            <p className="text-sm text-muted-foreground">
              The printer's nozzle and bed size are updated to match. Customers still choose the
              layer height through Draft, Standard or Fine, and supports are added where a part
              needs them.
            </p>
          </>
        )}
      </div>
    </Dialog>
  );
}

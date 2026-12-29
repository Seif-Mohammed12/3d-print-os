import { HttpService } from '@nestjs/axios';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { firstValueFrom } from 'rxjs';

import type { AppConfig } from '../../config/configuration';
import { APP_CONFIG } from '../../config/tokens';
import { AppError } from '../../shared/errors/app.error';
import type { OrcaProfile, OrientationMode, SliceSettings } from '../domain/slice-settings';

export type SliceFeatureUsage = { feature: string; filament_mm: number; grams: number };

export type SliceEstimate = {
  print_time_s: number;
  filament_mm: number;
  filament_cm3: number;
  filament_g: number;
  support_g: number;
  layer_count: number;
  object_height_mm: number;
  features: SliceFeatureUsage[];
};

export type SliceCandidate = {
  label: string;
  rotation: number[][];
  size_mm: number[];
  estimate: SliceEstimate | null;
  score: number | null;
  error: string | null;
};

export type SliceResult = {
  slicer: { name: string; version: string };
  estimate: SliceEstimate;
  orientation: SliceCandidate;
  candidates: SliceCandidate[];
  mesh_volume_mm3: number;
  mesh_is_watertight: boolean;
  /** Bigger than the printer in every orientation; priced in one piece all the same. */
  exceeds_build_volume?: boolean;
  build_volume_mm?: number[];
  warnings: string[];
};

/** Every setting in an OrcaSlicer file, by name. */
export type OrcaSettings = Record<string, string | string[]>;

export type OrcaProfileSummary = {
  printer_name: string;
  process_name: string;
  filament_name: string;
  filament_type: string;
  nozzle_diameter_mm: number;
  bed_x_mm: number;
  bed_y_mm: number;
  max_height_mm: number;
  layer_height_mm: number;
  infill_percent: number;
  wall_count: number;
  top_layers: number;
  bottom_layers: number;
  nozzle_temp_c: number;
  bed_temp_c: number;
  density_g_cm3: number;
  supports_enabled: boolean;
};

export type SliceRequest = {
  tenantId: string;
  modelFileId: string;
  downloadUrl: string;
  fileType: 'stl' | 'obj' | '3mf';
  settings: SliceSettings;
  orientation: OrientationMode;
  /** Relative costs (minor units) used to rank orientation candidates. */
  selection: { cost_per_hour: number; cost_per_gram: number; support_penalty_per_gram: number };
};

type GeometryErrorBody = { error?: { code?: string; message?: string } };

type HttpErrorWithResponse = { response: { status: number; data?: GeometryErrorBody } };

function hasResponse(error: unknown): error is HttpErrorWithResponse {
  return (
    typeof error === 'object' &&
    error !== null &&
    'response' in error &&
    typeof (error as { response?: unknown }).response === 'object' &&
    (error as { response?: unknown }).response !== null
  );
}

// Geometry-service error codes that mean "this model/settings combination cannot be quoted".
const UNPROCESSABLE: Record<string, string> = {
  model_too_large: 'quote.model_too_large',
  invalid_slice_settings: 'quote.invalid_slice_settings',
  invalid_orientation: 'quote.invalid_slice_settings',
  invalid_stl: 'quote.invalid_model',
  limit_exceeded: 'quote.invalid_model',
  slicing_failed: 'quote.slicing_failed',
  gcode_parse_failed: 'quote.slicing_failed',
  invalid_orca_profile: 'printer.invalid_orca_profile',
};

@Injectable()
export class SlicerClientService {
  private readonly logger = new Logger(SlicerClientService.name);

  constructor(
    private readonly http: HttpService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async slice(request: SliceRequest): Promise<SliceResult> {
    return this.post<SliceResult>('/slice', {
      tenant_id: request.tenantId,
      model_file_id: request.modelFileId,
      download_url: request.downloadUrl,
      file_type: request.fileType,
      settings: request.settings,
      orientation: { mode: request.orientation },
      selection: request.selection,
    });
  }

  /** Read an uploaded OrcaSlicer profile; the service also slices a test cube with it. */
  async checkOrcaProfile(
    settings: OrcaSettings,
  ): Promise<{ profile: OrcaProfile; summary: OrcaProfileSummary }> {
    return this.post('/slice/orca-profile', { settings });
  }

  private async post<T>(path: string, body: unknown): Promise<T> {
    try {
      const response = await firstValueFrom(
        this.http.post<T>(`${this.config.geometryServiceUrl}${path}`, body, {
          timeout: this.config.sliceTimeoutMs,
          ...(this.config.geometryServiceKey
            ? { headers: { 'X-Service-Key': this.config.geometryServiceKey } }
            : {}),
        }),
      );
      return response.data;
    } catch (error) {
      throw this.toAppError(error);
    }
  }

  private toAppError(error: unknown): AppError {
    if (hasResponse(error)) {
      const body = error.response.data?.error;
      const mapped = body?.code ? UNPROCESSABLE[body.code] : undefined;
      if (mapped) {
        return new AppError({
          code: mapped,
          message: body?.message ?? 'The model could not be sliced',
          statusCode: 422,
        });
      }
      this.logger.error(
        `Slicing failed with status ${error.response.status}: ${body?.code ?? 'unknown'}`,
      );
    } else {
      this.logger.error(`Geometry service unreachable: ${(error as Error).message}`);
    }
    return new AppError({
      code: 'quote.slicer_unavailable',
      message: 'The slicing service is unavailable; try again shortly',
      statusCode: 503,
      cause: error,
    });
  }
}

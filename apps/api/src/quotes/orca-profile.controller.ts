import { Body, Controller, Delete, HttpCode, Param, Post, Put } from '@nestjs/common';
import { IsNotEmpty, IsObject, IsString, MaxLength } from 'class-validator';

import { CurrentAuth, RequirePermissions } from '../identity/auth.decorators';
import type { RequestAuthContext } from '../identity/auth.types';
import { AppError } from '../shared/errors/app.error';
import { OrcaProfileService } from './services/orca-profile.service';
import type { OrcaSettings } from './services/slicer-client.service';

const MAX_SETTINGS = 3000;

class CheckOrcaProfileDto {
  /** Every setting in the file, by OrcaSlicer name. The web app reads them out of it. */
  @IsObject()
  settings!: Record<string, unknown>;
}

class SaveOrcaProfileDto extends CheckOrcaProfileDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  materialType!: string;
}

function orcaSettings(input: Record<string, unknown>): OrcaSettings {
  const entries = Object.entries(input);
  const valid = entries.every(
    ([, value]) =>
      typeof value === 'string' ||
      (Array.isArray(value) && value.every((item) => typeof item === 'string')),
  );
  if (!valid || entries.length === 0 || entries.length > MAX_SETTINGS) {
    throw new AppError({
      code: 'printer.invalid_orca_profile',
      message: 'That file does not hold OrcaSlicer settings',
      statusCode: 422,
    });
  }
  return input as OrcaSettings;
}

/** Staff: slice a printer's quotes with the shop's own OrcaSlicer profile. */
@Controller('printers')
export class OrcaProfileController {
  constructor(private readonly profiles: OrcaProfileService) {}

  @Post(':printerId/orca-profile/check')
  @HttpCode(200)
  @RequirePermissions('settings:write')
  async check(
    @Param('printerId') printerId: string,
    @Body() dto: CheckOrcaProfileDto,
    @CurrentAuth() auth: RequestAuthContext,
  ) {
    return {
      data: await this.profiles.check(printerId, auth.tenantId, orcaSettings(dto.settings)),
    };
  }

  @Put(':printerId/orca-profile')
  @RequirePermissions('settings:write')
  async save(
    @Param('printerId') printerId: string,
    @Body() dto: SaveOrcaProfileDto,
    @CurrentAuth() auth: RequestAuthContext,
  ) {
    return {
      data: await this.profiles.save(printerId, auth.tenantId, auth.userId, {
        materialType: dto.materialType,
        settings: orcaSettings(dto.settings),
      }),
    };
  }

  @Delete('profiles/:profileId/orca-profile')
  @RequirePermissions('settings:write')
  async remove(@Param('profileId') profileId: string, @CurrentAuth() auth: RequestAuthContext) {
    await this.profiles.remove(profileId, auth.tenantId);
    return { success: true };
  }
}

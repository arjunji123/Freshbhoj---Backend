import { NotFoundException, Body, Controller, Delete, Get, Param, Post, Put, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean, IsDefined, IsIn, IsObject, IsInt, IsISO8601, IsNotEmpty, IsOptional, IsString, Matches, MaxLength, Min, ValidateIf, ValidateNested,
} from 'class-validator';
import { AdminOnly, AuditAction } from '../core/admin.decorators';
import { AdminBadRequest, CSV_MAX_ROWS, csvResponse } from '../common';
import { TrimString } from '../common/query-helpers';
import { ConfirmQuery, requireConfirm } from '../content/content.shared';
import {
  AppStatusService, AppStatusSettings, DEFAULT_MAINTENANCE_MESSAGE, compareVersions,
} from '../../platform/app-status/app-status.service';
import { LEGAL_BODY_MAX, LegalService } from '../../platform/legal/legal.service';
import { REPORT_DEFS, REPORT_TYPES, AdminReportsService, ReportType } from './admin-reports.service';

// ═════════════ App availability (maintenance + force update) ═════════════
const VERSION_RE = /^\d{1,4}(\.\d{1,4}){0,3}$/;

export class MaintenanceDto {
  @IsBoolean() enabled: boolean;
  @TrimString() @IsString() @IsNotEmpty() @MaxLength(300) message: string;
  @ValidateIf((_, v) => v !== null) @IsISO8601({ strict: true }) endsAt: string | null;
}
export class PlatformVersionsDto {
  @ValidateIf((_, v) => v !== null) @Matches(VERSION_RE, { message: 'must look like 1.2.3' }) minVersion: string | null;
  @ValidateIf((_, v) => v !== null) @Matches(VERSION_RE, { message: 'must look like 1.2.3' }) latestVersion: string | null;
  @IsIn(['SOFT', 'FORCE']) updateMode: 'SOFT' | 'FORCE';
  @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(300) @Matches(/^https:\/\/[^\s]+$/, { message: 'must be an https:// store link' }) storeUrl: string | null;
}
export class AppAvailabilityDto {
  @IsDefined() @IsObject() @ValidateNested() @Type(() => MaintenanceDto) maintenance: MaintenanceDto;
  @IsDefined() @IsObject() @ValidateNested() @Type(() => PlatformVersionsDto) android: PlatformVersionsDto;
  @IsDefined() @IsObject() @ValidateNested() @Type(() => PlatformVersionsDto) ios: PlatformVersionsDto;
}

@AdminOnly('Platform · App availability', 'platform')
@Controller('admin/platform/app-availability')
export class AdminAppAvailabilityController {
  constructor(private readonly status: AppStatusService) {}

  @Get() @ApiOperation({ summary: 'Maintenance mode + per-platform minimum/latest app versions' })
  async get() {
    const settings = await this.status.getSettings(true);
    return { settings, maintenanceActive: this.status.isMaintenanceActive(settings), defaultMessage: DEFAULT_MAINTENANCE_MESSAGE };
  }

  @Put() @AuditAction('platform.app-availability', 'AppConfig')
  @ApiOperation({ summary: 'Replace the availability settings (validated). Public /config/app-status reflects it within seconds' })
  async put(@Body() dto: AppAvailabilityDto) {
    const m = dto.maintenance;
    if (m.endsAt && m.enabled && new Date(m.endsAt).getTime() <= Date.now()) {
      throw AdminBadRequest.invalidField('maintenance.endsAt', 'must be in the future when maintenance is on');
    }
    for (const p of ['android', 'ios'] as const) {
      const v = dto[p];
      if (v.minVersion && v.latestVersion && compareVersions(v.minVersion, v.latestVersion) > 0) {
        throw AdminBadRequest.invalidField(`${p}.minVersion`, 'cannot be higher than the latest version');
      }
      if ((v.minVersion || v.latestVersion) && !v.storeUrl) {
        throw AdminBadRequest.invalidField(`${p}.storeUrl`, 'is required when a version is set so the app can link to the store');
      }
    }
    const settings: AppStatusSettings = {
      maintenance: { enabled: m.enabled, message: m.message.trim(), endsAt: m.endsAt ? new Date(m.endsAt).toISOString() : null },
      android: { ...dto.android }, ios: { ...dto.ios },
    };
    const saved = await this.status.save(settings);
    return { settings: saved, maintenanceActive: this.status.isMaintenanceActive(saved), defaultMessage: DEFAULT_MAINTENANCE_MESSAGE };
  }
}

// ═════════════ Legal text editor ═════════════
export class SaveLegalDto {
  @TrimString() @IsString() @IsNotEmpty() @MaxLength(120) title: string;
  @IsString() @IsNotEmpty() @MaxLength(LEGAL_BODY_MAX) body: string;
  @ApiPropertyOptional({ description: 'Version the editor loaded; a mismatch returns 409 so two admins never overwrite each other' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) expectedVersion?: number;
}

@AdminOnly('Platform · Legal', 'platform')
@Controller('admin/legal')
export class AdminLegalController {
  constructor(private readonly legal: LegalService) {}

  @Get() @ApiOperation({ summary: 'Editable legal documents (terms, privacy, content, refund) and whether each is customised' })
  list() { return this.legal.adminList().then((items) => ({ items })); }

  @Get(':key') @ApiOperation({ summary: 'Current text (markdown) + last saved versions' })
  get(@Param('key') key: string) { return this.legal.adminGet(key); }

  @Get(':key/revisions/:revId') @ApiOperation({ summary: 'One saved version, with its text' })
  revision(@Param('key') key: string, @Param('revId') revId: string) { return this.legal.revision(key, revId); }

  @Put(':key') @AuditAction('legal.update', 'LegalContent')
  @ApiOperation({ summary: 'Save new text (markdown, raw HTML is never rendered). Keeps the last 20 versions' })
  save(@Param('key') key: string, @Body() dto: SaveLegalDto) { return this.legal.save(key, dto.title.trim(), dto.body, dto.expectedVersion); }

  @Post(':key/revisions/:revId/restore') @AuditAction('legal.restore', 'LegalContent')
  restore(@Param('key') key: string, @Param('revId') revId: string) { return this.legal.restore(key, revId); }

  @Delete(':key') @AuditAction('legal.reset', 'LegalContent')
  @ApiOperation({ summary: 'Discard edits and go back to the built-in text (needs ?confirm=true)' })
  reset(@Param('key') key: string, @Query() q: ConfirmQuery) { requireConfirm(q, 'the edited legal text (reverts to built-in)'); return this.legal.reset(key); }
}

// ═════════════ Reports ═════════════
export class ReportQuery {
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'from must be YYYY-MM-DD' }) from?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'to must be YYYY-MM-DD' }) to?: string;
  @IsOptional() @IsString() @MaxLength(60) city?: string;
  @IsOptional() @IsIn(['csv']) format?: 'csv';
}

@AdminOnly('Platform · Reports', 'reports')
@Controller('admin/reports')
export class AdminReportsController {
  constructor(private readonly reports: AdminReportsService) {}

  @Get('summary') @ApiOperation({ summary: 'Headline numbers for a date range (IST days, inclusive) and optional city' })
  summary(@Query() q: ReportQuery) { return this.reports.summary(this.reports.resolve(q.from, q.to, q.city)); }

  @Get('cities') @ApiOperation({ summary: 'Cities that have kitchens (for the filter)' })
  async cities() { return { items: await this.reports.cities() }; }

  @Get(':type') @ApiOperation({ summary: `One report as JSON, or ?format=csv (max ${CSV_MAX_ROWS} rows). Types: ${REPORT_TYPES.join(', ')}` })
  async one(@Param('type') type: string, @Query() q: ReportQuery, @Res({ passthrough: true }) res: any) {
    if (!(REPORT_TYPES as readonly string[]).includes(type)) throw new NotFoundException(`Unknown report. Available: ${REPORT_TYPES.join(', ')}`);
    const t = type as ReportType;
    const f = this.reports.resolve(q.from, q.to, q.city);
    if (q.format === 'csv') {
      const rows = await this.reports.rows(t, f, CSV_MAX_ROWS);
      return csvResponse(res, `report-${t}`, REPORT_DEFS[t].columns, rows);
    }
    return this.reports.report(t, f);
  }
}

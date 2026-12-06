import { StreamableFile } from '@nestjs/common';

export interface CsvColumn<T> {
  header: string;
  value: (row: T) => unknown;
}

export const CSV_MAX_ROWS = 10_000;

function cell(v: unknown): string {
  if (v == null) return '';
  let s = v instanceof Date ? v.toISOString() : typeof v === 'object' ? JSON.stringify(v) : String(v);
  // Neutralise spreadsheet formula injection.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv<T>(rows: T[], columns: CsvColumn<T>[]): string {
  const lines = [columns.map((c) => cell(c.header)).join(',')];
  for (const r of rows) lines.push(columns.map((c) => cell(c.value(r))).join(','));
  return '﻿' + lines.join('\r\n') + '\r\n';
}

/**
 * Opt-in CSV for a list endpoint. Inject the response with
 * `@Res({ passthrough: true }) res`, then:
 *
 *   if (query.format === 'csv')
 *     return csvResponse(res, 'kitchens', COLUMNS, await this.fetchAll(query, CSV_MAX_ROWS));
 *   return paginate(...);
 *
 * Returns a StreamableFile, which TransformInterceptor passes through un-wrapped.
 */
export function csvResponse<T>(
  res: { setHeader(k: string, v: string): any },
  filename: string,
  columns: CsvColumn<T>[],
  rows: T[],
): StreamableFile {
  const stamp = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename.replace(/[^\w-]/g, '_')}-${stamp}.csv"`);
  return new StreamableFile(Buffer.from(toCsv(rows, columns), 'utf8'));
}

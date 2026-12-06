import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';
import { refCache } from '../../../common/cache/ttl-cache';
import { LEGAL_DOCUMENTS, LegalDocKey, LegalDocument, LegalSection } from './legal.constants';

export const LEGAL_KEYS = Object.keys(LEGAL_DOCUMENTS) as LegalDocKey[];
/** How many saved versions are kept per document (older ones are pruned on save). */
export const LEGAL_REVISIONS_KEPT = 20;
export const LEGAL_BODY_MAX = 60_000;

/** Static sections -> editable markdown. */
export function sectionsToMarkdown(sections: LegalSection[]): string {
  return sections.map((s) => `## ${s.heading}\n\n${s.body}`).join('\n\n');
}

/** Strip inline markdown so plain-text clients (the mobile app) show clean copy. */
export function stripInlineMarkdown(s: string): string {
  return s
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '$1 ($2)')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=[\s).,;:!?]|$)/g, '$1$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^\s{0,3}[-*+]\s+/gm, '• ')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '');
}

/** Split markdown on `## ` headings into the {heading, body}[] shape older clients render. */
export function markdownToSections(markdown: string, fallbackHeading: string): LegalSection[] {
  const out: LegalSection[] = [];
  let cur: { heading: string; lines: string[] } | null = null;
  const flush = () => {
    if (!cur) return;
    const body = stripInlineMarkdown(cur.lines.join('\n')).trim();
    if (cur.heading || body) out.push({ heading: cur.heading || fallbackHeading, body });
  };
  for (const line of markdown.replace(/\r\n?/g, '\n').split('\n')) {
    const m = /^#{1,3}\s+(.+?)\s*#*\s*$/.exec(line);
    if (m && /^#{2,3}\s/.test(line)) {
      flush();
      cur = { heading: stripInlineMarkdown(m[1]), lines: [] };
    } else {
      cur ??= { heading: '', lines: [] };
      cur.lines.push(line);
    }
  }
  flush();
  return out;
}

@Injectable()
export class LegalService {
  private readonly logger = new Logger(LegalService.name);
  constructor(private readonly prisma: PrismaService) {}

  isKey(key: string): key is LegalDocKey {
    return Object.prototype.hasOwnProperty.call(LEGAL_DOCUMENTS, key);
  }

  private async stored(key?: string) {
    try {
      return await this.prisma.legalContent.findMany({ where: key ? { key } : undefined });
    } catch (e: any) {
      this.logger.error(`legal content lookup failed, serving static text: ${e?.message}`);
      return [];
    }
  }

  private toPublic(base: LegalDocument, row?: { title: string; body: string; version: number; updatedAt: Date }) {
    if (!row) return { ...base, edited: false, version: 0, markdown: sectionsToMarkdown(base.sections) };
    return {
      key: base.key, title: row.title, edited: true, version: row.version,
      updatedAt: row.updatedAt.toISOString().slice(0, 10),
      sections: markdownToSections(row.body, row.title),
      markdown: row.body,
    };
  }

  /** Every document: admin-edited text where present, else the built-in static copy. */
  listPublic() {
    return refCache.getOrSet('legal:all', 60_000, async () => {
      const rows = new Map((await this.stored()).map((r) => [r.key, r]));
      return LEGAL_KEYS.map((k) => this.toPublic(LEGAL_DOCUMENTS[k], rows.get(k)));
    });
  }

  async getPublic(key: string) {
    if (!this.isKey(key)) throw new NotFoundException('That document does not exist');
    return refCache.getOrSet(`legal:${key}`, 60_000, async () => {
      const [row] = await this.stored(key);
      return this.toPublic(LEGAL_DOCUMENTS[key], row);
    });
  }

  // ─── admin ───
  async adminList() {
    const rows = new Map((await this.prisma.legalContent.findMany()).map((r) => [r.key, r]));
    return LEGAL_KEYS.map((k) => {
      const r = rows.get(k);
      return { key: k, title: r?.title ?? LEGAL_DOCUMENTS[k].title, edited: !!r, version: r?.version ?? 0, updatedAt: r?.updatedAt ?? null };
    });
  }

  async adminGet(key: string) {
    if (!this.isKey(key)) throw new NotFoundException('That document does not exist');
    const row = await this.prisma.legalContent.findUnique({ where: { key } });
    const revisions = await this.prisma.legalContentRevision.findMany({
      where: { key }, orderBy: { version: 'desc' }, take: LEGAL_REVISIONS_KEPT,
      select: { id: true, version: true, title: true, createdAt: true },
    });
    const base = LEGAL_DOCUMENTS[key];
    return {
      key, edited: !!row, version: row?.version ?? 0,
      title: row?.title ?? base.title, body: row?.body ?? sectionsToMarkdown(base.sections),
      updatedAt: row?.updatedAt ?? null, defaultTitle: base.title, revisions,
    };
  }

  async save(key: string, title: string, body: string, expectedVersion?: number) {
    if (!this.isKey(key)) throw new NotFoundException('That document does not exist');
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`legal:${key}`}, 0))`;
      const cur = await tx.legalContent.findUnique({ where: { key } });
      const curVersion = cur?.version ?? 0;
      if (expectedVersion !== undefined && expectedVersion !== curVersion) {
        throw new ConflictException('This document was changed by someone else. Reload to see the latest version.');
      }
      const version = curVersion + 1;
      await tx.legalContent.upsert({
        where: { key }, create: { key, title, body, version }, update: { title, body, version },
      });
      await tx.legalContentRevision.create({ data: { key, title, body, version } });
      const old = await tx.legalContentRevision.findMany({
        where: { key }, orderBy: { version: 'desc' }, skip: LEGAL_REVISIONS_KEPT, select: { id: true },
      });
      if (old.length) await tx.legalContentRevision.deleteMany({ where: { id: { in: old.map((o) => o.id) } } });
    });
    refCache.invalidate('legal:'); // after commit: the public text reflects the edit immediately on this instance
    return this.adminGet(key);
  }

  async restore(key: string, revisionId: string) {
    if (!this.isKey(key)) throw new NotFoundException('That document does not exist');
    const rev = await this.prisma.legalContentRevision.findFirst({ where: { id: revisionId, key } });
    if (!rev) throw new NotFoundException('Revision not found');
    return this.save(key, rev.title, rev.body);
  }

  async revision(key: string, revisionId: string) {
    const rev = await this.prisma.legalContentRevision.findFirst({ where: { id: revisionId, key } });
    if (!rev) throw new NotFoundException('Revision not found');
    return rev;
  }

  /** Back to the built-in static text. */
  async reset(key: string) {
    if (!this.isKey(key)) throw new NotFoundException('That document does not exist');
    await this.prisma.legalContent.deleteMany({ where: { key } });
    return { ok: true };
  }
}

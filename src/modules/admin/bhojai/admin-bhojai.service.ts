import { sqlUtc } from '../../../common/utils/sql-time';
import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { buildPageMeta } from '../../../common/dto/pagination.dto';
import { AdminBadRequest, dateRangeFilter, istDayStart } from '../common';
import { maskPhone, maskPhonesDeep, maskPhonesInText } from '../common/mask';
import { AdminAuditService } from '../audit/admin-audit.service';
import { BhojAiStatsQuery, CONVERSATION_SORT, ListConversationsQuery } from './admin-bhojai.dto';

const MAX_DETAIL_MESSAGES = 500;
const DAY_MS = 86_400_000;
const IST = "'Asia/Kolkata'";
const SAFE_JSON_CHARS = 3000;

/** Trim a masked JSON value so one huge tool result cannot bloat the response. */
function clip(v: unknown): unknown {
  const masked = maskPhonesDeep(v);
  const text = JSON.stringify(masked);
  if (text && text.length > SAFE_JSON_CHARS) return { truncated: true, preview: text.slice(0, SAFE_JSON_CHARS) + '…' };
  return masked;
}

/** Read-only viewer over kitchen BhojAI conversations. Phone numbers are masked everywhere; detail views are audited. */
@Injectable()
export class AdminBhojAiService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AdminAuditService,
  ) {}

  // ── list ──────────────────────────────────────────────────────────────────

  /** Ids of conversations matching a tool / error filter (bounded). */
  private async idsByMessageFilter(tool?: string, hasError?: boolean): Promise<string[] | undefined> {
    if (!tool && hasError === undefined) return undefined;
    const conds: Prisma.Sql[] = [];
    if (tool) conds.push(Prisma.sql`jsonb_typeof(m."functionCall") = 'array' AND jsonb_path_exists(m."functionCall", '$[*].functionCall.name ? (@ == $n)', jsonb_build_object('n', ${tool}::text))`);
    if (hasError) conds.push(Prisma.sql`m."role" = 'FUNCTION' AND jsonb_typeof(m."functionResult") = 'array' AND jsonb_path_exists(m."functionResult", '$[*].functionResponse.response.error')`);
    const rows = await this.prisma.$queryRaw<{ id: string }[]>(
      Prisma.sql`SELECT DISTINCT m."conversationId" AS id FROM "bhojai_messages" m WHERE ${Prisma.join(conds, ' AND ')} LIMIT 5000`,
    );
    return rows.map((r) => r.id);
  }

  async list(q: ListConversationsQuery) {
    if (q.sort && !CONVERSATION_SORT.includes(q.sort)) throw AdminBadRequest.invalidSort(q.sort, CONVERSATION_SORT);
    const range = dateRangeFilter(q.from, q.to);
    const and: Prisma.BhojAiConversationWhereInput[] = [];
    if (q.accountId) and.push({ accountId: q.accountId });
    if (q.kitchenId) and.push({ account: { kitchen: { id: q.kitchenId } } });
    if (q.status) and.push({ status: q.status });
    if (range) and.push({ createdAt: range });
    if (q.escalated !== undefined) and.push({ escalations: q.escalated ? { some: {} } : { none: {} } });
    const ids = await this.idsByMessageFilter(q.tool, q.hasError === true ? true : undefined);
    if (ids) and.push({ id: { in: ids } });
    if (q.hasError === false) {
      const errIds = await this.idsByMessageFilter(undefined, true);
      and.push({ id: { notIn: errIds ?? [] } });
    }
    const t = q.q?.trim();
    if (t) {
      const digits = t.replace(/\D/g, '');
      and.push({ account: { OR: [
        { ownerName: { contains: t, mode: 'insensitive' } },
        ...(digits.length >= 3 ? [{ phone: { contains: digits } }] : []),
        { kitchen: { name: { contains: t, mode: 'insensitive' } } },
      ] } });
    }
    const where: Prisma.BhojAiConversationWhereInput = and.length ? { AND: and } : {};
    const dir = q.order ?? 'desc';
    const orderBy: Prisma.BhojAiConversationOrderByWithRelationInput[] =
      q.sort === 'messages' ? [{ messages: { _count: dir } }, { id: 'asc' }] : [{ [q.sort ?? 'updatedAt']: dir }, { id: 'asc' }];
    const page = q.page ?? 1;
    const limit = q.limit ?? 20;
    const [rows, total] = await Promise.all([
      this.prisma.bhojAiConversation.findMany({
        where, orderBy, skip: (page - 1) * limit, take: limit,
        select: {
          id: true, status: true, createdAt: true, updatedAt: true,
          account: { select: { id: true, ownerName: true, phone: true, kitchen: { select: { id: true, name: true } } } },
          _count: { select: { messages: true, escalations: true } },
          escalations: { where: { status: 'OPEN' }, select: { id: true }, take: 1 },
        },
      }),
      this.prisma.bhojAiConversation.count({ where }),
    ]);

    const extra = await this.pageExtras(rows.map((r) => r.id));
    return {
      items: rows.map((r) => {
        const e = extra.get(r.id);
        return {
          id: r.id, status: r.status, createdAt: r.createdAt, updatedAt: r.updatedAt,
          kitchen: { accountId: r.account.id, kitchenId: r.account.kitchen?.id ?? null, name: r.account.kitchen?.name ?? null, ownerName: r.account.ownerName, phone: maskPhone(r.account.phone) },
          messageCount: r._count.messages, userMessageCount: e?.userMessages ?? 0,
          toolsUsed: e?.tools ?? [], toolErrors: e?.errors ?? 0,
          escalated: r._count.escalations > 0, openEscalation: r.escalations.length > 0,
          lastQuestion: maskPhonesInText(e?.lastQuestion ?? null),
        };
      }),
      meta: buildPageMeta(page, limit, total),
    };
  }

  /** Tools, error count, user-message count and last question for one page of conversations (3 queries total). */
  private async pageExtras(ids: string[]) {
    const out = new Map<string, { tools: string[]; errors: number; userMessages: number; lastQuestion: string | null }>();
    if (!ids.length) return out;
    const [tools, errors, last] = await Promise.all([
      this.prisma.$queryRaw<{ id: string; tools: string[] }[]>(Prisma.sql`
        SELECT m."conversationId" AS id, array_agg(DISTINCT p->'functionCall'->>'name') AS tools
        FROM "bhojai_messages" m, jsonb_array_elements(m."functionCall") p
        WHERE m."conversationId" = ANY(${ids}::text[]) AND jsonb_typeof(m."functionCall") = 'array' AND p ? 'functionCall'
        GROUP BY 1`),
      this.prisma.$queryRaw<{ id: string; errors: number }[]>(Prisma.sql`
        SELECT m."conversationId" AS id, count(*)::int AS errors
        FROM "bhojai_messages" m
        WHERE m."conversationId" = ANY(${ids}::text[]) AND m."role" = 'FUNCTION' AND jsonb_typeof(m."functionResult") = 'array'
          AND jsonb_path_exists(m."functionResult", '$[*].functionResponse.response.error')
        GROUP BY 1`),
      this.prisma.$queryRaw<{ id: string; text: string | null; users: number }[]>(Prisma.sql`
        SELECT DISTINCT ON (m."conversationId") m."conversationId" AS id, LEFT(m."text", 160) AS text,
          (SELECT count(*)::int FROM "bhojai_messages" u WHERE u."conversationId" = m."conversationId" AND u."role" = 'USER') AS users
        FROM "bhojai_messages" m
        WHERE m."conversationId" = ANY(${ids}::text[]) AND m."role" = 'USER'
        ORDER BY m."conversationId", m."createdAt" DESC`),
    ]);
    for (const id of ids) out.set(id, { tools: [], errors: 0, userMessages: 0, lastQuestion: null });
    for (const r of tools) out.get(r.id)!.tools = (r.tools ?? []).filter(Boolean).sort();
    for (const r of errors) out.get(r.id)!.errors = r.errors;
    for (const r of last) Object.assign(out.get(r.id)!, { lastQuestion: r.text, userMessages: r.users });
    return out;
  }

  // ── detail (audited) ──────────────────────────────────────────────────────

  async detail(id: string) {
    const c = await this.prisma.bhojAiConversation.findUnique({
      where: { id },
      select: {
        id: true, status: true, createdAt: true, updatedAt: true,
        account: { select: { id: true, ownerName: true, phone: true, kitchen: { select: { id: true, name: true } } } },
        escalations: { orderBy: { createdAt: 'desc' }, select: { id: true, reason: true, status: true, createdAt: true, resolvedAt: true, assignedTo: true } },
        _count: { select: { messages: true } },
      },
    });
    if (!c) throw new NotFoundException(`Conversation ${id} not found`);
    const rows = await this.prisma.bhojAiMessage.findMany({ where: { conversationId: id }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: MAX_DETAIL_MESSAGES });

    const messages = rows.map((m) => {
      const base = { id: m.id, role: m.role, createdAt: m.createdAt };
      const parts = (v: unknown): any[] => (Array.isArray(v) ? v : []);
      if (m.role === 'FUNCTION') {
        const results = parts(m.functionResult).filter((p) => p?.functionResponse).map((p) => {
          const resp = p.functionResponse.response;
          return { name: String(p.functionResponse.name ?? ''), ok: !(resp && typeof resp === 'object' && 'error' in resp), response: clip(resp) };
        });
        return { ...base, kind: 'tool_result' as const, text: null, toolCalls: [], toolResults: results, card: null };
      }
      const calls = parts(m.functionCall).filter((p) => p?.functionCall).map((p) => ({ name: String(p.functionCall.name ?? ''), args: clip(p.functionCall.args ?? {}) }));
      if (m.role === 'MODEL' && calls.length) {
        const spoken = parts(m.functionCall).map((p) => p?.text).filter((t) => typeof t === 'string').join('\n');
        return { ...base, kind: 'tool_call' as const, text: maskPhonesInText(spoken || null), toolCalls: calls, toolResults: [], card: null };
      }
      return {
        ...base, kind: m.role === 'USER' ? ('user' as const) : ('assistant' as const), text: maskPhonesInText(m.text), toolCalls: [], toolResults: [],
        card: m.card ? clip(m.card) : null,
      };
    });

    await this.audit.log({
      action: 'bhojai.view', entityType: 'BhojAiConversation', entityId: id,
      summary: `Viewed BhojAI conversation ${id} (${c.account.kitchen?.name ?? 'kitchen'})`,
    });

    return {
      id: c.id, status: c.status, createdAt: c.createdAt, updatedAt: c.updatedAt,
      kitchen: { accountId: c.account.id, kitchenId: c.account.kitchen?.id ?? null, name: c.account.kitchen?.name ?? null, ownerName: c.account.ownerName, phone: maskPhone(c.account.phone) },
      escalations: c.escalations.map((e) => ({ ...e, reason: maskPhonesInText(e.reason) })),
      messageCount: c._count.messages, truncated: c._count.messages > rows.length,
      messages,
    };
  }

  // ── stats ─────────────────────────────────────────────────────────────────

  async stats(q: BhojAiStatsQuery) {
    const todayIst = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    const to = q.to ?? todayIst;
    const from = q.from ?? new Date(Date.parse(`${to}T00:00:00Z`) - 13 * DAY_MS).toISOString().slice(0, 10);
    if (from > to) throw AdminBadRequest.invalidDateRange();
    if (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`) > 120 * DAY_MS) throw AdminBadRequest.invalidDateRange();
    const gte = istDayStart(from);
    const lt = new Date(istDayStart(to).getTime() + DAY_MS);
    const day = (col: string) => Prisma.raw(`to_char((m."${col}" AT TIME ZONE 'UTC') AT TIME ZONE ${IST}, 'YYYY-MM-DD')`);

    const [msgDaily, convDaily, tools, toolErrors, totals, esc] = await Promise.all([
      this.prisma.$queryRaw<{ d: string; messages: number; user: number }[]>(Prisma.sql`
        SELECT ${day('createdAt')} AS d, count(*) FILTER (WHERE m."role" IN ('USER','MODEL') AND (m."role" = 'USER' OR m."text" IS NOT NULL))::int AS messages,
               count(*) FILTER (WHERE m."role" = 'USER')::int AS "user"
        FROM "bhojai_messages" m WHERE m."createdAt" >= ${sqlUtc(gte)} AND m."createdAt" < ${sqlUtc(lt)} GROUP BY 1`),
      this.prisma.$queryRaw<{ d: string; n: number }[]>(Prisma.sql`
        SELECT ${day('createdAt')} AS d, count(*)::int AS n FROM "bhojai_conversations" m WHERE m."createdAt" >= ${sqlUtc(gte)} AND m."createdAt" < ${sqlUtc(lt)} GROUP BY 1`),
      this.prisma.$queryRaw<{ name: string; calls: number }[]>(Prisma.sql`
        SELECT p->'functionCall'->>'name' AS name, count(*)::int AS calls
        FROM "bhojai_messages" m, jsonb_array_elements(m."functionCall") p
        WHERE m."createdAt" >= ${sqlUtc(gte)} AND m."createdAt" < ${sqlUtc(lt)} AND jsonb_typeof(m."functionCall") = 'array' AND p ? 'functionCall'
        GROUP BY 1 ORDER BY 2 DESC LIMIT 15`),
      this.prisma.$queryRaw<{ name: string; results: number; errors: number }[]>(Prisma.sql`
        SELECT p->'functionResponse'->>'name' AS name, count(*)::int AS results,
               count(*) FILTER (WHERE p->'functionResponse'->'response' ? 'error')::int AS errors
        FROM "bhojai_messages" m, jsonb_array_elements(m."functionResult") p
        WHERE m."createdAt" >= ${sqlUtc(gte)} AND m."createdAt" < ${sqlUtc(lt)} AND m."role" = 'FUNCTION' AND jsonb_typeof(m."functionResult") = 'array' AND p ? 'functionResponse'
        GROUP BY 1`),
      this.prisma.$queryRaw<{ conversations: number; kitchens: number; messages: number; user_messages: number }[]>(Prisma.sql`
        SELECT (SELECT count(*)::int FROM "bhojai_conversations" c WHERE c."createdAt" >= ${sqlUtc(gte)} AND c."createdAt" < ${sqlUtc(lt)}) AS conversations,
               (SELECT count(DISTINCT c."accountId")::int FROM "bhojai_conversations" c WHERE c."createdAt" >= ${sqlUtc(gte)} AND c."createdAt" < ${sqlUtc(lt)}) AS kitchens,
               (SELECT count(*)::int FROM "bhojai_messages" m WHERE m."createdAt" >= ${sqlUtc(gte)} AND m."createdAt" < ${sqlUtc(lt)}) AS messages,
               (SELECT count(*)::int FROM "bhojai_messages" m WHERE m."createdAt" >= ${sqlUtc(gte)} AND m."createdAt" < ${sqlUtc(lt)} AND m."role" = 'USER') AS user_messages`),
      this.prisma.bhojAiEscalation.count({ where: { createdAt: { gte, lt } } }),
    ]);

    const byDay = new Map<string, { date: string; conversations: number; messages: number; userMessages: number }>();
    for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += DAY_MS) {
      const d = new Date(t).toISOString().slice(0, 10);
      byDay.set(d, { date: d, conversations: 0, messages: 0, userMessages: 0 });
    }
    for (const r of msgDaily) if (byDay.has(r.d)) Object.assign(byDay.get(r.d)!, { messages: r.messages, userMessages: r.user });
    for (const r of convDaily) if (byDay.has(r.d)) byDay.get(r.d)!.conversations = r.n;

    const errByTool = new Map(toolErrors.map((r) => [r.name, r]));
    const totalCalls = tools.reduce((s, r) => s + r.calls, 0);
    const results = toolErrors.reduce((s, r) => s + r.results, 0);
    const errors = toolErrors.reduce((s, r) => s + r.errors, 0);
    const t0 = totals[0];
    return {
      range: { from, to },
      totals: {
        conversations: t0.conversations, activeKitchens: t0.kitchens, messages: t0.messages, userMessages: t0.user_messages,
        avgUserMessagesPerConversation: t0.conversations ? Math.round((t0.user_messages / t0.conversations) * 10) / 10 : 0,
        toolCalls: totalCalls, toolErrors: errors, errorRate: results ? Math.round((errors / results) * 1000) / 1000 : 0,
        escalations: esc, escalationRate: t0.conversations ? Math.round((esc / t0.conversations) * 1000) / 1000 : 0,
      },
      daily: [...byDay.values()],
      topIntents: tools.map((r) => ({ tool: r.name, calls: r.calls, errors: errByTool.get(r.name)?.errors ?? 0 })),
      // Token counts are not stored by the BhojAI service; message and tool-call counts are the usage measure.
      tokensTracked: false,
    };
  }
}

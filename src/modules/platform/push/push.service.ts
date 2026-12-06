import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type * as AdminNS from 'firebase-admin';
import { lazyModule } from '../../../common/utils/lazy';
import { lazyModule as lazySentry } from '../../../common/utils/lazy';
import { PrismaService } from '../../../prisma/prisma.service';
import { sentryEnabled } from '../../../telemetry/sentry';

// firebase-admin / sentry are loaded on first use (cold-start time), not at import.
const admin = lazyModule(() => require('firebase-admin') as typeof AdminNS);
const Sentry = lazySentry(() => require('@sentry/node') as typeof import('@sentry/node'));

/**
 * What a push is about. Decides which customer notification preference can silence it:
 *  - ORDER / SUBSCRIPTION -> `orderUpdates`
 *  - PROMOTION            -> `promotions`
 *  - SERVICE / GENERAL    -> always delivered (important notices, kitchen partner events)
 */
export type PushKind = 'ORDER' | 'SUBSCRIPTION' | 'PROMOTION' | 'SERVICE' | 'GENERAL';

export interface PushPayload {
  title: string;
  body: string;
  /** In-app path to open on tap, e.g. `/orders/<id>`. */
  deepLink?: string;
  /** Extra string key/values (FCM data values must be strings; others are dropped). */
  data?: Record<string, unknown>;
}

export interface PushStats {
  /** People/accounts we were asked to reach. */
  recipients: number;
  /** Device tokens a message was attempted for. */
  attempted: number;
  sent: number;
  failed: number;
  /** Recipients not pushed: opted out, no registered device, or push not configured. */
  skipped: number;
  /** Dead tokens deleted after FCM rejected them. */
  invalidRemoved: number;
}

export interface PushTransportResult {
  sent: number;
  failed: number;
  /** Tokens FCM says no longer exist; they are deleted. */
  invalidTokens: string[];
}

export interface PushTransport {
  readonly enabled: boolean;
  /** Sends one multicast of at most 500 tokens. */
  send(tokens: string[], payload: PushPayload): Promise<PushTransportResult>;
}

export const FCM_BATCH = 500;
const ID_CHUNK = 1000;
const INVALID_CODES = new Set(['messaging/registration-token-not-registered', 'messaging/invalid-registration-token']);

class NoopTransport implements PushTransport {
  readonly enabled = false;
  async send(): Promise<PushTransportResult> {
    return { sent: 0, failed: 0, invalidTokens: [] };
  }
}

class FirebaseTransport implements PushTransport {
  readonly enabled = true;
  constructor(private readonly app: AdminNS.app.App) {}

  async send(tokens: string[], payload: PushPayload): Promise<PushTransportResult> {
    const data: Record<string, string> = {};
    for (const [k, v] of Object.entries(payload.data ?? {})) if (v !== undefined && v !== null) data[k] = String(v);
    if (payload.deepLink) data.deepLink = payload.deepLink;
    const res = await admin.messaging(this.app).sendEachForMulticast({
      tokens,
      notification: { title: payload.title, body: payload.body },
      data,
      android: { priority: 'high', notification: { channelId: 'freshbhoj_default' } },
      apns: { payload: { aps: { sound: 'default' } } },
    });
    const invalidTokens: string[] = [];
    res.responses.forEach((r, i) => {
      if (!r.success && r.error && INVALID_CODES.has(r.error.code)) invalidTokens.push(tokens[i]);
    });
    return { sent: res.successCount, failed: res.failureCount, invalidTokens };
  }
}

/**
 * Push notifications over FCM (firebase-admin).
 *
 *  - Gated by the existing FIREBASE_PROJECT_ID / FIREBASE_CLIENT_EMAIL / FIREBASE_PRIVATE_KEY.
 *    Without them every send is a logged no-op (`enabled === false`) and callers carry on.
 *  - `notifyUser` / `notifyAccount` are fire-and-forget: they never throw and never delay the request.
 *    NOTE for serverless hosting: work started after the response may be frozen, so a few transactional
 *    pushes can be lost there. Bulk broadcasts use the awaited `sendToUsers` / `sendToAccounts`.
 *  - Batches of 500 tokens, dead tokens are deleted, customer preferences are honoured.
 */
@Injectable()
export class PushService {
  private readonly logger = new Logger(PushService.name);
  private transport: PushTransport | null = null;
  private readonly pending = new Set<Promise<unknown>>();
  private warned = false;

  constructor(private readonly prisma: PrismaService, private readonly config: ConfigService) {}

  /** Test hook / alternative transport. */
  setTransport(transport: PushTransport | null) {
    this.transport = transport;
  }

  get enabled(): boolean {
    return this.getTransport().enabled;
  }

  /** Resolves when every background push started so far has finished (used by tests and graceful shutdown). */
  async flush(): Promise<void> {
    while (this.pending.size) await Promise.allSettled([...this.pending]);
  }

  // ── Fire-and-forget (transactional events) ────────────────────────────────

  notifyUser(userId: string, kind: PushKind, payload: PushPayload): void {
    this.background(() => this.sendToUsers([userId], kind, payload), `user ${userId}`);
  }

  notifyAccount(accountId: string, payload: PushPayload): void {
    this.background(() => this.sendToAccounts([accountId], payload), `kitchen account ${accountId}`);
  }

  // ── Awaited bulk sends (broadcasts, test sends) ───────────────────────────

  async sendToUsers(userIds: string[], kind: PushKind, payload: PushPayload): Promise<PushStats> {
    const ids = [...new Set(userIds)];
    const stats = this.emptyStats(ids.length);
    if (!ids.length) return stats;
    if (!this.enabled) return this.disabled(stats);

    const tokens: string[] = [];
    let reached = 0;
    for (let i = 0; i < ids.length; i += ID_CHUNK) {
      const chunk = ids.slice(i, i + ID_CHUNK);
      const optOutFlag = this.preferenceFlag(kind);
      const optedOut = optOutFlag
        ? new Set((await this.prisma.notificationPreference.findMany({ where: { userId: { in: chunk }, [optOutFlag]: false }, select: { userId: true } })).map((p) => p.userId))
        : new Set<string>();
      const rows = await this.prisma.deviceToken.findMany({
        where: { userId: { in: chunk.filter((id) => !optedOut.has(id)) }, user: { is: { status: { notIn: ['BANNED', 'DELETED'] } } } },
        select: { token: true, userId: true },
      });
      reached += new Set(rows.map((r) => r.userId)).size;
      tokens.push(...rows.map((r) => r.token));
    }
    stats.skipped = ids.length - reached;
    await this.deliver(tokens, payload, stats);
    return stats;
  }

  async sendToAccounts(accountIds: string[], payload: PushPayload): Promise<PushStats> {
    const ids = [...new Set(accountIds)];
    const stats = this.emptyStats(ids.length);
    if (!ids.length) return stats;
    if (!this.enabled) return this.disabled(stats);

    const tokens: string[] = [];
    let reached = 0;
    for (let i = 0; i < ids.length; i += ID_CHUNK) {
      const rows = await this.prisma.deviceToken.findMany({ where: { accountId: { in: ids.slice(i, i + ID_CHUNK) } }, select: { token: true, accountId: true } });
      reached += new Set(rows.map((r) => r.accountId)).size;
      tokens.push(...rows.map((r) => r.token));
    }
    stats.skipped = ids.length - reached;
    await this.deliver(tokens, payload, stats);
    return stats;
  }

  // ── Internals ─────────────────────────────────────────────────────────────

  private async deliver(tokens: string[], payload: PushPayload, stats: PushStats) {
    const transport = this.getTransport();
    const unique = [...new Set(tokens)];
    stats.attempted = unique.length;
    for (let i = 0; i < unique.length; i += FCM_BATCH) {
      const batch = unique.slice(i, i + FCM_BATCH);
      try {
        const res = await transport.send(batch, payload);
        stats.sent += res.sent;
        stats.failed += res.failed;
        if (res.invalidTokens.length) {
          const del = await this.prisma.deviceToken.deleteMany({ where: { token: { in: res.invalidTokens } } });
          stats.invalidRemoved += del.count;
        }
      } catch (err) {
        stats.failed += batch.length;
        this.capture(err, 'FCM batch failed');
      }
    }
  }

  private disabled(stats: PushStats): PushStats {
    if (!this.warned) {
      this.warned = true;
      this.logger.log('Push is not configured (no FIREBASE_* credentials): notifications are in-app only.');
    }
    stats.skipped = stats.recipients;
    return stats;
  }

  private emptyStats(recipients: number): PushStats {
    return { recipients, attempted: 0, sent: 0, failed: 0, skipped: 0, invalidRemoved: 0 };
  }

  private preferenceFlag(kind: PushKind): 'orderUpdates' | 'promotions' | null {
    if (kind === 'ORDER' || kind === 'SUBSCRIPTION') return 'orderUpdates';
    if (kind === 'PROMOTION') return 'promotions';
    return null;
  }

  private background(fn: () => Promise<unknown>, what: string) {
    const p = Promise.resolve()
      .then(fn)
      .catch((err) => this.capture(err, `Push to ${what} failed`))
      .finally(() => this.pending.delete(p));
    this.pending.add(p);
  }

  private capture(err: unknown, message: string) {
    this.logger.error(`${message}: ${err instanceof Error ? err.message : String(err)}`);
    if (sentryEnabled()) Sentry.captureException(err);
  }

  private getTransport(): PushTransport {
    if (this.transport) return this.transport;
    const projectId = this.config.get<string>('firebase.projectId', '');
    const clientEmail = this.config.get<string>('firebase.clientEmail', '');
    const privateKey = this.config.get<string>('firebase.privateKey', '');
    if (!projectId || !clientEmail || !privateKey) {
      this.transport = new NoopTransport();
      return this.transport;
    }
    try {
      const name = 'freshbhoj-push';
      const existing = admin.apps.find((a) => a?.name === name);
      const app = existing ?? admin.initializeApp({ credential: admin.credential.cert({ projectId, clientEmail, privateKey }) }, name);
      this.transport = new FirebaseTransport(app);
    } catch (err) {
      this.capture(err, 'Could not initialise firebase-admin for push');
      this.transport = new NoopTransport();
    }
    return this.transport;
  }
}

import { BadRequestException, ForbiddenException, Injectable, NotFoundException, StreamableFile } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OrderStatus } from '@prisma/client';
import { createHmac, timingSafeEqual } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { InvoiceData, renderInvoiceHtml } from './invoice.render';

const LINK_TTL_SECONDS = 15 * 60;

@Injectable()
export class InvoiceService {
  constructor(private readonly prisma: PrismaService, private readonly config: ConfigService) {}

  private key(): string {
    return `${this.config.get<string>('jwt.accessSecret') ?? ''}:invoice-link`;
  }
  private sign(orderId: string, exp: number): string {
    return createHmac('sha256', this.key()).update(`${orderId}.${exp}`).digest('base64url');
  }

  /** Short-lived, order-scoped link token (lets a browser/app open the invoice without an Authorization header). */
  makeLink(orderId: string) {
    const exp = Math.floor(Date.now() / 1000) + LINK_TTL_SECONDS;
    const token = `${orderId}.${exp}.${this.sign(orderId, exp)}`;
    return { path: `/invoices/${token}`, expiresAt: new Date(exp * 1000).toISOString() };
  }

  verifyLink(token: string): string {
    const [orderId, expRaw, sig] = (token ?? '').split('.');
    const exp = Number(expRaw);
    if (!orderId || !sig || !Number.isInteger(exp)) throw new ForbiddenException('Invalid invoice link');
    const a = Buffer.from(sig);
    const b = Buffer.from(this.sign(orderId, exp));
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new ForbiddenException('Invalid invoice link');
    if (exp < Math.floor(Date.now() / 1000)) throw new ForbiddenException('This invoice link has expired. Please open it again from the app.');
    return orderId;
  }

  /** `scope` pins ownership: a customer id, a kitchen account id, or null for admin / a verified link token. */
  async htmlFor(orderId: string, scope: { userId?: string; kitchenAccountId?: string } | null): Promise<StreamableFile> {
    const order = await this.prisma.order.findFirst({
      where: {
        id: orderId,
        ...(scope?.userId && { userId: scope.userId }),
        ...(scope?.kitchenAccountId && { kitchen: { accountId: scope.kitchenAccountId } }),
      },
      include: { items: true, user: { select: { fullName: true } }, kitchen: true },
    });
    if (!order) throw new NotFoundException('Order not found');
    if (order.status !== OrderStatus.DELIVERED) {
      throw new BadRequestException('The invoice is available once the order has been delivered');
    }
    const invoiceNumber = await this.ensureInvoiceNumber(order.id, order.invoiceNumber, order.deliveredAt ?? order.createdAt);
    const snap: any = order.addressSnapshot ?? {};
    const addr = [snap.line1, snap.line2, snap.landmark, snap.locality, snap.city, snap.pincode].filter(Boolean).join(', ');
    const k = order.kitchen;
    const data: InvoiceData = {
      invoiceNumber,
      orderNumber: order.orderNumber,
      issuedAt: new Date(),
      deliveredAt: order.deliveredAt,
      paymentMethod: order.paymentMethod,
      paymentStatus: order.paymentStatus,
      kitchen: {
        name: k.name,
        address: [k.addressLine, k.locality, k.city, k.state, k.pincode].filter(Boolean).join(', '),
        fssai: k.fssaiLicense,
        gstin: k.gstin,
        phone: k.contactPhone,
      },
      customer: { name: snap.name || snap.fullName || order.user.fullName || 'Customer', address: addr || '-' },
      items: order.items.map((i) => ({ name: i.name, quantity: i.quantity, unitPrice: i.unitPrice, lineTotal: i.lineTotal })),
      itemsTotal: order.itemsTotal,
      discount: order.discount,
      deliveryFee: order.deliveryFee,
      taxes: order.taxes,
      tip: order.tipAmount,
      total: order.totalAmount,
      couponCode: order.couponCode,
    };
    return new StreamableFile(Buffer.from(renderInvoiceHtml(data), 'utf8'), {
      type: 'text/html; charset=utf-8',
      disposition: `inline; filename="invoice-${order.orderNumber}.html"`,
    });
  }

  /** FB/<FY>/<6-digit running number>, assigned once on first view; concurrent first views get the same number. */
  private async ensureInvoiceNumber(orderId: string, existing: string | null, at: Date): Promise<string> {
    if (existing) return existing;
    const ist = new Date(at.getTime() + 330 * 60_000);
    const startYear = ist.getUTCMonth() >= 3 ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1; // Indian FY: 1 Apr - 31 Mar
    const fy = `${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}`;
    await this.prisma.$executeRaw`
      UPDATE "orders" SET "invoiceNumber" = ${`FB/${fy}/`} || LPAD(nextval('invoice_number_seq')::text, 6, '0')
      WHERE "id" = ${orderId} AND "invoiceNumber" IS NULL`;
    const row = await this.prisma.order.findUniqueOrThrow({ where: { id: orderId }, select: { invoiceNumber: true } });
    return row.invoiceNumber as string;
  }
}

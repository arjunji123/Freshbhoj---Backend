import { OrderStatus } from '@prisma/client';
import { getRuntimeOverride } from '../../../common/utils/runtime-config';

/**
 * The four visible stages of the tracking stepper, in order.
 * PENDING_PAYMENT and CANCELLED are terminal/pre-stepper states and sit outside it.
 */
export const TRACKING_STEPS: Array<{
  status: OrderStatus;
  label: string;
  description: string;
}> = [
  { status: OrderStatus.PLACED, label: 'Order Placed', description: 'We have received your order' },
  { status: OrderStatus.ACCEPTED, label: 'Accepted', description: 'Kitchen has accepted your order' },
  { status: OrderStatus.PREPARING, label: 'Preparing', description: 'Your meal is being freshly prepared' },
  { status: OrderStatus.OUT_FOR_DELIVERY, label: 'Out for Delivery', description: 'On the way to you' },
  { status: OrderStatus.DELIVERED, label: 'Delivered', description: 'Enjoy your meal!' },
];

/** Legal forward transitions. Guards the status-update endpoint. */
export const ALLOWED_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  [OrderStatus.PENDING_PAYMENT]: [OrderStatus.PLACED, OrderStatus.SCHEDULED, OrderStatus.CANCELLED],
  [OrderStatus.SCHEDULED]: [OrderStatus.PLACED, OrderStatus.CANCELLED],
  [OrderStatus.PLACED]: [OrderStatus.ACCEPTED, OrderStatus.CANCELLED],
  [OrderStatus.ACCEPTED]: [OrderStatus.PREPARING, OrderStatus.CANCELLED],
  [OrderStatus.PREPARING]: [OrderStatus.OUT_FOR_DELIVERY, OrderStatus.CANCELLED],
  [OrderStatus.OUT_FOR_DELIVERY]: [OrderStatus.DELIVERED],
  [OrderStatus.DELIVERED]: [],
  [OrderStatus.CANCELLED]: [],
};

/** A customer can only pull the plug before the kitchen starts cooking. */
export const CUSTOMER_CANCELLABLE: OrderStatus[] = [
  OrderStatus.PENDING_PAYMENT,
  OrderStatus.SCHEDULED,
  OrderStatus.PLACED,
  OrderStatus.ACCEPTED,
];

/** What the customer sees as 'in flight': the kitchen's active queue plus upcoming scheduled orders. */
export const CUSTOMER_ACTIVE_STATUSES: OrderStatus[] = [
  OrderStatus.SCHEDULED,
  OrderStatus.PLACED,
  OrderStatus.ACCEPTED,
  OrderStatus.PREPARING,
  OrderStatus.OUT_FOR_DELIVERY,
];

/** The kitchen's active queue. SCHEDULED orders are deliberately NOT in it until the promotion job releases them. */
export const ACTIVE_STATUSES: OrderStatus[] = [
  OrderStatus.PLACED,
  OrderStatus.ACCEPTED,
  OrderStatus.PREPARING,
  OrderStatus.OUT_FOR_DELIVERY,
];

/**
 * Support WhatsApp number, from env (SUPPORT_WHATSAPP, falling back to SUPPORT_PHONE).
 * `null` when unset - never a fake placeholder number; clients hide the button then.
 */
export function getSupportWhatsapp(): string | null {
  return (
    getRuntimeOverride<string>('support.whatsapp') || process.env.SUPPORT_WHATSAPP || process.env.SUPPORT_PHONE || null
  );
}

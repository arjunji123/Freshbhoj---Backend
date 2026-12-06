import { OrderStatus } from '@prisma/client';

/** Customer-facing title/body for an order status change. Shared by the inbox and push so they always read the same. */
export function orderStatusCopy(status: OrderStatus, orderNumber: string, kitchen: string, note: string | null) {
  switch (status) {
    case OrderStatus.PLACED:
      return { title: 'Order placed', body: `Your order #${orderNumber} was sent to ${kitchen}.` };
    case OrderStatus.ACCEPTED:
      return { title: 'Order accepted', body: `${kitchen} accepted order #${orderNumber}.` };
    case OrderStatus.PREPARING:
      return { title: 'Being prepared', body: `${kitchen} is cooking order #${orderNumber}.` };
    case OrderStatus.OUT_FOR_DELIVERY:
      return { title: 'Out for delivery', body: `Order #${orderNumber} is on its way to you.` };
    case OrderStatus.DELIVERED:
      return { title: 'Order delivered', body: `Order #${orderNumber} was delivered. Enjoy your meal!` };
    case OrderStatus.CANCELLED:
      return { title: 'Order cancelled', body: note ? `Order #${orderNumber}: ${note}` : `Order #${orderNumber} was cancelled.` };
    default:
      return { title: 'Order update', body: `Order #${orderNumber} was updated.` };
  }
}

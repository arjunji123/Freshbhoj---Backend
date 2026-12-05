import { BadRequestException } from '@nestjs/common';
import { PaymentMethod } from '@prisma/client';

/**
 * Master switch for every path that moves or books money online: UPI/Card/Wallet
 * checkout, wallet top-up/withdraw, premium plans, ad boosts, FSSAI assistance fee.
 *
 * Default OFF (env PAYMENTS_ENABLED unset/!== 'true'). No payment gateway verifies
 * payments server-side yet, so letting the client declare "paid" would let anyone
 * mint free orders / wallet balance. Cash on delivery is unaffected.
 */
export function paymentsEnabled(): boolean {
  return process.env.PAYMENTS_ENABLED === 'true';
}

export const PAYMENTS_DISABLED_MESSAGE =
  'Online payments are not available yet. Please choose Cash on Delivery.';

/** Throws a clear 400 (never a 500) with a machine-readable code the apps can branch on. */
export function assertPaymentsEnabled(feature = 'Online payment'): void {
  if (paymentsEnabled()) return;
  throw new BadRequestException({
    message: `${feature} is not available yet. We will let you know as soon as it launches.`,
    code: 'PAYMENTS_DISABLED',
  });
}

/** Payment method to use when the client did not send one. */
export function defaultPaymentMethod(): PaymentMethod {
  return paymentsEnabled() ? PaymentMethod.UPI : PaymentMethod.COD;
}

/** Rejects UPI/CARD/WALLET while payments are off. */
export function assertPaymentMethodAllowed(method: PaymentMethod): void {
  if (method !== PaymentMethod.COD) assertPaymentsEnabled('Paying online');
}

/**
 * Single source of truth for how a FreshBhoj bill is assembled.
 * Cart preview and order placement both call these so the number the customer
 * sees on the cart screen is exactly the number they are charged.
 * All amounts are whole rupees (no paise) — matches the UI, which never shows decimals.
 */

export interface PricingConfig {
  DELIVERY_FEE: number;
  FREE_DELIVERY_ABOVE: number;
  TAX_RATE: number;
  MIN_ORDER_VALUE: number;
  COINS_MIN_ORDER_VALUE: number;
  MAX_REDEEMABLE_COINS: number;
}

/** Built-in defaults. The live `PRICING` object is overridden at runtime from the owner-admin app config. */
export const PRICING_DEFAULTS: Readonly<PricingConfig> = Object.freeze({
  /** Flat delivery fee below the free-delivery threshold. */
  DELIVERY_FEE: 45,
  /** Order value at or above which delivery is free. */
  FREE_DELIVERY_ABOVE: 499,
  /** GST on prepared food, as a fraction. */
  TAX_RATE: 0.05,
  /** Minimum order value we accept. */
  MIN_ORDER_VALUE: 99,
  /** Items subtotal must be at least this much before coins can be redeemed. */
  COINS_MIN_ORDER_VALUE: 1000,
  /** Most coins a single order can redeem. 1 coin = ₹1, so this is also the max coin discount. */
  MAX_REDEEMABLE_COINS: 200,
});

/** Live pricing values (mutated in place by AppConfigService so every importer sees changes). */
export const PRICING: PricingConfig = { ...PRICING_DEFAULTS };

export interface PriceBreakdown {
  itemsTotal: number;
  deliveryFee: number;
  taxes: number;
  couponDiscount: number;
  coinDiscount: number;
  /** couponDiscount + coinDiscount, clamped to itemsTotal. */
  discount: number;
  /** Optional tip: added to the total AFTER tax, never discounted, taxed or commissioned; passes fully to the kitchen. */
  tipAmount: number;
  totalAmount: number;
  freeDeliveryApplied: boolean;
  /** Rupees still needed to unlock free delivery; 0 once unlocked. */
  amountToFreeDelivery: number;
}

export function calculateDeliveryFee(itemsTotal: number): number {
  return itemsTotal >= PRICING.FREE_DELIVERY_ABOVE ? 0 : PRICING.DELIVERY_FEE;
}

export function calculateTaxes(taxableAmount: number): number {
  return Math.round(Math.max(taxableAmount, 0) * PRICING.TAX_RATE);
}

/**
 * Discounts apply to the items subtotal only (not to delivery or tax),
 * and tax is charged on the post-discount subtotal. The coupon discount is
 * clamped first, and the coin discount is clamped to whatever's left — so the
 * two combined can never exceed the subtotal.
 */
export function buildPriceBreakdown(
  itemsTotal: number,
  couponDiscount = 0,
  coinDiscount = 0,
  tipAmount = 0,
): PriceBreakdown {
  const safeItems = Math.max(Math.round(itemsTotal), 0);
  const safeCoupon = Math.min(Math.max(Math.round(couponDiscount), 0), safeItems);
  const safeCoin = Math.min(Math.max(Math.round(coinDiscount), 0), safeItems - safeCoupon);
  const safeDiscount = safeCoupon + safeCoin;
  const deliveryFee = calculateDeliveryFee(safeItems);
  const taxes = calculateTaxes(safeItems - safeDiscount);
  const safeTip = Math.max(Math.round(tipAmount), 0);
  const totalAmount = safeItems - safeDiscount + deliveryFee + taxes + safeTip;

  return {
    itemsTotal: safeItems,
    deliveryFee,
    taxes,
    couponDiscount: safeCoupon,
    coinDiscount: safeCoin,
    discount: safeDiscount,
    tipAmount: safeTip,
    totalAmount,
    freeDeliveryApplied: deliveryFee === 0,
    amountToFreeDelivery: Math.max(PRICING.FREE_DELIVERY_ABOVE - safeItems, 0),
  };
}

/** Human-facing order number, e.g. `FB-40213`. */
export function generateOrderNumber(): string {
  // 7 digits (9M values): the old 5-digit space (90k) hit a birthday collision after only a few hundred
  // orders. Uniqueness is still enforced by the DB index; OrdersService retries on a clash.
  const n = Math.floor(1_000_000 + Math.random() * 9_000_000);
  return `FB-${n}`;
}

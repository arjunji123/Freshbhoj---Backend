import { PRICING } from '../../../common/utils/pricing';
import { paymentsEnabled } from '../../../common/utils/payments';

/** Truthful built-in FAQ answers, used only when the faq_items table is empty. Numbers come from live constants. */
export function buildDefaultFaqs() {
  const pay = paymentsEnabled()
    ? 'You can pay with UPI, cards, your FreshBhoj wallet or cash on delivery.'
    : 'Cash on delivery is available right now. Online payments are coming soon.';
  const items = [
    ['ORDERS', 'How do I track my order?', 'Open the Orders tab and tap your active order. You will see a live status stepper and an estimated delivery window that updates as the kitchen cooks.'],
    ['ORDERS', 'Can I cancel an order?', 'Yes, until the kitchen starts preparing it. After that, contact support from the order screen and our team will help you.'],
    ['ORDERS', 'Can I order from two kitchens at once?', 'Not yet. A cart holds meals from one kitchen so your food arrives together and hot. Place a second order for another kitchen.'],
    ['PAYMENTS', 'Which payment methods do you accept?', pay],
    ['DELIVERY', 'What are the delivery charges?', `Delivery is a flat Rs ${PRICING.DELIVERY_FEE}, and free on orders of Rs ${PRICING.FREE_DELIVERY_ABOVE} or more. The minimum order value is Rs ${PRICING.MIN_ORDER_VALUE}.`],
    ['DELIVERY', 'Which areas do you deliver to?', 'Check the area list when you set your location. We add new areas as kitchens join.'],
    ['NUTRITION', 'Where does the nutrition information come from?', 'Kitchens provide nutrition values for each dish. Treat them as a good estimate rather than a lab measurement.'],
  ] as const;
  return items.map(([category, question, answer], i) => ({ id: `default-${i + 1}`, category, question, answer }));
}

export const MEAL_SORT_OPTIONS = [
  { value: 'recommended', label: 'Recommended' },
  { value: 'rating', label: 'Rating' },
  { value: 'price_low', label: 'Price: low to high' },
  { value: 'price_high', label: 'Price: high to low' },
  { value: 'calories_low', label: 'Calories: low to high' },
  { value: 'protein_high', label: 'Protein: high to low' },
  { value: 'prep_time_low', label: 'Fastest' },
  { value: 'newest', label: 'Newest' },
];

export const KITCHEN_SORT_OPTIONS = [
  { value: 'recommended', label: 'Recommended' },
  { value: 'rating', label: 'Rating' },
  { value: 'newest', label: 'Newest' },
  { value: 'popular', label: 'Most followed' },
];

export const FOOD_TYPE_OPTIONS = [
  { value: 'VEG', label: 'Veg' },
  { value: 'EGG', label: 'Egg' },
  { value: 'NON_VEG', label: 'Non-veg' },
  { value: 'VEGAN', label: 'Vegan' },
];

export const MEAL_SLOT_OPTIONS = [
  { value: 'BREAKFAST', label: 'Breakfast' },
  { value: 'LUNCH', label: 'Lunch' },
  { value: 'DINNER', label: 'Dinner' },
  { value: 'SNACKS', label: 'Snacks' },
];

/** Customer app first-run slides. Copy only states things the product actually does. */
export const CUSTOMER_ONBOARDING_SLIDES = [
  { id: 'healthy-meals', title: 'Fresh home-style meals', body: 'Order from kitchens near you that cook fresh, every day.', icon: 'utensils' },
  { id: 'know-your-food', title: 'Know what you eat', body: 'See calories and protein for every dish before you order.', icon: 'leaf' },
  { id: 'track-order', title: 'Track every order', body: 'Follow your meal from the kitchen to your door.', icon: 'map-pin' },
];

export const PARTNER_ONBOARDING_SLIDES = [
  { id: 'list-your-kitchen', title: 'List your kitchen', body: 'Create your profile and menu in a few minutes.', icon: 'store' },
  { id: 'get-orders', title: 'Get orders from nearby customers', body: 'Accept orders, update status and chat with customers from one app.', icon: 'bell' },
  { id: 'grow', title: 'Grow with reels and stories', body: 'Show your food with short videos and reach more people.', icon: 'trending-up' },
];

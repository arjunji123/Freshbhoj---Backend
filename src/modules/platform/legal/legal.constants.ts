export type LegalDocKey = 'terms' | 'privacy' | 'content' | 'refund';

export interface LegalSection {
  heading: string;
  body: string;
}

export interface LegalDocument {
  key: LegalDocKey;
  title: string;
  /** ISO date (YYYY-MM-DD) of the last wording change — bump it whenever the copy below changes. */
  updatedAt: string;
  sections: LegalSection[];
}

/**
 * The customer-facing legal copy. Served publicly so the signup consent sheet
 * (signed out) and the Settings pages read exactly the same text, and so a
 * wording change ships without an app release.
 */
export const LEGAL_DOCUMENTS: Record<LegalDocKey, LegalDocument> = {
  terms: {
    key: 'terms',
    title: 'Terms of Service',
    updatedAt: '2026-09-01',
    sections: [
      {
        heading: 'Ordering from real kitchens',
        body: 'FreshBhoj connects you to independent, verified home and cloud kitchens near you. Prices, availability and prep times are set by each kitchen and can change without notice.',
      },
      {
        heading: 'Accepted orders',
        body: 'Once a kitchen accepts your order, it usually cannot be cancelled for a refund — the kitchen has already started cooking. Our standard cancellation policy applies for kitchen or delivery issues.',
      },
      {
        heading: 'Delivery details',
        body: "You're responsible for giving an accurate address and being reachable when your delivery partner arrives.",
      },
      {
        heading: 'Fair use',
        body: 'Abuse towards delivery partners or kitchens, fraudulent payments, or misuse of the app can lead to your account being suspended.',
      },
    ],
  },
  privacy: {
    key: 'privacy',
    title: 'Privacy Policy',
    updatedAt: '2026-09-01',
    sections: [
      {
        heading: 'What we collect',
        body: 'Your phone number, name, delivery addresses and order history — just enough to run the app and get your food to you.',
      },
      {
        heading: 'Location',
        body: "Used only to show kitchens near you and help your delivery partner find you. We don't sell it to anyone.",
      },
      {
        heading: 'Payments',
        body: 'Handled entirely by our payment partners. FreshBhoj never stores your card, UPI ID or bank details.',
      },
      {
        heading: 'Your control',
        body: 'Ask for a copy of your data, or delete your account entirely, any time from Settings.',
      },
    ],
  },
  content: {
    key: 'content',
    title: 'Content Policy',
    updatedAt: '2026-09-01',
    sections: [
      {
        heading: 'Verified before day one',
        body: 'Every kitchen is inspected in person and FSSAI-checked before it can list a single dish — no exceptions.',
      },
      {
        heading: 'Real food, no junk',
        body: 'Only freshly prepared meals are allowed. No resold, packaged or ultra-processed "junk" items — that\'s the whole point of FreshBhoj.',
      },
      {
        heading: 'Honest photos and reels',
        body: "A kitchen's photos, Food Feed reels and descriptions must accurately show the dish you'll actually receive.",
      },
      {
        heading: 'Genuine reviews only',
        body: 'Reviews must come from a real order. Fake ratings get removed, and repeat offenders lose their account.',
      },
    ],
  },
  refund: {
    key: 'refund',
    title: 'Refund & Cancellation Policy',
    updatedAt: '2026-12-05',
    sections: [
      {
        heading: 'The short version',
        body: 'Every FreshBhoj meal is cooked fresh by an independent kitchen after you order. That is why cancelling is free and easy until the kitchen accepts your order, and why it is usually not possible after the cooking has started.\n\nIf something goes wrong that was not your fault, such as a kitchen cancelling, a wrong or missing item, or food that is not fit to eat, you get a refund.',
      },
      {
        heading: 'Cancelling a single order',
        body: 'What you can expect depends on where your order is when you cancel:\n• Before the kitchen accepts it: you can cancel and you are refunded in full.\n• After the kitchen accepts it: the kitchen has already started cooking, so the order usually cannot be cancelled for a refund.\n• If the kitchen rejects or cancels your order: you are refunded in full automatically.\n• If we cannot deliver your order for a reason on our side or the kitchen\'s side: you are refunded in full.',
      },
      {
        heading: 'When you are eligible for a refund',
        body: 'You can ask for a full or partial refund when:\n• An item is missing or different from what you ordered.\n• The food arrives spilled, spoiled or not fit to eat. Please share a clear photo when you contact us.\n• The order is very late and you were not able to use it.\n• You were charged more than once or charged the wrong amount.',
      },
      {
        heading: 'When a refund is not given',
        body: 'We cannot refund an order when:\n• You change your mind after the kitchen has accepted the order.\n• The delivery address or phone number you gave was wrong, or nobody was reachable to receive the food.\n• You simply did not like the taste of a dish that was prepared as described. Please leave a review, as it helps the kitchen improve. If the dish had a real problem, contact us and we will look into it.',
      },
      {
        heading: 'Meal plans and subscriptions',
        body: 'Meal plans are delivered day by day by the kitchen you subscribed to. You can pause or skip a day from the app before the cut-off for that day\'s cooking.\n\nA day that the kitchen does not deliver, or that you could not receive because of an issue on our side, is refunded or credited for that day. Days already delivered are not refunded.\n\nIf the kitchen declines to start your plan, you are not charged, or you are refunded for anything you have paid.',
      },
      {
        heading: 'How you get your refund',
        body: 'Refunds go back to the way you paid: your original payment method, or your FreshBhoj wallet if you paid from it.\n\nThe time it takes to show up depends on your bank or payment provider. If you do not see it after a few working days, contact us and we will help you track it.',
      },
      {
        heading: 'How to ask for a refund',
        body: 'Contact our support team from the app, or email us with your order details and, where relevant, a photo. We will review it and reply as soon as we can. Our decision will be explained in plain words.',
      },
    ],
  },
};

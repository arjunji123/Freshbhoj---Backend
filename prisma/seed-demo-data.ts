/**
 * Content for the curated demo dataset (see seed-demo.ts). Pure data, no DB access.
 * Everything here is fictional: business names, owners, customers, phone numbers and
 * FSSAI numbers are made up for demonstration and must never be presented as real.
 *
 * Bhoj Fit rule (src/modules/discovery/meals/meals.service.ts#findFitOverview): a meal is
 * shown in Bhoj Fit when it carries at least one fit goal tag (HIGH_PROTEIN, LOW_CALORIE,
 * WEIGHT_LOSS, MUSCLE_GAIN, HEALTHY_LIFESTYLE) AND has proteinG set. "Light and lean" is
 * additionally calories <= 450, "protein champions" proteinG >= 20. So ONLY the Leanleaf
 * kitchen carries goal tags; every other demo kitchen has none and shows in normal feeds.
 */
import { createHash } from 'crypto';
import { DayOfWeek, FoodType, GoalTag, KitchenType, MealSlot } from '@prisma/client';

const { VEG, NON_VEG, EGG, VEGAN } = FoodType;
const { BREAKFAST, LUNCH, DINNER, SNACKS } = MealSlot;
const { HIGH_PROTEIN, LOW_CALORIE, WEIGHT_LOSS, MUSCLE_GAIN, HEALTHY_LIFESTYLE } = GoalTag;

export interface CustGroup {
  name: string;
  required?: boolean;
  min?: number;
  max?: number;
  /** [name, priceDelta, isDefault?] */
  opts: Array<[string, number, boolean?]>;
}

export interface MealDef {
  k: string; // key, unique within the kitchen (also the manifest key)
  n: string;
  d: string;
  p: number; // price, rupees
  mrp: number;
  f: FoodType;
  s: MealSlot[];
  /** Meal category slug (time-slot categories from seed.ts) or null. */
  c: string | null;
  /** Cuisine slug. */
  cu: string;
  /** [kcal, protein g, carbs g, fat g, fibre g] */
  nut: [number, number, number, number, number];
  sv: string; // serving size
  ing: string[];
  al: string[];
  g?: GoalTag[];
  jain?: boolean;
  best?: boolean;
  prep?: number;
  oc: number; // historical order count
  x?: CustGroup[];
}

export interface ReelDef {
  k: string;
  meal?: string;
  caption: string;
  tags: string[];
  dur: number;
  views: number;
  likes: number;
  shares: number;
  daysAgo: number;
}

export interface StoryDef {
  k: string;
  meal?: string;
  caption: string;
  dur: number;
  hoursAgo: number;
  views: number;
  likes: number;
}

export interface PlanDef {
  k: string;
  name: string;
  cycle: 'WEEKLY' | 'MONTHLY';
  days: DayOfWeek[];
  perDay: number;
  price: number;
  orig: number;
  diets: FoodType[];
  jain?: boolean;
  slots: MealSlot[];
  incl: string;
  popular?: boolean;
}

export interface ReviewDef {
  c: number; // index into CUSTOMERS
  r: number; // rating 1..5
  t: string; // comment
  m?: string; // meal key this review is about
  d: number; // days ago
  /** Verified-order review: quantity of `m` in the delivered order it is tied to. */
  o?: number;
  tags?: string[];
}

export interface KitchenDef {
  key: string;
  slug: string;
  username: string;
  name: string;
  tagline: string;
  description: string;
  type: KitchenType;
  specialities: string[];
  locality: string;
  pincode: string;
  addressLine: string;
  lat: number;
  lng: number;
  opens: string;
  closes: string;
  prep: number;
  radiusKm: number;
  hygiene: number;
  followers: number;
  fssai: string;
  contact: string; // public contact phone
  owner: { name: string; email: string };
  /** Partner login phone (OTP). Override with DEMO_PARTNER_PHONES=+91..,+91.. (5 comma-separated). */
  partnerPhone: string;
  ownerUserPhone: string;
  bank: { holder: string; last4: string; ifsc: string; bank: string; upi: string };
  meals: MealDef[];
  reels: ReelDef[];
  stories: StoryDef[];
  plans: PlanDef[];
  reviews: ReviewDef[];
}

export const CUSTOMERS: Array<{ name: string; locality: string; pincode: string }> = [
  { name: 'Aarav Sharma', locality: 'Malviya Nagar', pincode: '302017' },
  { name: 'Priya Mehta', locality: 'Vaishali Nagar', pincode: '302021' },
  { name: 'Rohit Gupta', locality: 'C-Scheme', pincode: '302001' },
  { name: 'Neha Jain', locality: 'Mansarovar', pincode: '302020' },
  { name: 'Karan Singhania', locality: 'Raja Park', pincode: '302004' },
  { name: 'Ananya Verma', locality: 'Malviya Nagar', pincode: '302017' },
  { name: 'Vikram Rathore', locality: 'Tonk Road', pincode: '302015' },
  { name: 'Sneha Khandelwal', locality: 'Vaishali Nagar', pincode: '302021' },
  { name: 'Mohit Saini', locality: 'Jhotwara', pincode: '302012' },
  { name: 'Pooja Choudhary', locality: 'Mansarovar', pincode: '302020' },
  { name: 'Aditya Bansal', locality: 'C-Scheme', pincode: '302001' },
  { name: 'Riya Maheshwari', locality: 'Jagatpura', pincode: '302017' },
];

const MON_SAT = [DayOfWeek.MONDAY, DayOfWeek.TUESDAY, DayOfWeek.WEDNESDAY, DayOfWeek.THURSDAY, DayOfWeek.FRIDAY, DayOfWeek.SATURDAY];
const MON_FRI = MON_SAT.slice(0, 5);
const EVERY_DAY = [...MON_SAT, DayOfWeek.SUNDAY];

// ─────────────────────────────────────────────────────────────────────────────
// (a) Maa Annapurna Rasoi — North Indian thali & tiffin
// ─────────────────────────────────────────────────────────────────────────────
const annapurna: KitchenDef = {
  key: 'thali',
  slug: 'maa-annapurna-rasoi',
  username: 'maa.annapurna.rasoi',
  name: 'Maa Annapurna Rasoi',
  tagline: 'Ghar jaisa thali and daily tiffin',
  description:
    'A family kitchen in Malviya Nagar run by Sunita Agarwal and her daughters. We cook Rajasthani and North Indian thalis the way they are made at home: stone-ground masalas, desi ghee, fresh rotis and no colour or preservatives. Daily office tiffins and weekly plans available.',
  type: KitchenType.TIFFIN_SERVICE,
  specialities: ['North Indian', 'Rajasthani', 'Home-style', 'Tiffin'],
  locality: 'Malviya Nagar',
  pincode: '302017',
  addressLine: '14, Shivaji Marg, near Gaurav Tower, Malviya Nagar, Jaipur',
  lat: 26.8532,
  lng: 75.8101,
  opens: '08:00',
  closes: '22:30',
  prep: 30,
  radiusKm: 8,
  hygiene: 4.8,
  followers: 1284,
  fssai: '12822012000417',
  contact: '+919999900101',
  owner: { name: 'Sunita Agarwal', email: 'sunita.agarwal.demo@freshbhoj.invalid' },
  partnerPhone: '+919999900101',
  ownerUserPhone: '+910000020001',
  bank: { holder: 'Sunita Agarwal', last4: '4821', ifsc: 'HDFC0000312', bank: 'HDFC Bank', upi: 'sunita.agarwal@okhdfcbank' },
  meals: [
    {
      k: 'north_indian_thali', n: 'North Indian Thali',
      d: 'Dal tadka, paneer sabzi, seasonal veg, 4 butter rotis, jeera rice, raita, salad and a sweet. A complete ghar jaisa meal.',
      p: 249, mrp: 299, f: VEG, s: [LUNCH, DINNER], c: 'lunch', cu: 'thali',
      nut: [820, 26, 104, 32, 10], sv: '1 full thali (approx. 700 g)',
      ing: ['Toor dal', 'Paneer', 'Whole wheat atta', 'Basmati rice', 'Curd', 'Desi ghee'], al: ['Gluten', 'Dairy'],
      best: true, prep: 30, oc: 612,
      x: [{ name: 'Add-ons', opts: [['Extra roti (1 pc)', 10], ['Gulab jamun (1 pc)', 20], ['Papad', 10], ['Extra raita', 25]] }],
    },
    {
      k: 'veg_thali', n: 'Veg Thali with Dal, Sabzi & Rice',
      d: 'The everyday tiffin: dal, seasonal sabzi, 4 phulka rotis, steamed rice, salad and pickle. Light on oil, big on taste.',
      p: 149, mrp: 179, f: VEG, s: [LUNCH, DINNER], c: 'lunch', cu: 'thali',
      nut: [610, 19, 92, 17, 10], sv: '1 tiffin (approx. 550 g)',
      ing: ['Toor dal', 'Seasonal vegetables', 'Whole wheat atta', 'Basmati rice', 'Mustard oil'], al: ['Gluten'],
      jain: true, oc: 893,
      x: [{ name: 'Roti count', required: true, min: 1, max: 1, opts: [['4 rotis', 0, true], ['6 rotis', 20], ['2 rotis + extra rice', 0]] }],
    },
    {
      k: 'dal_makhani', n: 'Dal Makhani',
      d: 'Whole black lentils and rajma slow-cooked overnight with butter and cream, served with 2 rotis and jeera rice.',
      p: 179, mrp: 209, f: VEG, s: [LUNCH, DINNER], c: 'dinner', cu: 'curry',
      nut: [640, 22, 78, 26, 11], sv: '1 combo (approx. 500 g)',
      ing: ['Whole urad dal', 'Rajma', 'Butter', 'Cream', 'Tomato'], al: ['Dairy', 'Gluten'], oc: 534,
    },
    {
      k: 'paneer_butter_masala', n: 'Paneer Butter Masala',
      d: 'Soft paneer cubes in a velvety tomato-cashew gravy with 3 butter rotis and jeera rice.',
      p: 229, mrp: 269, f: VEG, s: [LUNCH, DINNER], c: 'dinner', cu: 'curry',
      nut: [740, 27, 78, 36, 7], sv: '1 combo (approx. 600 g)',
      ing: ['Paneer', 'Tomato', 'Cashew', 'Butter', 'Cream'], al: ['Dairy', 'Gluten', 'Nuts'], oc: 566,
      x: [{ name: 'Spice level', required: true, min: 1, max: 1, opts: [['Mild', 0, true], ['Medium', 0], ['Spicy', 0]] }],
    },
    {
      k: 'kadhai_paneer', n: 'Kadhai Paneer',
      d: 'Paneer tossed with capsicum and onion in a freshly ground kadhai masala, served with 3 rotis and salad.',
      p: 239, mrp: 279, f: VEG, s: [LUNCH, DINNER], c: 'dinner', cu: 'curry',
      nut: [690, 26, 70, 33, 8], sv: '1 combo (approx. 560 g)',
      ing: ['Paneer', 'Capsicum', 'Onion', 'Coriander seeds', 'Whole wheat atta'], al: ['Dairy', 'Gluten'], oc: 341,
    },
    {
      k: 'rajma_chawal', n: 'Rajma Chawal',
      d: 'Slow-simmered Kashmiri rajma in onion-tomato gravy over steamed rice, with onion salad and a green chilli.',
      p: 129, mrp: 149, f: VEG, s: [LUNCH], c: 'lunch', cu: 'curry',
      nut: [590, 20, 96, 12, 14], sv: '1 bowl (approx. 500 g)',
      ing: ['Rajma', 'Basmati rice', 'Onion', 'Tomato', 'Ginger-garlic'], al: [], oc: 604,
    },
    {
      k: 'dal_chawal', n: 'Dal Jeera Rice',
      d: 'Yellow dal tadka with ghee and garlic tempering over fragrant jeera rice. Simple comfort food.',
      p: 119, mrp: 139, f: VEG, s: [LUNCH, DINNER], c: 'lunch', cu: 'curry',
      nut: [520, 17, 84, 12, 8], sv: '1 bowl (approx. 450 g)',
      ing: ['Toor dal', 'Basmati rice', 'Cumin', 'Garlic', 'Desi ghee'], al: ['Dairy'], jain: true, oc: 431,
    },
    {
      k: 'chole_bhature', n: 'Chole Bhature',
      d: 'Two fluffy bhature with Punjabi-style chole cooked overnight, onion rings, green chutney and pickled chilli.',
      p: 119, mrp: 139, f: VEG, s: [BREAKFAST, LUNCH], c: 'breakfast', cu: 'snacks',
      nut: [780, 22, 106, 28, 12], sv: '2 bhature + 250 g chole',
      ing: ['Chickpeas', 'Refined flour', 'Tea leaves', 'Amchur', 'Onion'], al: ['Gluten'], oc: 487,
    },
    {
      k: 'paratha', n: 'Lachha Paratha (2 pcs)',
      d: 'Flaky, layered whole wheat parathas roasted in desi ghee, served with fresh dahi, white butter and pickle.',
      p: 79, mrp: 99, f: VEG, s: [BREAKFAST, DINNER], c: 'breakfast', cu: 'snacks',
      nut: [460, 10, 62, 19, 5], sv: '2 parathas + 100 g curd',
      ing: ['Whole wheat atta', 'Desi ghee', 'Curd', 'Mango pickle'], al: ['Gluten', 'Dairy'], prep: 20, oc: 758,
      x: [{ name: 'Extras', opts: [['White butter', 20], ['Extra paratha', 35]] }],
    },
    {
      k: 'roti_basket', n: 'Fresh Tawa Roti (4 pcs)',
      d: 'Soft whole wheat phulkas straight off the tawa, brushed with ghee on request. Pair with any curry.',
      p: 49, mrp: 59, f: VEG, s: [LUNCH, DINNER], c: 'lunch', cu: 'thali',
      nut: [320, 10, 62, 4, 8], sv: '4 rotis (approx. 160 g)',
      ing: ['Whole wheat atta'], al: ['Gluten'], jain: true, prep: 12, oc: 1021,
      x: [{ name: 'Finish', opts: [['Ghee on top', 10], ['Plain', 0, true]] }],
    },
  ],
  reels: [
    { k: 'r1', meal: 'dal_makhani', caption: 'Hot Dal Makhani and rice, ready to serve. Slow-cooked overnight, finished with butter.', tags: ['dalmakhani', 'northindianfood', 'jaipurfood'], dur: 24, views: 18420, likes: 1312, shares: 204, daysAgo: 3 },
    { k: 'r2', meal: 'kadhai_paneer', caption: 'Curry served straight in a brass karahi. The aroma says it all.', tags: ['kadhaipaneer', 'curry', 'homemade'], dur: 18, views: 9650, likes: 702, shares: 88, daysAgo: 6 },
    { k: 'r3', meal: 'north_indian_thali', caption: 'A full North Indian thali, ghar jaisa, packed fresh every day.', tags: ['thali', 'tiffinservice', 'jaipur'], dur: 31, views: 12780, likes: 934, shares: 141, daysAgo: 10 },
  ],
  stories: [
    { k: 's1', meal: 'veg_thali', caption: 'Lunch tiffins packed and ready', dur: 12, hoursAgo: 3, views: 342, likes: 41 },
    { k: 's2', meal: 'dal_makhani', caption: 'Dal makhani on the slow fire', dur: 10, hoursAgo: 6, views: 268, likes: 29 },
  ],
  plans: [
    { k: 'weekly-lunch', name: 'Weekly Lunch Tiffin', cycle: 'WEEKLY', days: MON_SAT, perDay: 1, price: 749, orig: 894, diets: [VEG], jain: true, slots: [LUNCH], incl: 'Dal, sabzi, 4 rotis, rice, salad every day, Monday to Saturday. Menu changes daily.' },
    { k: 'monthly-lunch', name: 'Monthly Lunch Tiffin', cycle: 'MONTHLY', days: MON_SAT, perDay: 1, price: 2999, orig: 3576, diets: [VEG], jain: true, slots: [LUNCH], incl: 'A full month of lunch tiffins (Mon-Sat). One sweet on Sundays free if you add it.', popular: true },
    { k: 'monthly-lunch-dinner', name: 'Monthly Lunch + Dinner', cycle: 'MONTHLY', days: MON_SAT, perDay: 2, price: 5499, orig: 7152, diets: [VEG, NON_VEG], slots: [LUNCH, DINNER], incl: 'Two tiffins a day, Mon-Sat. Choose veg or non-veg dinners on request.' },
  ],
  reviews: [
    { c: 0, r: 5, t: 'The North Indian thali is exactly like home. Four soft rotis, proper dal, and the paneer was fresh. Delivered hot.', m: 'north_indian_thali', d: 4, o: 1 },
    { c: 1, r: 5, t: 'Been on their weekly tiffin for 3 weeks now. Consistent taste, rotis are always soft, and the sabzi is never oily.', m: 'veg_thali', d: 9, o: 2 },
    { c: 2, r: 4, t: 'Paneer butter masala was rich and creamy. Rotis could have been a little hotter but overall very good value.', m: 'paneer_butter_masala', d: 12, o: 1 },
    { c: 3, r: 5, t: 'Dal makhani is the real thing, slow-cooked and buttery. Best I have had in Malviya Nagar.', m: 'dal_makhani', d: 15 },
    { c: 4, r: 4, t: 'Rajma chawal was comforting and the portion is generous. Would like a little more spice.', m: 'rajma_chawal', d: 18 },
    { c: 5, r: 5, t: 'Kadhai paneer had that fresh ground masala smell. Capsicum was still crunchy. Loved it.', m: 'kadhai_paneer', d: 21 },
    { c: 6, r: 3, t: 'Food was good but delivery came 20 minutes late during lunch rush. Packaging was neat though.', d: 26 },
    { c: 8, r: 4, t: 'Chole bhature were fluffy and the chole had good depth. A bit heavy so skip dinner after this.', m: 'chole_bhature', d: 36 },
    { c: 9, r: 5, t: 'Ordering the monthly plan for my parents. They love that the food is light and not too spicy.', d: 41 },
    { c: 7, r: 5, t: 'Lachha paratha is flaky and the white butter makes it. Ordered it twice this week.', m: 'paratha', d: 44 },
  ],
};

// ─────────────────────────────────────────────────────────────────────────────
// (b) Kapoor's Mithai & Bakes — desserts, mithai, bakery
// ─────────────────────────────────────────────────────────────────────────────
const mithaas: KitchenDef = {
  key: 'mithai',
  slug: 'kapoors-mithai-and-bakes',
  username: 'kapoors.mithai',
  name: "Kapoor's Mithai & Bakes",
  tagline: 'Fresh mithai, ghewar and eggless bakes',
  description:
    "Third-generation sweet makers from C-Scheme. We make mithai in small batches every morning with pure desi ghee and fresh khoya, and bake eggless cakes and cookies in the afternoon. Perfect for festivals, gifting and weekend cravings.",
  type: KitchenType.RESTAURANT,
  specialities: ['Mithai', 'Desserts', 'Bakery', 'Eggless'],
  locality: 'C-Scheme',
  pincode: '302001',
  addressLine: 'Shop 7, Ashok Marg, opposite Statue Circle, C-Scheme, Jaipur',
  lat: 26.9071,
  lng: 75.8036,
  opens: '09:00',
  closes: '22:30',
  prep: 25,
  radiusKm: 10,
  hygiene: 4.7,
  followers: 2146,
  fssai: '12822012000582',
  contact: '+919999900102',
  owner: { name: 'Rakesh Kapoor', email: 'rakesh.kapoor.demo@freshbhoj.invalid' },
  partnerPhone: '+919999900102',
  ownerUserPhone: '+910000020002',
  bank: { holder: "Kapoor's Mithai and Bakes", last4: '7305', ifsc: 'ICIC0000114', bank: 'ICICI Bank', upi: 'kapoormithai@icici' },
  meals: [
    {
      k: 'gulab_jamun', n: 'Gulab Jamun (6 pcs)',
      d: 'Soft khoya jamuns fried golden and soaked in warm cardamom syrup. Served in a take-away tub with extra syrup.',
      p: 149, mrp: 169, f: VEG, s: [SNACKS, DINNER], c: null, cu: 'desserts',
      nut: [175, 3, 26, 7, 0], sv: '6 pieces, values per piece',
      ing: ['Khoya', 'Sugar', 'Cardamom', 'Refined flour'], al: ['Dairy', 'Gluten'], best: true, oc: 721,
    },
    {
      k: 'jalebi', n: 'Hot Jalebi (250 g)',
      d: 'Crisp, saffron-orange spirals fried in ghee and dipped in warm sugar syrup. Best eaten within the hour, with or without rabri.',
      p: 99, mrp: 119, f: VEG, s: [BREAKFAST, SNACKS], c: null, cu: 'desserts',
      nut: [150, 1, 28, 4, 0], sv: '250 g (approx. 8 pieces), values per piece',
      ing: ['Refined flour', 'Sugar', 'Desi ghee', 'Saffron'], al: ['Gluten', 'Dairy'], prep: 20, oc: 655,
      x: [{ name: 'Pair with', opts: [['Rabri (100 g)', 60], ['Plain', 0, true]] }],
    },
    {
      k: 'rasgulla', n: 'Rasgulla (6 pcs)',
      d: 'Spongy, melt-in-the-mouth chhena balls in light sugar syrup, made fresh every morning and served chilled.',
      p: 149, mrp: 169, f: VEG, s: [SNACKS, DINNER], c: null, cu: 'desserts',
      nut: [120, 4, 22, 2, 0], sv: '6 pieces, values per piece',
      ing: ['Full-cream milk', 'Sugar', 'Cardamom'], al: ['Dairy'], oc: 389,
    },
    {
      k: 'motichoor_laddu', n: 'Motichoor Ladoo (500 g)',
      d: 'Tiny boondi pearls soaked in saffron syrup and rolled into soft ladoos with pistachio and melon seeds.',
      p: 275, mrp: 320, f: VEG, s: [SNACKS], c: null, cu: 'desserts',
      nut: [190, 3, 28, 8, 1], sv: '500 g box (approx. 8 ladoos), values per ladoo',
      ing: ['Besan', 'Sugar', 'Desi ghee', 'Saffron', 'Pistachio'], al: ['Dairy'], oc: 512,
    },
    {
      k: 'coconut_laddu', n: 'Coconut Ladoo (250 g)',
      d: 'Fresh grated coconut and condensed milk ladoos rolled in desiccated coconut with a hint of cardamom.',
      p: 160, mrp: 190, f: VEG, s: [SNACKS], c: null, cu: 'desserts',
      nut: [130, 2, 14, 8, 2], sv: '250 g box (approx. 8 pieces), values per piece',
      ing: ['Coconut', 'Condensed milk', 'Cardamom'], al: ['Dairy'], oc: 214,
    },
    {
      k: 'kesar_phirni', n: 'Kesar Phirni (2 earthen bowls)',
      d: 'Creamy ground-rice pudding set in earthen kulhads, flavoured with Kashmiri saffron and topped with pistachio.',
      p: 169, mrp: 199, f: VEG, s: [SNACKS, DINNER], c: null, cu: 'desserts',
      nut: [230, 6, 32, 8, 0], sv: '2 bowls (120 g each), values per bowl',
      ing: ['Milk', 'Rice', 'Sugar', 'Saffron', 'Pistachio'], al: ['Dairy', 'Nuts'], oc: 197,
    },
    {
      k: 'chocolate_cake', n: 'Chocolate Truffle Cake (500 g)',
      d: 'Three layers of moist eggless chocolate sponge with silky dark ganache. Baked to order, ready in under an hour.',
      p: 449, mrp: 520, f: VEG, s: [SNACKS, DINNER], c: null, cu: 'desserts',
      nut: [390, 5, 48, 21, 3], sv: '500 g cake, values per slice (1/8)',
      ing: ['Refined flour', 'Dark chocolate', 'Cocoa', 'Cream', 'Butter'], al: ['Gluten', 'Dairy'], prep: 45, oc: 276,
      x: [{ name: 'Message on cake', opts: [['Happy Birthday', 0], ['Happy Anniversary', 0], ['No message', 0, true]] }],
    },
    {
      k: 'brownie', n: 'Fudgy Chocolate Brownie (2 pcs)',
      d: 'Dense, gooey chocolate brownies with crunchy walnuts. Baked fresh in the afternoon and best eaten warm.',
      p: 129, mrp: 149, f: EGG, s: [SNACKS], c: null, cu: 'desserts',
      nut: [310, 5, 38, 17, 2], sv: '2 pieces (approx. 110 g)',
      ing: ['Egg', 'Dark chocolate', 'Walnut', 'Butter', 'Sugar'], al: ['Egg', 'Dairy', 'Nuts', 'Gluten'], oc: 331,
    },
    {
      k: 'cupcake', n: 'Chocolate Cream Pastry (2 pcs)',
      d: 'Soft chocolate sponge pastries layered with whipped chocolate cream and finished with chocolate shavings.',
      p: 119, mrp: 139, f: VEG, s: [SNACKS], c: null, cu: 'desserts',
      nut: [280, 4, 34, 15, 1], sv: '2 pastries (approx. 120 g)',
      ing: ['Refined flour', 'Cocoa', 'Cream', 'Sugar', 'Butter'], al: ['Gluten', 'Dairy'], oc: 183,
    },
  ],
  reels: [
    { k: 'r1', meal: 'gulab_jamun', caption: 'Gulab jamun fresh from the syrup. Soft, warm and dripping with cardamom.', tags: ['gulabjamun', 'indiandessert', 'mithai'], dur: 22, views: 24310, likes: 2104, shares: 388, daysAgo: 2 },
    { k: 'r2', meal: 'jalebi', caption: 'Crispy jalebi frying live. That first crunch is unbeatable.', tags: ['jalebi', 'jaipursweets', 'streetsweets'], dur: 27, views: 15840, likes: 1360, shares: 175, daysAgo: 5 },
    { k: 'r3', meal: 'chocolate_cake', caption: 'Frosting a chocolate layer cake. Eggless, baked to order.', tags: ['chocolatecake', 'egglesscake', 'dessert'], dur: 15, views: 11200, likes: 887, shares: 96, daysAgo: 9 },
  ],
  stories: [
    { k: 's1', meal: 'rasgulla', caption: 'Fresh rasgulla just set', dur: 10, hoursAgo: 2, views: 410, likes: 63 },
    { k: 's2', meal: 'brownie', caption: 'Brownies out of the oven', dur: 8, hoursAgo: 5, views: 296, likes: 38 },
  ],
  plans: [
    { k: 'weekly-sweet-box', name: 'Weekend Sweet Box', cycle: 'WEEKLY', days: [DayOfWeek.SATURDAY], perDay: 1, price: 349, orig: 420, diets: [VEG], slots: [SNACKS], incl: 'A rotating 250 g mithai box every Saturday: ladoo, barfi or a seasonal special. Pause anytime.', popular: true },
  ],
  reviews: [
    { c: 2, r: 5, t: 'Gulab jamuns came hot with extra syrup. Soft right through, no hard centre. Ordered again the next weekend.', m: 'gulab_jamun', d: 3, o: 1 },
    { c: 5, r: 5, t: 'Motichoor ladoo is soft and fresh with real saffron. Packaging for gifting is very neat.', m: 'motichoor_laddu', d: 7, o: 1 },
    { c: 8, r: 4, t: 'Truffle cake was moist and rich. Delivered on time for my sister\'s birthday. The ganache could be slightly thicker.', m: 'chocolate_cake', d: 11, o: 1 },
    { c: 0, r: 5, t: 'Hot jalebi at home on a Sunday morning. Crisp, juicy, not greasy. Brilliant.', m: 'jalebi', d: 14 },
    { c: 3, r: 4, t: 'Rasgulla was spongy and chilled. Only 6 pieces for the price but the quality is very good.', m: 'rasgulla', d: 19 },
    { c: 10, r: 5, t: 'Kesar phirni in the earthen bowls is lovely. Not too sweet and the saffron flavour is real.', m: 'kesar_phirni', d: 24 },
    { c: 1, r: 4, t: 'Coconut ladoo is fresh and soft. My kids finished the box in a day.', m: 'coconut_laddu', d: 28 },
    { c: 6, r: 3, t: 'Brownie was tasty but a little too sweet for me. Nuts were generous.', m: 'brownie', d: 33 },
    { c: 11, r: 5, t: 'The chocolate cream pastry was light and fresh. Great with evening chai.', m: 'cupcake', d: 40 },
  ],
};

// ─────────────────────────────────────────────────────────────────────────────
// (c) Pink City Pressery — juices, smoothies, shakes
// ─────────────────────────────────────────────────────────────────────────────
const pressery: KitchenDef = {
  key: 'drinks',
  slug: 'pink-city-pressery',
  username: 'pinkcity.pressery',
  name: 'Pink City Pressery',
  tagline: 'Cold-pressed juices, smoothies and shakes',
  description:
    'A cloud kitchen in Vaishali Nagar making fresh juices and smoothies to order. No added sugar in the juices, no concentrates, no ice dilution. Bottled cold and delivered within 30 minutes so it tastes like it was pressed in front of you.',
  type: KitchenType.CLOUD_KITCHEN,
  specialities: ['Fresh Juices', 'Smoothies', 'Shakes', 'Beverages'],
  locality: 'Vaishali Nagar',
  pincode: '302021',
  addressLine: 'G-12, Gandhi Path West, near Chitrakoot Stadium, Vaishali Nagar, Jaipur',
  lat: 26.9139,
  lng: 75.7424,
  opens: '08:00',
  closes: '23:00',
  prep: 15,
  radiusKm: 8,
  hygiene: 4.6,
  followers: 978,
  fssai: '12822012000739',
  contact: '+919999900103',
  owner: { name: 'Imran Qureshi', email: 'imran.qureshi.demo@freshbhoj.invalid' },
  partnerPhone: '+919999900103',
  ownerUserPhone: '+910000020003',
  bank: { holder: 'Imran Qureshi', last4: '2290', ifsc: 'SBIN0003451', bank: 'State Bank of India', upi: 'imran.qureshi@oksbi' },
  meals: [
    {
      k: 'orange_juice', n: 'Fresh Orange Juice (300 ml)',
      d: 'Pressed to order from Nagpur oranges. No sugar, no water, no preservatives. Served chilled in a sealed bottle.',
      p: 79, mrp: 99, f: VEGAN, s: [BREAKFAST, SNACKS], c: 'breakfast', cu: 'beverages',
      nut: [135, 2, 31, 0, 1], sv: '300 ml bottle', ing: ['Oranges'], al: [], best: true, prep: 10, oc: 842,
    },
    {
      k: 'watermelon_juice', n: 'Watermelon Mint Juice (350 ml)',
      d: 'Fresh watermelon pressed with mint leaves and a squeeze of lime. The best answer to a Jaipur summer afternoon.',
      p: 89, mrp: 109, f: VEGAN, s: [SNACKS], c: null, cu: 'beverages',
      nut: [90, 1, 22, 0, 1], sv: '350 ml bottle', ing: ['Watermelon', 'Mint', 'Lime', 'Black salt'], al: [], prep: 10, oc: 403,
    },
    {
      k: 'green_smoothie', n: 'Green Detox Smoothie (350 ml)',
      d: 'Spinach, cucumber, green apple, ginger and lemon blended smooth. Fresh, tangy and full of fibre.',
      p: 139, mrp: 169, f: VEGAN, s: [BREAKFAST], c: 'breakfast', cu: 'beverages',
      nut: [120, 3, 26, 1, 5], sv: '350 ml glass', ing: ['Spinach', 'Cucumber', 'Green apple', 'Ginger', 'Lemon'], al: [], prep: 12, oc: 188,
    },
    {
      k: 'strawberry_smoothie', n: 'Strawberry Yoghurt Smoothie (350 ml)',
      d: 'Fresh strawberries blended with hung curd and a little honey. Tangy, thick and refreshing.',
      p: 159, mrp: 189, f: VEG, s: [BREAKFAST, SNACKS], c: 'breakfast', cu: 'beverages',
      nut: [190, 6, 32, 4, 3], sv: '350 ml glass', ing: ['Strawberry', 'Hung curd', 'Honey'], al: ['Dairy'], oc: 266,
    },
    {
      k: 'mango_lassi', n: 'Thick Mango Lassi (300 ml)',
      d: 'Alphonso pulp whipped with fresh thick dahi and a pinch of cardamom. Served chilled.',
      p: 99, mrp: 119, f: VEG, s: [SNACKS, LUNCH], c: null, cu: 'beverages',
      nut: [230, 6, 38, 6, 1], sv: '300 ml glass', ing: ['Mango pulp', 'Curd', 'Sugar', 'Cardamom'], al: ['Dairy'], oc: 366,
      x: [{ name: 'Sweetness', required: true, min: 1, max: 1, opts: [['Regular', 0, true], ['Less sweet', 0]] }],
    },
    {
      k: 'cold_coffee', n: 'Thick Cold Coffee with Ice Cream (350 ml)',
      d: 'Strong filter-coffee decoction blended with milk and a scoop of vanilla ice cream. Topped with chocolate drizzle.',
      p: 129, mrp: 149, f: VEG, s: [SNACKS], c: null, cu: 'beverages',
      nut: [340, 8, 46, 14, 0], sv: '350 ml glass', ing: ['Coffee', 'Milk', 'Vanilla ice cream', 'Sugar'], al: ['Dairy'], best: true, oc: 694,
    },
    {
      k: 'chocolate_shake', n: 'Chocolate Shake (350 ml)',
      d: 'A thick shake of dark chocolate, chocolate ice cream and chilled milk with whipped cream on top.',
      p: 149, mrp: 179, f: VEG, s: [SNACKS], c: null, cu: 'beverages',
      nut: [460, 9, 62, 19, 2], sv: '350 ml glass', ing: ['Chocolate', 'Ice cream', 'Milk', 'Whipped cream'], al: ['Dairy'], oc: 451,
    },
    {
      k: 'strawberry_shake', n: 'Strawberry Shake (350 ml)',
      d: 'Fresh strawberry pulp blended with milk and vanilla ice cream into a creamy pink shake.',
      p: 139, mrp: 169, f: VEG, s: [SNACKS], c: null, cu: 'beverages',
      nut: [380, 8, 52, 15, 1], sv: '350 ml glass', ing: ['Strawberry', 'Milk', 'Vanilla ice cream'], al: ['Dairy'], oc: 312,
    },
    {
      k: 'masala_chai', n: 'Kadak Masala Chai (200 ml)',
      d: 'Strong Assam tea brewed with fresh ginger, cardamom and clove in full-cream milk. Delivered in a thermos pouch to stay hot.',
      p: 39, mrp: 49, f: VEG, s: [BREAKFAST, SNACKS], c: 'breakfast', cu: 'beverages',
      nut: [110, 3, 14, 4, 0], sv: '200 ml', ing: ['Tea', 'Milk', 'Ginger', 'Cardamom', 'Clove', 'Sugar'], al: ['Dairy'], prep: 10, oc: 1180,
    },
    {
      k: 'nimbu_pani', n: 'Jaljeera Nimbu Pani (300 ml)',
      d: 'Fresh lime soda-style cooler with roasted cumin, mint and black salt. Light, cooling and good with any meal.',
      p: 59, mrp: 79, f: VEGAN, s: [LUNCH, SNACKS], c: null, cu: 'beverages',
      nut: [45, 0, 11, 0, 0], sv: '300 ml glass', ing: ['Lime', 'Roasted cumin', 'Mint', 'Black salt'], al: [], oc: 590,
    },
  ],
  reels: [
    { k: 'r1', meal: 'masala_chai', caption: 'Masala chai with cardamom and clove, the way mornings should start.', tags: ['masalachai', 'chailover', 'jaipurcafe'], dur: 20, views: 13900, likes: 1050, shares: 112, daysAgo: 4 },
    { k: 'r2', meal: 'orange_juice', caption: 'Fresh juice poured chilled. No sugar, no shortcuts.', tags: ['freshjuice', 'coldpressed', 'healthydrinks'], dur: 14, views: 21480, likes: 1894, shares: 233, daysAgo: 7 },
    { k: 'r3', meal: 'strawberry_smoothie', caption: 'Pouring a creamy strawberry smoothie, thick enough for a spoon.', tags: ['smoothie', 'strawberry', 'summerdrinks'], dur: 17, views: 10320, likes: 803, shares: 77, daysAgo: 12 },
  ],
  stories: [
    { k: 's1', meal: 'orange_juice', caption: 'Fresh oranges just arrived', dur: 9, hoursAgo: 1, views: 275, likes: 31 },
    { k: 's2', meal: 'cold_coffee', caption: 'Cold coffee o\'clock', dur: 8, hoursAgo: 4, views: 301, likes: 44 },
  ],
  plans: [
    { k: 'weekly-juice-pass', name: 'Weekly Fresh Juice Pass', cycle: 'WEEKLY', days: MON_SAT, perDay: 1, price: 449, orig: 534, diets: [VEGAN, VEG], slots: [BREAKFAST], incl: 'One fresh juice every morning, Mon-Sat: orange, ABC detox, watermelon or seasonal. Delivered in a sealed bottle.', popular: true },
    { k: 'monthly-juice-pass', name: 'Monthly Juice Pass', cycle: 'MONTHLY', days: MON_SAT, perDay: 1, price: 1699, orig: 2136, diets: [VEGAN, VEG], slots: [BREAKFAST], incl: 'A fresh juice or smoothie each morning for a month (Mon-Sat). Swap flavours any day.' },
  ],
  reviews: [
    { c: 1, r: 5, t: 'The orange juice tastes like it was pressed right in front of me. No added sugar and the bottle was properly chilled.', m: 'orange_juice', d: 2, o: 2 },
    { c: 4, r: 5, t: 'Chocolate shake is absurdly thick and good. Reached cold and the cream was holding up. Kids loved it.', m: 'chocolate_shake', d: 6, o: 1 },
    { c: 7, r: 4, t: 'Green detox smoothie is my morning staple now. Slightly earthy, exactly how it should be. Good price.', m: 'green_smoothie', d: 10, o: 1 },
    { c: 9, r: 5, t: 'Cold coffee with ice cream, rich and not watery. Better than most cafes around Vaishali Nagar.', m: 'cold_coffee', d: 13 },
    { c: 0, r: 4, t: 'Masala chai arrived piping hot and properly strong. A touch sweet, will ask for less sugar next time.', m: 'masala_chai', d: 17 },
    { c: 5, r: 5, t: 'Mango lassi is thick and not artificial at all. Worth every rupee.', m: 'mango_lassi', d: 20 },
    { c: 3, r: 3, t: 'Watermelon juice was refreshing but a little diluted by the time it arrived. Packaging was fine.', m: 'watermelon_juice', d: 25 },
    { c: 10, r: 5, t: 'Strawberry smoothie keeps me full till lunch. Great pre-gym drink.', m: 'strawberry_smoothie', d: 31 },
    { c: 8, r: 4, t: 'Jaljeera nimbu pani is exactly what I want with a heavy lunch. Cheap and cooling.', m: 'nimbu_pani', d: 37 },
  ],
};

// ─────────────────────────────────────────────────────────────────────────────
// (d) Leanleaf Kitchen — Bhoj Fit (healthy, high protein, low calorie)
// ─────────────────────────────────────────────────────────────────────────────
const leanleaf: KitchenDef = {
  key: 'fit',
  slug: 'leanleaf-kitchen',
  username: 'leanleaf.kitchen',
  name: 'Leanleaf Kitchen',
  tagline: 'Macro-counted meals, millet bowls and salads',
  description:
    'Run by clinical dietitian Dr. Meenal Joshi and chef Arjun Soni in Mansarovar. Every dish is weighed, macro-counted and cooked in minimal oil, with millets instead of refined grains. Ideal for weight loss, muscle gain or just eating cleaner at work.',
  type: KitchenType.CLOUD_KITCHEN,
  specialities: ['Healthy', 'High Protein', 'Millets', 'Salads', 'Low Calorie'],
  locality: 'Mansarovar',
  pincode: '302020',
  addressLine: '42, Sector 5, Shipra Path, near Metro Pillar 112, Mansarovar, Jaipur',
  lat: 26.8501,
  lng: 75.7648,
  opens: '07:00',
  closes: '22:00',
  prep: 25,
  radiusKm: 9,
  hygiene: 4.9,
  followers: 1612,
  fssai: '12822012000861',
  contact: '+919999900104',
  owner: { name: 'Meenal Joshi', email: 'meenal.joshi.demo@freshbhoj.invalid' },
  partnerPhone: '+919999900104',
  ownerUserPhone: '+910000020004',
  bank: { holder: 'Leanleaf Foods', last4: '9916', ifsc: 'KKBK0004523', bank: 'Kotak Mahindra Bank', upi: 'leanleaf@kotak' },
  meals: [
    {
      k: 'grilled_chicken_salad', n: 'Grilled Chicken Salad',
      d: '180 g herb-grilled chicken breast over mixed greens, cherry tomatoes, cucumber and a light lemon-olive oil dressing.',
      p: 289, mrp: 339, f: NON_VEG, s: [LUNCH, DINNER], c: 'lunch', cu: 'continental',
      nut: [380, 44, 14, 16, 5], sv: '1 bowl (approx. 400 g)',
      ing: ['Chicken breast', 'Mixed greens', 'Cherry tomato', 'Cucumber', 'Olive oil'], al: [],
      g: [HIGH_PROTEIN, MUSCLE_GAIN, LOW_CALORIE], best: true, oc: 538,
      x: [{ name: 'Boost your bowl', opts: [['Extra chicken (100 g)', 90], ['Add boiled egg', 20], ['Add avocado', 60]] }],
    },
    {
      k: 'salad_bowl', n: 'Protein Salad Bowl',
      d: 'Chickpeas, edamame, sweet corn, shredded cabbage, paneer cubes and roasted seeds with a mint-yoghurt dressing.',
      p: 229, mrp: 269, f: VEG, s: [LUNCH, DINNER], c: 'lunch', cu: 'continental',
      nut: [360, 28, 34, 13, 11], sv: '1 bowl (approx. 380 g)',
      ing: ['Chickpeas', 'Edamame', 'Paneer', 'Sweet corn', 'Hung curd'], al: ['Dairy'],
      g: [HIGH_PROTEIN, HEALTHY_LIFESTYLE], oc: 421,
    },
    {
      k: 'quinoa_bowl', n: 'Quinoa Egg Bowl',
      d: 'Fluffy quinoa topped with two soft-boiled eggs, sauteed spinach, roasted pumpkin and a pinch of chilli flakes.',
      p: 239, mrp: 279, f: EGG, s: [BREAKFAST, LUNCH], c: 'breakfast', cu: 'continental',
      nut: [410, 26, 38, 16, 7], sv: '1 bowl (approx. 360 g)',
      ing: ['Quinoa', 'Eggs', 'Spinach', 'Pumpkin', 'Olive oil'], al: ['Egg'],
      g: [HIGH_PROTEIN, WEIGHT_LOSS], oc: 366,
    },
    {
      k: 'buddha_bowl', n: 'Buddha Bowl',
      d: 'Brown rice, roasted sweet potato, chickpeas, avocado, red cabbage and a tahini-lemon drizzle. Fully plant-based.',
      p: 249, mrp: 289, f: VEGAN, s: [LUNCH, DINNER], c: 'dinner', cu: 'continental',
      nut: [430, 17, 56, 16, 12], sv: '1 bowl (approx. 420 g)',
      ing: ['Brown rice', 'Sweet potato', 'Chickpeas', 'Avocado', 'Tahini'], al: ['Sesame'],
      g: [HEALTHY_LIFESTYLE, HIGH_PROTEIN], oc: 232,
    },
    {
      k: 'sprouts_salad', n: 'Sprouts Salad',
      d: 'Moong sprouts, black chana, cucumber, pomegranate and roasted peanuts tossed in a lemon-chaat masala dressing.',
      p: 169, mrp: 199, f: VEGAN, s: [LUNCH, SNACKS], c: 'healthy-snacks', cu: 'continental',
      nut: [285, 18, 38, 7, 12], sv: '1 salad bowl (approx. 320 g)',
      ing: ['Moong sprouts', 'Black chana', 'Cucumber', 'Pomegranate', 'Peanuts'], al: ['Peanuts'],
      g: [LOW_CALORIE, WEIGHT_LOSS, HIGH_PROTEIN], jain: true, oc: 344,
    },
    {
      k: 'grilled_paneer', n: 'Grilled Paneer Skewers',
      d: 'Low-fat paneer, capsicum and onion skewers marinated in hung curd and herbs, grilled with minimal oil. Comes with mint dip.',
      p: 219, mrp: 259, f: VEG, s: [LUNCH, DINNER, SNACKS], c: 'healthy-snacks', cu: 'continental',
      nut: [330, 27, 14, 19, 3], sv: '1 plate (approx. 250 g)',
      ing: ['Low-fat paneer', 'Capsicum', 'Hung curd', 'Mint'], al: ['Dairy'],
      g: [HIGH_PROTEIN, LOW_CALORIE], oc: 289,
    },
    {
      k: 'paneer_tikka', n: 'Paneer Tikka Bowl',
      d: 'Tandoori-spiced paneer tikka over multi-millet pulao with grilled peppers and a lemon-tahini dressing.',
      p: 259, mrp: 299, f: VEG, s: [LUNCH, DINNER], c: 'dinner', cu: 'continental',
      nut: [430, 29, 42, 17, 8], sv: '1 bowl (approx. 400 g)',
      ing: ['Low-fat paneer', 'Foxtail millet', 'Bell peppers', 'Tahini', 'Lemon'], al: ['Dairy', 'Sesame'],
      g: [HIGH_PROTEIN, HEALTHY_LIFESTYLE], oc: 178,
    },
    {
      k: 'boiled_eggs', n: 'Boiled Egg Protein Plate',
      d: 'Four boiled egg whites and two yolks with sauteed mushrooms, multigrain toast and a fruit cup. The 27 g protein breakfast.',
      p: 149, mrp: 179, f: EGG, s: [BREAKFAST], c: 'breakfast', cu: 'continental',
      nut: [330, 27, 22, 14, 4], sv: '1 plate (approx. 320 g)',
      ing: ['Eggs', 'Mushroom', 'Multigrain bread', 'Seasonal fruit'], al: ['Egg', 'Gluten'],
      g: [HIGH_PROTEIN, WEIGHT_LOSS], prep: 15, oc: 612,
    },
    {
      k: 'oats_bowl', n: 'Oats with Banana and Berries',
      d: 'Rolled oats cooked in almond milk with banana slices, blueberries, chia seeds and a little honey.',
      p: 169, mrp: 199, f: VEG, s: [BREAKFAST], c: 'breakfast', cu: 'continental',
      nut: [340, 13, 48, 11, 9], sv: '1 bowl (approx. 300 g)',
      ing: ['Rolled oats', 'Almond milk', 'Banana', 'Blueberries', 'Chia seeds'], al: ['Gluten', 'Nuts'],
      g: [HEALTHY_LIFESTYLE, WEIGHT_LOSS], prep: 10, oc: 289,
    },
    {
      k: 'smoothie_bowl', n: 'Berry Smoothie Bowl',
      d: 'Thick mixed-berry and banana smoothie topped with granola, seeds, fresh fruit and a scoop of vanilla protein.',
      p: 199, mrp: 239, f: VEG, s: [BREAKFAST, SNACKS], c: 'breakfast', cu: 'continental',
      nut: [350, 20, 46, 9, 7], sv: '1 bowl (approx. 350 g)',
      ing: ['Mixed berries', 'Banana', 'Granola', 'Whey protein', 'Chia seeds'], al: ['Dairy', 'Gluten', 'Nuts'],
      g: [HIGH_PROTEIN, HEALTHY_LIFESTYLE], oc: 201,
    },
  ],
  reels: [
    { k: 'r1', meal: 'salad_bowl', caption: 'Fresh salad prep for today\'s protein bowls. Every ingredient weighed.', tags: ['highprotein', 'mealprep', 'saladbowl', 'bhojfit'], dur: 26, views: 19870, likes: 1744, shares: 322, daysAgo: 3 },
    { k: 'r2', meal: 'sprouts_salad', caption: 'Tossing a crunchy cucumber-onion salad with sprouts. Under 300 kcal.', tags: ['saladbowl', 'weightloss', 'vegan'], dur: 16, views: 9420, likes: 786, shares: 93, daysAgo: 8 },
    { k: 'r3', meal: 'grilled_chicken_salad', caption: 'Fresh greens, bowl ready. 44 g protein and it tastes like a restaurant bowl.', tags: ['protein', 'healthyeating', 'grilledchicken'], dur: 18, views: 12340, likes: 1011, shares: 141, daysAgo: 11 },
  ],
  stories: [
    { k: 's1', meal: 'quinoa_bowl', caption: 'Today\'s macros: 410 kcal, 26 g protein', dur: 10, hoursAgo: 2, views: 365, likes: 52 },
    { k: 's2', meal: 'oats_bowl', caption: 'Fresh berries for tomorrow\'s oats', dur: 9, hoursAgo: 7, views: 254, likes: 34 },
  ],
  plans: [
    { k: 'weekly-lean-lunch', name: 'Weekly Lean Lunch', cycle: 'WEEKLY', days: MON_FRI, perDay: 1, price: 1099, orig: 1295, diets: [VEG, NON_VEG, VEGAN], slots: [LUNCH], incl: 'A macro-counted lunch bowl every weekday. Pick veg, non-veg or vegan. Calories and protein shown for every meal.' },
    { k: 'monthly-protein-plan', name: 'Monthly High-Protein Plan', cycle: 'MONTHLY', days: MON_SAT, perDay: 2, price: 6999, orig: 8760, diets: [VEG, NON_VEG], slots: [LUNCH, DINNER], incl: 'Lunch and dinner with 30 g+ protein each, Mon-Sat. Includes a monthly dietitian check-in on chat.', popular: true },
  ],
  reviews: [
    { c: 10, r: 5, t: 'The grilled chicken salad is the best meal prep I have found in Jaipur. Macros printed on the label and they were accurate.', m: 'grilled_chicken_salad', d: 3, o: 2 },
    { c: 3, r: 5, t: 'Lost 4 kg in 6 weeks eating the sprouts salad and bowls. Filling and never boring.', d: 8, o: 1, m: 'sprouts_salad' },
    { c: 0, r: 5, t: 'Boiled egg protein plate is a steal at 149 for 27 g protein. Eggs were perfectly done.', m: 'boiled_eggs', d: 12, o: 1 },
    { c: 7, r: 4, t: 'Protein salad bowl is tasty and very filling. I would love a bit more dressing.', m: 'salad_bowl', d: 16 },
    { c: 5, r: 5, t: 'Paneer tikka bowl was smoky and the millet pulao was well cooked. Perfect light dinner.', m: 'paneer_tikka', d: 20 },
    { c: 11, r: 4, t: 'Oats with berries are creamy and not too sweet. Berries could be a little more.', m: 'oats_bowl', d: 24 },
    { c: 2, r: 5, t: 'Buddha bowl was a pleasant surprise. Tahini drizzle is great and everything was fresh.', m: 'buddha_bowl', d: 29 },
    { c: 9, r: 3, t: 'Quinoa egg bowl was healthy but a bit bland for me. Asked for extra chilli flakes and it was better next time.', m: 'quinoa_bowl', d: 35 },
    { c: 6, r: 5, t: 'Grilled paneer skewers are a lifesaver for an office snack. Light, tasty and I love the mint dip.', m: 'grilled_paneer', d: 42 },
    { c: 4, r: 5, t: 'The berry smoothie bowl works well after my gym session. Delivery is on time every day.', m: 'smoothie_bowl', d: 47 },
  ],
};

// ─────────────────────────────────────────────────────────────────────────────
// (e) Chatpata Street & South Kitchen — South Indian, biryani and street food
// ─────────────────────────────────────────────────────────────────────────────
const southstreet: KitchenDef = {
  key: 'southstreet',
  slug: 'chatpata-street-and-south-kitchen',
  username: 'chatpata.south.kitchen',
  name: 'Chatpata Street & South Kitchen',
  tagline: 'Dosa, biryani, momos and Mumbai street snacks',
  description:
    'Lakshmi Iyer runs this street-food kitchen in Raja Park with her son Karthik. Crisp dosas, dum biryani, momos, pav bhaji and chaat, all made fresh to order with batter ground daily and no ready-mix. Perfect for office snacks, family dinners and late-night cravings.',
  type: KitchenType.HOME_KITCHEN,
  specialities: ['South Indian', 'Street Food', 'Biryani', 'Snacks'],
  locality: 'Raja Park',
  pincode: '302004',
  addressLine: '27-B, Raja Park Main Road, near Sanjay Circle, Jaipur',
  lat: 26.8984,
  lng: 75.8337,
  opens: '07:00',
  closes: '22:00',
  prep: 20,
  radiusKm: 7,
  hygiene: 4.8,
  followers: 1503,
  fssai: '12822012000994',
  contact: '+919999900105',
  owner: { name: 'Lakshmi Iyer', email: 'lakshmi.iyer.demo@freshbhoj.invalid' },
  partnerPhone: '+919999900105',
  ownerUserPhone: '+910000020005',
  bank: { holder: 'Lakshmi Iyer', last4: '6043', ifsc: 'UTIB0001207', bank: 'Axis Bank', upi: 'lakshmi.iyer@okaxis' },
  meals: [
    {
      k: 'masala_dosa', n: 'Crispy Masala Dosa',
      d: 'Paper-thin rice-and-urad dosa filled with spiced potato masala. Comes with sambar and two chutneys.',
      p: 119, mrp: 139, f: VEG, s: [BREAKFAST, LUNCH, DINNER], c: 'breakfast', cu: 'south-indian',
      nut: [410, 10, 62, 13, 5], sv: '1 dosa + sides (approx. 380 g)',
      ing: ['Rice', 'Urad dal', 'Potato', 'Onion', 'Mustard seeds'], al: [], best: true, prep: 18, oc: 1120,
      x: [{ name: 'Extras', opts: [['Extra ghee roast', 20], ['Cheese', 30], ['Extra sambar', 15]] }],
    },
    {
      k: 'idli_sambar', n: 'Idli Sambar (4 pcs)',
      d: 'Four soft steamed idlis with a bowl of hot drumstick sambar and coconut and tomato chutneys.',
      p: 99, mrp: 119, f: VEG, s: [BREAKFAST, SNACKS], c: 'breakfast', cu: 'south-indian',
      nut: [330, 10, 58, 5, 5], sv: '4 idlis + sides (approx. 380 g)',
      ing: ['Rice', 'Urad dal', 'Toor dal', 'Sambar masala', 'Coconut'], al: [], prep: 15, oc: 934,
    },
    {
      k: 'medu_vada', n: 'Medu Vada (3 pcs)',
      d: 'Golden urad dal doughnuts, crisp outside and fluffy inside. Served with sambar and coconut chutney.',
      p: 89, mrp: 109, f: VEG, s: [BREAKFAST, SNACKS], c: 'breakfast', cu: 'south-indian',
      nut: [320, 11, 36, 15, 5], sv: '3 vadas + sides (approx. 300 g)',
      ing: ['Urad dal', 'Black pepper', 'Curry leaves', 'Coconut'], al: [], oc: 548,
    },
    {
      k: 'veg_biryani', n: 'Veg Dum Biryani',
      d: 'Basmati rice layered with vegetables, paneer and whole spices, sealed and cooked on dum. Served with raita.',
      p: 169, mrp: 199, f: VEG, s: [LUNCH, DINNER], c: 'lunch', cu: 'biryani',
      nut: [560, 14, 84, 18, 6], sv: '1 box (approx. 450 g) + raita',
      ing: ['Basmati rice', 'Mixed vegetables', 'Paneer', 'Saffron', 'Curd'], al: ['Dairy'], jain: false, prep: 30, oc: 402,
    },
    {
      k: 'chicken_biryani', n: 'Chicken Dum Biryani',
      d: 'Tender bone-in chicken marinated overnight and layered with long-grain basmati, fried onions and saffron. Served with raita and salan.',
      p: 249, mrp: 289, f: NON_VEG, s: [LUNCH, DINNER], c: 'dinner', cu: 'biryani',
      nut: [720, 38, 82, 26, 4], sv: '1 box (approx. 500 g) + raita',
      ing: ['Chicken', 'Basmati rice', 'Fried onion', 'Saffron', 'Curd'], al: ['Dairy'], prep: 35, oc: 671,
      x: [{ name: 'Extras', opts: [['Extra chicken piece', 60], ['Boiled egg', 20]] }],
    },
    {
      k: 'momos', n: 'Steamed Veg Momos (8 pcs)',
      d: 'Hand-folded momos stuffed with cabbage, carrot and paneer, steamed and served with fiery red chutney and mayo dip.',
      p: 109, mrp: 129, f: VEG, s: [SNACKS, DINNER], c: null, cu: 'snacks',
      nut: [310, 11, 46, 9, 4], sv: '8 pieces + dips (approx. 250 g)',
      ing: ['Refined flour', 'Cabbage', 'Carrot', 'Paneer', 'Red chilli'], al: ['Gluten', 'Dairy'], oc: 520,
      x: [{ name: 'Style', required: true, min: 1, max: 1, opts: [['Steamed', 0, true], ['Fried', 20], ['Pan-fried (kurkure)', 30]] }],
    },
    {
      k: 'pav_bhaji', n: 'Butter Pav Bhaji',
      d: 'Mumbai-style mashed vegetable bhaji cooked on a flat tawa with plenty of butter, served with 3 toasted pavs and lemon.',
      p: 139, mrp: 159, f: VEG, s: [SNACKS, DINNER], c: 'dinner', cu: 'snacks',
      nut: [590, 13, 78, 24, 8], sv: '1 plate (approx. 400 g)',
      ing: ['Potato', 'Cauliflower', 'Peas', 'Butter', 'Pav'], al: ['Gluten', 'Dairy'], oc: 466,
      x: [{ name: 'Extras', opts: [['Extra pav (1 pc)', 12], ['Extra butter', 15], ['Cheese', 25]] }],
    },
    {
      k: 'pani_puri', n: 'Pani Puri (8 pcs)',
      d: 'Crisp puris with spiced potato-chana filling and a flask of chilled mint-jaljeera pani. Assemble at home.',
      p: 79, mrp: 99, f: VEGAN, s: [SNACKS], c: null, cu: 'snacks',
      nut: [260, 6, 44, 7, 4], sv: '8 puris + pani (approx. 300 g)',
      ing: ['Semolina', 'Potato', 'Chickpeas', 'Mint', 'Tamarind'], al: ['Gluten'], oc: 733,
    },
    {
      k: 'samosa', n: 'Punjabi Samosa (2 pcs)',
      d: 'Flaky pastry stuffed with spiced potatoes and peas, fried to a deep gold. Served with tamarind and green chutney.',
      p: 49, mrp: 59, f: VEGAN, s: [SNACKS, BREAKFAST], c: null, cu: 'snacks',
      nut: [310, 6, 36, 16, 4], sv: '2 samosas + chutneys (approx. 200 g)',
      ing: ['Refined flour', 'Potato', 'Peas', 'Coriander seeds'], al: ['Gluten'], oc: 902,
    },
    {
      k: 'vada_pav', n: 'Mumbai Vada Pav (2 pcs)',
      d: 'Spicy potato vadas in toasted pav with dry garlic chutney, green chutney and a fried green chilli.',
      p: 69, mrp: 89, f: VEGAN, s: [SNACKS, BREAKFAST], c: null, cu: 'snacks',
      nut: [420, 9, 62, 15, 5], sv: '2 vada pavs (approx. 260 g)',
      ing: ['Potato', 'Besan', 'Pav', 'Garlic', 'Green chilli'], al: ['Gluten'], oc: 610,
    },
  ],
  reels: [
    { k: 'r1', meal: 'pani_puri', caption: 'Pani puri, tangy and crunchy. One bite and you are hooked.', tags: ['panipuri', 'streetfood', 'jaipurfood'], dur: 21, views: 26540, likes: 2288, shares: 301, daysAgo: 2 },
    { k: 'r2', meal: 'chicken_biryani', caption: 'Biryani topped with crispy onions and papad. Dum cooked for hours.', tags: ['biryani', 'dumbiryani', 'foodie'], dur: 14, views: 17220, likes: 1503, shares: 187, daysAgo: 6 },
    { k: 'r3', meal: 'vada_pav', caption: 'Vada pav being built, chutney first. Mumbai on a plate.', tags: ['vadapav', 'streetfood', 'mumbaifood'], dur: 17, views: 9980, likes: 842, shares: 104, daysAgo: 10 },
  ],
  stories: [
    { k: 's1', meal: 'masala_dosa', caption: 'Fresh batter, fresh dosas', dur: 10, hoursAgo: 1, views: 312, likes: 45 },
    { k: 's2', meal: 'momos', caption: 'Momos steaming hot', dur: 8, hoursAgo: 5, views: 233, likes: 29 },
  ],
  plans: [
    { k: 'weekly-breakfast', name: 'Weekly South Indian Breakfast', cycle: 'WEEKLY', days: MON_SAT, perDay: 1, price: 549, orig: 654, diets: [VEG], slots: [BREAKFAST], incl: 'A different breakfast every day Mon-Sat: idli, dosa, uttapam, pongal or vada with sambar and chutney.', popular: true },
    { k: 'monthly-breakfast-coffee', name: 'Monthly Breakfast Pass', cycle: 'MONTHLY', days: MON_SAT, perDay: 1, price: 2099, orig: 2616, diets: [VEG], slots: [BREAKFAST], incl: 'A full south Indian breakfast every morning for a month (Mon-Sat): idli, dosa, vada or uttapam-style specials with sambar and chutneys.' },
  ],
  reviews: [
    { c: 3, r: 5, t: 'Finally a proper masala dosa in Jaipur. Crisp, with a spicy potato filling and a sambar with real tamarind taste.', m: 'masala_dosa', d: 2, o: 2 },
    { c: 6, r: 5, t: 'Chicken biryani was fragrant with tender pieces and proper dum flavour. Portion is generous.', m: 'chicken_biryani', d: 5, o: 2 },
    { c: 1, r: 5, t: 'Pav bhaji with loads of butter, tasted just like Juhu Chowpatty. Pav was soft and toasted.', m: 'pav_bhaji', d: 9, o: 1 },
    { c: 8, r: 4, t: 'Momos were juicy and the red chutney has a real kick. Dough was slightly thick.', m: 'momos', d: 13 },
    { c: 11, r: 4, t: 'Medu vada was crisp outside and fluffy inside. Chutneys are fresh.', m: 'medu_vada', d: 17 },
    { c: 0, r: 5, t: 'Idli sambar for Sunday brunch with family. Everyone finished it in 10 minutes.', m: 'idli_sambar', d: 22 },
    { c: 9, r: 4, t: 'Veg biryani had good spices and the paneer was soft. Raita was cooling.', m: 'veg_biryani', d: 27 },
    { c: 5, r: 3, t: 'Pani puri pani was great but puris were a bit soft after delivery. Packaging could be better.', m: 'pani_puri', d: 34 },
    { c: 2, r: 5, t: 'Samosas are crisp and not oily, with a proper potato-and-peas filling.', m: 'samosa', d: 39 },
    { c: 7, r: 5, t: 'Vada pav was fresh and spicy, the garlic chutney is the star.', m: 'vada_pav', d: 44 },
  ],
};

export const DEMO_KITCHENS: KitchenDef[] = [annapurna, mithaas, pressery, leanleaf, southstreet];

/** Extra cuisine used only by demo drinks; hidden from the public list when demo data is off. */
export const DEMO_CUISINES = [
  { slug: 'beverages', name: 'Drinks & Shakes', sortOrder: 90 },
];

export const EVERY_DAY_LIST = EVERY_DAY;

/**
 * Deterministic UUID (v5-style, sha1) for a demo row. Real UUIDs are required because the API
 * validates ids with ParseUUIDPipe; determinism makes the seed idempotent.
 * scripts/demo-leak-test.mjs re-implements this exact function.
 */
export function demoUuid(name: string): string {
  const h = createHash('sha1').update(`freshbhoj-demo:${name}`).digest();
  h[6] = (h[6] & 0x0f) | 0x50;
  h[8] = (h[8] & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

export const demoCustomerId = (i: number) => demoUuid(`cust:${i}`);
export const demoOwnerId = (k: string) => demoUuid(`owner:${k}`);
export const demoAccountId = (k: string) => demoUuid(`acc:${k}`);
/** Every user row the seed creates (customers + owners). */
export const demoUserIds = () => [...CUSTOMERS.map((_, i) => demoCustomerId(i)), ...DEMO_KITCHENS.map((k) => demoOwnerId(k.key))];

import { FoodType, MealSlot } from '@prisma/client';

export interface DishTemplate {
  name: string;
  description: string;
  foodType: FoodType;
  slots: MealSlot[];
  minRs: number;
  maxRs: number;
  prepTimeMins: number;
  jain?: boolean;
}

export interface CuisineTemplate {
  key: string;
  /** Lower-case words that select this template from the free-text cuisine hint. */
  match: string[];
  cuisineSlugs: string[];
  specialities: string[];
  /** Short phrase used in the generic tagline/description. */
  style: string;
  prepTimeMins: number;
  dishes: DishTemplate[];
}

const B = [MealSlot.BREAKFAST];
const L = [MealSlot.LUNCH];
const D = [MealSlot.DINNER];
const LD = [MealSlot.LUNCH, MealSlot.DINNER];
const S = [MealSlot.SNACKS];

/** Deterministic fallback content. Generic dish ideas and price *ranges*, never facts about a specific kitchen. */
export const CUISINE_TEMPLATES: CuisineTemplate[] = [
  {
    key: 'north-indian',
    match: ['north', 'punjabi', 'thali', 'dal', 'roti', 'rajasthani', 'home style', 'home-style'],
    cuisineSlugs: ['thali', 'curry'],
    specialities: ['North Indian', 'Home-style', 'Thali'],
    style: 'North Indian home-style meals',
    prepTimeMins: 30,
    dishes: [
      { name: 'Dal Tadka Rice Bowl', description: 'Yellow dal tempered with ghee and cumin, served with steamed rice.', foodType: FoodType.VEG, slots: LD, minRs: 110, maxRs: 160, prepTimeMins: 25 },
      { name: 'Rajma Chawal', description: 'Slow-cooked kidney bean curry with steamed rice.', foodType: FoodType.VEG, slots: L, minRs: 120, maxRs: 170, prepTimeMins: 25 },
      { name: 'Paneer Butter Masala with Roti', description: 'Soft paneer in a creamy tomato gravy with fresh rotis.', foodType: FoodType.VEG, slots: LD, minRs: 170, maxRs: 240, prepTimeMins: 30 },
      { name: 'Home-style Veg Thali', description: 'Seasonal sabzi, dal, rice, rotis and salad in one plate.', foodType: FoodType.VEG, slots: LD, minRs: 150, maxRs: 220, prepTimeMins: 30, jain: true },
      { name: 'Aloo Paratha with Curd', description: 'Stuffed potato paratha served with curd and pickle.', foodType: FoodType.VEG, slots: B, minRs: 80, maxRs: 130, prepTimeMins: 20 },
      { name: 'Chole Bhature', description: 'Spiced chickpea curry with fluffy bhature.', foodType: FoodType.VEG, slots: B, minRs: 110, maxRs: 160, prepTimeMins: 25 },
      { name: 'Chicken Curry with Rice', description: 'Home-style chicken curry with steamed rice.', foodType: FoodType.NON_VEG, slots: LD, minRs: 190, maxRs: 280, prepTimeMins: 35 },
      { name: 'Jeera Rice and Dal Fry', description: 'Cumin rice with a comforting dal fry.', foodType: FoodType.VEG, slots: D, minRs: 100, maxRs: 150, prepTimeMins: 20, jain: true },
    ],
  },
  {
    key: 'south-indian',
    match: ['south', 'dosa', 'idli', 'tamil', 'kerala', 'andhra', 'udupi', 'sambar'],
    cuisineSlugs: ['south-indian'],
    specialities: ['South Indian', 'Tiffin', 'Vegetarian'],
    style: 'South Indian tiffin and meals',
    prepTimeMins: 25,
    dishes: [
      { name: 'Idli Sambar', description: 'Steamed rice cakes with sambar and coconut chutney.', foodType: FoodType.VEG, slots: B, minRs: 60, maxRs: 100, prepTimeMins: 15 },
      { name: 'Masala Dosa', description: 'Crisp dosa filled with spiced potato, with sambar and chutney.', foodType: FoodType.VEG, slots: B, minRs: 80, maxRs: 130, prepTimeMins: 20 },
      { name: 'Medu Vada', description: 'Crisp lentil fritters with sambar and chutney.', foodType: FoodType.VEG, slots: B, minRs: 60, maxRs: 100, prepTimeMins: 15 },
      { name: 'Lemon Rice', description: 'Tangy rice tempered with peanuts and curry leaves.', foodType: FoodType.VEG, slots: L, minRs: 80, maxRs: 130, prepTimeMins: 20, jain: true },
      { name: 'Curd Rice', description: 'Cooling curd rice with a light tempering.', foodType: FoodType.VEG, slots: L, minRs: 70, maxRs: 120, prepTimeMins: 15, jain: true },
      { name: 'Uttapam with Chutney', description: 'Thick savoury pancake topped with vegetables.', foodType: FoodType.VEG, slots: B, minRs: 80, maxRs: 130, prepTimeMins: 20 },
      { name: 'Sambar Rice Bowl', description: 'Rice and vegetable sambar, comfort in a bowl.', foodType: FoodType.VEG, slots: LD, minRs: 90, maxRs: 140, prepTimeMins: 20 },
      { name: 'Filter Coffee Combo with Upma', description: 'Rava upma with a cup of filter coffee.', foodType: FoodType.VEG, slots: B, minRs: 70, maxRs: 110, prepTimeMins: 15 },
    ],
  },
  {
    key: 'biryani',
    match: ['biryani', 'mughlai', 'hyderabadi', 'kebab', 'tandoor', 'non veg', 'non-veg', 'chicken'],
    cuisineSlugs: ['biryani', 'tandoor'],
    specialities: ['Biryani', 'Mughlai', 'Tandoor'],
    style: 'biryani and tandoor favourites',
    prepTimeMins: 40,
    dishes: [
      { name: 'Chicken Dum Biryani', description: 'Layered basmati rice and marinated chicken, slow-cooked on dum.', foodType: FoodType.NON_VEG, slots: LD, minRs: 190, maxRs: 290, prepTimeMins: 40 },
      { name: 'Veg Dum Biryani', description: 'Fragrant basmati rice layered with vegetables and spices, served with raita.', foodType: FoodType.VEG, slots: LD, minRs: 150, maxRs: 220, prepTimeMins: 35 },
      { name: 'Egg Biryani', description: 'Biryani rice with boiled eggs and mild masala.', foodType: FoodType.EGG, slots: LD, minRs: 150, maxRs: 220, prepTimeMins: 35 },
      { name: 'Paneer Tikka', description: 'Charred paneer cubes marinated in spiced yoghurt.', foodType: FoodType.VEG, slots: [MealSlot.SNACKS, MealSlot.DINNER], minRs: 170, maxRs: 250, prepTimeMins: 30 },
      { name: 'Chicken Tikka', description: 'Tandoor-style chicken pieces with mint chutney.', foodType: FoodType.NON_VEG, slots: [MealSlot.SNACKS, MealSlot.DINNER], minRs: 200, maxRs: 300, prepTimeMins: 30 },
      { name: 'Butter Naan with Dal Makhani', description: 'Slow-cooked black dal with buttery naan.', foodType: FoodType.VEG, slots: D, minRs: 160, maxRs: 230, prepTimeMins: 30 },
      { name: 'Raita and Salad Combo', description: 'Cooling raita with fresh salad, a side for any biryani.', foodType: FoodType.VEG, slots: LD, minRs: 40, maxRs: 70, prepTimeMins: 10, jain: true },
      { name: 'Gulab Jamun (2 pcs)', description: 'Soft milk dumplings in sugar syrup.', foodType: FoodType.VEG, slots: D, minRs: 50, maxRs: 90, prepTimeMins: 10 },
    ],
  },
  {
    key: 'healthy',
    match: ['healthy', 'fit', 'diet', 'protein', 'salad', 'low calorie', 'keto', 'bowl', 'vegan', 'gym'],
    cuisineSlugs: ['continental'],
    specialities: ['Healthy', 'High Protein', 'Low Oil'],
    style: 'healthy, balanced bowls and meals',
    prepTimeMins: 25,
    dishes: [
      { name: 'Paneer Quinoa Bowl', description: 'Grilled paneer over quinoa with sauteed vegetables.', foodType: FoodType.VEG, slots: LD, minRs: 190, maxRs: 280, prepTimeMins: 25 },
      { name: 'Grilled Chicken Salad Bowl', description: 'Grilled chicken with greens, cucumber and a light dressing.', foodType: FoodType.NON_VEG, slots: LD, minRs: 210, maxRs: 300, prepTimeMins: 25 },
      { name: 'Moong Dal Chilla (3 pcs)', description: 'Protein-rich moong dal pancakes with mint chutney.', foodType: FoodType.VEG, slots: B, minRs: 90, maxRs: 140, prepTimeMins: 20, jain: true },
      { name: 'Oats Vegetable Upma', description: 'Savoury oats cooked with vegetables.', foodType: FoodType.VEG, slots: B, minRs: 80, maxRs: 130, prepTimeMins: 15 },
      { name: 'Sprouts Chaat Cup', description: 'Fresh sprouts with onion, tomato and lemon.', foodType: FoodType.VEG, slots: S, minRs: 60, maxRs: 100, prepTimeMins: 10, jain: true },
      { name: 'Brown Rice Dal Bowl', description: 'Brown rice with dal and sauteed seasonal vegetables.', foodType: FoodType.VEG, slots: LD, minRs: 130, maxRs: 190, prepTimeMins: 25 },
      { name: 'Egg White Omelette with Toast', description: 'Egg whites with vegetables and whole-wheat toast.', foodType: FoodType.EGG, slots: B, minRs: 90, maxRs: 140, prepTimeMins: 15 },
      { name: 'Roasted Makhana Snack Box', description: 'Lightly spiced roasted fox nuts.', foodType: FoodType.VEG, slots: S, minRs: 70, maxRs: 120, prepTimeMins: 5, jain: true },
    ],
  },
  {
    key: 'snacks',
    match: ['snack', 'chaat', 'street', 'fast', 'sandwich', 'bakery', 'dessert', 'sweet', 'cafe', 'chinese'],
    cuisineSlugs: ['snacks'],
    specialities: ['Snacks', 'Street Food', 'Quick Bites'],
    style: 'snacks and quick bites',
    prepTimeMins: 20,
    dishes: [
      { name: 'Samosa (2 pcs) with Chutney', description: 'Crisp potato-filled samosas with tangy chutneys.', foodType: FoodType.VEG, slots: S, minRs: 40, maxRs: 80, prepTimeMins: 15 },
      { name: 'Pav Bhaji', description: 'Buttery mashed vegetable curry with toasted pav.', foodType: FoodType.VEG, slots: [MealSlot.SNACKS, MealSlot.DINNER], minRs: 100, maxRs: 160, prepTimeMins: 20 },
      { name: 'Veg Grilled Sandwich', description: 'Grilled sandwich with vegetables and green chutney.', foodType: FoodType.VEG, slots: [MealSlot.BREAKFAST, MealSlot.SNACKS], minRs: 70, maxRs: 120, prepTimeMins: 15 },
      { name: 'Dahi Puri', description: 'Crisp puris with curd, chutneys and sev.', foodType: FoodType.VEG, slots: S, minRs: 50, maxRs: 90, prepTimeMins: 10 },
      { name: 'Veg Hakka Noodles', description: 'Wok-tossed noodles with crunchy vegetables.', foodType: FoodType.VEG, slots: [MealSlot.SNACKS, MealSlot.DINNER], minRs: 110, maxRs: 170, prepTimeMins: 20 },
      { name: 'Masala Maggi', description: 'Comforting masala noodles with vegetables.', foodType: FoodType.VEG, slots: S, minRs: 50, maxRs: 90, prepTimeMins: 10 },
      { name: 'Aloo Tikki Chaat', description: 'Crisp potato patties with curd and chutneys.', foodType: FoodType.VEG, slots: S, minRs: 60, maxRs: 100, prepTimeMins: 15 },
      { name: 'Kulhad Chai', description: 'Masala chai served in a kulhad.', foodType: FoodType.VEG, slots: [MealSlot.BREAKFAST, MealSlot.SNACKS], minRs: 20, maxRs: 40, prepTimeMins: 5 },
    ],
  },
];

export const DEFAULT_TEMPLATE = CUISINE_TEMPLATES[0];

export function pickTemplate(hint: string): CuisineTemplate {
  const h = hint.toLowerCase();
  let best: { t: CuisineTemplate; score: number } | null = null;
  for (const t of CUISINE_TEMPLATES) {
    const score = t.match.filter((m) => h.includes(m)).length;
    if (score > 0 && (!best || score > best.score)) best = { t, score };
  }
  return best?.t ?? DEFAULT_TEMPLATE;
}

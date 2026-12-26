// Canonical LIMRA menu catalog (202 items).

export interface CatalogItem {
  id: number | string;
  name: string;
  price: number;
  mrp?: number | null;
  category: string;
  emoji: string;
  image: string;
  description?: string;
  diet?: 'veg' | 'non-veg' | 'egg' | 'vegan';
  available?: boolean;
  featured?: boolean;
  gst_applicable?: boolean;
  sac_code?: string;
  is_combo?: boolean;
  combo_items?: Array<{ name: string; qty?: number }>;
}

export const CATEGORY_LABELS: Record<string, string> = {
  "combo": "Combos & Deals",
  "soup": "Soups",
  "veg-starters": "Veg Starters",
  "nonveg-starters": "Non-Veg Starters",
  "tandoor-kabab": "Tandoor & Kabab",
  "bread": "Breads & Naan",
  "biryani": "Biryani",
  "mandi": "Mandi",
  "veg-curry": "Veg Curries",
  "nonveg-curry": "Non-Veg Curries",
  "veg-rice": "Veg Rice",
  "nonveg-rice": "Non-Veg Rice",
  "chinese-veg": "Chinese (Veg)",
  "chinese-nonveg": "Chinese (Non-Veg)",
  "chinese-noodles": "Noodles",
  "noodles": "Noodles",
  "thali": "Thali",
  "desserts": "Desserts",
  "salads": "Salads & Papad",
  "momos-chaat": "Momos & Chaat",
  "juices": "Fresh Juices",
  "lassi": "Lassi",
  "milkshakes": "Milkshakes",
  "mocktails": "Mocktails",
  "beverages": "Beverages",
  "coldring": "Cold Drinks"
};

export const CATEGORY_EMOJIS: Record<string, string> = {
  "combo": "🍱",
  "soup": "🍲",
  "veg-starters": "🥗",
  "nonveg-starters": "🍗",
  "tandoor-kabab": "🔥",
  "bread": "🫓",
  "biryani": "🍚",
  "mandi": "🍖",
  "veg-curry": "🥘",
  "nonveg-curry": "🍛",
  "veg-rice": "🍳",
  "nonveg-rice": "🍳",
  "chinese-veg": "🍜",
  "chinese-nonveg": "🍜",
  "noodles": "🍝",
  "thali": "🍽️",
  "desserts": "🍨",
  "salads": "🥗",
  "momos-chaat": "🥟",
  "juices": "🧃",
  "lassi": "🥛",
  "milkshakes": "🥤",
  "mocktails": "🍹",
  "beverages": "💧",
  "coldring": "🥤"
};

export const CATEGORY_IMAGES: Record<string, string> = {
  "soup": "/images/food_soup.png",
  "veg-starters": "/images/food_starters.png",
  "nonveg-starters": "/images/food_starters.png",
  "tandoor-kabab": "/images/food_kababs.png",
  "bread": "/images/food_naan.png",
  "biryani": "/images/food_biryani.png",
  "mandi": "/images/food_biryani.png",
  "veg-curry": "/images/food_dal.png",
  "nonveg-curry": "/images/food_gravy_chicken.png",
  "veg-rice": "/images/food_fried_rice.png",
  "nonveg-rice": "/images/food_fried_rice.png",
  "chinese-veg": "/images/food_chinese.png",
  "chinese-nonveg": "/images/food_chinese.png",
  "noodles": "/images/food_noodles.png",
  "thali": "/images/food_biryani.png",
  "desserts": "/images/missing-item-placeholder.webp",
  "salads": "/images/food_starters.png",
  "momos-chaat": "/images/food_chinese.png",
  "juices": "/images/missing-item-placeholder.webp",
  "lassi": "/images/missing-item-placeholder.webp",
  "milkshakes": "/images/missing-item-placeholder.webp",
  "mocktails": "/images/missing-item-placeholder.webp",
  "beverages": "/images/missing-item-placeholder.webp",
  "coldring": "/images/missing-item-placeholder.webp",
  "combo": "/images/food_biryani.png"
};

export const CATEGORY_TAB_ORDER: string[] = [
  "combo",
  "soup",
  "veg-starters",
  "nonveg-starters",
  "tandoor-kabab",
  "bread",
  "biryani",
  "mandi",
  "veg-curry",
  "nonveg-curry",
  "veg-rice",
  "nonveg-rice",
  "chinese-veg",
  "chinese-nonveg",
  "noodles",
  "thali",
  "desserts",
  "salads",
  "momos-chaat",
  "juices",
  "lassi",
  "milkshakes",
  "mocktails",
  "beverages",
  "coldring"
];

export const BASE_MENU_ITEMS: readonly CatalogItem[] = [
  {
    "id": 1,
    "name": "Hot & Sour Veg Soup",
    "price": 75,
    "category": "soup",
    "emoji": "🍲",
    "image": "/media/items/1.jpg"
  },
  {
    "id": 2,
    "name": "Hot & Sour Chicken Soup",
    "price": 95,
    "category": "soup",
    "emoji": "🍲",
    "image": "/media/items/2.jpg"
  },
  {
    "id": 3,
    "name": "Veg Manchow Soup",
    "price": 85,
    "category": "soup",
    "emoji": "🍲",
    "image": "/media/items/3.jpg"
  },
  {
    "id": 4,
    "name": "Chicken Manchow Soup",
    "price": 105,
    "category": "soup",
    "emoji": "🍲",
    "image": "/media/items/4.jpg"
  },
  {
    "id": 5,
    "name": "Tomato Soup",
    "price": 75,
    "category": "soup",
    "emoji": "🍲",
    "image": "/media/items/5.jpg"
  },
  {
    "id": 6,
    "name": "Veg Clear Soup",
    "price": 85,
    "category": "soup",
    "emoji": "🍲",
    "image": "/media/items/6.jpg"
  },
  {
    "id": 7,
    "name": "Non-Veg Clear Soup",
    "price": 105,
    "category": "soup",
    "emoji": "🍲",
    "image": "/media/items/7.jpg"
  },
  {
    "id": 8,
    "name": "Babycorn Soup",
    "price": 90,
    "category": "soup",
    "emoji": "🍲",
    "image": "/media/items/8.jpg"
  },
  {
    "id": 9,
    "name": "LIMRA Special Non-Veg Soup",
    "price": 125,
    "category": "soup",
    "emoji": "🍲",
    "image": "/media/items/9.jpg"
  },
  {
    "id": 10,
    "name": "Paneer 65",
    "price": 135,
    "category": "veg-starters",
    "emoji": "🥗",
    "image": "/media/items/10.jpg"
  },
  {
    "id": 11,
    "name": "Gobi 65",
    "price": 95,
    "category": "veg-starters",
    "emoji": "🥗",
    "image": "/media/items/11.jpg"
  },
  {
    "id": 12,
    "name": "Crispy Veg",
    "price": 115,
    "category": "veg-starters",
    "emoji": "🥗",
    "image": "/media/items/12.jpg"
  },
  {
    "id": 13,
    "name": "Mushroom Pepper Fry",
    "price": 175,
    "category": "veg-starters",
    "emoji": "🥗",
    "image": "/media/items/13.jpg"
  },
  {
    "id": 14,
    "name": "Chilli Mushroom Dry",
    "price": 175,
    "category": "veg-starters",
    "emoji": "🥗",
    "image": "/media/items/14.jpg"
  },
  {
    "id": 15,
    "name": "Chana Fry",
    "price": 95,
    "category": "veg-starters",
    "emoji": "🥗",
    "image": "/media/items/15.jpg"
  },
  {
    "id": 16,
    "name": "Spiral Potato Fry",
    "price": 40,
    "category": "veg-starters",
    "emoji": "🥗",
    "image": "/media/items/16.jpg"
  },
  {
    "id": 17,
    "name": "Mushroom 65",
    "price": 110,
    "category": "veg-starters",
    "emoji": "🥗",
    "image": "/media/items/17.jpg"
  },
  {
    "id": 18,
    "name": "Chicken 65",
    "price": 145,
    "category": "nonveg-starters",
    "emoji": "🍗",
    "image": "/media/items/18.jpg"
  },
  {
    "id": 19,
    "name": "Crispy Chicken",
    "price": 165,
    "category": "nonveg-starters",
    "emoji": "🍗",
    "image": "/media/items/19.jpg"
  },
  {
    "id": 20,
    "name": "Chilli Chicken Dry",
    "price": 145,
    "category": "nonveg-starters",
    "emoji": "🍗",
    "image": "/media/items/20.jpg"
  },
  {
    "id": 21,
    "name": "Dragon Chicken",
    "price": 195,
    "category": "nonveg-starters",
    "emoji": "🍗",
    "image": "/media/items/21.jpg"
  },
  {
    "id": 22,
    "name": "Hot Garlic Chicken Dry",
    "price": 155,
    "category": "nonveg-starters",
    "emoji": "🍗",
    "image": "/media/items/22.jpg"
  },
  {
    "id": 23,
    "name": "Chicken Lollipop",
    "price": 180,
    "category": "nonveg-starters",
    "emoji": "🍗",
    "image": "/media/items/23.jpg"
  },
  {
    "id": 24,
    "name": "Lemon Chicken Dry",
    "price": 155,
    "category": "nonveg-starters",
    "emoji": "🍗",
    "image": "/media/items/24.jpg"
  },
  {
    "id": 25,
    "name": "Mutton Pepper Fry",
    "price": 355,
    "category": "nonveg-starters",
    "emoji": "🍗",
    "image": "/media/items/25.jpg"
  },
  {
    "id": 26,
    "name": "Paper Chicken Dry",
    "price": 155,
    "category": "nonveg-starters",
    "emoji": "🍗",
    "image": "/media/items/26.jpg"
  },
  {
    "id": 27,
    "name": "Fish Fry",
    "price": 75,
    "category": "nonveg-starters",
    "emoji": "🍗",
    "image": "/media/items/27.jpg"
  },
  {
    "id": 28,
    "name": "Fish Tandoor",
    "price": 95,
    "category": "nonveg-starters",
    "emoji": "🍗",
    "image": "/media/items/28.jpg"
  },
  {
    "id": 29,
    "name": "Prawns Fry",
    "price": 235,
    "category": "nonveg-starters",
    "emoji": "🍗",
    "image": "/media/items/29.jpg"
  },
  {
    "id": 30,
    "name": "Murg Chicken Tikka",
    "price": 165,
    "category": "tandoor-kabab",
    "emoji": "🔥",
    "image": "/media/items/30.jpg"
  },
  {
    "id": 31,
    "name": "Malai Kabab",
    "price": 225,
    "category": "tandoor-kabab",
    "emoji": "🔥",
    "image": "/media/items/31.jpg"
  },
  {
    "id": 32,
    "name": "Haryali Kabab",
    "price": 180,
    "category": "tandoor-kabab",
    "emoji": "🔥",
    "image": "/media/items/32.jpg"
  },
  {
    "id": 33,
    "name": "Sikhari Kabab",
    "price": 195,
    "category": "tandoor-kabab",
    "emoji": "🔥",
    "image": "/media/items/33.jpg"
  },
  {
    "id": 34,
    "name": "Tangdi Mumtaj",
    "price": 290,
    "category": "tandoor-kabab",
    "emoji": "🔥",
    "image": "/media/items/34.jpg"
  },
  {
    "id": 35,
    "name": "Afgani Chicken (Full)",
    "price": 425,
    "category": "tandoor-kabab",
    "emoji": "🔥",
    "image": "/media/items/35.jpg"
  },
  {
    "id": 36,
    "name": "Afgani Chicken (Half)",
    "price": 230,
    "category": "tandoor-kabab",
    "emoji": "🔥",
    "image": "/media/items/36.jpg"
  },
  {
    "id": 37,
    "name": "Reshmi Kabab",
    "price": 210,
    "category": "tandoor-kabab",
    "emoji": "🔥",
    "image": "/media/items/37.jpg"
  },
  {
    "id": 38,
    "name": "Irani Kabab",
    "price": 215,
    "category": "tandoor-kabab",
    "emoji": "🔥",
    "image": "/media/items/38.jpg"
  },
  {
    "id": 39,
    "name": "Tandoori Chicken (Full)",
    "price": 390,
    "category": "tandoor-kabab",
    "emoji": "🔥",
    "image": "/media/items/39.jpg"
  },
  {
    "id": 40,
    "name": "Tandoori Chicken (Half)",
    "price": 210,
    "category": "tandoor-kabab",
    "emoji": "🔥",
    "image": "/media/items/40.jpg"
  },
  {
    "id": 41,
    "name": "Tandoori Chicken (Quarter)",
    "price": 110,
    "category": "tandoor-kabab",
    "emoji": "🔥",
    "image": "/media/items/41.jpg"
  },
  {
    "id": 42,
    "name": "Kabab Platter (Malai, Haryali, Tikka, Sikhari, Tangdi)",
    "price": 690,
    "category": "tandoor-kabab",
    "emoji": "🔥",
    "image": "/images/food_kababs.png"
  },
  {
    "id": 43,
    "name": "Paneer Tikka",
    "price": 185,
    "category": "tandoor-kabab",
    "emoji": "🔥",
    "image": "/media/items/43.jpg"
  },
  {
    "id": 44,
    "name": "LIMRA Special Platter (Full Chicken + Kababs)",
    "price": 855,
    "category": "tandoor-kabab",
    "emoji": "🔥",
    "image": "/images/food_tandoori.png"
  },
  {
    "id": 45,
    "name": "Tandoori Roti",
    "price": 15,
    "category": "bread",
    "emoji": "🫓",
    "image": "/media/items/45.jpg"
  },
  {
    "id": 46,
    "name": "Butter Roti",
    "price": 20,
    "category": "bread",
    "emoji": "🫓",
    "image": "/media/items/46.jpg"
  },
  {
    "id": 47,
    "name": "Plain Naan",
    "price": 30,
    "category": "bread",
    "emoji": "🫓",
    "image": "/media/items/47.jpg"
  },
  {
    "id": 48,
    "name": "Butter Naan",
    "price": 35,
    "category": "bread",
    "emoji": "🫓",
    "image": "/media/items/48.jpg"
  },
  {
    "id": 49,
    "name": "Garlic Naan",
    "price": 45,
    "category": "bread",
    "emoji": "🫓",
    "image": "/media/items/49.jpg"
  },
  {
    "id": 50,
    "name": "Butter Kulcha",
    "price": 35,
    "category": "bread",
    "emoji": "🫓",
    "image": "/media/items/50.jpg"
  },
  {
    "id": 51,
    "name": "Masala Kulcha",
    "price": 55,
    "category": "bread",
    "emoji": "🫓",
    "image": "/media/items/51.jpg"
  },
  {
    "id": 52,
    "name": "Cheese Garlic Naan",
    "price": 60,
    "category": "bread",
    "emoji": "🫓",
    "image": "/media/items/52.jpg"
  },
  {
    "id": 53,
    "name": "Aloo Paratha",
    "price": 45,
    "category": "bread",
    "emoji": "🫓",
    "image": "/media/items/53.jpg"
  },
  {
    "id": 54,
    "name": "Tandoori Paratha",
    "price": 35,
    "category": "bread",
    "emoji": "🫓",
    "image": "/media/items/54.jpg"
  },
  {
    "id": 55,
    "name": "Tandoori Laccha Paratha",
    "price": 45,
    "category": "bread",
    "emoji": "🫓",
    "image": "/media/items/55.jpg"
  },
  {
    "id": 56,
    "name": "Paneer Kulcha",
    "price": 50,
    "category": "bread",
    "emoji": "🫓",
    "image": "/media/items/56.jpg"
  },
  {
    "id": 57,
    "name": "Cheese Naan",
    "price": 50,
    "category": "bread",
    "emoji": "🫓",
    "image": "/media/items/57.jpg"
  },
  {
    "id": 58,
    "name": "Hyderabadi Chicken Biryani (Full)",
    "price": 140,
    "category": "biryani",
    "emoji": "🍚",
    "image": "/media/items/58.jpg"
  },
  {
    "id": 59,
    "name": "Hyderabadi Chicken Biryani (Half)",
    "price": 100,
    "category": "biryani",
    "emoji": "🍚",
    "image": "/media/items/59.jpg"
  },
  {
    "id": 60,
    "name": "Mutton Biryani",
    "price": 245,
    "category": "biryani",
    "emoji": "🍚",
    "image": "/media/items/60.jpg"
  },
  {
    "id": 61,
    "name": "Khuska",
    "price": 90,
    "category": "biryani",
    "emoji": "🍚",
    "image": "/media/items/61.jpg"
  },
  {
    "id": 62,
    "name": "LIMRA Tandoori Special Biryani (Full Chicken + Raita + Salad + Papad)",
    "price": 895,
    "category": "biryani",
    "emoji": "🍚",
    "image": "/media/items/62.jpg"
  },
  {
    "id": 63,
    "name": "Raita",
    "price": 30,
    "category": "biryani",
    "emoji": "🍚",
    "image": "/media/items/63.jpg"
  },
  {
    "id": 64,
    "name": "Kadai Paneer",
    "price": 175,
    "category": "veg-curry",
    "emoji": "🥘",
    "image": "/media/items/64.jpg"
  },
  {
    "id": 65,
    "name": "Matar Paneer",
    "price": 170,
    "category": "veg-curry",
    "emoji": "🥘",
    "image": "/media/items/65.jpg"
  },
  {
    "id": 66,
    "name": "Handi Paneer",
    "price": 175,
    "category": "veg-curry",
    "emoji": "🥘",
    "image": "/media/items/66.jpg"
  },
  {
    "id": 67,
    "name": "Paneer Butter Masala",
    "price": 180,
    "category": "veg-curry",
    "emoji": "🥘",
    "image": "/media/items/67.jpg"
  },
  {
    "id": 68,
    "name": "Paneer Do-Pyaza",
    "price": 185,
    "category": "veg-curry",
    "emoji": "🥘",
    "image": "/media/items/68.jpg"
  },
  {
    "id": 69,
    "name": "Mix Veg",
    "price": 155,
    "category": "veg-curry",
    "emoji": "🥘",
    "image": "/media/items/69.jpg"
  },
  {
    "id": 70,
    "name": "Kadai Veg",
    "price": 150,
    "category": "veg-curry",
    "emoji": "🥘",
    "image": "/media/items/70.jpg"
  },
  {
    "id": 71,
    "name": "Dal Tadka",
    "price": 95,
    "category": "veg-curry",
    "emoji": "🥘",
    "image": "/media/items/71.jpg"
  },
  {
    "id": 72,
    "name": "Dal Fry",
    "price": 85,
    "category": "veg-curry",
    "emoji": "🥘",
    "image": "/media/items/72.jpg"
  },
  {
    "id": 73,
    "name": "Dal Butter Fry",
    "price": 90,
    "category": "veg-curry",
    "emoji": "🥘",
    "image": "/media/items/73.jpg"
  },
  {
    "id": 74,
    "name": "Dal Egg Tadka",
    "price": 105,
    "category": "veg-curry",
    "emoji": "🥘",
    "image": "/media/items/74.jpg"
  },
  {
    "id": 75,
    "name": "Aloo Dum",
    "price": 70,
    "category": "veg-curry",
    "emoji": "🥘",
    "image": "/media/items/75.jpg"
  },
  {
    "id": 76,
    "name": "Aloo Gobi",
    "price": 85,
    "category": "veg-curry",
    "emoji": "🥘",
    "image": "/media/items/76.jpg"
  },
  {
    "id": 77,
    "name": "Chana Masala",
    "price": 110,
    "category": "veg-curry",
    "emoji": "🥘",
    "image": "/media/items/77.jpg"
  },
  {
    "id": 78,
    "name": "Kadai Mushroom",
    "price": 175,
    "category": "veg-curry",
    "emoji": "🥘",
    "image": "/media/items/78.jpg"
  },
  {
    "id": 79,
    "name": "Paneer Tikka Masala",
    "price": 205,
    "category": "veg-curry",
    "emoji": "🥘",
    "image": "/media/items/79.jpg"
  },
  {
    "id": 80,
    "name": "Egg Omelet",
    "price": 35,
    "category": "veg-curry",
    "emoji": "🥘",
    "image": "/media/items/80.jpg"
  },
  {
    "id": 81,
    "name": "Veg Sahi Korma",
    "price": 215,
    "category": "veg-curry",
    "emoji": "🥘",
    "image": "/media/items/81.jpg"
  },
  {
    "id": 82,
    "name": "Egg Bhurji",
    "price": 55,
    "category": "veg-curry",
    "emoji": "🥘",
    "image": "/media/items/82.jpg"
  },
  {
    "id": 83,
    "name": "Chicken Kosa (Full)",
    "price": 170,
    "category": "nonveg-curry",
    "emoji": "🍛",
    "image": "/media/items/83.jpg"
  },
  {
    "id": 84,
    "name": "Chicken Kosa (Half)",
    "price": 125,
    "category": "nonveg-curry",
    "emoji": "🍛",
    "image": "/media/items/84.jpg"
  },
  {
    "id": 85,
    "name": "Chicken Masala",
    "price": 180,
    "category": "nonveg-curry",
    "emoji": "🍛",
    "image": "/media/items/85.jpg"
  },
  {
    "id": 86,
    "name": "Handi Chicken",
    "price": 190,
    "category": "nonveg-curry",
    "emoji": "🍛",
    "image": "/media/items/86.jpg"
  },
  {
    "id": 87,
    "name": "Chicken Tikka Masala",
    "price": 185,
    "category": "nonveg-curry",
    "emoji": "🍛",
    "image": "/media/items/87.jpg"
  },
  {
    "id": 88,
    "name": "Kadai Chicken",
    "price": 190,
    "category": "nonveg-curry",
    "emoji": "🍛",
    "image": "/media/items/88.jpg"
  },
  {
    "id": 89,
    "name": "Chicken Kopta Gravy",
    "price": 195,
    "category": "nonveg-curry",
    "emoji": "🍛",
    "image": "/media/items/89.jpg"
  },
  {
    "id": 90,
    "name": "Chicken Bharta",
    "price": 195,
    "category": "nonveg-curry",
    "emoji": "🍛",
    "image": "/media/items/90.jpg"
  },
  {
    "id": 91,
    "name": "Butter Chicken Masala",
    "price": 215,
    "category": "nonveg-curry",
    "emoji": "🍛",
    "image": "/media/items/91.jpg"
  },
  {
    "id": 92,
    "name": "Chicken Kolapuri",
    "price": 205,
    "category": "nonveg-curry",
    "emoji": "🍛",
    "image": "/media/items/92.jpg"
  },
  {
    "id": 93,
    "name": "Prawns Sabnam Curry",
    "price": 270,
    "category": "nonveg-curry",
    "emoji": "🍛",
    "image": "/media/items/93.jpg"
  },
  {
    "id": 94,
    "name": "Chicken Do-Pyaza",
    "price": 205,
    "category": "nonveg-curry",
    "emoji": "🍛",
    "image": "/media/items/94.jpg"
  },
  {
    "id": 95,
    "name": "Pepper Prawns",
    "price": 285,
    "category": "nonveg-curry",
    "emoji": "🍛",
    "image": "/media/items/95.jpg"
  },
  {
    "id": 96,
    "name": "Chicken Hyderabadi",
    "price": 200,
    "category": "nonveg-curry",
    "emoji": "🍛",
    "image": "/media/items/96.jpg"
  },
  {
    "id": 97,
    "name": "Moghlai Chicken",
    "price": 215,
    "category": "nonveg-curry",
    "emoji": "🍛",
    "image": "/media/items/97.jpg"
  },
  {
    "id": 98,
    "name": "Pepper Chicken",
    "price": 190,
    "category": "nonveg-curry",
    "emoji": "🍛",
    "image": "/media/items/98.jpg"
  },
  {
    "id": 99,
    "name": "Egg Curry",
    "price": 90,
    "category": "nonveg-curry",
    "emoji": "🍛",
    "image": "/media/items/99.jpg"
  },
  {
    "id": 100,
    "name": "LIMRA Special Chicken Curry",
    "price": 250,
    "category": "nonveg-curry",
    "emoji": "🍛",
    "image": "/media/items/100.jpg"
  },
  {
    "id": 101,
    "name": "Mutton Kasa (Full)",
    "price": 345,
    "category": "nonveg-curry",
    "emoji": "🍛",
    "image": "/media/items/101.jpg"
  },
  {
    "id": 102,
    "name": "Mutton Kasa (Half)",
    "price": 235,
    "category": "nonveg-curry",
    "emoji": "🍛",
    "image": "/media/items/102.jpg"
  },
  {
    "id": 103,
    "name": "Mutton Rogan Josh",
    "price": 385,
    "category": "nonveg-curry",
    "emoji": "🍛",
    "image": "/media/items/103.jpg"
  },
  {
    "id": 104,
    "name": "Mutton Hyderabadi",
    "price": 370,
    "category": "nonveg-curry",
    "emoji": "🍛",
    "image": "/media/items/104.jpg"
  },
  {
    "id": 105,
    "name": "Mutton Kolapuri",
    "price": 390,
    "category": "nonveg-curry",
    "emoji": "🍛",
    "image": "/media/items/105.jpg"
  },
  {
    "id": 106,
    "name": "LIMRA Special Mutton Kasa",
    "price": 490,
    "category": "nonveg-curry",
    "emoji": "🍛",
    "image": "/media/items/106.jpg"
  },
  {
    "id": 107,
    "name": "Steam Rice",
    "price": 70,
    "category": "veg-rice",
    "emoji": "🍳",
    "image": "/media/items/107.jpg"
  },
  {
    "id": 108,
    "name": "Jeera Rice",
    "price": 80,
    "category": "veg-rice",
    "emoji": "🍳",
    "image": "/media/items/108.jpg"
  },
  {
    "id": 109,
    "name": "Ghee Rice",
    "price": 85,
    "category": "veg-rice",
    "emoji": "🍳",
    "image": "/media/items/109.jpg"
  },
  {
    "id": 110,
    "name": "Kashmiri Pulao",
    "price": 125,
    "category": "veg-rice",
    "emoji": "🍳",
    "image": "/media/items/110.jpg"
  },
  {
    "id": 111,
    "name": "Veg Pulao",
    "price": 105,
    "category": "veg-rice",
    "emoji": "🍳",
    "image": "/media/items/111.jpg"
  },
  {
    "id": 112,
    "name": "Veg Fried Rice",
    "price": 95,
    "category": "veg-rice",
    "emoji": "🍳",
    "image": "/media/items/112.jpg"
  },
  {
    "id": 113,
    "name": "Veg Schezwan Fried Rice",
    "price": 115,
    "category": "veg-rice",
    "emoji": "🍳",
    "image": "/media/items/113.jpg"
  },
  {
    "id": 114,
    "name": "Paneer Pulao",
    "price": 125,
    "category": "veg-rice",
    "emoji": "🍳",
    "image": "/media/items/114.jpg"
  },
  {
    "id": 115,
    "name": "Egg Fried Rice",
    "price": 100,
    "category": "nonveg-rice",
    "emoji": "🍳",
    "image": "/media/items/115.jpg"
  },
  {
    "id": 116,
    "name": "Chicken Fried Rice",
    "price": 125,
    "category": "nonveg-rice",
    "emoji": "🍳",
    "image": "/media/items/116.jpg"
  },
  {
    "id": 117,
    "name": "Mix Fried Rice",
    "price": 155,
    "category": "nonveg-rice",
    "emoji": "🍳",
    "image": "/media/items/117.jpg"
  },
  {
    "id": 118,
    "name": "Szechwan Chicken Fried Rice",
    "price": 145,
    "category": "nonveg-rice",
    "emoji": "🍳",
    "image": "/media/items/118.jpg"
  },
  {
    "id": 119,
    "name": "Chicken Singapore Rice",
    "price": 155,
    "category": "nonveg-rice",
    "emoji": "🍳",
    "image": "/media/items/119.jpg"
  },
  {
    "id": 120,
    "name": "LIMRA Special Chicken Rice",
    "price": 175,
    "category": "nonveg-rice",
    "emoji": "🍳",
    "image": "/media/items/120.jpg"
  },
  {
    "id": 121,
    "name": "Chilli Chicken (Bone)",
    "price": 145,
    "category": "chinese-nonveg",
    "emoji": "🍜",
    "image": "/media/items/121.jpg"
  },
  {
    "id": 122,
    "name": "Chilli Chicken (Boneless)",
    "price": 155,
    "category": "chinese-nonveg",
    "emoji": "🍜",
    "image": "/media/items/122.jpg"
  },
  {
    "id": 123,
    "name": "Chicken Manchurian",
    "price": 145,
    "category": "chinese-nonveg",
    "emoji": "🍜",
    "image": "/media/items/123.jpg"
  },
  {
    "id": 124,
    "name": "Garlic Chicken",
    "price": 155,
    "category": "chinese-nonveg",
    "emoji": "🍜",
    "image": "/media/items/124.jpg"
  },
  {
    "id": 125,
    "name": "Lemon Chicken",
    "price": 155,
    "category": "chinese-nonveg",
    "emoji": "🍜",
    "image": "/media/items/125.jpg"
  },
  {
    "id": 126,
    "name": "Szechuan Chicken",
    "price": 165,
    "category": "chinese-nonveg",
    "emoji": "🍜",
    "image": "/media/items/126.jpg"
  },
  {
    "id": 127,
    "name": "Chilli Prawns",
    "price": 255,
    "category": "chinese-nonveg",
    "emoji": "🍜",
    "image": "/media/items/127.jpg"
  },
  {
    "id": 128,
    "name": "Szechuan Prawns",
    "price": 265,
    "category": "chinese-nonveg",
    "emoji": "🍜",
    "image": "/media/items/128.jpg"
  },
  {
    "id": 129,
    "name": "Garlic Prawns",
    "price": 260,
    "category": "chinese-nonveg",
    "emoji": "🍜",
    "image": "/media/items/129.jpg"
  },
  {
    "id": 130,
    "name": "Hong Kong Chicken",
    "price": 170,
    "category": "chinese-nonveg",
    "emoji": "🍜",
    "image": "/media/items/130.jpg"
  },
  {
    "id": 131,
    "name": "Hot Garlic Lemon Prawns",
    "price": 270,
    "category": "chinese-nonveg",
    "emoji": "🍜",
    "image": "/media/items/131.jpg"
  },
  {
    "id": 132,
    "name": "Chilli Paneer",
    "price": 155,
    "category": "chinese-veg",
    "emoji": "🍜",
    "image": "/media/items/132.jpg"
  },
  {
    "id": 133,
    "name": "Chilli Mushroom",
    "price": 170,
    "category": "chinese-veg",
    "emoji": "🍜",
    "image": "/media/items/133.jpg"
  },
  {
    "id": 134,
    "name": "Mushroom Manchurian",
    "price": 185,
    "category": "chinese-veg",
    "emoji": "🍜",
    "image": "/media/items/134.jpg"
  },
  {
    "id": 135,
    "name": "Veg Manchurian",
    "price": 120,
    "category": "chinese-veg",
    "emoji": "🍜",
    "image": "/media/items/135.jpg"
  },
  {
    "id": 136,
    "name": "Garlic Paneer",
    "price": 160,
    "category": "chinese-veg",
    "emoji": "🍜",
    "image": "/media/items/136.jpg"
  },
  {
    "id": 137,
    "name": "Paneer Manchurian",
    "price": 165,
    "category": "chinese-veg",
    "emoji": "🍜",
    "image": "/media/items/137.jpg"
  },
  {
    "id": 138,
    "name": "Veg Noodles",
    "price": 80,
    "category": "noodles",
    "emoji": "🍝",
    "image": "/media/items/138.jpg"
  },
  {
    "id": 139,
    "name": "Egg Noodles",
    "price": 100,
    "category": "noodles",
    "emoji": "🍝",
    "image": "/media/items/139.jpg"
  },
  {
    "id": 140,
    "name": "Egg Chicken Noodles",
    "price": 125,
    "category": "noodles",
    "emoji": "🍝",
    "image": "/media/items/140.jpg"
  },
  {
    "id": 141,
    "name": "Mix Chowmein",
    "price": 145,
    "category": "noodles",
    "emoji": "🍝",
    "image": "/media/items/141.jpg"
  },
  {
    "id": 142,
    "name": "Chicken Szechuan Noodles",
    "price": 135,
    "category": "noodles",
    "emoji": "🍝",
    "image": "/media/items/142.jpg"
  },
  {
    "id": 143,
    "name": "Chicken Gravy Noodles",
    "price": 135,
    "category": "noodles",
    "emoji": "🍝",
    "image": "/media/items/143.jpg"
  },
  {
    "id": 144,
    "name": "Veg Thali",
    "price": 135,
    "category": "thali",
    "emoji": "🍽️",
    "image": "/media/items/144.jpg"
  },
  {
    "id": 145,
    "name": "Fish Thali",
    "price": 165,
    "category": "thali",
    "emoji": "🍽️",
    "image": "/media/items/145.jpg"
  },
  {
    "id": 146,
    "name": "Chicken Thali",
    "price": 205,
    "category": "thali",
    "emoji": "🍽️",
    "image": "/media/items/146.jpg"
  },
  {
    "id": 147,
    "name": "Mutton Thali",
    "price": 285,
    "category": "thali",
    "emoji": "🍽️",
    "image": "/media/items/147.jpg"
  },
  {
    "id": 148,
    "name": "LIMRA Special Thali",
    "price": 395,
    "category": "thali",
    "emoji": "🍽️",
    "image": "/media/items/148.jpg"
  },
  {
    "id": 149,
    "name": "Hot Chocolate Fudge",
    "price": 110,
    "category": "desserts",
    "emoji": "🍨",
    "image": "/media/items/149.jpg"
  },
  {
    "id": 150,
    "name": "Fruit Salad with Ice Cream",
    "price": 145,
    "category": "desserts",
    "emoji": "🍨",
    "image": "/media/items/150.jpg"
  },
  {
    "id": 151,
    "name": "Vanilla with Dry Fruits",
    "price": 45,
    "category": "desserts",
    "emoji": "🍨",
    "image": "/media/items/151.jpg"
  },
  {
    "id": 152,
    "name": "Butterscotch Ice Cream",
    "price": 55,
    "category": "desserts",
    "emoji": "🍨",
    "image": "/media/items/152.jpg"
  },
  {
    "id": 153,
    "name": "Strawberry Ice Cream",
    "price": 50,
    "category": "desserts",
    "emoji": "🍨",
    "image": "/media/items/153.jpg"
  },
  {
    "id": 154,
    "name": "Green Salad",
    "price": 40,
    "category": "salads",
    "emoji": "🥗",
    "image": "/media/items/154.jpg"
  },
  {
    "id": 155,
    "name": "Onion Salad",
    "price": 30,
    "category": "salads",
    "emoji": "🥗",
    "image": "/media/items/155.jpg"
  },
  {
    "id": 156,
    "name": "Roasted Papad",
    "price": 20,
    "category": "salads",
    "emoji": "🥗",
    "image": "/media/items/156.jpg"
  },
  {
    "id": 157,
    "name": "Masala Papad",
    "price": 40,
    "category": "salads",
    "emoji": "🥗",
    "image": "/media/items/157.jpg"
  },
  {
    "id": 158,
    "name": "Fry Papad",
    "price": 15,
    "category": "salads",
    "emoji": "🥗",
    "image": "/media/items/158.jpg"
  },
  {
    "id": 159,
    "name": "Raita",
    "price": 20,
    "category": "salads",
    "emoji": "🥗",
    "image": "/media/items/159.jpg"
  },
  {
    "id": 160,
    "name": "Chaas",
    "price": 35,
    "category": "salads",
    "emoji": "🥗",
    "image": "/media/items/160.jpg"
  },
  {
    "id": 161,
    "name": "Veg Steam Momo",
    "price": 75,
    "category": "momos-chaat",
    "emoji": "🥟",
    "image": "/media/items/161.jpg"
  },
  {
    "id": 162,
    "name": "Veg Fried Momo",
    "price": 80,
    "category": "momos-chaat",
    "emoji": "🥟",
    "image": "/media/items/162.jpg"
  },
  {
    "id": 163,
    "name": "Veg Pan Fried Momo",
    "price": 85,
    "category": "momos-chaat",
    "emoji": "🥟",
    "image": "/media/items/163.jpg"
  },
  {
    "id": 164,
    "name": "Chicken Steam Momo",
    "price": 90,
    "category": "momos-chaat",
    "emoji": "🥟",
    "image": "/media/items/164.jpg"
  },
  {
    "id": 165,
    "name": "Chicken Fried Momo",
    "price": 95,
    "category": "momos-chaat",
    "emoji": "🥟",
    "image": "/media/items/165.jpg"
  },
  {
    "id": 166,
    "name": "Chicken Pan Fried Momo",
    "price": 100,
    "category": "momos-chaat",
    "emoji": "🥟",
    "image": "/media/items/166.jpg"
  },
  {
    "id": 167,
    "name": "Sev Puri Chaat",
    "price": 45,
    "category": "momos-chaat",
    "emoji": "🥟",
    "image": "/media/items/167.jpg"
  },
  {
    "id": 168,
    "name": "Papdi Chaat",
    "price": 55,
    "category": "momos-chaat",
    "emoji": "🥟",
    "image": "/images/missing-item-placeholder.webp"
  },
  {
    "id": 169,
    "name": "Lime Juice",
    "price": 25,
    "category": "juices",
    "emoji": "🧃",
    "image": "/media/items/169.jpg"
  },
  {
    "id": 170,
    "name": "Watermelon Juice",
    "price": 35,
    "category": "juices",
    "emoji": "🧃",
    "image": "/media/items/170.jpg"
  },
  {
    "id": 171,
    "name": "Orange Juice",
    "price": 55,
    "category": "juices",
    "emoji": "🧃",
    "image": "/media/items/171.jpg"
  },
  {
    "id": 172,
    "name": "Mosambi Juice",
    "price": 60,
    "category": "juices",
    "emoji": "🧃",
    "image": "/media/items/172.jpg"
  },
  {
    "id": 173,
    "name": "Pineapple Juice",
    "price": 65,
    "category": "juices",
    "emoji": "🧃",
    "image": "/media/items/173.jpg"
  },
  {
    "id": 174,
    "name": "Carrot Juice",
    "price": 35,
    "category": "juices",
    "emoji": "🧃",
    "image": "/media/items/174.jpg"
  },
  {
    "id": 175,
    "name": "Mango Juice",
    "price": 45,
    "category": "juices",
    "emoji": "🧃",
    "image": "/media/items/175.jpg"
  },
  {
    "id": 176,
    "name": "Sweet Yogurt Lassi",
    "price": 40,
    "category": "lassi",
    "emoji": "🥛",
    "image": "/media/items/176.jpg"
  },
  {
    "id": 177,
    "name": "Dry Fruit Lassi",
    "price": 55,
    "category": "lassi",
    "emoji": "🥛",
    "image": "/media/items/177.jpg"
  },
  {
    "id": 178,
    "name": "Banana Milkshake",
    "price": 65,
    "category": "milkshakes",
    "emoji": "🥤",
    "image": "/media/items/178.jpg"
  },
  {
    "id": 179,
    "name": "Mango Milkshake",
    "price": 65,
    "category": "milkshakes",
    "emoji": "🥤",
    "image": "/media/items/179.jpg"
  },
  {
    "id": 180,
    "name": "Pineapple Milkshake",
    "price": 75,
    "category": "milkshakes",
    "emoji": "🥤",
    "image": "/media/items/180.jpg"
  },
  {
    "id": 181,
    "name": "Oreo Milkshake",
    "price": 85,
    "category": "milkshakes",
    "emoji": "🥤",
    "image": "/media/items/181.jpg"
  },
  {
    "id": 182,
    "name": "KitKat Milkshake",
    "price": 85,
    "category": "milkshakes",
    "emoji": "🥤",
    "image": "/media/items/182.jpg"
  },
  {
    "id": 183,
    "name": "Vanilla Milkshake",
    "price": 80,
    "category": "milkshakes",
    "emoji": "🥤",
    "image": "/media/items/183.jpg"
  },
  {
    "id": 184,
    "name": "Dairy Milk Milkshake",
    "price": 85,
    "category": "milkshakes",
    "emoji": "🥤",
    "image": "/media/items/184.jpg"
  },
  {
    "id": 185,
    "name": "Butterscotch Milkshake",
    "price": 85,
    "category": "milkshakes",
    "emoji": "🥤",
    "image": "/media/items/185.jpg"
  },
  {
    "id": 186,
    "name": "Cold Coffee",
    "price": 95,
    "category": "milkshakes",
    "emoji": "🥤",
    "image": "/media/items/186.jpg"
  },
  {
    "id": 187,
    "name": "Strawberry Milkshake",
    "price": 95,
    "category": "milkshakes",
    "emoji": "🥤",
    "image": "/media/items/187.jpg"
  },
  {
    "id": 188,
    "name": "Fresh Lime Soda",
    "price": 45,
    "category": "mocktails",
    "emoji": "🍹",
    "image": "/media/items/188.jpg"
  },
  {
    "id": 189,
    "name": "Blue Lagoon",
    "price": 60,
    "category": "mocktails",
    "emoji": "🍹",
    "image": "/media/items/189.jpg"
  },
  {
    "id": 190,
    "name": "Orange Mojito",
    "price": 55,
    "category": "mocktails",
    "emoji": "🍹",
    "image": "/media/items/190.jpg"
  },
  {
    "id": 191,
    "name": "Lime Mint Mojito",
    "price": 50,
    "category": "mocktails",
    "emoji": "🍹",
    "image": "/media/items/191.jpg"
  },
  {
    "id": 192,
    "name": "Masala Soda",
    "price": 55,
    "category": "mocktails",
    "emoji": "🍹",
    "image": "/media/items/192.jpg"
  },
  {
    "id": 193,
    "name": "Strawberry Mojito",
    "price": 55,
    "category": "mocktails",
    "emoji": "🍹",
    "image": "/media/items/193.jpg"
  },
  {
    "id": 194,
    "name": "Kala Khatta Mojito",
    "price": 60,
    "category": "mocktails",
    "emoji": "🍹",
    "image": "/media/items/194.jpg"
  },
  {
    "id": 195,
    "name": "Green Apple Mojito",
    "price": 55,
    "category": "mocktails",
    "emoji": "🍹",
    "image": "/media/items/195.jpg"
  },
  {
    "id": 196,
    "name": "Three Layer Mocktail",
    "price": 95,
    "category": "mocktails",
    "emoji": "🍹",
    "image": "/media/items/196.jpg"
  },
  {
    "id": 197,
    "name": "Virgin Mojito",
    "price": 55,
    "category": "mocktails",
    "emoji": "🍹",
    "image": "/media/items/197.jpg"
  },
  {
    "id": 198,
    "name": "Water 1 Litre",
    "price": 20,
    "category": "beverages",
    "emoji": "💧",
    "image": "/media/items/198.jpg"
  },
  {
    "id": 199,
    "name": "Water 500ml",
    "price": 10,
    "category": "beverages",
    "emoji": "💧",
    "image": "/media/items/199.jpg"
  },
  {
    "id": 200,
    "name": "Thums Up Glass",
    "price": 25,
    "category": "beverages",
    "emoji": "💧",
    "image": "/media/items/200.jpg"
  },
  {
    "id": 201,
    "name": "Sprite Glass",
    "price": 25,
    "category": "beverages",
    "emoji": "💧",
    "image": "/media/items/201.jpg"
  },
  {
    "id": 202,
    "name": "Masala Cold Drink",
    "price": 35,
    "category": "beverages",
    "emoji": "💧",
    "image": "/media/items/202.jpg"
  }
];

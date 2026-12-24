// OnO Intelligence: lists shared by the server and the website (plain constants only, no imports).
export const CATEGORIES = {
  Finance: ['Personal finance', 'Mutual funds', 'Tax', 'Credit cards', 'Insurance'], Trading: ['Stock market', 'Options', 'IPO', 'Crypto'],
  Education: ['Exam prep', 'Careers', 'Skills', 'English speaking', 'Government schemes'], 'Real estate': ['Home buying', 'Property tours', 'Property investment'],
  Business: ['Startups', 'Marketing', 'Small business', 'Motivation'], FMCG: ['Home care', 'Snacks', 'Daily essentials'],
  Beauty: ['Skincare', 'Makeup', 'Haircare'], Fashion: ['Ethnic wear', 'Streetwear', 'Budget style'], Food: ['Home cooking', 'Street food', 'Restaurants'],
  Fitness: ['Gym', 'Yoga', 'Weight loss', 'Nutrition'], Health: ['Doctors', 'Wellness', 'Ayurveda'], Tech: ['Phones', 'Gadgets', 'AI tools', 'Coding'],
  Travel: ['India travel', 'Budget trips', 'Hotels'], Parenting: ['Newborn', 'Kids learning'], Automobile: ['Cars', 'Bikes', 'EV'],
  Comedy: ['Sketches', 'Stand-up'], Entertainment: ['Music', 'Dance', 'Acting'], Sports: ['Cricket', 'Football', 'Kabaddi'], Gaming: ['Mobile gaming', 'Streaming'],
  Lifestyle: ['Daily life', 'Home decor', 'Spiritual', 'Art and craft'],
};
export const LANGUAGES = ['Hindi', 'English', 'Hinglish', 'Marathi', 'Gujarati', 'Tamil', 'Telugu', 'Bengali', 'Kannada', 'Malayalam', 'Punjabi', 'Odia', 'Assamese'];
// Tier 1 and 2 = the government HRA city classes X and Y (main ones). Any other Indian city or town = tier 3.
export const TIER1 = ['Mumbai', 'Delhi', 'Bengaluru', 'Hyderabad', 'Pune', 'Ahmedabad', 'Kolkata', 'Chennai'];
export const TIER2 = ['Agra', 'Ajmer', 'Aligarh', 'Amravati', 'Amritsar', 'Asansol', 'Aurangabad', 'Bareilly', 'Belagavi', 'Bhavnagar', 'Bhilai', 'Bhopal', 'Bhubaneswar', 'Bikaner', 'Chandigarh', 'Coimbatore', 'Cuttack', 'Dehradun', 'Dhanbad', 'Durgapur', 'Erode', 'Faridabad', 'Ghaziabad', 'Gorakhpur', 'Gurugram', 'Guwahati', 'Gwalior', 'Hubballi', 'Indore', 'Jabalpur', 'Jaipur', 'Jalandhar', 'Jammu', 'Jamnagar', 'Jamshedpur', 'Jhansi', 'Jodhpur', 'Kannur', 'Kanpur', 'Kochi', 'Kolhapur', 'Kollam', 'Kota', 'Kozhikode', 'Lucknow', 'Ludhiana', 'Madurai', 'Malappuram', 'Mangaluru', 'Meerut', 'Moradabad', 'Mysuru', 'Nagpur', 'Nashik', 'Nellore', 'Noida', 'Patna', 'Prayagraj', 'Puducherry', 'Raipur', 'Rajkot', 'Ranchi', 'Rourkela', 'Salem', 'Sangli', 'Siliguri', 'Solapur', 'Srinagar', 'Surat', 'Thiruvananthapuram', 'Thrissur', 'Tiruchirappalli', 'Tiruppur', 'Ujjain', 'Vadodara', 'Varanasi', 'Vijayawada', 'Visakhapatnam', 'Warangal'];
const ALIAS = { bangalore: 'Bengaluru', bombay: 'Mumbai', 'new delhi': 'Delhi', 'delhi ncr': 'Delhi', ncr: 'Delhi', gurgaon: 'Gurugram', calcutta: 'Kolkata', madras: 'Chennai', baroda: 'Vadodara', mysore: 'Mysuru', mangalore: 'Mangaluru', cochin: 'Kochi', trivandrum: 'Thiruvananthapuram', calicut: 'Kozhikode', vizag: 'Visakhapatnam', allahabad: 'Prayagraj', banaras: 'Varanasi', trichy: 'Tiruchirappalli', hubli: 'Hubballi', belgaum: 'Belagavi', 'greater noida': 'Noida', 'navi mumbai': 'Mumbai', thane: 'Mumbai', 'chhatrapati sambhajinagar': 'Aurangabad', pondicherry: 'Puducherry' };
export const cityName = (s) => { const t = String(s || '').split(',')[0].trim(); if (!t) return ''; const k = t.toLowerCase(); return ALIAS[k] || [...TIER1, ...TIER2].find((c) => c.toLowerCase() === k) || t.replace(/\b\w/g, (m) => m.toUpperCase()).slice(0, 40); };
export const cityTier = (c) => (!c ? null : TIER1.includes(c) ? 1 : TIER2.includes(c) ? 2 : 3);
export const CITY_ALIASES = ALIAS;

// Rupees per view, by category. STARTING values: OnO changes them in Admin > OnO Intelligence > Rates.
export const CPV = { Finance: 0.9, Trading: 1, Education: 0.55, 'Real estate': 1.1, Business: 0.8, FMCG: 0.45, Beauty: 0.6, Fashion: 0.55, Food: 0.45, Fitness: 0.55, Health: 0.7, Tech: 0.7, Travel: 0.6, Parenting: 0.6, Automobile: 0.7, Comedy: 0.3, Entertainment: 0.3, Sports: 0.4, Gaming: 0.35, Lifestyle: 0.5 };

export const SCORE_PARTS = [
  { key: 'authenticity', label: 'Authenticity', weight: 25, about: 'What public signs say about how real the audience is' },
  { key: 'performance', label: 'Performance', weight: 20, about: 'Views for their size, against the same category' },
  { key: 'engagement', label: 'Engagement', weight: 15, about: 'Likes and comments, against creators of similar size' },
  { key: 'efficiency', label: 'Efficiency', weight: 15, about: 'Likes and comments for every rupee of the estimated rate' },
  { key: 'relevance', label: 'Relevance', weight: 10, about: 'Depends on your brief. Smart search shows how well each creator fits it' },
  { key: 'reliability', label: 'Reliability', weight: 10, about: 'Comes from past campaigns run by OnO' },
  { key: 'feedback', label: 'Brand feedback', weight: 5, about: 'Comes from brands that worked with the creator' },
];
// An FMCG brand books these. Nobody calls themselves an "FMCG creator", so the FMCG filter shows all of them.
export const FMCG_ALSO = ['FMCG', 'Food', 'Beauty', 'Parenting', 'Lifestyle'];
export const RATE_FORMATS = ['Reel', 'Story', 'Static post', 'YouTube video', 'YouTube Short', 'Package'];
export const LEAD_STAGES = ['New', 'Contacted', 'Quote sent', 'Won', 'Lost'];

// Products a brand may write in its brief ("my paneer brand"). The word ranks creators who posted about it first,
// and picks the category and subcategory. Hindi spellings count too.
// a regular expression for Postgres (~*): whole words for English, the plain word for Hindi
// a product not in the list ("my chicken brand") is one word: letters only, English or Hindi
const oneWord = (k) => (/^([a-z]{3,20}|[\u0900-\u097f]{2,20})$/.test(k) ? { words: [k] } : null);
const esc = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const productRe = (key) => { const p = PRODUCTS[key] || oneWord(String(key || '').toLowerCase()); return p ? `(${p.words.map((w) => (/^[a-z0-9 &-]+$/.test(w) ? `\\m${esc(w)}\\M` : esc(w))).join('|')})` : null; };
// several topics at once ("AI", "online course", "ऑनलाइन कोर्स"): any of them counts.
export const topicsRe = (list) => {
  const parts = [...new Set((list || []).map((t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}\p{M} &+.#-]/gu, ' ').replace(/\s+/g, ' ').trim()).filter((t) => t.length >= 2 && t.length <= 30))].slice(0, 12)
    .map((t) => (/^[a-z0-9 &+.#-]+$/.test(t) ? `\\m${esc(t)}\\M` : esc(t))); // the AI's own words only: product lists add loose words like "course"
  return parts.length ? `(${parts.join('|')})` : null;
};
// the product a brief is about: the longest word found wins ("ice cream" over "cream", "credit card" over "card")
export function findProduct(text) {
  const t = ` ${String(text || '').toLowerCase()} `;
  let best = null, len = 0;
  for (const [k, p] of Object.entries(PRODUCTS)) for (const w of p.words) {
    if (w.length <= len) continue;
    const hit = /^[a-z0-9 &-]+$/.test(w) ? new RegExp(`(^|[^a-z0-9])${esc(w)}($|[^a-z0-9])`).test(t) : t.includes(w);
    if (hit) { best = k; len = w.length; }
  }
  return best;
}
export const PRODUCTS = {
  "credit card": { words: ["credit card", "credit cards", "क्रेडिट कार्ड"], category: 'Finance', sub: 'Credit cards' },
  "mutual fund": { words: ["mutual fund", "mutual funds", "sip", "म्यूचुअल फंड", "एसआईपी"], category: 'Finance', sub: 'Mutual funds' },
  "insurance": { words: ["insurance", "term plan", "term insurance", "health insurance", "life insurance", "car insurance", "bima", "बीमा", "इंश्योरेंस"], category: 'Finance', sub: 'Insurance' },
  "loan": { words: ["loan", "loans", "personal loan", "home loan", "gold loan", "business loan", "emi", "लोन"], category: 'Finance', sub: 'Personal finance' },
  "tax": { words: ["income tax", "itr", "tax filing", "gst", "ca services", "टैक्स"], category: 'Finance', sub: 'Tax' },
  "bank account": { words: ["bank account", "savings account", "zero balance account", "neo bank", "bank", "बैंक"], category: 'Finance', sub: 'Personal finance' },
  "fixed deposit": { words: ["fixed deposit", "fd", "एफडी"], category: 'Finance', sub: 'Personal finance' },
  "digital gold": { words: ["digital gold", "gold investment", "gold coin"], category: 'Finance', sub: 'Personal finance' },
  "payments app": { words: ["upi", "upi app", "payment app", "payments app", "पेमेंट ऐप"], category: 'Finance', sub: 'Personal finance' },
  "finance app": { words: ["fintech", "finance app", "investment app", "money app", "wealth app", "investment platform"], category: 'Finance', sub: 'Personal finance' },
  "pension": { words: ["nps", "pension", "retirement plan"], category: 'Finance', sub: 'Personal finance' },
  "trading app": { words: ["trading app", "demat", "demat account", "broker", "brokerage", "stock broking", "डीमैट"], category: 'Trading', sub: 'Stock market' },
  "trading course": { words: ["stock market course", "trading course", "share market course", "trading academy", "शेयर मार्केट कोर्स"], category: 'Trading', sub: 'Stock market' },
  "options trading": { words: ["options", "option trading", "f&o", "f&o course", "options course", "futures and options"], category: 'Trading', sub: 'Options' },
  "ipo": { words: ["ipo", "आईपीओ"], category: 'Trading', sub: 'IPO' },
  "crypto": { words: ["crypto", "bitcoin", "crypto exchange", "crypto app", "web3", "क्रिप्टो"], category: 'Trading', sub: 'Crypto' },
  "forex": { words: ["forex"], category: 'Trading', sub: 'Stock market' },
  "online course": { words: ["online course", "online courses", "course", "courses", "कोर्स"], category: 'Education', sub: 'Skills' },
  "coaching": { words: ["coaching", "coaching institute", "coaching centre", "test series", "कोचिंग"], category: 'Education', sub: 'Exam prep' },
  "upsc": { words: ["upsc", "ias", "civil services", "यूपीएससी"], category: 'Education', sub: 'Exam prep' },
  "neet jee": { words: ["neet", "jee", "iit jee", "नीट"], category: 'Education', sub: 'Exam prep' },
  "government exams": { words: ["ssc", "bank exam", "railway exam", "sarkari exam", "sarkari naukri", "सरकारी नौकरी", "सरकारी परीक्षा"], category: 'Education', sub: 'Government schemes' },
  "learning app": { words: ["edtech", "learning app", "study app", "education app"], category: 'Education', sub: 'Skills' },
  "english speaking": { words: ["english speaking", "spoken english", "ielts", "english course", "इंग्लिश स्पीकिंग"], category: 'Education', sub: 'English speaking' },
  "study abroad": { words: ["study abroad", "abroad studies", "visa consultant", "overseas education"], category: 'Education', sub: 'Careers' },
  "coding course": { words: ["coding course", "coding bootcamp", "data science course", "ai course", "digital marketing course"], category: 'Education', sub: 'Skills' },
  "school": { words: ["school", "college", "university", "admission", "admissions", "एडमिशन", "स्कूल", "कॉलेज"], category: 'Education', sub: 'Careers' },
  "jobs": { words: ["job portal", "jobs app", "hiring app", "naukri", "नौकरी"], category: 'Education', sub: 'Careers' },
  "flats": { words: ["flats", "flat", "apartment", "apartments", "1bhk", "2bhk", "3bhk", "new launch project", "फ्लैट"], category: 'Real estate', sub: 'Home buying' },
  "plots": { words: ["plot", "plots", "land", "farm land", "प्लॉट", "जमीन"], category: 'Real estate', sub: 'Property investment' },
  "villa": { words: ["villa", "villas", "farmhouse", "row house"], category: 'Real estate', sub: 'Home buying' },
  "commercial property": { words: ["office space", "commercial property", "shop for sale", "retail space"], category: 'Real estate', sub: 'Property investment' },
  "co-living": { words: ["rental", "pg", "co-living", "coliving", "hostel"], category: 'Real estate', sub: 'Home buying' },
  "interiors": { words: ["interior", "interiors", "interior design", "modular kitchen", "wardrobe", "इंटीरियर"], category: 'Lifestyle', sub: 'Home decor' },
  "startup": { words: ["startup", "start-up", "new business", "स्टार्टअप"], category: 'Business', sub: 'Startups' },
  "business software": { words: ["saas", "crm", "erp", "billing software", "accounting software", "business software"], category: 'Business', sub: 'Small business' },
  "marketing agency": { words: ["marketing agency", "digital marketing", "ad agency", "branding agency", "seo services"], category: 'Business', sub: 'Marketing' },
  "franchise": { words: ["franchise", "फ्रेंचाइजी", "फ्रेंचाइज़ी"], category: 'Business', sub: 'Small business' },
  "wholesale": { words: ["b2b", "wholesale", "manufacturer", "manufacturing", "factory", "होलसेल"], category: 'Business', sub: 'Small business' },
  "online store": { words: ["d2c", "ecommerce", "e-commerce", "online store", "shopify", "seller"], category: 'Business', sub: 'Small business' },
  "coworking": { words: ["coworking", "co-working"], category: 'Business', sub: 'Startups' },
  "business coaching": { words: ["business coaching", "business course", "mentorship"], category: 'Business', sub: 'Motivation' },
  "home care": { words: ["detergent", "washing powder", "dishwash", "floor cleaner", "toilet cleaner", "soap", "handwash", "साबुन"], category: 'FMCG', sub: 'Home care' },
  "snacks": { words: ["namkeen", "नमकीन", "chips", "bhujia", "snacks", "biscuit", "biscuits", "cookies", "बिस्कुट"], category: 'FMCG', sub: 'Snacks' },
  "drinks": { words: ["mineral water", "packaged water", "soft drink", "cold drink", "energy drink", "soda"], category: 'FMCG', sub: 'Daily essentials' },
  "daily essentials": { words: ["toothpaste", "sanitary pads", "sanitary pad", "tissue", "grocery", "groceries", "kirana", "किराना"], category: 'FMCG', sub: 'Daily essentials' },
  "sunscreen": { words: ["sunscreen", "spf", "sun screen"], category: 'Beauty', sub: 'Skincare' },
  "skincare": { words: ["serum", "face serum", "moisturiser", "moisturizer", "face wash", "facewash", "face cream", "skincare", "skin care", "स्किन केयर"], category: 'Beauty', sub: 'Skincare' },
  "makeup": { words: ["lipstick", "makeup", "make up", "foundation", "kajal", "eyeliner", "nail paint", "मेकअप"], category: 'Beauty', sub: 'Makeup' },
  "haircare": { words: ["shampoo", "hair oil", "conditioner", "hair serum", "hair growth", "hair fall", "बालों का तेल"], category: 'Beauty', sub: 'Haircare' },
  "perfume": { words: ["perfume", "deo", "deodorant", "attar", "इत्र"], category: 'Beauty', sub: '' },
  "salon": { words: ["salon", "parlour", "parlor", "spa"], category: 'Beauty', sub: '' },
  "saree": { words: ["saree", "sarees", "sari", "lehenga", "साड़ी", "लहंगा"], category: 'Fashion', sub: 'Ethnic wear' },
  "kurti": { words: ["kurti", "kurtis", "kurta", "salwar suit", "ethnic wear", "कुर्ती"], category: 'Fashion', sub: 'Ethnic wear' },
  "jewellery": { words: ["jewellery", "jewelry", "earrings", "necklace", "gold jewellery", "silver jewellery", "ज्वेलरी", "गहने"], category: 'Fashion', sub: 'Ethnic wear' },
  "shoes": { words: ["shoes", "sneakers", "footwear", "sandals", "heels", "जूते", "चप्पल"], category: 'Fashion', sub: 'Streetwear' },
  "streetwear": { words: ["t-shirt", "t-shirts", "tshirt", "hoodie", "hoodies", "streetwear", "oversized tees"], category: 'Fashion', sub: 'Streetwear' },
  "watches": { words: ["watches", "wristwatch", "घड़ी"], category: 'Fashion', sub: '' },
  "bags": { words: ["handbag", "handbags", "backpack", "tote bag"], category: 'Fashion', sub: '' },
  "clothing": { words: ["clothing", "clothes", "apparel", "kapde", "कपड़े", "dress", "dresses"], category: 'Fashion', sub: 'Budget style' },
  "eyewear": { words: ["sunglasses", "eyewear", "spectacles", "चश्मा"], category: 'Fashion', sub: '' },
  "paneer": { words: ["paneer", "पनीर", "cottage cheese"], category: 'Food', sub: 'Home cooking' },
  "ghee": { words: ["ghee", "घी"], category: 'Food', sub: 'Home cooking' },
  "dahi": { words: ["dahi", "curd", "yogurt", "yoghurt", "दही"], category: 'Food', sub: 'Home cooking' },
  "milk": { words: ["milk", "doodh", "dairy", "दूध", "डेयरी"], category: 'Food', sub: 'Home cooking' },
  "butter": { words: ["butter", "makhan", "मक्खन"], category: 'Food', sub: 'Home cooking' },
  "cheese": { words: ["cheese", "चीज़"], category: 'Food', sub: 'Home cooking' },
  "atta": { words: ["atta", "flour", "आटा"], category: 'Food', sub: 'Home cooking' },
  "masala": { words: ["masala", "spices", "spice", "मसाला", "मसाले"], category: 'Food', sub: 'Home cooking' },
  "cooking oil": { words: ["cooking oil", "mustard oil", "sarson ka tel", "olive oil", "सरसों का तेल"], category: 'Food', sub: 'Home cooking' },
  "rice": { words: ["basmati", "rice", "चावल"], category: 'Food', sub: 'Home cooking' },
  "dal": { words: ["dal", "pulses", "दाल"], category: 'Food', sub: 'Home cooking' },
  "pickle": { words: ["pickle", "achar", "अचार"], category: 'Food', sub: 'Home cooking' },
  "sauce": { words: ["sauce", "ketchup", "mayonnaise", "jam", "spread"], category: 'Food', sub: 'Home cooking' },
  "chicken": { words: ["chicken", "चिकन"], category: 'Food', sub: '' },
  "egg": { words: ["egg", "eggs", "अंडा", "अंडे"], category: 'Food', sub: '' },
  "mutton": { words: ["mutton", "मटन"], category: 'Food', sub: '' },
  "fish": { words: ["fish", "seafood", "prawns", "मछली"], category: 'Food', sub: '' },
  "meat": { words: ["meat", "non veg", "nonveg", "frozen meat"], category: 'Food', sub: '' },
  "chai": { words: ["chai", "tea", "चाय"], category: 'Food', sub: '' },
  "coffee": { words: ["coffee", "cold coffee", "कॉफी"], category: 'Food', sub: '' },
  "sweets": { words: ["mithai", "sweets", "मिठाई", "laddu"], category: 'Food', sub: '' },
  "chocolate": { words: ["chocolate", "chocolates", "चॉकलेट"], category: 'Food', sub: '' },
  "honey": { words: ["honey", "शहद"], category: 'Food', sub: '' },
  "dry fruits": { words: ["dry fruits", "dryfruits", "makhana", "almonds", "cashew", "मखाना"], category: 'Food', sub: '' },
  "oats": { words: ["oats", "muesli", "cereal", "granola", "peanut butter"], category: 'Food', sub: '' },
  "juice": { words: ["juice", "juices", "जूस"], category: 'Food', sub: '' },
  "ice cream": { words: ["ice cream", "icecream", "kulfi", "आइसक्रीम", "कुल्फी"], category: 'Food', sub: '' },
  "biryani": { words: ["biryani", "बिरयानी"], category: 'Food', sub: '' },
  "pizza": { words: ["pizza", "burger", "पिज़्ज़ा"], category: 'Food', sub: '' },
  "noodles": { words: ["noodles", "maggi", "pasta"], category: 'Food', sub: '' },
  "bakery": { words: ["bakery", "cake", "cakes", "केक", "bread"], category: 'Food', sub: '' },
  "restaurant": { words: ["restaurant", "cafe", "cloud kitchen", "dhaba", "रेस्टोरेंट", "कैफे"], category: 'Food', sub: 'Restaurants' },
  "food delivery": { words: ["food delivery", "delivery app", "tiffin service"], category: 'Food', sub: 'Restaurants' },
  "street food": { words: ["street food", "chaat", "momos", "pani puri", "पानी पुरी"], category: 'Food', sub: 'Street food' },
  "protein": { words: ["protein", "whey", "supplement", "supplements", "creatine", "प्रोटीन"], category: 'Fitness', sub: 'Nutrition' },
  "gym": { words: ["gym", "gym equipment", "dumbbell", "treadmill", "जिम"], category: 'Fitness', sub: 'Gym' },
  "yoga": { words: ["yoga", "योग"], category: 'Fitness', sub: 'Yoga' },
  "weight loss": { words: ["weight loss", "diet plan", "fat loss", "वजन कम"], category: 'Fitness', sub: 'Weight loss' },
  "fitness app": { words: ["fitness app", "workout app", "fitness tracker"], category: 'Fitness', sub: 'Gym' },
  "activewear": { words: ["activewear", "sportswear", "gym wear"], category: 'Fitness', sub: 'Gym' },
  "hospital": { words: ["hospital", "clinic", "doctor consultation", "अस्पताल"], category: 'Health', sub: 'Doctors' },
  "pharmacy": { words: ["pharmacy", "medicine", "medicines", "online pharmacy", "दवाई", "दवा"], category: 'Health', sub: 'Doctors' },
  "ayurveda": { words: ["ayurveda", "ayurvedic", "herbal", "आयुर्वेद", "आयुर्वेदिक"], category: 'Health', sub: 'Ayurveda' },
  "mental health": { words: ["mental health", "therapy", "therapist", "meditation app", "counselling"], category: 'Health', sub: 'Wellness' },
  "lab test": { words: ["lab test", "diagnostic", "health checkup", "blood test"], category: 'Health', sub: 'Doctors' },
  "dental": { words: ["dental", "dentist", "teeth whitening"], category: 'Health', sub: 'Doctors' },
  "eye care": { words: ["eye care", "contact lens", "lasik"], category: 'Health', sub: 'Doctors' },
  "smartphone": { words: ["smartphone", "smartphones", "mobile phone", "mobile phones", "मोबाइल फोन"], category: 'Tech', sub: 'Phones' },
  "gadgets": { words: ["earbuds", "headphones", "speaker", "smartwatch", "smart watch", "power bank", "gadget", "gadgets"], category: 'Tech', sub: 'Gadgets' },
  "laptop": { words: ["laptop", "laptops", "computer", "tablet"], category: 'Tech', sub: 'Gadgets' },
  "ai tool": { words: ["ai tool", "ai tools", "ai app", "ai software", "chatbot"], category: 'Tech', sub: 'AI tools' },
  "software": { words: ["software", "app development", "website development", "developer tool", "saas app"], category: 'Tech', sub: 'Coding' },
  "electronics": { words: ["television", "smart tv", "fridge", "washing machine", "electronics", "इलेक्ट्रॉनिक्स"], category: 'Tech', sub: 'Gadgets' },
  "camera": { words: ["camera", "dslr", "action camera"], category: 'Tech', sub: 'Gadgets' },
  "hotel": { words: ["hotel", "hotels", "resort", "resorts", "homestay", "होटल"], category: 'Travel', sub: 'Hotels' },
  "travel agency": { words: ["travel agency", "tour package", "tour packages", "holiday package", "trip", "trips", "यात्रा"], category: 'Travel', sub: 'India travel' },
  "flights": { words: ["flight", "flights", "airline", "bus booking", "train booking", "travel app"], category: 'Travel', sub: 'Budget trips' },
  "luggage": { words: ["luggage", "suitcase", "trolley bag"], category: 'Travel', sub: '' },
  "baby products": { words: ["diaper", "diapers", "baby products", "baby food", "baby lotion", "baby care"], category: 'Parenting', sub: 'Newborn' },
  "toys": { words: ["toys", "toy", "kids learning", "abacus", "खिलौने"], category: 'Parenting', sub: 'Kids learning' },
  "kids school": { words: ["preschool", "play school", "kids app", "kids course"], category: 'Parenting', sub: 'Kids learning' },
  "car": { words: ["car", "cars", "suv", "कार", "गाड़ी"], category: 'Automobile', sub: 'Cars' },
  "bike": { words: ["bike", "bikes", "motorcycle", "scooter", "बाइक"], category: 'Automobile', sub: 'Bikes' },
  "ev": { words: ["electric scooter", "electric car", "electric vehicle", "ev"], category: 'Automobile', sub: 'EV' },
  "car accessories": { words: ["car accessories", "tyre", "tyres", "helmet", "engine oil"], category: 'Automobile', sub: 'Cars' },
  "car service": { words: ["car wash", "car service", "detailing"], category: 'Automobile', sub: 'Cars' },
  "movie": { words: ["movie", "film", "web series", "ott", "फिल्म"], category: 'Entertainment', sub: 'Acting' },
  "music": { words: ["song", "music album", "music launch", "गाना"], category: 'Entertainment', sub: 'Music' },
  "event": { words: ["concert", "event", "festival"], category: 'Entertainment', sub: '' },
  "cricket": { words: ["cricket", "cricket bat", "cricket academy", "क्रिकेट"], category: 'Sports', sub: 'Cricket' },
  "football": { words: ["football", "फुटबॉल"], category: 'Sports', sub: 'Football' },
  "fantasy app": { words: ["fantasy app", "fantasy cricket", "dream11"], category: 'Sports', sub: 'Cricket' },
  "game": { words: ["mobile game", "mobile games", "gaming app", "esports", "गेम"], category: 'Gaming', sub: 'Mobile gaming' },
  "gaming gear": { words: ["gaming laptop", "gaming chair", "controller", "gaming mouse"], category: 'Gaming', sub: 'Streaming' },
  "home decor": { words: ["home decor", "furniture", "sofa", "bedsheet", "bedsheets", "curtains", "decor", "फर्नीचर"], category: 'Lifestyle', sub: 'Home decor' },
  "kitchenware": { words: ["kitchenware", "cookware", "mixer grinder", "pressure cooker", "utensils", "बर्तन"], category: 'Lifestyle', sub: 'Home decor' },
  "spiritual": { words: ["puja", "pooja", "astrology", "jyotish", "agarbatti", "ज्योतिष", "पूजा", "अगरबत्ती"], category: 'Lifestyle', sub: 'Spiritual' },
  "art": { words: ["art supplies", "handmade", "craft", "painting"], category: 'Lifestyle', sub: 'Art and craft' },
  "wedding": { words: ["wedding", "shaadi", "matrimony", "शादी"], category: 'Lifestyle', sub: 'Daily life' },
  "dating app": { words: ["dating app"], category: 'Lifestyle', sub: 'Daily life' },
  "pet care": { words: ["pet food", "pet care", "dog food", "cat food"], category: 'Lifestyle', sub: 'Daily life' },
  "gifts": { words: ["gifts", "gift hamper", "hampers"], category: 'Lifestyle', sub: '' },
};

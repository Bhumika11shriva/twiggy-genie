// Every safety rule is plain code. The LLM can ask; only these functions decide.

export const ALLERGENS = ['peanut', 'gluten', 'tree_nut', 'dairy', 'soy', 'shellfish', 'egg'];
export const DIETS = ['nonveg', 'eggetarian', 'veg', 'jain']; // loosest -> strictest

const SYNONYMS = {
  peanut: ['peanut', 'peanuts', 'groundnut', 'groundnuts', 'moongfali'],
  gluten: ['gluten', 'wheat'],
  tree_nut: ['tree_nut', 'tree nut', 'tree nuts', 'tree-nut', 'nuts', 'cashew', 'cashews', 'almond', 'almonds'],
  dairy: ['dairy', 'milk', 'lactose'],
  soy: ['soy', 'soya'],
  shellfish: ['shellfish', 'prawn', 'prawns', 'shrimp', 'crab'],
  egg: ['egg', 'eggs'],
};

export function normalizeAllergen(value) {
  const v = String(value).trim().toLowerCase();
  return ALLERGENS.find((a) => a === v || SYNONYMS[a].includes(v)) || null;
}

export class AppError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/** An unknown allergen is rejected, never silently dropped. */
export function parseAllergens(list = []) {
  return [...new Set(list.map((a) => {
    const n = normalizeAllergen(a);
    if (!n) throw new AppError('UNKNOWN_ALLERGEN', `Unknown allergen "${a}". Known: ${ALLERGENS.join(', ')}`);
    return n;
  }))];
}

export const stricterDiet = (a, b) => (DIETS.indexOf(b) > DIETS.indexOf(a) ? b : a);

/** Request constraints can only tighten the profile, never loosen it. */
export function effectiveRules(user, c = {}) {
  return {
    diet: c.diet ? stricterDiet(user.diet, c.diet) : user.diet,
    allergens: [...new Set([...user.allergens, ...parseAllergens(c.exclude_allergens)])],
  };
}

export function dishViolations(dish, { diet, allergens }) {
  const out = [];
  if (diet === 'veg' && dish.veg_type !== 'veg') out.push('DIET');
  if (diet === 'jain' && !(dish.veg_type === 'veg' && dish.jain_friendly)) out.push('DIET');
  if (diet === 'eggetarian' && dish.veg_type === 'nonveg') out.push('DIET');
  const present = new Set(dish.allergens);
  if (dish.veg_type === 'egg') present.add('egg');
  for (const a of allergens) if (present.has(a)) out.push(`ALLERGEN:${a}`);
  return out;
}

// Reads hard limits out of what the user typed, so they are enforced in code
// even if the LLM forgets them.
const WORDS = {
  peanut: 'peanuts?|groundnuts?|moongfali',
  gluten: 'gluten|wheat',
  tree_nut: 'tree[ -]?nuts?|nuts|cashews?|almonds?',
  dairy: 'dairy|milk|lactose',
  soy: 'soya?',
  shellfish: 'shellfish|prawns?|shrimps?|crab',
  egg: 'eggs?',
};
const ANY = Object.values(WORDS).join('|');

export function extractConstraints(text, previous = {}) {
  const t = text.toLowerCase();
  const found = Object.entries(WORDS).filter(([, w]) => [
    `\\b(?:no|without|avoid|bina|allergic to|allergy to)\\s+(?:any\\s+)?(?:(?:${ANY})\\s*(?:,|and|or|&)\\s*)*(?:${w})\\b`,
    `\\b(?:${w})[ -](?:free|allergy)\\b`,
  ].some((p) => new RegExp(p).test(t))).map(([a]) => a);

  const next = { ...previous };
  const allergens = [...new Set([...(previous.exclude_allergens || []), ...found])];
  if (allergens.length) next.exclude_allergens = allergens;

  if (/\bjain\b/.test(t)) next.diet = 'jain';
  else if (next.diet !== 'jain' && !/non[ -]?veg/.test(t) && /\b(vegetarian|veg)\b/.test(t)) next.diet = 'veg';

  const notTime = '(?!\\d|\\s*(?:min|minute|hour))';
  const money = t.match(new RegExp(`(?:under|below|within|less than|upto|up to|max|budget(?: of| is)?)\\s*(?:₹|rs\\.?|inr)?\\s*(\\d{2,6})${notTime}`))
    || t.match(/(?:₹|rs\.?)?\s*(\d{2,6})\s*(?:ke andar|se kam|tak)\b/);
  if (money) next.max_total = Number(money[1]);

  const eta = t.match(/(?:in|within|under|less than)\s*(\d{1,3})\s*(?:min|minutes)\b/);
  if (eta) next.max_eta = Number(eta[1]);
  return next;
}

const YES = /^\s*(?:(?:yes|yep|yeah|y|haan|han|ha|ok|okay|sure|confirm(?:ed)?)(?:[ ,]+(?:please|confirm(?: it)?|place(?: it| (?:the|my) order)?|order(?: it)?|go ahead|kar do|karo))*|place (?:it|the order|my order)|go ahead|order kar do)\s*[.!]*\s*$/i;

/** Only a message that is nothing but approval counts. "yes but make it two" does not. */
export const isExplicitYes = (text) => YES.test(text);

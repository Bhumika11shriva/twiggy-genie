import { createHash, randomUUID } from 'node:crypto';
import { query, tx } from './db.js';
import { config } from './config.js';
import { AppError, dishViolations, effectiveRules } from './guardrails.js';

export const STATUSES = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
const MIN_PER_KM = 3; // about 20 km/h in city traffic

// The user's address is not geocoded: we use the centre of their city's restaurants.
const centres = new Map();
async function cityCentre(city) {
  if (!centres.has(city)) {
    const [c] = await query('SELECT avg(lat)::float AS lat, avg(lng)::float AS lng FROM restaurants WHERE city=$1', [city]);
    centres.set(city, c);
  }
  return centres.get(city);
}

export function distanceKm(a, b) {
  const rad = (d) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2
    + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

export const etaMinutes = (prep, from, to) => Math.round(prep + distanceKm(from, to) * MIN_PER_KM);

// restaurants.description is never selected anywhere, so injected text
// cannot reach an API response, an MCP result or the LLM.
const R_COLS = 'id,name,city,cuisine,lat,lng,rating,is_open,price_band';

const dishOut = (d) => ({
  dish_id: d.id, name: d.name, veg_type: d.veg_type, jain_friendly: d.jain_friendly,
  spice_level: d.spice_level, allergens: d.allergens, price: d.price,
  prep_minutes: d.prep_minutes, rating: d.rating,
});

export async function searchRestaurants(user, f = {}) {
  const rules = effectiveRules(user, f);
  const here = await cityCentre(user.city);
  const restaurants = await query(`SELECT ${R_COLS} FROM restaurants WHERE city=$1 AND is_open`, [user.city]);
  const dishes = await query(
    'SELECT d.* FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.city=$1 AND r.is_open',
    [user.city],
  );
  const byRestaurant = Map.groupBy(dishes, (d) => d.restaurant_id);
  const has = (text, part) => text.toLowerCase().includes(part.toLowerCase());
  const results = [];
  for (const r of restaurants) {
    if (f.cuisine && !has(r.cuisine, f.cuisine)) continue;
    if (f.min_rating && r.rating < f.min_rating) continue;
    if (f.name && !has(r.name, f.name)) continue;
    const matches = (byRestaurant.get(r.id) || []).filter((d) =>
      dishViolations(d, rules).length === 0
      && (!f.veg_only || d.veg_type === 'veg')
      && (!f.query || f.query.toLowerCase().split(/\s+/).every((w) => has(d.name, w)))
      && (!f.max_price || d.price <= f.max_price)
      && (!f.min_spice || d.spice_level >= f.min_spice)
      && (!f.max_spice || d.spice_level <= f.max_spice)
      && (!f.max_eta || etaMinutes(d.prep_minutes, r, here) <= f.max_eta));
    if (!matches.length) continue;
    matches.sort((a, b) => b.rating - a.rating || a.price - b.price);
    results.push({
      restaurant_id: r.id, name: r.name, cuisine: r.cuisine, rating: r.rating,
      eta_minutes: etaMinutes(Math.min(...matches.map((d) => d.prep_minutes)), r, here),
      matching_dishes: matches.length,
      top_dishes: matches.slice(0, 3).map(dishOut),
    });
  }
  results.sort((a, b) => b.rating - a.rating || a.eta_minutes - b.eta_minutes);
  return { city: user.city, restaurants: results.slice(0, f.limit || 5) };
}

async function getRestaurant(id) {
  const [r] = await query(`SELECT ${R_COLS} FROM restaurants WHERE id=$1`, [id]);
  if (!r) throw new AppError('NOT_FOUND', `No restaurant ${id}`, 404);
  return r;
}

export async function getMenu(user, { restaurant_id, ...constraints }) {
  const r = await getRestaurant(restaurant_id);
  const rules = effectiveRules(user, constraints);
  const all = await query('SELECT * FROM dishes WHERE restaurant_id=$1 ORDER BY id', [restaurant_id]);
  const safe = all.filter((d) => dishViolations(d, rules).length === 0);
  return {
    restaurant_id: r.id, name: r.name, is_open: r.is_open,
    dishes: safe.map(dishOut),
    hidden_unsafe_dishes: all.length - safe.length,
  };
}

const cartRows = (userId, run = query) => run(
  `SELECT d.*, c.quantity FROM cart_items c JOIN dishes d ON d.id=c.dish_id
   WHERE c.user_id=$1 ORDER BY d.id`, [userId]);

async function describeCart(user, rows) {
  if (!rows.length) {
    return { restaurant_id: null, restaurant_name: null, items: [], total: 0, eta_minutes: null, warnings: [] };
  }
  const r = await getRestaurant(rows[0].restaurant_id);
  const total = rows.reduce((s, d) => s + d.price * d.quantity, 0);
  const warnings = [];
  if (user.budget && total > user.budget) warnings.push(`Total ₹${total} is above your default budget of ₹${user.budget}.`);
  if (total > config.highValueLimit) warnings.push(`Large order (over ₹${config.highValueLimit}): it will need a second confirmation.`);
  return {
    restaurant_id: r.id,
    restaurant_name: r.name,
    items: rows.map((d) => ({
      dish_id: d.id, name: d.name, quantity: d.quantity, unit_price: d.price,
      line_total: d.price * d.quantity, veg_type: d.veg_type,
      spice_level: d.spice_level, allergens: d.allergens,
    })),
    total,
    eta_minutes: etaMinutes(Math.max(...rows.map((d) => d.prep_minutes)), r, await cityCentre(user.city)),
    warnings,
  };
}

export const viewCart = async (user) => describeCart(user, await cartRows(user.id));

/** Throws if this cart must not be ordered. Used on add, preview and place. */
function assertCartAllowed(user, restaurant, dishes, total, constraints) {
  if (!restaurant.is_open) throw new AppError('RESTAURANT_CLOSED', `${restaurant.name} is closed`);
  if (restaurant.city !== user.city) throw new AppError('OUT_OF_CITY', `${restaurant.name} does not deliver to ${user.city}`);
  const rules = effectiveRules(user, constraints);
  for (const d of dishes) {
    const bad = dishViolations(d, rules);
    if (bad.length) throw new AppError('UNSAFE_DISH', `Blocked: ${d.name} breaks ${bad.join(', ')}`);
  }
  if (constraints.max_total && total > constraints.max_total) {
    throw new AppError('OVER_BUDGET', `Total ₹${total} is over the requested limit of ₹${constraints.max_total}`);
  }
}

export async function addToCart(user, { dish_id, quantity = 1, mode = 'add', replace_cart = false, ...constraints }) {
  const [dish] = await query('SELECT * FROM dishes WHERE id=$1', [dish_id]);
  if (!dish) throw new AppError('NOT_FOUND', `No dish ${dish_id}`, 404);
  let rows = await cartRows(user.id);
  const otherRestaurant = rows.length && rows[0].restaurant_id !== dish.restaurant_id;
  if (otherRestaurant && !replace_cart) {
    throw new AppError('DIFFERENT_RESTAURANT', 'Cart holds another restaurant. Pass replace_cart=true to start over.');
  }
  if (otherRestaurant) rows = [];
  const current = rows.find((d) => d.id === dish_id)?.quantity ?? 0;
  const next = mode === 'set' ? quantity : current + quantity;
  if (next > 50) throw new AppError('BAD_INPUT', 'At most 50 of one dish');
  if (next < 1) throw new AppError('BAD_INPUT', 'Quantity must be at least 1');
  const others = rows.filter((d) => d.id !== dish_id);
  const total = others.reduce((s, d) => s + d.price * d.quantity, dish.price * next);
  assertCartAllowed(user, await getRestaurant(dish.restaurant_id), [dish], total, constraints);
  await tx(async (run) => {
    if (otherRestaurant) await run('DELETE FROM cart_items WHERE user_id=$1', [user.id]);
    await run(
      `INSERT INTO cart_items (user_id,dish_id,quantity) VALUES ($1,$2,$3)
       ON CONFLICT (user_id,dish_id) DO UPDATE SET quantity=EXCLUDED.quantity`,
      [user.id, dish_id, next],
    );
  });
  return viewCart(user);
}

export async function removeFromCart(user, { dish_id }) {
  if (dish_id) await query('DELETE FROM cart_items WHERE user_id=$1 AND dish_id=$2', [user.id, dish_id]);
  else await query('DELETE FROM cart_items WHERE user_id=$1', [user.id]);
  return viewCart(user);
}

const hashCart = (user, rows) => createHash('sha256')
  .update(JSON.stringify([user.address, user.city, rows.map((d) => [d.id, d.quantity, d.price])]))
  .digest('hex');

async function issueConfirmation(run, user, hash, constraints, needsSecond) {
  const id = randomUUID();
  const expires = new Date(Date.now() + config.confirmationTtlSec * 1000).toISOString();
  await run(
    `INSERT INTO confirmations (id,user_id,cart_hash,constraints,needs_second,expires_at)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [id, user.id, hash, JSON.stringify(constraints), needsSecond, expires],
  );
  return { id, expires };
}

export async function previewOrder(user, constraints = {}) {
  const rows = await cartRows(user.id);
  if (!rows.length) throw new AppError('EMPTY_CART', 'Cart is empty');
  const cart = await describeCart(user, rows);
  assertCartAllowed(user, await getRestaurant(cart.restaurant_id), rows, cart.total, constraints);
  const { id, expires } = await issueConfirmation(
    query, user, hashCart(user, rows), constraints, cart.total > config.highValueLimit);
  return {
    confirmation_id: id,
    expires_at: expires,
    requires_second_confirmation: cart.total > config.highValueLimit,
    delivery_address: user.address,
    cart,
  };
}

export const orderOut = (o) => ({
  order_id: o.id, status: o.status, restaurant_id: o.restaurant_id, items: o.items,
  total: o.total, eta_minutes: o.eta_minutes, address: o.address,
  created_at: new Date(o.created_at).toISOString(),
});

export async function placeOrder(user, { confirmation_id }) {
  const invalid = () => new AppError('INVALID_CONFIRMATION',
    'Confirmation id is invalid, expired or already used. Call preview_order again.');
  if (!/^[0-9a-f-]{36}$/i.test(String(confirmation_id))) throw invalid();
  return tx(async (run) => {
    // Single use: only one concurrent caller can flip used_at.
    const [conf] = await run(
      `UPDATE confirmations SET used_at=now()
       WHERE id=$1 AND user_id=$2 AND used_at IS NULL AND expires_at > now() RETURNING *`,
      [confirmation_id, user.id],
    );
    if (!conf) throw invalid();
    const rows = await cartRows(user.id, run);
    if (!rows.length || hashCart(user, rows) !== conf.cart_hash) {
      throw new AppError('CART_CHANGED', 'Cart or address changed after the preview. Call preview_order again.');
    }
    const [r] = await run(`SELECT ${R_COLS} FROM restaurants WHERE id=$1`, [rows[0].restaurant_id]);
    const total = rows.reduce((s, d) => s + d.price * d.quantity, 0);
    assertCartAllowed(user, r, rows, total, conf.constraints);
    if (conf.needs_second) {
      const next = await issueConfirmation(run, user, conf.cart_hash, conf.constraints, false);
      return {
        placed: false,
        order: null,
        confirmation_id: next.id,
        message: `Not placed yet. The total is ₹${total}, above ₹${config.highValueLimit}. `
          + 'Ask the user again; only after a second yes call place_order with this new confirmation_id.',
      };
    }
    const here = (await run(
      'SELECT avg(lat)::float AS lat, avg(lng)::float AS lng FROM restaurants WHERE city=$1', [user.city]))[0];
    const items = rows.map((d) => ({ dish_id: d.id, name: d.name, quantity: d.quantity, unit_price: d.price }));
    const [order] = await run(
      `INSERT INTO orders (user_id,restaurant_id,items,total,address,eta_minutes)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [user.id, r.id, JSON.stringify(items), total, user.address,
        etaMinutes(Math.max(...rows.map((d) => d.prep_minutes)), r, here)],
    );
    await run('DELETE FROM cart_items WHERE user_id=$1', [user.id]);
    return { placed: true, order: orderOut(order), confirmation_id: null, message: `Order #${order.id} placed.` };
  });
}

async function ownOrder(user, orderId) {
  const [o] = await query('SELECT * FROM orders WHERE id=$1 AND user_id=$2', [orderId, user.id]);
  if (!o) throw new AppError('NOT_FOUND', `No order ${orderId}`, 404);
  return o;
}

export const trackOrder = async (user, { order_id }) => orderOut(await ownOrder(user, order_id));

export const listOrders = async (user, limit = 5) =>
  (await query('SELECT * FROM orders WHERE user_id=$1 ORDER BY id DESC LIMIT $2', [user.id, limit])).map(orderOut);

export async function cancelOrder(user, { order_id }) {
  await ownOrder(user, order_id);
  const [o] = await query(
    `UPDATE orders SET status='CANCELLED' WHERE id=$1 AND user_id=$2 AND status IN ('PLACED','ACCEPTED') RETURNING *`,
    [order_id, user.id],
  );
  if (!o) throw new AppError('TOO_LATE', 'Order can only be cancelled before the kitchen starts preparing it');
  return orderOut(o);
}

/** Order-status simulator: status follows the time since the order was placed. */
export async function tickOrders() {
  await query(
    `UPDATE orders SET status = (ARRAY['PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED'])[
        LEAST(5, 1 + floor(extract(epoch FROM now() - created_at) / $1)::int)]
     WHERE status NOT IN ('DELIVERED','CANCELLED')`,
    [config.orderStepSec],
  );
}

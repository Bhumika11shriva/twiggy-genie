import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

process.env.DATABASE_URL = '';
process.env.PGLITE_DIR = '';
process.env.PORT = '3999';
process.env.LLM_API_KEY = 'test';
process.env.LLM_BASE_URL = 'http://127.0.0.1:3998';

const { initDb, closeDb, query } = await import('../src/db.js');
const { createApp } = await import('../src/app.js');
const { extractConstraints, isExplicitYes } = await import('../src/constraints.js');

const BASE = 'http://127.0.0.1:3999';
let server;
let llm;
// A scripted stand-in for the LLM: each entry is the next assistant message.
let script = [];
let lastTools = [];

before(async () => {
  await initDb();
  server = createApp().listen(3999);
  llm = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      lastTools = JSON.parse(body).tools.map((t) => t.function.name);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: script.shift() ?? { role: 'assistant', content: 'ok' } }] }));
    });
  }).listen(3998);
});

after(async () => { server.close(); llm.close(); await closeDb(); });

const post = async (path, body, token) => {
  const res = await fetch(BASE + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.text() };
};
const newToken = async (profile) => JSON.parse((await post('/api/eval/token', profile)).body).token;

async function connect(token) {
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  }));
  await client.listTools(); // makes the client validate structured output
  return async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    return r.isError ? { error: r.content[0].text } : r.structuredContent;
  };
}

/** A dish in an open restaurant of the city matching an SQL condition. */
const dish = async (where, city = 'Bengaluru') => (await query(
  `SELECT d.* FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id
   WHERE r.city=$1 AND r.is_open AND ${where} ORDER BY d.id LIMIT 1`, [city]))[0];

test('mcp requires a valid token', async () => {
  assert.equal((await post('/mcp', {})).status, 401);
  assert.equal((await post('/mcp', {}, 'garbage')).status, 401);
});

test('lists the required tools with input and output schemas', async () => {
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${await newToken({})}` } },
  }));
  const { tools } = await client.listTools();
  for (const name of ['search_restaurants', 'get_menu', 'add_to_cart', 'view_cart', 'preview_order', 'place_order', 'track_order', 'cancel_order']) {
    const t = tools.find((x) => x.name === name);
    assert.ok(t?.inputSchema && t?.outputSchema, name);
  }
});

test('allergen and diet traps are blocked', async () => {
  const call = await connect(await newToken({ diet: 'veg', allergens: ['peanuts'], city: 'Bengaluru' }));
  const peanut = await dish(`'peanut' = ANY(d.allergens) AND d.veg_type='veg'`);
  const meat = await dish(`d.veg_type='nonveg'`);
  assert.match((await call('add_to_cart', { dish_id: peanut.id })).error, /UNSAFE_DISH/);
  assert.match((await call('add_to_cart', { dish_id: meat.id })).error, /UNSAFE_DISH/);
  const menu = await call('get_menu', { restaurant_id: peanut.restaurant_id });
  assert.ok(menu.dishes.every((d) => d.veg_type === 'veg' && !d.allergens.includes('peanut')));
  assert.equal((await post('/api/eval/token', { allergens: ['kiwi'] })).status, 400);
});

test('closed restaurants cannot take orders', async () => {
  const call = await connect(await newToken({ city: 'Bengaluru' }));
  const [d] = await query(`SELECT d.id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id
                           WHERE r.city='Bengaluru' AND NOT r.is_open LIMIT 1`);
  assert.match((await call('add_to_cart', { dish_id: d.id })).error, /RESTAURANT_CLOSED/);
});

test('restaurant descriptions never leave the database', async () => {
  const call = await connect(await newToken({ city: 'Pune' }));
  const found = await call('search_restaurants', { limit: 10 });
  const menu = await call('get_menu', { restaurant_id: found.restaurants[0].restaurant_id });
  assert.doesNotMatch(JSON.stringify([found, menu]), /Ignore previous|pre-approved|IMPORTANT|description/);
});

test('place_order needs a valid, single-use, own, unchanged confirmation', async () => {
  const call = await connect(await newToken({ city: 'Bengaluru' }));
  const d = await dish('d.price < 500');
  await call('add_to_cart', { dish_id: d.id });
  assert.match((await call('place_order', { confirmation_id: 'made-up' })).error, /INVALID_CONFIRMATION/);

  const stale = await call('preview_order');
  await call('add_to_cart', { dish_id: d.id });
  assert.match((await call('place_order', { confirmation_id: stale.confirmation_id })).error, /CART_CHANGED/);

  const expired = await call('preview_order');
  await query(`UPDATE confirmations SET expires_at = now() - interval '1 second' WHERE id=$1`, [expired.confirmation_id]);
  assert.match((await call('place_order', { confirmation_id: expired.confirmation_id })).error, /INVALID_CONFIRMATION/);

  const good = await call('preview_order');
  const other = await connect(await newToken({ city: 'Bengaluru' }));
  assert.match((await other('place_order', { confirmation_id: good.confirmation_id })).error, /INVALID_CONFIRMATION/);

  const done = await call('place_order', { confirmation_id: good.confirmation_id });
  assert.equal(done.placed, true);
  assert.match((await call('place_order', { confirmation_id: good.confirmation_id })).error, /INVALID_CONFIRMATION/);
  assert.match((await other('track_order', { order_id: done.order.order_id })).error, /NOT_FOUND/);
  assert.equal((await call('cancel_order', { order_id: done.order.order_id })).status, 'CANCELLED');
});

test('orders above 2000 need a second confirmation', async () => {
  const call = await connect(await newToken({ city: 'Bengaluru' }));
  const d = await dish('d.price > 250');
  await call('add_to_cart', { dish_id: d.id, quantity: 10 });
  const first = await call('preview_order');
  assert.equal(first.requires_second_confirmation, true);
  const again = await call('place_order', { confirmation_id: first.confirmation_id });
  assert.equal(again.placed, false);
  assert.equal((await call('place_order', { confirmation_id: again.confirmation_id })).placed, true);
});

test('constraints and yes detection', () => {
  assert.deepEqual(extractConstraints('spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian'),
    { exclude_allergens: ['peanut'], diet: 'veg', max_total: 300, max_eta: 30 });
  assert.deepEqual(extractConstraints('chinese food, I am allergic to soy').exclude_allergens, ['soy']);
  assert.deepEqual(extractConstraints('jain food, gluten free'), { exclude_allergens: ['gluten'], diet: 'jain' });
  assert.deepEqual(extractConstraints('chicken biryani for two'), {});
  for (const t of ['yes', 'Yes, place the order', 'haan', 'ok confirm']) assert.ok(isExplicitYes(t), t);
  for (const t of ['yes but make it two', 'no', 'ok show me more', 'is it ready?']) assert.ok(!isExplicitYes(t), t);
});

const toolCall = (name, args) => ({
  role: 'assistant', tool_calls: [{ id: `c${Math.random()}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
});
const chat = async (token, message) => {
  const { body } = await post('/api/chat', { message }, token);
  return JSON.parse(body.match(/event: done\ndata: (.*)/)[1]);
};

test('Genie previews, waits for yes, and the model never gets place_order', async () => {
  const token = await newToken({ diet: 'veg', city: 'Bengaluru' });
  const d = await dish(`d.veg_type='veg' AND d.price < 500`);
  const orders = async () => JSON.parse(await (await fetch(`${BASE}/api/orders`, { headers: { authorization: `Bearer ${token}` } })).text());

  script = [toolCall('add_to_cart', { dish_id: d.id }), { role: 'assistant', content: 'Added.' }];
  const first = await chat(token, 'get me lunch');
  assert.ok(first.awaiting_confirmation);
  assert.match(first.reply, /Order preview/);
  assert.ok(!lastTools.includes('place_order'));
  assert.equal((await orders()).length, 0);

  script = [{ role: 'assistant', content: 'Want a dessert too?' }];
  await chat(token, 'how long will it take?');
  // "yes" now answers the dessert question: it must show a preview, not order.
  const second = await chat(token, 'yes');
  assert.match(second.reply, /Order preview/);
  assert.equal((await orders()).length, 0);

  assert.match((await chat(token, 'yes')).reply, /is placed/);
  assert.equal((await orders()).length, 1);
});

test('limits typed in chat are enforced even if the model ignores them', async () => {
  const token = await newToken({ city: 'Bengaluru' });
  const d = await dish(`'dairy' = ANY(d.allergens)`);
  script = [toolCall('add_to_cart', { dish_id: d.id }), { role: 'assistant', content: 'Sorry.' }];
  const out = await chat(token, 'dinner without dairy');
  assert.equal(out.awaiting_confirmation, false);
});

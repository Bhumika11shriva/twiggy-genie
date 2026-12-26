import express from 'express';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as users from './users.js';
import * as commerce from './commerce.js';
import { AppError } from './guardrails.js';
import { handleMcp } from './mcp.js';
import { runTurn, resetSession } from './agent.js';

const auth = async (req, _res, next) => {
  req.user = await users.authenticate(req.headers.authorization);
  next();
};

const sse = (res) => {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' });
  return (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
};

const listArg = (v) => (v ? String(v).split(',') : undefined);
const numArg = (v) => (v ? Number(v) : undefined);

export function createApp() {
  const app = express();
  app.use(express.json({ limit: '100kb' }));

  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  app.post('/api/auth/signup', async (req, res) => res.status(201).json(await users.signup(req.body ?? {})));
  app.post('/api/auth/login', async (req, res) => res.json(await users.login(req.body ?? {})));
  app.post('/api/eval/token', async (req, res) => res.json(await users.evalToken(req.body ?? {})));

  app.post('/mcp', auth, (req, res) => handleMcp(req, res, req.user));
  app.all('/mcp', (_req, res) => res.status(405).set('allow', 'POST').json({ error: 'Use POST' }));

  const api = express.Router();
  api.use(auth);
  api.get('/me', (req, res) => res.json(users.publicUser(req.user)));
  api.patch('/me', async (req, res) => res.json(await users.updateProfile(req.user, req.body ?? {})));
  api.get('/restaurants', async (req, res) => {
    const q = req.query;
    res.json(await commerce.searchRestaurants(req.user, {
      cuisine: q.cuisine, query: q.query, name: q.name, veg_only: q.veg === 'true',
      max_price: numArg(q.max_price), min_rating: numArg(q.min_rating), max_eta: numArg(q.max_eta),
      exclude_allergens: listArg(q.exclude_allergens), limit: numArg(q.limit),
    }));
  });
  api.get('/restaurants/:id/menu', async (req, res) =>
    res.json(await commerce.getMenu(req.user, { restaurant_id: req.params.id })));
  api.get('/cart', async (req, res) => res.json(await commerce.viewCart(req.user)));
  api.post('/cart', async (req, res) => {
    const quantity = req.body?.quantity ?? 1;
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) throw new AppError('BAD_INPUT', 'quantity must be 1 to 50');
    res.json(await commerce.addToCart(req.user, { ...req.body, quantity }));
  });
  api.delete('/cart', async (req, res) => res.json(await commerce.removeFromCart(req.user, { dish_id: req.query.dish_id })));
  api.post('/orders/preview', async (req, res) => res.json(await commerce.previewOrder(req.user)));
  api.post('/orders', async (req, res) => res.json(await commerce.placeOrder(req.user, req.body ?? {})));
  api.get('/orders', async (req, res) => res.json(await commerce.listOrders(req.user, 10)));
  const id = (req) => {
    const n = Number(req.params.id);
    if (!Number.isInteger(n) || n < 1 || n > 2 ** 31 - 1) throw new AppError('NOT_FOUND', 'No such order', 404);
    return { order_id: n };
  };
  api.get('/orders/:id', async (req, res) => res.json(await commerce.trackOrder(req.user, id(req))));
  api.post('/orders/:id/cancel', async (req, res) => res.json(await commerce.cancelOrder(req.user, id(req))));

  // Live tracking over SSE
  api.get('/orders/:id/events', async (req, res) => {
    let order = await commerce.trackOrder(req.user, id(req));
    const send = sse(res);
    send('status', order);
    const timer = setInterval(async () => {
      try {
        const next = await commerce.trackOrder(req.user, id(req));
        if (next.status !== order.status) send('status', (order = next));
        if (['DELIVERED', 'CANCELLED'].includes(order.status)) { clearInterval(timer); res.end(); }
      } catch { clearInterval(timer); res.end(); }
    }, 2000);
    res.on('close', () => clearInterval(timer));
  });

  api.post('/chat', async (req, res) => {
    const text = String(req.body?.message ?? '').trim().slice(0, 1000);
    if (!text) throw new AppError('BAD_INPUT', 'message is required');
    const send = sse(res);
    try {
      const token = req.headers.authorization.replace(/^Bearer\s+/i, '');
      send('done', await runTurn({ user: req.user, token, text, emit: send }));
    } catch (e) {
      console.error(e);
      send('error', { message: e.message });
    }
    res.end();
  });
  api.delete('/chat', (req, res) => { resetSession(req.user.id); res.json({ ok: true }); });
  app.use('/api', api);

  const dist = fileURLToPath(new URL('../../web/dist', import.meta.url));
  if (existsSync(dist)) app.use(express.static(dist));

  app.use((err, _req, res, _next) => {
    const status = err.status || 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 ? 'Something went wrong' : err.message, code: err.code });
  });
  return app;
}

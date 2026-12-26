import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import * as commerce from './commerce.js';
import { AppError, ALLERGENS } from './guardrails.js';

const constraints = {
  exclude_allergens: z.array(z.string()).optional()
    .describe(`Extra allergens to avoid for this request (${ALLERGENS.join(', ')}). Profile allergens always apply.`),
  diet: z.enum(['eggetarian', 'veg', 'jain']).optional()
    .describe('Stricter diet for this request. Cannot loosen the profile diet.'),
};
const limits = { max_total: z.number().int().positive().optional().describe('Hard cap in rupees') };

const dish = z.object({
  dish_id: z.string(), name: z.string(), veg_type: z.string(), jain_friendly: z.boolean(),
  spice_level: z.number(), allergens: z.array(z.string()), price: z.number(),
  prep_minutes: z.number(), rating: z.number(),
});
const cart = z.object({
  restaurant_id: z.string().nullable(),
  restaurant_name: z.string().nullable(),
  items: z.array(z.object({
    dish_id: z.string(), name: z.string(), quantity: z.number(), unit_price: z.number(),
    line_total: z.number(), veg_type: z.string(), spice_level: z.number(), allergens: z.array(z.string()),
  })),
  total: z.number(),
  eta_minutes: z.number().nullable(),
  warnings: z.array(z.string()),
});
const order = z.object({
  order_id: z.number(), status: z.string(), restaurant_id: z.string(),
  items: z.array(z.object({ dish_id: z.string(), name: z.string(), quantity: z.number(), unit_price: z.number() })),
  total: z.number(), eta_minutes: z.number(), address: z.string(), created_at: z.string(),
});
const orderId = { order_id: z.number().int().positive() };

export const TOOLS = [
  ['search_restaurants', 'Find open restaurants in the user\'s city with dishes that fit their diet and allergies.', {
    cuisine: z.string().optional(), query: z.string().optional().describe('Words in the dish name, e.g. "paneer biryani"'),
    name: z.string().optional().describe('Restaurant name'), veg_only: z.boolean().optional(),
    max_price: z.number().positive().optional().describe('Max price of one dish'),
    min_rating: z.number().min(0).max(5).optional(), max_eta: z.number().positive().optional().describe('Minutes'),
    min_spice: z.number().int().min(1).max(5).optional(), max_spice: z.number().int().min(1).max(5).optional(),
    limit: z.number().int().min(1).max(10).optional(), ...constraints,
  }, {
    city: z.string(),
    restaurants: z.array(z.object({
      restaurant_id: z.string(), name: z.string(), cuisine: z.string(), rating: z.number(),
      eta_minutes: z.number(), matching_dishes: z.number(), top_dishes: z.array(dish),
    })),
  }, commerce.searchRestaurants, true],
  ['get_menu', 'Menu of one restaurant. Dishes unsafe for this user are left out.',
    { restaurant_id: z.string(), ...constraints },
    { restaurant_id: z.string(), name: z.string(), is_open: z.boolean(), dishes: z.array(dish), hidden_unsafe_dishes: z.number() },
    commerce.getMenu, true],
  ['add_to_cart', 'Add a dish. mode="set" sets the exact quantity. A cart holds one restaurant.', {
    dish_id: z.string(), quantity: z.number().int().min(1).max(50).optional(),
    mode: z.enum(['add', 'set']).optional(), replace_cart: z.boolean().optional(), ...constraints, ...limits,
  }, cart.shape, commerce.addToCart],
  ['remove_from_cart', 'Remove one dish, or empty the cart when dish_id is omitted.',
    { dish_id: z.string().optional() }, cart.shape, commerce.removeFromCart],
  ['view_cart', 'Show the current cart.', {}, cart.shape, commerce.viewCart, true],
  ['preview_order', 'Check the cart and get a short-lived confirmation_id. Show the preview and wait for the user to say yes.',
    { ...constraints, ...limits }, {
      confirmation_id: z.string(), expires_at: z.string(), requires_second_confirmation: z.boolean(),
      delivery_address: z.string(), cart,
    }, commerce.previewOrder],
  ['place_order', 'Place the previewed order. Only after the user has explicitly said yes.',
    { confirmation_id: z.string() },
    { placed: z.boolean(), order: order.nullable(), confirmation_id: z.string().nullable(), message: z.string() },
    commerce.placeOrder],
  ['track_order', 'Status of one of the user\'s orders.', orderId, order.shape, commerce.trackOrder, true],
  ['cancel_order', 'Cancel an order that is not yet being prepared.', orderId, order.shape, commerce.cancelOrder],
];

export function buildMcpServer(user) {
  const server = new McpServer({ name: 'twiggy', version: '1.0.0' });
  for (const [name, description, inputSchema, outputSchema, handler, readOnly] of TOOLS) {
    server.registerTool(
      name,
      { description, inputSchema, outputSchema, annotations: { readOnlyHint: Boolean(readOnly) } },
      async (args) => {
        try {
          const result = await handler(user, args);
          return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
        } catch (e) {
          if (!(e instanceof AppError)) console.error(e);
          const text = e instanceof AppError ? `${e.code}: ${e.message}` : 'INTERNAL: something went wrong';
          return { content: [{ type: 'text', text }], isError: true };
        }
      },
    );
  }
  return server;
}

/** Stateless Streamable HTTP: a fresh server per request, bound to the authenticated user. */
export async function handleMcp(req, res, user) {
  const server = buildMcpServer(user);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => { transport.close(); server.close(); });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
}

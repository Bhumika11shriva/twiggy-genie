# Architecture

```
Claude Desktop / Cursor / Inspector ──┐
                                      ├─> POST /mcp ──> commerce.js ──> Postgres
React chat ──> /api/chat ──> agent.js ┘                  guardrails.js
React cart/tracker ──> REST /api ───────────────────────^
```

One Node process. REST and MCP are thin layers over the same functions, so a rule written once applies everywhere.

| File | Job |
|---|---|
| `guardrails.js` | Diet and allergen rules |
| `commerce.js` | Search, ETA, cart, confirmation, orders, simulator |
| `mcp.js` | Typed tool schemas, one server per request bound to the token's user |
| `agent.js` | LLM loop as an MCP client |
| `constraints.js` | Reads limits and "yes" from the user's text |

## Why the confirmation id lives in code

A prompt is a request; a model can ignore it or be talked out of it. `place_order` only works with an id that the server issued, that belongs to this user, is unexpired (5 minutes), is unused (flipped atomically) and matches a hash of the cart and address. The cart rules are checked again at that moment. Above ₹2,000 the first call returns a new id and places nothing.

In Genie the model is not given `place_order` at all. Code calls it only when the whole user message is a yes and the preview was in the previous reply.

## Ask versus act

Ask one question when there is nothing to choose from ("something nice") or nothing to refer to ("make it two" with an empty cart). Otherwise act and show a preview, since nothing is ordered without a yes. This part is prompt-driven and measured by the eval.

## Guardrails

| Risk | Defence |
|---|---|
| Allergen or diet | Checked on add, preview and place; unsafe dishes are hidden from search and menus |
| Allergy or budget typed in chat | Extracted by code and attached to the tool calls; it can tighten the profile, never loosen it |
| Injected restaurant text | `description` is never selected from the database |
| Large order | Second confirmation enforced by the server |
| Other users' data | Every cart, confirmation and order query filters by user id |

Trade-off: dropping descriptions loses some restaurant information, in exchange for no injection path through that field. Extraction from chat uses patterns, so unusual phrasing relies on the profile and the model.

## Data model

`users`, `restaurants`, `dishes`, `cart_items` (one cart per user, one restaurant), `confirmations`, `orders` (items stored as a snapshot so later price changes do not rewrite history).

## One eval failure and what I changed

_Fill this in after the first real eval run: the intent, what went wrong, the fix, and the numbers before and after._

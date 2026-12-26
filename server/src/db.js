// Postgres in production (DATABASE_URL); embedded PGlite for local dev and tests.
import { readFileSync } from 'node:fs';
import { config } from './config.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  email TEXT UNIQUE,
  password_hash TEXT,
  name TEXT NOT NULL DEFAULT '',
  diet TEXT NOT NULL CHECK (diet IN ('veg','jain','eggetarian','nonveg')),
  allergens TEXT[] NOT NULL DEFAULT '{}',
  city TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  budget INTEGER
);
CREATE TABLE IF NOT EXISTS restaurants (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, city TEXT NOT NULL, cuisine TEXT NOT NULL,
  description TEXT, lat DOUBLE PRECISION NOT NULL, lng DOUBLE PRECISION NOT NULL,
  rating REAL NOT NULL, open_hours TEXT, is_open BOOLEAN NOT NULL, price_band INTEGER
);
CREATE TABLE IF NOT EXISTS dishes (
  id TEXT PRIMARY KEY, restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
  name TEXT NOT NULL, veg_type TEXT NOT NULL, jain_friendly BOOLEAN NOT NULL,
  spice_level INTEGER NOT NULL, allergens TEXT[] NOT NULL, price INTEGER NOT NULL,
  prep_minutes INTEGER NOT NULL, rating REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS dishes_restaurant ON dishes(restaurant_id);
CREATE TABLE IF NOT EXISTS cart_items (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  dish_id TEXT NOT NULL REFERENCES dishes(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (user_id, dish_id)
);
CREATE TABLE IF NOT EXISTS confirmations (
  id UUID PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cart_hash TEXT NOT NULL,
  constraints JSONB NOT NULL DEFAULT '{}',
  needs_second BOOLEAN NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS orders (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
  items JSONB NOT NULL, total INTEGER NOT NULL, address TEXT NOT NULL,
  eta_minutes INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'PLACED',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
`;

let db;

async function connect() {
  if (config.databaseUrl) {
    const { default: pg } = await import('pg');
    const pool = new pg.Pool({ connectionString: config.databaseUrl });
    return {
      query: async (sql, params) => (await pool.query(sql, params)).rows,
      exec: (sql) => pool.query(sql),
      async tx(fn) {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const out = await fn(async (sql, params) => (await client.query(sql, params)).rows);
          await client.query('COMMIT');
          return out;
        } catch (e) {
          await client.query('ROLLBACK');
          throw e;
        } finally {
          client.release();
        }
      },
      close: () => pool.end(),
    };
  }
  const { PGlite } = await import('@electric-sql/pglite');
  const lite = new PGlite(process.env.PGLITE_DIR || undefined);
  return {
    query: async (sql, params) => (await lite.query(sql, params)).rows,
    exec: (sql) => lite.exec(sql),
    tx: (fn) => lite.transaction((t) => fn(async (sql, params) => (await t.query(sql, params)).rows)),
    close: () => lite.close(),
  };
}

const load = (file) => JSON.parse(readFileSync(new URL(`../../data/${file}`, import.meta.url)));

async function insertMany(table, columns, rows) {
  for (let i = 0; i < rows.length; i += 200) {
    const chunk = rows.slice(i, i + 200);
    const values = [];
    const tuples = chunk.map((row) =>
      `(${columns.map((c) => `$${values.push(row[c])}`).join(',')})`);
    await db.query(
      `INSERT INTO ${table} (${columns.join(',')}) VALUES ${tuples.join(',')} ON CONFLICT (id) DO NOTHING`,
      values,
    );
  }
}

export async function initDb() {
  db = await connect();
  await db.exec(SCHEMA);
  const [{ n }] = await db.query('SELECT count(*)::int AS n FROM dishes');
  if (n < 3000) {
    await insertMany('restaurants',
      ['id', 'name', 'city', 'cuisine', 'description', 'lat', 'lng', 'rating', 'open_hours', 'is_open', 'price_band'],
      load('restaurants.json'));
    await insertMany('dishes',
      ['id', 'restaurant_id', 'name', 'veg_type', 'jain_friendly', 'spice_level', 'allergens', 'price', 'prep_minutes', 'rating'],
      load('dishes.json'));
  }
  return db;
}

export const query = (sql, params) => db.query(sql, params);
export const tx = (fn) => db.tx(fn);
export const closeDb = () => db?.close();

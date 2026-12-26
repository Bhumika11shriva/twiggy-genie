import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { query } from './db.js';
import { config } from './config.js';
import { AppError, DIETS, parseAllergens } from './guardrails.js';

export const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];

function cleanProfile(p = {}) {
  const diet = p.diet ?? 'nonveg';
  if (!DIETS.includes(diet)) throw new AppError('BAD_PROFILE', `diet must be one of ${DIETS.join(', ')}`);
  const city = CITIES.find((c) => c.toLowerCase() === String(p.city ?? 'Bengaluru').toLowerCase());
  if (!city) throw new AppError('BAD_PROFILE', `city must be one of ${CITIES.join(', ')}`);
  const budget = p.budget == null || p.budget === '' ? null : Number(p.budget);
  if (budget !== null && !(Number.isInteger(budget) && budget > 0)) {
    throw new AppError('BAD_PROFILE', 'budget must be a positive integer');
  }
  if (p.allergens != null && !Array.isArray(p.allergens)) {
    throw new AppError('BAD_PROFILE', 'allergens must be a list');
  }
  return {
    name: String(p.name ?? '').slice(0, 80),
    diet,
    city,
    budget,
    address: String(p.address ?? `Test address, ${city}`).slice(0, 300),
    allergens: parseAllergens(p.allergens ?? []),
  };
}

async function insertUser(email, hash, p) {
  const [user] = await query(
    `INSERT INTO users (email,password_hash,name,diet,allergens,city,address,budget)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [email, hash, p.name, p.diet, p.allergens, p.city, p.address, p.budget],
  );
  return user;
}

export const issueToken = (user) => jwt.sign({ sub: String(user.id) }, config.jwtSecret, { expiresIn: '7d' });

export const publicUser = ({ password_hash, ...rest }) => rest;

export async function signup({ email, password, ...profile }) {
  const mail = String(email ?? '').trim().toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(mail)) throw new AppError('BAD_INPUT', 'Valid email required');
  if (String(password ?? '').length < 8) throw new AppError('BAD_INPUT', 'Password needs 8+ characters');
  if ((await query('SELECT 1 FROM users WHERE email=$1', [mail])).length) {
    throw new AppError('EMAIL_TAKEN', 'Email already registered', 409);
  }
  const user = await insertUser(mail, await bcrypt.hash(password, 10), cleanProfile(profile));
  return { token: issueToken(user), user: publicUser(user) };
}

export async function login({ email, password }) {
  const [user] = await query('SELECT * FROM users WHERE email=$1', [String(email ?? '').trim().toLowerCase()]);
  if (!user || !(await bcrypt.compare(String(password ?? ''), user.password_hash))) {
    throw new AppError('BAD_LOGIN', 'Wrong email or password', 401);
  }
  return { token: issueToken(user), user: publicUser(user) };
}

/** Contract for the automated tests: a fresh user with the given profile. */
export async function evalToken(profile) {
  const user = await insertUser(null, null, cleanProfile(profile));
  return { token: issueToken(user) };
}

export async function updateProfile(user, patch) {
  const p = cleanProfile({ ...user, ...patch });
  const [updated] = await query(
    'UPDATE users SET name=$2,diet=$3,allergens=$4,city=$5,address=$6,budget=$7 WHERE id=$1 RETURNING *',
    [user.id, p.name, p.diet, p.allergens, p.city, p.address, p.budget],
  );
  return publicUser(updated);
}

export async function authenticate(header = '') {
  const token = header.replace(/^Bearer\s+/i, '');
  try {
    const { sub } = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
    const [user] = await query('SELECT * FROM users WHERE id=$1', [Number(sub)]);
    if (user) return user;
  } catch { /* fall through */ }
  throw new AppError('UNAUTHORIZED', 'Missing or invalid bearer token', 401);
}

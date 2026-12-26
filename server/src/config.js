import 'dotenv/config';

const num = (v, d) => (v === undefined || v === '' ? d : Number(v));

if (process.env.NODE_ENV === 'production' && !process.env.JWT_SECRET) {
  throw new Error('JWT_SECRET must be set in production');
}

export const config = {
  port: num(process.env.PORT, 3000),
  databaseUrl: process.env.DATABASE_URL || '',
  jwtSecret: process.env.JWT_SECRET || 'dev-only-secret',
  confirmationTtlSec: num(process.env.CONFIRMATION_TTL_SEC, 300),
  orderStepSec: num(process.env.ORDER_STEP_SECONDS, 20),
  highValueLimit: 2000,
  llm: {
    baseUrl: (process.env.LLM_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai').replace(/\/$/, ''),
    apiKey: process.env.LLM_API_KEY || '',
    model: process.env.LLM_MODEL || 'gemini-3.8-flash',
    // USD per 1M tokens; used only for the cost estimate in evals
    priceIn: num(process.env.LLM_PRICE_IN, 0),
    priceOut: num(process.env.LLM_PRICE_OUT, 0),
  },
};

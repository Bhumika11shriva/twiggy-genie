import { config } from './config.js';
import { initDb } from './db.js';
import { tickOrders } from './commerce.js';
import { createApp } from './app.js';

await initDb();
setInterval(() => tickOrders().catch(console.error), 2000).unref();
createApp().listen(config.port, () => console.log(`Twiggy Genie on http://localhost:${config.port}`));

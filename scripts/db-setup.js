// Creates the Neon table (the app also does this on first request).
// Usage: DATABASE_URL=postgres://... npm run db:setup
import { driver, init, getState } from '../server/store.js';

if (driver !== 'neon') {
  console.error('DATABASE_URL is not set. Copy the connection string from the Neon console first.');
  process.exit(1);
}
await init();
const s = await getState();
console.log(`Neon is ready. Records: ${Object.entries(s).map(([k, v]) => `${k} ${v.length}`).join(', ')}`);

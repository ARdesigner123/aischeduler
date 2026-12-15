// Local / self-hosted entry point. On Vercel, api/index.js is used instead.
import app from './app.js';
import { driver } from './store.js';
import { aiStatus } from './ai.js';

const PORT = Number(process.env.PORT) || 3000;
app.listen(PORT, () => {
  const s = aiStatus();
  console.log(`MQuest AI Scheduler running on http://localhost:${PORT}`);
  console.log(`Database: ${driver === 'neon' ? 'Neon Postgres (DATABASE_URL)' : 'local file data/db.json (set DATABASE_URL to use Neon)'}`);
  console.log(s.enabled ? `AI: Claude (${s.model})` : 'AI: built-in scheduler only (set ANTHROPIC_API_KEY to enable Claude)');
});

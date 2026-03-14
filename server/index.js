require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const cron = require('node-cron');
const { PORT, SCRAPE_INTERVAL_HOURS } = require('./config');
const routes = require('./routes');
const { runAllScrapers } = require('./scrape-orchestrator');

const app = express();

app.use(cors());
app.use(express.json());

// API routes
app.use('/api', routes);

// Serve static frontend
app.use(express.static(path.join(__dirname, '..', 'public')));

// Admin panel route
app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'admin.html'));
});

// SPA fallback
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

// ─── Start server ─────────────────────────────────────────────────────────────
app.listen(PORT, async () => {
  console.log(`\n  🎬  Cartelera Uruguaya running on http://localhost:${PORT}\n`);

  // Run initial scrape on startup
  console.log('[startup] Running initial scrape...');
  await runAllScrapers();
  console.log('[startup] Initial scrape complete.\n');
});

// ─── Schedule recurring scrape ─────────────────────────────────────────────────
// Convert hours to a cron expression. e.g. every 8h → "0 */8 * * *"
const cronExpr = `0 */${SCRAPE_INTERVAL_HOURS} * * *`;
cron.schedule(cronExpr, async () => {
  console.log(`[cron] Scheduled scrape starting (every ${SCRAPE_INTERVAL_HOURS}h)...`);
  await runAllScrapers();
  console.log('[cron] Scheduled scrape complete.');
});

console.log(`[cron] Scrape scheduled: ${cronExpr} (every ${SCRAPE_INTERVAL_HOURS}h)`);

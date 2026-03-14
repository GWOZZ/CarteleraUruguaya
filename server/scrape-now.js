/**
 * Manual scrape trigger — run with: npm run scrape
 */
const { runAllScrapers } = require('./scrape-orchestrator');

(async () => {
  console.log('Running manual scrape...\n');
  const results = await runAllScrapers();
  console.log('\nResults:', JSON.stringify(results, null, 2));
  process.exit(0);
})();

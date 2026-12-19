/** Entry point: read the config, open the memory store, start the server. */
import { ConfigError, loadConfig, now } from './config.ts';
import { MemoryStore } from './memory/store.ts';
import { tavily } from './search.ts';
import { createApp } from './server.ts';

try {
  const config = loadConfig();
  const store = new MemoryStore(config.dbPath);
  const app = createApp({
    store,
    model: config.model,
    modelName: config.modelName,
    search: tavily(config.tavilyKey),
    now,
  });
  app.listen(config.port, () => {
    console.log(`\n  Chat:   http://localhost:${config.port}`);
    console.log(`  Model:  ${config.modelName}`);
    console.log(`  Memory: ${config.dbPath} (${store.count()} stored exchanges)\n`);
    if (process.env.AGENT_NOW) console.log(`  Clock override: AGENT_NOW=${process.env.AGENT_NOW}\n`);
  });
} catch (err) {
  if (err instanceof ConfigError) {
    console.error(`\n  Cannot start: ${err.message}\n`);
    process.exit(1);
  }
  throw err;
}

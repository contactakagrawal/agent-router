import { once } from 'node:events';
import { createCasesAgent } from './app.js';

const { app, close } = await createCasesAgent({
  mcpUrl: process.env.CASES_AGENT_MCP_URL
    || `http://127.0.0.1:${process.env.CASES_PORT || 3002}/mcp`,
});
try {
  const server = app.listen(Number(process.env.CASES_AGENT_PORT ?? 3003), '127.0.0.1');
  await once(server, 'listening');
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
    server.close(() => { void close(); });
  });
  console.log(JSON.stringify({ event: 'listening', service: 'Cases Agent', port: server.address().port }));
} catch (error) {
  await close();
  throw error;
}

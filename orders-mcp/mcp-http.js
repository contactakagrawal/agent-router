import express from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

export function mcpApp(name, register, capabilities) {
  const app = express();
  app.use(express.json({ limit: '64kb' }));
  app.get('/health', (_req, res) => res.json({ status: 'ok' }));
  app.post('/mcp', async (req, res) => {
    const server = new McpServer({ name, version: '1.0.0' }, { capabilities });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.once('close', () => { void server.close().catch(() => {}); });
    register(server);
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  app.all('/mcp', (_req, res) => res.status(405).set('Allow', 'POST').json({
    jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Method not allowed' },
  }));
  app.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    res.status(error.status ?? 500).json({
      jsonrpc: '2.0', id: null, error: { code: -32603, message: 'Request failed' },
    });
  });
  return app;
}

export function readTool(server, name, description, inputSchema, handler, metadata) {
  server.registerTool(name, {
    description, inputSchema, _meta: metadata,
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async (input) => {
    const result = handler(input);
    return { structuredContent: result, content: [{ type: 'text', text: JSON.stringify(result) }] };
  });
}

export const detail = (item, field) => item ? { found: true, [field]: item } : { found: false };

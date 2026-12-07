import { createHash, timingSafeEqual } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import express from 'express';
import { z } from 'zod';
import { registerDateTimeApp } from './date-time.js';

const resourceUri = 'ui://agent-router/order-summary-v3.html';
const orderViewPath = '/api/apps/orders_getOrders';
const mimeType = 'text/html;profile=mcp-app';
const digest = (value) => createHash('sha256').update(value).digest();
const replySchema = z.object({
  response: z.string(),
  conversationId: z.string(),
  traceId: z.string(),
  apps: z.array(z.object({
    type: z.literal('mcp-app'),
    resourceUrl: z.string(),
    toolResult: z.object({ structuredContent: z.object({ orders: z.array(z.unknown()).optional() }).optional() }),
  })).optional(),
});

export function createRouterMcpApp({ routerUrl, token }) {
  const base = new URL(routerUrl);
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password) {
    throw new Error('AGENT_ROUTER_URL must use HTTP(S) without embedded credentials.');
  }
  const chat = new URL('/api/chat', base);
  const ordersView = new URL(orderViewPath, base);
  const expectedAuth = token ? digest(`Bearer ${token}`) : undefined;

  function createServer() {
    const server = new McpServer({ name: 'agent-router', version: '1.0.0' }, {
      capabilities: { extensions: { 'io.modelcontextprotocol/ui': {} } },
    });
    server.registerTool('ask_agent_router', {
      title: 'Ask AgentRouter',
      description: 'Forward a user prompt to AgentRouter. Use for orders and support-case questions. Returns the answer and trace IDs, with an interactive table when the Router returns an Orders view.',
      annotations: { title: 'Ask AgentRouter', readOnlyHint: true, openWorldHint: true },
      inputSchema: z.strictObject({
        message: z.string().trim().min(1).max(8000),
        conversationId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),
      }),
      _meta: { ui: { resourceUri } },
    }, async (input, { signal }) => {
      try {
        const response = await fetch(chat, {
          method: 'POST', redirect: 'error',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(input),
          signal: AbortSignal.any([signal, AbortSignal.timeout(100000)]),
        });
        if (!response.ok) {
          const code = await response.json().then((body) => body?.error?.code).catch(() => undefined);
          const detail = typeof code === 'string' && /^[A-Z0-9_]{1,64}$/.test(code) ? ` (${code})` : '';
          return toolError(`AgentRouter returned HTTP ${response.status}${detail}.`);
        }
        const { response: answer, conversationId, traceId, apps } = replySchema.parse(await response.json());
        const orders = apps?.find(({ resourceUrl }) => resourceUrl === orderViewPath)
          ?.toolResult.structuredContent?.orders;
        return {
          content: [{ type: 'text', text: `${answer}\n\nConversation ID: ${conversationId}\nTrace ID: ${traceId}` }],
          structuredContent: { response: answer, conversationId, traceId, ...(orders ? { orders } : {}) },
        };
      } catch {
        return toolError('AgentRouter could not complete the request.');
      }
    });
    server.registerResource('AgentRouter response', resourceUri, { mimeType }, async () => {
      const response = await fetch(ordersView, { redirect: 'error', signal: AbortSignal.timeout(8000) });
      if (!response.ok || !/^text\/html;\s*profile=mcp-app(?:;|$)/i.test(response.headers.get('content-type') ?? '')) {
        await response.body?.cancel();
        throw new Error('AgentRouter could not supply the Orders view.');
      }
      return { contents: [{ uri: resourceUri, mimeType, text: await response.text() }] };
    });
    registerDateTimeApp(server);
    return server;
  }

  const app = express();
  app.disable('x-powered-by');
  app.get('/health', (_req, res) => res.json({ status: 'ok' }));
  app.use('/mcp', (req, res, next) => {
    if (expectedAuth && !timingSafeEqual(digest(req.get('authorization') ?? ''), expectedAuth)) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    next();
  });
  app.use(express.json({ limit: '64kb' }));
  app.post('/mcp', async (req, res) => {
    const server = createServer();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined, enableJsonResponse: true,
    });
    res.once('close', () => { void server.close().catch(() => {}); });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  app.all('/mcp', (_req, res) => res.status(405).set('Allow', 'POST').json({
    jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Method not allowed' },
  }));
  return app;
}

function toolError(text) {
  return { isError: true, content: [{ type: 'text', text }] };
}

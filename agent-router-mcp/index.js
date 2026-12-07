import { z } from 'zod';
import { createRouterMcpApp } from './app.js';
import { serve } from './http.js';

const portNumber = z.coerce.number().int().min(1).max(65535);
const port = portNumber.parse(process.env.ROUTER_MCP_PORT ?? 3004);
const noAuthPort = portNumber.optional().parse(process.env.ROUTER_MCP_NO_AUTH_PORT);
const routerUrl = process.env.AGENT_ROUTER_URL ?? 'http://127.0.0.1:3000';
const token = process.env.ROUTER_MCP_TOKEN;

if (noAuthPort !== undefined) {
  if (noAuthPort === port) throw new Error('The token and no-auth listeners must use different ports.');
  if (!token?.trim()) throw new Error('Set ROUTER_MCP_TOKEN before enabling a second, no-auth listener.');
}

const primary = await serve(createRouterMcpApp({ routerUrl, token }), port, 'AgentRouter MCP');
if (noAuthPort !== undefined) {
  try {
    await serve(createRouterMcpApp({ routerUrl }), noAuthPort, 'AgentRouter MCP (no auth, loopback)');
  } catch (error) {
    await new Promise((resolve) => primary.close(resolve));
    throw error;
  }
}

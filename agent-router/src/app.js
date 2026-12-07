import { randomUUID } from 'node:crypto';
import { openai } from '@ai-sdk/openai';
import express from 'express';
import pino from 'pino';
import { z } from 'zod';
import registeredTools from '../agent-tools/index.js';
import { AgentFactory, modelFailure } from './agents.js';
import { CapabilityRegistry, checkCapabilityOverlap, GovernanceStore } from './capabilities.js';
import { hash, loadPrompt, validateConfig } from './config.js';
import { AgentRegistry } from './remote-agents.js';
import { ConversationMemory } from './memory.js';
import { appMimeType, MCPClientManager, MCPRegistry } from './mcp.js';
import { span, traceSanitizer, TraceStore } from './observability.js';

const chatInput = z.strictObject({
  message: z.string().trim().min(1).max(8000),
  conversationId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),
});

export async function createApplication(input, {
  model, localTools = registeredTools, debug = process.env.NODE_ENV === 'development',
  logger = pino({ level: process.env.LOG_LEVEL ?? 'info' }),
} = {}) {
  const config = validateConfig(input);
  const agents = new AgentRegistry(config.agents);
  const servers = new MCPRegistry(config.mcp);
  const mcp = new MCPClientManager(servers);
  const governance = new GovernanceStore(config.governanceWindowMs);
  const capabilities = new CapabilityRegistry(servers, agents.configs, governance, localTools);
  const configHash = hash(JSON.stringify({
    ...config, localTools: capabilities.list().filter(({ type }) => type === 'local'),
  }));
  const sanitizer = traceSanitizer(config.trace);
  const languageModel = model ?? openai(config.model);
  const factory = new AgentFactory(languageModel, config.model, sanitizer);
  const traces = new TraceStore(logger);
  const memory = new ConversationMemory();
  const routerPrompt = await loadPrompt(config.router.instructions);

  try {
    await mcp.connect();
    capabilities.bind(mcp);
    if (config.checkCapabilityOverlap) {
      await checkCapabilityOverlap(capabilities, governance, { model: languageModel, logger, configHash });
    }
  } catch (error) {
    await mcp.close();
    throw error;
  }

  const router = { ...config.router, ...routerPrompt, name: 'Router Agent', tools: capabilities.tools() };
  const app = express();
  app.disable('x-powered-by');
  app.use('/api/chat', (req, res, next) => {
    res.locals.ids = { requestId: randomUUID(), conversationId: randomUUID(), traceId: randomUUID() };
    res.locals.rejectTrace = (code) => traces.start({ ...res.locals.ids, configHash })
      .emit('request.rejected', { ...span(null), error: code });
    res.set('X-Request-ID', res.locals.ids.requestId);
    next();
  });
  app.use(express.json({ limit: '64kb' }));

  app.post('/api/chat', async (req, res) => {
    const input = chatInput.safeParse(req.body);
    if (!input.success) return fail(res, 400, 'INVALID_REQUEST', 'Provide a message and an optional valid conversation ID.');
    const ids = res.locals.ids;
    const { message, conversationId = ids.conversationId } = input.data;
    ids.conversationId = conversationId;
    delete res.locals.rejectTrace;
    const context = traces.start({ ...ids, configHash });
    const requestSpan = span(null);
    const started = performance.now();
    const controller = new AbortController();
    const disconnected = () => {
      if (!res.writableEnded) controller.abort(new DOMException('Client disconnected', 'AbortError'));
    };
    res.once('close', disconnected);
    const apps = [];
    let response;
    let errorCode;
    try {
      response = await memory.turn(conversationId, message, async (messages) => factory.run(router, {
        messages, traceContext: context, parentSpanId: requestSpan.spanId, abortSignal: controller.signal,
        collectApp: (capability, toolResult) => apps.push({
          type: 'mcp-app',
          resourceUrl: `/api/apps/${encodeURIComponent(capability)}`,
          mimeType: appMimeType,
          toolResult,
        }),
      }));
      if (!controller.signal.aborted) res.json({ ...ids, response, ...(apps.length ? { apps } : {}) });
    } catch (error) {
      if (controller.signal.aborted) {
        errorCode = 'CLIENT_DISCONNECTED';
      } else {
        const failure = chatFailure(error);
        errorCode = failure.code;
        fail(res, failure.status, failure.code, failure.message);
      }
    } finally {
      res.off('close', disconnected);
      context.emit('request.finished', {
        ...requestSpan, response: sanitizer.summarizeResponse(response), error: errorCode,
        durationMs: Math.round(performance.now() - started),
      });
    }
  });

  app.get('/api/apps/:capability', async (req, res) => {
    const entry = capabilities.entries.get(req.params.capability);
    if (entry?.metadata.type !== 'mcp') return fail(res, 404, 'APP_NOT_FOUND', 'MCP App not found.');
    const { serverId, name } = entry.target;
    try {
      const html = await mcp.readApp(serverId, name);
      if (html === undefined) return fail(res, 404, 'APP_NOT_FOUND', 'MCP App not found.');
      res.set({
        'Content-Type': appMimeType,
        'Content-Security-Policy': "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      }).send(html);
    } catch {
      fail(res, 502, 'APP_UNAVAILABLE', 'The MCP server could not provide the app view.');
    }
  });

  app.get('/health', async (_req, res) => {
    const dependencies = await mcp.status();
    const ready = dependencies.every(({ status }) => status === 'connected');
    res.status(ready ? 200 : 503).json({ status: ready ? 'ok' : 'degraded', dependencies });
  });

  if (debug) {
    app.get('/api/capabilities', (_req, res) => res.json(capabilities.list()));
    app.get('/api/agents', (_req, res) => res.json(agents.list()));
    app.get('/api/mcp-servers', async (_req, res) => res.json(await mcp.status()));
    app.get('/api/traces/:traceId', (req, res) => {
      if (!z.uuid().safeParse(req.params.traceId).success) return fail(res, 400, 'INVALID_TRACE_ID', 'Invalid trace ID.');
      const trace = traces.get(req.params.traceId);
      return trace ? res.json(trace) : fail(res, 404, 'TRACE_NOT_FOUND', 'Trace not found.');
    });
    app.get('/api/governance/issues', (_req, res) => res.json([...governance.issues.values()]));
  }

  app.use((_req, res) => fail(res, 404, 'NOT_FOUND', 'Endpoint not found.'));
  app.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    if (error.type === 'entity.too.large') return fail(res, 413, 'BODY_TOO_LARGE', 'Request body too large.');
    if (error.type === 'entity.parse.failed') return fail(res, 400, 'INVALID_JSON', 'Invalid JSON body.');
    fail(res, 500, 'INTERNAL_ERROR', 'Unexpected server error.');
  });

  return { app, close: () => mcp.close() };
}

function chatFailure(error) {
  if (error.code === 'CONVERSATION_BUSY') {
    return { status: 409, code: error.code, message: error.message };
  }
  if (error.name === 'TimeoutError') {
    return { status: 504, code: 'REQUEST_TIMEOUT', message: 'The request timed out.' };
  }
  const provider = modelFailure(error);
  if (provider?.providerStatus === 429) {
    const quotaCodes = [
      'insufficient_quota', 'billing_hard_limit_reached', 'credit_balance_exhausted',
      'organization_spend_limit_exceeded', 'project_spend_limit_exceeded',
      'organization_usage_limit_exceeded', 'usage_limit_exceeded',
    ];
    if (quotaCodes.includes(provider.providerCode)) {
      return { status: 503, code: 'MODEL_QUOTA_EXCEEDED', message: 'The model provider reported exhausted API quota.' };
    }
    return { status: 503, code: 'MODEL_PROVIDER_LIMIT', message: 'The model provider returned HTTP 429.' };
  }
  return { status: 502, code: 'EXECUTION_FAILED', message: 'The agent could not complete the request.' };
}

function fail(res, status, code, message) {
  const ids = res.locals.ids ?? {};
  res.locals.rejectTrace?.(code);
  return res.status(status).json({ ...ids, error: { code, message } });
}

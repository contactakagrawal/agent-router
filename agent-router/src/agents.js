import { APICallError, Output, stepCountIs, ToolLoopAgent } from 'ai';
import { z } from 'zod';
import { hash, loadPrompt } from './config.js';
import { span } from './observability.js';

const specialistOutput = Output.object({
  schema: z.strictObject({
    summary: z.string(),
    outcome: z.enum(['complete', 'partial', 'unavailable']),
  }),
});

export class AgentRegistry {
  constructor(configs) {
    this.configs = new Map(configs.map((config) => [config.id, config]));
  }

  list() {
    return Array.from(this.configs.values(), ({
      id, name, description, owner, enabled, mcpServers, allowedTools, execution,
    }) => ({ id, name, description, owner, enabled, mcpServers, allowedTools, execution }));
  }
}

export class AgentFactory {
  agents = new Map();

  constructor(model, modelId, sanitizer) {
    this.model = model;
    this.modelId = modelId;
    this.sanitizer = sanitizer;
  }

  async register(config, mcp) {
    const tools = Object.fromEntries(config.allowedTools.map((entry) => {
      const [serverId, name] = entry.split('.');
      return [`${serverId}_${name}`, mcp.tool(serverId, name)];
    }));
    this.agents.set(config.id, {
      ...config.execution, ...await loadPrompt(config.instructions), name: config.name, tools,
    });
  }

  async delegate(id, { task, context }, { traceContext, parentSpanId, abortSignal }) {
    try {
      const result = await this.run(this.agents.get(id), {
        messages: [{ role: 'user', content: JSON.stringify({ task, context }) }],
        traceContext, parentSpanId, abortSignal, structured: true,
      });
      return { ok: result.outcome !== 'unavailable', ...result };
    } catch (error) {
      abortSignal?.throwIfAborted();
      return { ok: false, error: error.name === 'TimeoutError' ? 'AGENT_TIMEOUT' : 'AGENT_FAILED' };
    }
  }

  async run(config, { messages, traceContext, parentSpanId, abortSignal, structured = false }) {
    const { sanitize, summarizeResponse } = this.sanitizer;
    const executionSpan = span(parentSpanId);
    const metadata = { ...executionSpan, agent: config.name, model: this.modelId, promptHash: config.promptHash };
    const emit = (event, details) => traceContext.emit(event, { ...metadata, ...details });
    const started = performance.now();
    const deadline = AbortSignal.timeout(config.timeoutMs);
    const signal = abortSignal ? AbortSignal.any([abortSignal, deadline]) : deadline;
    const evidence = [];
    const tools = Object.fromEntries(Object.entries(config.tools).map(([name, original]) => [name, {
      ...original,
      execute: async (input, options) => {
        signal.throwIfAborted();
        const toolSpan = span(executionSpan.spanId);
        const trace = { ...toolSpan, capability: name, toolCallId: hash(options.toolCallId).slice(0, 20) };
        const started = performance.now();
        emit('tool.started', { ...trace, input: sanitize(input) });
        try {
          const output = await original.execute(input, {
            ...options, abortSignal: signal,
            traceContext: { ...traceContext, emit: (event, details) => emit(event, { ...trace, ...details }) },
            parentSpanId: toolSpan.spanId,
          });
          signal.throwIfAborted();
          if (structured) evidence.push({ capability: name, spanId: toolSpan.spanId, result: output });
          emit('tool.finished', {
            ...trace, output: sanitize(output), failed: output?.ok === false,
            durationMs: Math.round(performance.now() - started),
          });
          return output;
        } catch (error) {
          emit('tool.failed', { ...trace, error: signal.aborted ? signal.reason.name : 'TOOL_FAILED',
            durationMs: Math.round(performance.now() - started) });
          throw error;
        }
      },
    }]));

    emit('agent.started', { availableCapabilities: Object.keys(tools) });
    try {
      const agent = new ToolLoopAgent({
        model: this.model, instructions: config.instructions, tools,
        stopWhen: stepCountIs(config.maxSteps),
        maxRetries: 0,
        maxOutputTokens: 3000,
        ...(structured ? { output: specialistOutput } : {}),
        onStepFinish: (step) => {
          emit('model.step', {
            finishReason: step.finishReason,
            toolCalls: step.toolCalls.map(({ toolName, toolCallId, invalid }) => ({
              capability: Object.hasOwn(tools, toolName) ? toolName : '[unknown]',
              toolCallId: hash(toolCallId).slice(0, 20), invalid: Boolean(invalid),
            })),
            usage: tokenUsage(step.usage),
          });
        },
      });
      const result = await agent.generate({ messages, abortSignal: signal });
      signal.throwIfAborted();
      if (result.finishReason !== 'stop') throw new Error('Agent did not complete');
      const response = structured ? {
        ...result.output,
        outcome: evidence.some(({ result }) => !result.ok)
          ? (evidence.some(({ result }) => result.ok) ? 'partial' : 'unavailable')
          : result.output.outcome,
        evidence,
        sources: evidence.filter(({ result }) => result.ok).map(({ capability, spanId }) => ({ capability, spanId })),
      } : result.text.trim();
      if (!structured && !response) throw new Error('Empty agent response');
      emit('agent.finished', {
        output: structured ? sanitize(response) : summarizeResponse(response), usage: tokenUsage(result.totalUsage),
        durationMs: Math.round(performance.now() - started),
      });
      return response;
    } catch (error) {
      emit('agent.failed', {
        error: signal.aborted ? signal.reason.name : 'GENERATION_FAILED',
        ...modelFailure(error),
        durationMs: Math.round(performance.now() - started),
      });
      signal.throwIfAborted();
      throw error;
    }
  }
}

export function modelFailure(error) {
  if (!APICallError.isInstance(error)) return undefined;
  const upstream = error.data?.error;
  const knownCodes = [
    'insufficient_quota', 'rate_limit_exceeded', 'invalid_api_key', 'model_not_found',
    'invalid_json_schema', 'context_length_exceeded', 'billing_hard_limit_reached',
    'credit_balance_exhausted', 'organization_spend_limit_exceeded', 'project_spend_limit_exceeded',
    'organization_usage_limit_exceeded', 'usage_limit_exceeded', 'rate_limit_error', 'slow_down',
  ];
  return {
    providerStatus: error.statusCode,
    providerCode: [upstream?.code, upstream?.type].find((value) => knownCodes.includes(value)),
  };
}

function tokenUsage(usage) {
  if (usage) return {
    inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, totalTokens: usage.totalTokens,
  };
}

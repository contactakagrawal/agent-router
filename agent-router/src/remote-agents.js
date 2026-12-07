import { z } from 'zod';

export const delegationInput = z.strictObject({
  task: z.string().trim().min(1).max(4000),
  context: z.string().max(8000).nullable(),
});

const delegationResult = z.object({
  outcome: z.enum(['complete', 'partial', 'unavailable', 'needs_clarification']),
  summary: z.string().trim().min(1).max(16000),
  evidence: z.array(z.unknown()).max(30).optional(),
});

export class AgentRegistry {
  constructor(configs) {
    this.configs = new Map(configs.map((config) => [config.id, config]));
  }

  list() {
    return Array.from(this.configs.values(), ({ id, name, description, owner, enabled, timeoutMs }) => ({
      id, name, description, owner, enabled, timeoutMs,
    }));
  }
}

export async function delegateToAgent(agent, input, { abortSignal, traceContext, parentSpanId }) {
  const deadline = AbortSignal.timeout(agent.timeoutMs);
  const signal = abortSignal ? AbortSignal.any([abortSignal, deadline]) : deadline;
  try {
    const response = await fetch(agent.url, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'content-type': 'application/json',
        'x-request-id': traceContext.requestId,
        'x-trace-id': traceContext.traceId,
        'x-parent-span-id': parentSpanId,
      },
      body: JSON.stringify(input),
      signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      traceContext.emit('delegation.http_error', { remoteAgent: agent.id, httpStatus: response.status });
      return { ok: false, error: 'AGENT_FAILED' };
    }
    const result = delegationResult.safeParse(await response.json());
    if (!result.success) return { ok: false, error: 'AGENT_INVALID_RESPONSE' };
    traceContext.emit('delegation.received', { remoteAgent: agent.id, outcome: result.data.outcome });
    return { ok: result.data.outcome !== 'unavailable', ...result.data };
  } catch (error) {
    abortSignal?.throwIfAborted();
    if (error instanceof SyntaxError) return { ok: false, error: 'AGENT_INVALID_RESPONSE' };
    return { ok: false, error: deadline.aborted ? 'AGENT_TIMEOUT' : 'AGENT_FAILED' };
  }
}

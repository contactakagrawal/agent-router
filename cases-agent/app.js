import { readFile } from 'node:fs/promises';
import { createMCPClient } from '@ai-sdk/mcp';
import { openai } from '@ai-sdk/openai';
import { Output, stepCountIs, ToolLoopAgent } from 'ai';
import express from 'express';
import { z } from 'zod';

const input = z.strictObject({
  task: z.string().trim().min(1).max(4000),
  context: z.string().max(8000).nullable().optional(),
});
const output = Output.object({ schema: z.strictObject({
  summary: z.string(),
  outcome: z.enum(['complete', 'partial', 'unavailable', 'needs_clarification']),
}) });

export async function createCasesAgent({ mcpUrl, model = openai(process.env.OPENAI_MODEL || 'gpt-4.1-mini') }) {
  const instructions = await readFile(new URL('./prompt.md', import.meta.url), 'utf8');
  const client = await createMCPClient({ transport: {
    type: 'http', url: mcpUrl,
    fetch: (url, options) => fetch(url, {
      ...options,
      signal: AbortSignal.any([AbortSignal.timeout(5000), ...(options?.signal ? [options.signal] : [])]),
    }),
  } });
  try {
    const discovered = await client.tools();
    const tools = Object.fromEntries(['getCases', 'getCaseDetails', 'getCaseHistory'].map((name) => {
      if (!discovered[name]) throw new Error(`Missing Cases MCP tool: ${name}`);
      return [`cases_${name}`, discovered[name]];
    }));
    const agent = new ToolLoopAgent({
      model, instructions, tools, output, maxRetries: 0, maxOutputTokens: 3000, stopWhen: stepCountIs(10),
    });
    const app = express();
    app.use(express.json({ limit: '64kb' }));
    app.get('/health', (_req, res) => res.json({ status: 'ok' }));
    app.post('/api/tasks', async (req, res) => {
      const parsed = input.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: 'INVALID_TASK' });
      const cancellation = new AbortController();
      res.once('close', () => cancellation.abort());
      const abortSignal = AbortSignal.any([cancellation.signal, AbortSignal.timeout(30000)]);
      try {
        const result = await agent.generate({ prompt: JSON.stringify(parsed.data), abortSignal });
        const evidence = result.steps.flatMap((step) => step.toolResults.map((item) => ({
          capability: item.toolName,
          input: item.input,
          result: item.output?.structuredContent ?? item.output,
          failed: Boolean(item.output?.isError),
        }))).slice(0, 30);
        const outcome = evidence.some(({ failed }) => failed)
          ? (evidence.some(({ failed }) => !failed) ? 'partial' : 'unavailable')
          : result.output.outcome;
        if (!cancellation.signal.aborted) res.json({ ...result.output, outcome, evidence });
      } catch {
        if (!cancellation.signal.aborted) res.status(502).json({ error: 'TASK_FAILED' });
      }
    });
    return { app, close: () => client.close() };
  } catch (error) {
    await client.close();
    throw error;
  }
}

import agents from './agents.json' with { type: 'json' };
import mcp from './mcp.json' with { type: 'json' };

const envNumber = (name, fallback) => Number(process.env[name] ?? fallback);

export default {
  model: process.env.OPENAI_MODEL || 'gpt-4.1-mini',
  router: {
    instructions: '../prompts/router.md',
    maxSteps: envNumber('ROUTER_MAX_STEPS', 12),
    timeoutMs: envNumber('ROUTER_TIMEOUT_MS', 90000),
  },
  // These values are public only because the bundled examples use fictional records.
  trace: {
    fields: [
      'orders', 'order', 'orderId', 'productName', 'status', 'createdAt', 'cases', 'case',
      'caseId', 'title', 'description', 'priority', 'history', 'date', 'event',
    ],
    numbers: ['quantity'],
    referencePattern: String.raw`\b(?:ORD-\d{1,12}|CASE-\d{1,12}|\d{4}-\d{2}-\d{2}|PENDING|IN_PROGRESS|COMPLETED|CANCELLED|OPEN|RESOLVED|CLOSED|HIGH|MEDIUM|LOW)\b`,
  },
  checkCapabilityOverlap: process.env.CHECK_CAPABILITY_OVERLAP === 'true',
  governanceWindowMs: envNumber('GOVERNANCE_WINDOW_MS', 60000),
  mcp,
  agents,
};

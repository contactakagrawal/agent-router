import { randomUUID } from 'node:crypto';
import { hash } from './config.js';

const envelopeFields = [
  'ok', 'error', 'data', 'found', 'summary', 'outcome', 'sources', 'capability', 'spanId',
  'evidence', 'input', 'result', 'failed', 'task', 'context', 'candidateCapabilities', 'selectedCapability',
  'severity', 'reason', 'recorded', 'issueId',
];
const frameworkValues = new Set([
  'complete', 'partial', 'unavailable', 'info', 'warning', 'error', 'INVALID_TOOL_INPUT',
  'MCP_TOOL_FAILED', 'MCP_UNAVAILABLE', 'MCP_RESULT_UNAVAILABLE', 'AGENT_FAILED', 'AGENT_TIMEOUT',
  'INVALID_REPORT', 'INVALID_CAPABILITIES', 'AGENT_INVALID_RESPONSE', 'needs_clarification',
]);

export const summarizeText = (value) => ({ redacted: true, length: value.length });

export function traceSanitizer({ fields = [], numbers = [], referencePattern } = {}) {
  const allowedFields = new Set([...envelopeFields, ...fields, ...numbers]);
  const publicNumbers = new Set(numbers);
  const reference = referencePattern ? new RegExp(referencePattern, 'g') : null;
  const wholeReference = referencePattern ? new RegExp(`^(?:${referencePattern})$`) : null;

  function sanitize(value, depth = 0, key = '') {
    if (depth >= 9) return '[truncated]';
    if (typeof value === 'string') {
      const safe = value.length <= 80 && allowedFields.has(key)
        && (frameworkValues.has(value) || wholeReference?.test(value));
      return safe ? value : summarizeText(value);
    }
    if (value === null || typeof value === 'boolean') return value;
    if (typeof value === 'number') return publicNumbers.has(key) ? value : '[number]';
    if (Array.isArray(value)) return value.slice(0, 15).map((item) => sanitize(item, depth + 1, key));
    if (value && typeof value === 'object') {
      const entries = Object.entries(value).filter(([field]) => allowedFields.has(field));
      return Object.fromEntries(entries.slice(0, 30).map(([field, item]) => [field, sanitize(item, depth + 1, field)]));
    }
    return null;
  }

  function summarizeResponse(value) {
    if (typeof value !== 'string') return null;
    const matches = reference ? value.slice(0, 16000).match(reference) ?? [] : [];
    return { ...summarizeText(value), references: [...new Set(matches)].slice(0, 30) };
  }

  return { sanitize, summarizeResponse };
}

export class TraceStore {
  traces = new Map();

  constructor(logger, limit = 100) {
    this.logger = logger;
    this.limit = limit;
  }

  start(context) {
    const trace = { ...context, timestamp: new Date().toISOString(), events: [] };
    this.traces.set(trace.traceId, trace);
    if (this.traces.size > this.limit) this.traces.delete(this.traces.keys().next().value);
    const base = { ...context, conversationId: hash(context.conversationId).slice(0, 20) };
    return {
      ...context,
      emit: (event, details) => {
        const entry = { timestamp: new Date().toISOString(), event, ...details };
        if (trace.events.length < 499 || event === 'request.finished') trace.events.push(entry);
        else trace.truncated = true;
        this.logger.info({ ...base, ...entry }, event);
      },
    };
  }

  get(id) {
    return this.traces.get(id);
  }
}

export function span(parentSpanId) {
  return { spanId: randomUUID(), parentSpanId };
}

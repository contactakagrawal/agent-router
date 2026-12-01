import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';

const name = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,30}$/);
const text = z.string().trim().min(1).max(1000);
const execution = z.strictObject({
  maxSteps: z.int().min(1).max(30),
  timeoutMs: z.int().min(10).max(300000),
});
const schema = z.strictObject({
  model: text,
  router: execution.extend({ instructions: text }),
  trace: z.strictObject({
    fields: z.array(name).max(50),
    numbers: z.array(name).max(20),
    referencePattern: z.string().min(1).max(500).refine((value) => {
      try {
        return !new RegExp(value).test('');
      } catch {
        return false;
      }
    }, 'Expected a regular expression that does not match empty text'),
  }).optional(),
  checkCapabilityOverlap: z.boolean().default(false),
  governanceWindowMs: z.int().min(0).max(86400000),
  mcp: z.array(z.strictObject({
    id: name,
    url: z.url({ protocol: /^https?$/, normalize: true }).refine((value) => {
      const url = new URL(value);
      return !url.username && !url.password;
    }, 'MCP URL must omit credentials'),
    exposeToRouter: z.boolean(),
    allowedTools: z.array(name).optional(),
    owner: text,
  })),
  agents: z.array(z.strictObject({
    id: name,
    name: text,
    description: text,
    instructions: text,
    mcpServers: z.array(name).min(1),
    allowedTools: z.array(z.string().regex(/^[A-Za-z][\w-]*\.[A-Za-z][\w-]*$/)).min(1),
    execution,
    owner: text,
    enabled: z.boolean(),
  })),
});

export function unique(values, label) {
  const seen = new Set();
  for (const value of values) {
    if (seen.has(value)) throw new Error(`Duplicate ${label}: ${value}`);
    seen.add(value);
  }
}

export const hash = (value) => createHash('sha256').update(value).digest('hex');
export function validateConfig(input) {
  const config = schema.parse(input);
  unique(config.agents.map(({ id }) => id), 'agent ID');
  unique(config.mcp.map(({ id }) => id), 'MCP server ID');
  const servers = new Map(config.mcp.map((server) => [server.id, server]));
  for (const server of servers.values()) {
    unique(server.allowedTools ?? [], `MCP allowlist entry for ${server.id}`);
    if (server.exposeToRouter && !server.allowedTools?.length) {
      throw new Error(`Router-visible MCP server ${server.id} requires a tool allowlist`);
    }
  }
  for (const agent of config.agents) {
    unique(agent.mcpServers, `MCP reference for ${agent.id}`);
    unique(agent.allowedTools, `agent allowlist entry for ${agent.id}`);
    for (const id of agent.mcpServers) {
      if (!servers.has(id)) throw new Error(`Agent ${agent.id} references unknown MCP server ${id}`);
    }
    for (const entry of agent.allowedTools) {
      const [serverId, toolName] = entry.split('.');
      if (!agent.mcpServers.includes(serverId)) throw new Error(`Agent ${agent.id} cannot reference ${entry}`);
      const server = servers.get(serverId);
      if (server.allowedTools && !server.allowedTools.includes(toolName)) {
        throw new Error(`Agent ${agent.id} tool is outside MCP allowlist: ${entry}`);
      }
      if (server.exposeToRouter && server.allowedTools.includes(toolName)) {
        throw new Error(`Sub-agent tool is reserved from direct Router exposure: ${entry}`);
      }
    }
  }
  return config;
}

export async function loadPrompt(path) {
  const instructions = await readFile(new URL(path, new URL('../config/', import.meta.url)), 'utf8');
  if (!instructions.trim()) throw new Error(`Empty prompt: ${path}`);
  return { instructions, promptHash: hash(instructions) };
}

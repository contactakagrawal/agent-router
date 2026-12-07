import { createMCPClient } from '@ai-sdk/mcp';
import Ajv from 'ajv';
import Ajv2019 from 'ajv/dist/2019.js';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { unique } from './config.js';

export const appMimeType = 'text/html;profile=mcp-app';

function appUri(definition) {
  const uri = definition?._meta?.ui?.resourceUri;
  return typeof uri === 'string' && uri.startsWith('ui://') ? uri : undefined;
}

export class MCPRegistry {
  constructor(servers) {
    this.servers = new Map(servers.map((server) => [server.id, server]));
  }
}

export class MCPClientManager {
  clients = new Map();
  definitions = new Map();

  constructor(registry) {
    this.registry = registry;
    this.validators = new Map([
      ['2019-09', addFormats(new Ajv2019({ strict: false }))],
      ['2020-12', addFormats(new Ajv2020({ strict: false }))],
      ['draft-07', addFormats(new Ajv({ strict: false }))],
    ]);
  }

  async connect() {
    // Wait for all connections to settle so cleanup also sees successful late connections.
    const results = await Promise.allSettled(Array.from(this.registry.servers.values(), async (server) => {
      try {
        const fetchWithDeadline = (input, init) => fetch(input, {
          ...init,
          signal: AbortSignal.any([AbortSignal.timeout(5000), ...(init?.signal ? [init.signal] : [])]),
        });
        const client = await createMCPClient({
          transport: { type: 'http', url: server.url, fetch: fetchWithDeadline },
        });
        this.clients.set(server.id, client);
        let page = await client.listTools();
        const tools = [...page.tools];
        const cursors = new Set();
        while (page.nextCursor != null) {
          if (cursors.has(page.nextCursor) || cursors.size >= 100) throw new Error('Invalid MCP discovery pagination');
          cursors.add(page.nextCursor);
          page = await client.listTools({ params: { cursor: page.nextCursor } });
          tools.push(...page.tools);
        }
        unique(tools.map(({ name }) => name), `MCP tool from ${server.id}`);
        this.definitions.set(server.id, new Map(tools.map((tool) => [tool.name, tool])));
      } catch {
        throw new Error(`MCP discovery failed for ${server.id}`);
      }
    }));
    const failures = results.filter(({ status }) => status === 'rejected');
    if (failures.length) throw new Error(failures.map(({ reason }) => reason.message).join(', '));
    for (const server of this.registry.servers.values()) {
      for (const name of server.allowedTools ?? []) this.requireTool(server.id, name);
    }
  }

  requireTool(serverId, name) {
    const definition = this.definitions.get(serverId)?.get(name);
    if (!definition) throw new Error(`Configured MCP tool was not discovered: ${serverId}.${name}`);
    return definition;
  }

  tool(serverId, name) {
    const definition = this.requireTool(serverId, name);
    const client = this.clients.get(serverId);
    const mapped = client.toolsFromDefinitions({ tools: [definition] })[name];
    const resourceUri = appUri(definition);
    const schema = definition.inputSchema;
    const dialect = schema.$schema?.match(/2019-09|2020-12|draft-07/)?.[0] ?? 'draft-07';
    const validate = this.validators.get(dialect).compile(schema);
    return {
      ...mapped,
      execute: async (input, options) => {
        if (!validate(input)) return { ok: false, error: 'INVALID_TOOL_INPUT' };
        try {
          const result = await mapped.execute(input, options);
          if (result.isError) return { ok: false, error: 'MCP_TOOL_FAILED' };
          const data = result.structuredContent ?? result.content
            ?.filter(({ type }) => type === 'text').map(({ text }) => text);
          if (data == null) return { ok: false, error: 'MCP_RESULT_UNAVAILABLE' };
          if (resourceUri) options?.collectApp?.(result);
          return { ok: true, data };
        } catch {
          options?.abortSignal?.throwIfAborted();
          return { ok: false, error: 'MCP_UNAVAILABLE' };
        }
      },
    };
  }

  async readApp(serverId, name) {
    const uri = appUri(this.definitions.get(serverId)?.get(name));
    if (!uri) return undefined;
    const { contents } = await this.clients.get(serverId).readResource({
      uri, options: { signal: AbortSignal.timeout(5000) },
    });
    return contents.find((item) => item.uri === uri && item.mimeType === appMimeType
      && typeof item.text === 'string')?.text;
  }

  async status() {
    return Promise.all(Array.from(this.registry.servers.values(), async ({ id, owner, exposeToRouter }) => {
      const metadata = { id, owner, transport: 'streamable-http', exposeToRouter };
      try {
        await this.clients.get(id).listTools({ options: { signal: AbortSignal.timeout(1500) } });
        return { ...metadata, status: 'connected' };
      } catch {
        return { ...metadata, status: 'unavailable' };
      }
    }));
  }

  async close() {
    await Promise.allSettled(Array.from(this.clients.values(), (client) => client.close()));
    this.clients.clear();
  }
}

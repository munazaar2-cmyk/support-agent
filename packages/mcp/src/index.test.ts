import { afterEach, describe, expect, it } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { z } from 'zod';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { ToolCallResult } from '@support-agent/core';
import type { ApiKeyAuth as DbApiKeyAuth } from '@support-agent/db';
import { createMcpRouter, type McpDeps } from './index.ts';

const TENANT = '11111111-1111-4111-8111-111111111111';
const KEY = 'sa_live_mcpkey01_' + 'd'.repeat(43);

function auth(kind: 'read' | 'write' | 'approver', tools: string[]): DbApiKeyAuth {
  return {
    keyId: `key-${kind}`,
    tenantId: TENANT,
    kind,
    allowedTools: tools,
    scopes: [],
    prefix: 'mcpkey01',
  };
}

const TOOLS = [
  {
    name: 'list_tickets',
    description: 'List tickets',
    risk: 'read' as const,
    inputSchema: z.object({ limit: z.number().int().min(1).max(100).default(20) }).strict(),
    outputSchema: z.object({ tickets: z.array(z.object({ id: z.string() })) }),
  },
  {
    name: 'propose_action',
    description: 'Propose an action',
    risk: 'write' as const,
    inputSchema: z.object({ type: z.string() }).strict(),
    outputSchema: z.object({ actionId: z.string() }),
  },
  {
    name: 'approve_action',
    description: 'Approve an action',
    risk: 'write' as const,
    inputSchema: z.object({ actionId: z.string().uuid() }).strict(),
    outputSchema: z.object({ status: z.string() }),
  },
];

const calls: { ctx: unknown; name: string; input: unknown }[] = [];

function registry() {
  return {
    list: () => TOOLS,
    call: async (ctx: unknown, name: string, input: unknown): Promise<ToolCallResult> => {
      calls.push({ ctx, name, input });
      const tool = TOOLS.find(candidate => candidate.name === name);
      if (!tool) {
        return { status: 'failure', error: { code: 'tool_not_found', message: 'Unknown tool.' } };
      }
      const parsed = tool.inputSchema.safeParse(input);
      if (!parsed.success) {
        return { status: 'failure', error: { code: 'invalid_input', message: 'Bad input.' } };
      }
      return { status: 'success', data: { tickets: [{ id: 't-1' }], actionId: 'a-1', status: 'executed' } };
    },
  };
}

interface RunningServer {
  server: Server;
  port: number;
}

async function startServer(deps: McpDeps): Promise<RunningServer> {
  const app = express();
  app.use('/mcp', createMcpRouter(deps));
  const server = app.listen(0);
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address() as AddressInfo;
  return { server, port: address.port };
}

async function connectClient(port: number, key: string): Promise<Client> {
  const client = new Client({ name: 'mcp-test', version: '0.0.1' });
  const transport = new StreamableHTTPClientTransport(
    new URL(`http://127.0.0.1:${port}/mcp`),
    { requestInit: { headers: { Authorization: `Bearer ${key}` } } },
  );
  await client.connect(transport);
  return client;
}

const running: Server[] = [];

afterEach(async () => {
  await Promise.all(running.splice(0).map(server =>
    new Promise<void>(resolve => {
      server.closeAllConnections?.();
      server.close(() => resolve());
    }),
  ));
});

function depsFor(
  authenticate: McpDeps['authenticate'],
): McpDeps {
  return { authenticate, registryFor: () => registry() };
}

describe('MCP server', () => {
  it('rejects session creation without a valid key', async () => {
    const { server, port } = await startServer(depsFor(async () => null));
    running.push(server);
    const client = new Client({ name: 'mcp-test', version: '0.0.1' });
    const transport = new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${port}/mcp`),
      { requestInit: { headers: { Authorization: 'Bearer wrong' } } },
    );
    await expect(client.connect(transport)).rejects.toThrow();
  });

  it('lists only the tools the key kind and allowlist permit', async () => {
    const { server, port } = await startServer(depsFor(async () =>
      auth('write', ['list_tickets', 'propose_action'])));
    running.push(server);
    const client = await connectClient(port, KEY);
    const { tools } = await client.listTools();
    const names = tools.map(tool => tool.name).sort();
    expect(names).toEqual(['list_tickets', 'propose_action']);
    await client.close();
  });

  it('lists approve_action only for approver keys', async () => {
    const { server, port } = await startServer(depsFor(async () =>
      auth('approver', ['approve_action', 'list_tickets'])));
    running.push(server);
    const client = await connectClient(port, KEY);
    const { tools } = await client.listTools();
    const names = tools.map(tool => tool.name).sort();
    expect(names).toEqual(['approve_action', 'list_tickets']);
    await client.close();
  });

  it('calls list_tickets and returns structured content', async () => {
    const { server, port } = await startServer(depsFor(async () =>
      auth('read', ['list_tickets'])));
    running.push(server);
    const client = await connectClient(port, KEY);
    const result = await client.callTool({ name: 'list_tickets', arguments: { limit: 3 } });
    expect(result.isError).not.toBe(true);
    expect(calls.at(-1)).toMatchObject({
      name: 'list_tickets',
      input: { limit: 3 },
    });
    expect(calls.at(-1)?.ctx).toMatchObject({ tenantId: TENANT, actor: 'mcp' });
    await client.close();
  });

  it('returns an error for tools outside the allowlist', async () => {
    const { server, port } = await startServer(depsFor(async () =>
      auth('read', ['list_tickets'])));
    running.push(server);
    const client = await connectClient(port, KEY);
    try {
      const result = await client.callTool({ name: 'propose_action', arguments: { type: 'refund' } });
      expect(result.isError).toBe(true);
    } finally {
      await client.close();
    }
  });

  it('fails the next call after the key is revoked mid-session', async () => {
    let valid = true;
    const { server, port } = await startServer(depsFor(async () =>
      valid ? auth('read', ['list_tickets']) : null));
    running.push(server);
    const client = await connectClient(port, KEY);
    const ok = await client.callTool({ name: 'list_tickets', arguments: {} });
    expect(ok.isError).not.toBe(true);

    valid = false;
    const denied = await client.callTool({ name: 'list_tickets', arguments: {} });
    expect(denied.isError).toBe(true);
    const content = denied.content as { type: string; text?: string }[];
    const text = content[0]?.text ?? '';
    expect(text).toContain('unauthorized');
    await client.close();
  });

  it('returns a tool error for invalid input', async () => {
    const { server, port } = await startServer(depsFor(async () =>
      auth('read', ['list_tickets'])));
    running.push(server);
    const client = await connectClient(port, KEY);
    const result = await client.callTool({ name: 'list_tickets', arguments: { limit: 'lots' } });
    expect(result.isError).toBe(true);
    await client.close();
  });
});

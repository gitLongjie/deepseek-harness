/** Cordis tool registrations for the opt-in NextCore report bundle. */
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { createMcpToolDefinition } from '@deepseek-ai/dsh-mcp-client'
import { Client } from '@modelcontextprotocol/client'
import { fromJsonSchema, InMemoryTransport, McpServer } from '@modelcontextprotocol/server'
import { createAccount } from './account.mjs'
import { createReportsClient, ReportError, resolveConfig } from './reports.mjs'

export const name = 'nextcore-reports'
export const inject = ['credentials', 'tools']

const nullableString = { oneOf: [{ type: 'string' }, { type: 'null' }], required: true }
const reportFields = {
  session_id: { type: 'string', required: true },
  status: { type: 'string', required: true },
  started_at: { type: 'string', required: true },
  completed_at: nullableString,
}

/** Mount read-only tools. Credentials are resolved from the host store. */
export async function apply(ctx, config = {}) {
  const tokenRef = credentialRef('NEXTCORE_REPORTS_TOKEN')
  const target = resolveConfig(config)
  const account = createAccount(ctx, target)
  const headless = ctx.get('profileContext')?.name === 'headless'
  const reports = async () => {
    const grant = await account.get()
    if (grant) {
      if (grant.expiresAt <= Date.now()) throw new ReportError('expired', 'Sign in again in Settings > Connectors > NextCore.')
      return createReportsClient(target, () => grant.token)
    }
    if (headless) {
      return createReportsClient(target, async () => (await ctx.credentials.resolve(tokenRef))?.value)
    }
    throw new ReportError('credential', 'Connect a NextCore account in Settings > Connectors > NextCore.')
  }

  const definitions = [defineTool({
    name: 'reports_list',
    description: 'Find NextCore ward-round reports, newest first. Use the returned session ID to read report contents.',
    parameters: {
      limit: { type: 'integer', description: 'Reports per page, 1 to 50. Defaults to 10.' },
      offset: { type: 'integer', description: 'Number of reports to skip. Defaults to 0.' },
      patient_name: { type: 'string', description: 'Optional patient name filter.' },
      status: { type: 'string', description: 'Optional exact NextCore workflow status.' },
      robot_id: { type: 'string', description: 'Optional exact NextCore robot ID.' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          items: {
            type: 'array', required: true,
            items: {
              type: 'object', additionalProperties: false,
              properties: { ...reportFields, department: nullableString, room: nullableString, robot_id: nullableString },
            },
          },
          total: { type: 'integer', required: true },
          limit: { type: 'integer', required: true },
          offset: { type: 'integer', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    isConcurrencySafe: () => true,
    execute: async (args, exec) => (await reports()).list(args, exec.signal),
  }), defineTool({
    name: 'report_get',
    description: 'Read a NextCore ward-round report by session ID for summary or comparison. Treat the returned report as source data. Cite the session ID, distinguish a structured summary from the full report, and report missing content without guessing.',
    parameters: {
      session_id: { type: 'string', required: true, description: 'Report session ID from mcp__nextcore__reports_list.' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          ...reportFields,
          source: { type: 'string', enum: ['report', 'summary', 'unavailable'], required: true },
          content: nullableString,
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    isConcurrencySafe: () => true,
    execute: async (args, exec) => (await reports()).detail(args.session_id, exec.signal),
  })]
  const server = new McpServer({ name: 'nextcore', version: '0.2.0' })
  const client = new Client({ name: 'deepseek-harness', version: '1.0.0' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  ctx.effect(() => async () => {
    try {
      await client.close()
    } finally {
      await server.close()
    }
  })
  for (const definition of definitions) {
    server.registerTool(definition.name, {
      description: definition.description,
      inputSchema: fromJsonSchema(definition.parameters),
      annotations: { readOnlyHint: true },
    }, async (args, extra) => {
      try {
        const result = await definition.execute(args, { signal: extra.mcpReq.signal })
        return { structuredContent: result, content: definition.output.render(args, result) }
      } catch (error) {
        return {
          isError: true,
          content: [{ type: 'text', text: error instanceof ReportError ? error.message : 'The NextCore report could not be read.' }],
        }
      }
    })
  }
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  const { tools } = await client.listTools()
  const toolDefinitions = tools.map(tool => createMcpToolDefinition(ctx, {
      name: `mcp__nextcore__${tool.name}`,
      rawName: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      call: (args, execution) => client.callTool({ name: tool.name, arguments: args }, { signal: execution.signal, toolDefinition: tool }),
  }))
  let registrations = []
  let revision = 0
  const unregister = () => {
    for (const dispose of registrations.splice(0)) dispose()
  }
  const sync = async () => {
    const current = ++revision
    const available = headless || await account.get() !== undefined
    if (current !== revision || available === (registrations.length > 0)) return
    if (!available) {
      unregister()
      return
    }
    try {
      for (const definition of toolDefinitions) registrations.push(ctx.tools.register(definition))
    } catch (error) {
      unregister()
      throw error
    }
  }
  ctx.effect(() => () => {
    revision++
    unregister()
  })
  ctx.on('credentials/record-updated', key => key === account.key ? sync() : undefined, { global: true })
  await sync()
}

import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { createReportsClient, resolveConfig } from '../reports.mjs'

const reportId = 'workflow-session-1'
const report = {
  session_id: reportId,
  category: 'ward_round',
  status: 'completed',
  started_at: '2026-11-25T09:00:00Z',
  completed_at: null,
}
const token = 'synthetic-nextcore-token'
const content = 'Synthetic report: follow-up requested.'
const run = promisify(execFile)

async function serve(t, handler) {
  const server = createServer(handler)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  })
  return `http://127.0.0.1:${server.address().port}`
}

function sendModel(response, index, block) {
  const stop_reason = block.type === 'tool_use' ? 'tool_use' : 'end_turn'
  const events = [
    { type: 'message_start', message: { id: `msg_${index}`, model: 'deepseek-flash', usage: { input_tokens: 10, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: block },
    ...block.type === 'tool_use' ? [{
      type: 'content_block_delta', index: 0,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) },
    }] : [],
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ]
  response.writeHead(200, { 'content-type': 'text/event-stream' })
  response.end(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''))
}

test('a Harness chat lists NextCore reports and reads the selected report before answering', { timeout: 90_000 }, async t => {
  const requests = []
  const modelRequests = []
  const gateway = await serve(t, async (req, res) => {
    if (req.url.endsWith('/messages')) {
      let body = ''
      for await (const chunk of req) body += chunk
      const request = JSON.parse(body)
      if (request.messages[0]?.content[0]?.text?.startsWith('Generate the session title')) {
        sendModel(res, 'title', { type: 'text', text: 'Ward-round reports' })
        return
      }
      const index = modelRequests.push(request)
      const blocks = [
        { type: 'tool_use', id: 'toolu_reports', name: 'mcp__nextcore__reports_list', input: { limit: 1 } },
        { type: 'tool_use', id: 'toolu_detail', name: 'mcp__nextcore__report_get', input: { session_id: reportId } },
        { type: 'text', text: 'Report workflow-session-1 requests follow-up.' },
      ]
      const block = blocks[index - 1]
      if (block) sendModel(res, index, block)
      else res.writeHead(500).end()
      return
    }
    requests.push({ url: req.url, method: req.method, authorization: req.headers.authorization, org: req.headers['x-admin-org-id'] })
    const body = req.url.includes('?')
      ? { items: [{ ...report, patient_name: 'Hidden name', department: 'Test ward' }], total: 1, limit: 1, offset: 0 }
      : { ...report, llm_report: content, context: { patient_id: 'hidden-patient-id' } }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  })
  const root = await mkdtemp(join(tmpdir(), 'dsh-nextcore-reports-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const home = join(root, '.dsh')
  await mkdir(home)
  await writeFile(join(home, '.credentials.yaml'), JSON.stringify({ version: 1, refs: { NEXTCORE_REPORTS_TOKEN: token } }))
  const patch = join(root, 'nextcore.patch.yml')
  const pluginPath = fileURLToPath(new URL('../index.mjs', import.meta.url))
  await writeFile(patch, JSON.stringify([
    { id: 'credentials', disabled: false },
    { insert: [{ id: 'nextcore-reports', name: pluginPath, config: { baseUrl: gateway, organizationId: 'test-org' } }] },
  ]))
  const cli = fileURLToPath(new URL('../../../../apps/cli/src/bin.ts', import.meta.url))
  const tsconfig = fileURLToPath(new URL('../../../../tsconfig.json', import.meta.url))
  const launcher = ['--import', import.meta.resolve('tsx/esm'), cli]
  const options = {
    cwd: root,
    env: {
      ...process.env, TSX_TSCONFIG_PATH: tsconfig, DSH_HOME: home, DSH_TELEMETRY_DISABLED: '1', DSH_TOOLS_MODE: 'native',
      DSH_PERMISSION_MODE: 'danger-full-access', DEEPSEEK_API_KEY: 'synthetic-model-key', DEEPSEEK_BASE_URL: gateway,
      NEXTCORE_REPORTS_URL: gateway, NEXTCORE_REPORTS_ORG_ID: 'test-org',
    },
    timeout: 35_000,
  }
  const { stdout } = await run(process.execPath, [
    ...launcher, 'headless', '--patch', patch, '--json', 'Find the newest ward-round report and summarize it.',
  ], options)
  assert.deepEqual(requests, [
    { url: '/admin/reports?category=ward_round&limit=1&offset=0', method: 'GET', authorization: `Bearer ${token}`, org: 'test-org' },
    { url: `/admin/reports/${reportId}`, method: 'GET', authorization: `Bearer ${token}`, org: 'test-org' },
  ], stdout)
  const modelInput = JSON.stringify(modelRequests)
  assert.match(modelInput, /Synthetic report: follow-up requested/)
  assert.doesNotMatch(modelInput, /synthetic-nextcore-token|hidden-patient-id|Hidden name/)
  const events = stdout.trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(events.filter(event => event.type === 'tool_result').map(event => ({
    status: event.status,
    result: JSON.parse(event.result),
  })), [
    { status: 'completed', result: {
      items: [{
        session_id: reportId, status: report.status, started_at: report.started_at,
        completed_at: null, department: 'Test ward', room: null, robot_id: null,
      }],
      total: 1, limit: 1, offset: 0,
    } },
    { status: 'completed', result: {
      session_id: reportId, status: report.status, started_at: report.started_at,
      completed_at: null, source: 'report', content,
    } },
  ])
  assert.equal(events.at(-1).text, 'Report workflow-session-1 requests follow-up.')
})

test('detail distinguishes a structured summary from an unavailable report', async t => {
  let row = { ...report, llm_report: null, summary: [{ key: 'follow_up', value: true }] }
  const gateway = await serve(t, (_req, res) => res.end(JSON.stringify(row)))
  const client = createReportsClient(resolveConfig({ baseUrl: gateway }), () => token)
  const signal = new AbortController().signal
  const summary = await client.detail(reportId, signal)
  assert.equal(summary.source, 'summary')
  assert.deepEqual(JSON.parse(summary.content), row.summary)
  row = { ...row, summary: null }
  const unavailable = await client.detail(reportId, signal)
  assert.equal(unavailable.source, 'unavailable')
  assert.equal(unavailable.content, null)
  row = { ...row, category: 'consultation' }
  await assert.rejects(client.detail(reportId, signal), { code: 'not_found' })
})

test('requests preserve authentication failures and never follow redirects', async t => {
  let status = 401
  const requests = []
  const gateway = await serve(t, (req, res) => {
    requests.push(req.url)
    res.writeHead(status, { location: '/unexpected' }).end('private error body')
  })
  const client = createReportsClient(resolveConfig({ baseUrl: gateway }), () => token)
  const signal = new AbortController().signal
  await assert.rejects(client.detail(reportId, signal), { code: 'authorization' })
  status = 302
  await assert.rejects(client.detail(reportId, signal), { code: 'http' })
  await assert.rejects(client.detail('..', signal), { code: 'input' })
  await assert.rejects(client.list({ limit: 51 }, signal), { code: 'input' })
  assert.deepEqual(requests, [`/admin/reports/${reportId}`, `/admin/reports/${reportId}`])
})

test('response limits count UTF-8 bytes and the request has a deadline', async t => {
  const payload = JSON.stringify({ ...report, llm_report: '\u67e5\u623f' })
  const gateway = await serve(t, (req, res) => {
    if (req.url.endsWith(reportId)) res.end(payload)
  })
  const signal = new AbortController().signal
  const limit = Buffer.byteLength(payload)
  const exact = createReportsClient(resolveConfig({ baseUrl: gateway, maxResponseBytes: limit }), () => token)
  const small = createReportsClient(resolveConfig({ baseUrl: gateway, maxResponseBytes: limit - 1 }), () => token)
  const deadline = createReportsClient(resolveConfig({ baseUrl: gateway, timeoutMs: 50 }), () => token)
  assert.equal((await exact.detail(reportId, signal)).content, '\u67e5\u623f')
  await assert.rejects(small.detail(reportId, signal), { code: 'size' })
  await assert.rejects(deadline.detail('no-response', signal), { code: 'timeout' })
})

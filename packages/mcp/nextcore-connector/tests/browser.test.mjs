import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from '../../../../apps/web/node_modules/playwright/index.mjs'

const repo = fileURLToPath(new URL('../../../../', import.meta.url))
const endpoint = '/api/nextcore-connector'
const password = 'synthetic-password'
const token = 'synthetic-access-token'

function sendModel(response, block) {
  const events = [
    { type: 'message_start', message: { id: 'connector-response', model: 'deepseek-flash', usage: { input_tokens: 3, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: block },
    ...block.type === 'tool_use' ? [{
      type: 'content_block_delta', index: 0,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) },
    }] : [],
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: block.type === 'tool_use' ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ]
  response.writeHead(200, { 'content-type': 'text/event-stream' })
  response.end(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''))
}

test('the profile owner can connect and disconnect NextCore in Settings', { timeout: 90_000 }, async (t) => {
  const reportRequests = []
  const gateway = createServer(async (request, response) => {
    if (request.url?.startsWith('/api/admin/reports?')) {
      reportRequests.push(request.headers.authorization)
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify({ items: [], total: 0, limit: 1, offset: 0 }))
      return
    }
    let body = ''
    for await (const chunk of request) body += chunk
    const data = JSON.parse(body)
    if (request.url?.endsWith('/messages')) {
      const messageText = JSON.stringify(data.messages)
      if (messageText.includes('Generate the session title')) {
        sendModel(response, { type: 'text', text: '查房报告' })
      } else if (messageText.includes('"type":"tool_result"')) {
        sendModel(response, { type: 'text', text: '测试账号：暂无查房报告。' })
      } else {
        sendModel(response, { type: 'tool_use', id: 'toolu_list', name: 'mcp__nextcore__reports_list', input: { limit: 1 } })
      }
      return
    }
    if (request.url !== '/api/admin/auth/token' || data.username !== 'rounds-user' || data.password !== password) {
      response.writeHead(401).end()
      return
    }
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify({ code: 0, data: {
      username: 'rounds-user', org_name: 'Test ward', access_token: token, expires_at: Math.floor(Date.now() / 1000) + 120,
    } }))
  }).listen(0, '127.0.0.1')
  t.after(() => {
    gateway.close()
    gateway.closeAllConnections()
  })
  await once(gateway, 'listening')
  const baseUrl = `http://127.0.0.1:${gateway.address().port}`
  const root = await mkdtemp(join(tmpdir(), 'dsh-nextcore-browser-'))
  const home = join(root, '.dsh')
  t.after(() => rm(root, { recursive: true, force: true }))
  const launch = ['--import', import.meta.resolve('tsx/esm'), join(repo, 'apps/cli/src/bin.ts')]
  const options = { cwd: root, env: {
    ...process.env, TSX_TSCONFIG_PATH: join(repo, 'tsconfig.json'), DSH_HOME: home, DSH_TELEMETRY_DISABLED: '1',
    DEEPSEEK_API_KEY: 'synthetic-model-key', DEEPSEEK_BASE_URL: baseUrl, DSH_TOOLS_MODE: 'native',
    NEXTCORE_REPORTS_URL: `${baseUrl}/api`,
  } }
  const patch = join(root, 'test.patch.yml')
  await writeFile(patch, JSON.stringify([
    { id: 'ui-login', disabled: true },
    { id: 'agent-default-model', config: { provider: 'deepseek-official', model: 'deepseek-flash' } },
  ]))
  const child = spawn(process.execPath, [...launch, 'web', '--patch', patch, '--no-open', '--port', '0'], options)
  try {
    const ready = await new Promise((resolve, reject) => {
      let output = ''
      const deadline = setTimeout(() => reject(new Error(`Web readiness timed out: ${output}`)), 45_000)
      const observe = (chunk) => {
        output += chunk.toString()
        const match = /dsh web: (http:\/\/[^\s]+)/.exec(output)
        if (match) {
          clearTimeout(deadline)
          resolve(match[1])
        }
      }
      child.stdout.on('data', observe)
      child.stderr.on('data', observe)
      child.once('exit', (code) => {
        clearTimeout(deadline)
        reject(new Error(`Web exited (${code}): ${output}`))
      })
    })
    const api = new URL(endpoint, ready).href
    assert.equal((await fetch(api)).status, 401)
    const browser = await chromium.launch({
      ...(existsSync(chromium.executablePath()) ? {} : { channel: 'msedge' }),
    })
    try {
      const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1450, height: 900 } })
      const pageErrors = []
      page.on('pageerror', error => pageErrors.push(error.message))
      await page.goto(ready)
      const settings = page.getByRole('dialog', { name: '设置', exact: true })
      const section = settings.getByRole('button', { name: '连接器', exact: true })
      const openFromSettings = async () => {
        const trigger = page.getByRole('button', { name: '账号菜单', exact: true })
        await trigger.click({ timeout: 10_000 }).catch(async error => {
          throw new Error(`Web app did not open: ${(await page.locator('body').innerText()).slice(0, 2000)}\n${pageErrors.join('\n')}`, { cause: error })
        })
        await page.getByRole('menuitem', { name: '设置', exact: true }).click()
        await section.click()
      }
      const toolbar = page.getByRole('button', { name: '连接器', exact: true }).and(page.locator('[aria-haspopup="dialog"]'))
      await toolbar.waitFor()
      const toolbarScreenshot = process.env.NEXTCORE_COMPOSER_SCREENSHOT
      if (toolbarScreenshot) await page.screenshot({ path: toolbarScreenshot })
      await toolbar.click()
      const directory = settings.getByRole('tab', { name: '连接广场' })
      const linked = settings.getByRole('tab', { name: '已连接的' })
      const add = settings.getByRole('button', { name: '添加', exact: true })
      const modal = page.getByRole('dialog', { name: 'NextCore', exact: true })
      await directory.waitFor()
      assert.equal(await directory.getAttribute('aria-selected'), 'true')
      await linked.click()
      await page.getByText('暂无已连接账号', { exact: true }).waitFor()
      await directory.click()
      const search = page.getByRole('searchbox', { name: '搜索连接器' })
      await search.fill('unavailable-provider')
      await page.getByText('没有匹配的连接器', { exact: true }).waitFor()
      await search.fill('nextcore')
      await page.getByRole('heading', { name: 'NextCore' }).waitFor()
      await search.clear()
      const directoryScreenshot = process.env.NEXTCORE_DIRECTORY_SCREENSHOT
      if (directoryScreenshot) await page.screenshot({ path: directoryScreenshot })
      await add.click()
      const accountInput = modal.getByLabel('账号', { exact: true })
      await accountInput.waitFor()
      assert.equal(await modal.locator('form input').count(), 2)
      await accountInput.fill('rounds-user')
      const settingsScreenshot = process.env.NEXTCORE_CONNECTOR_SCREENSHOT
      if (settingsScreenshot) await modal.screenshot({ path: settingsScreenshot, animations: 'disabled' })
      await page.getByLabel('密码', { exact: true }).fill('incorrect')
      await modal.getByRole('button', { name: '连接', exact: true }).click()
      await page.getByText('请检查 NextCore 账号和密码', { exact: true }).waitFor()
      await page.getByLabel('密码', { exact: true }).fill(password)
      const submitted = page.waitForRequest(request => request.url() === api && request.method() === 'POST')
      await modal.getByRole('button', { name: '连接', exact: true }).click()
      assert.deepEqual((await submitted).postDataJSON(), { username: 'rounds-user', password })
      await page.getByText('已连接 · rounds-user · Test ward', { exact: true }).waitFor()
      const connected = await page.request.get(api)
      assert.equal(connected.status(), 200)
      assert.doesNotMatch(await connected.text(), new RegExp(`${token}|${password}`))
      const stored = await readFile(join(home, '.credentials.yaml'), 'utf8')
      assert.match(stored, new RegExp(token))
      assert.doesNotMatch(stored, new RegExp(password))
      await page.reload()
      await openFromSettings()
      await linked.click()
      await page.getByRole('button', { name: '管理', exact: true }).click()
      await page.getByText('已连接 · rounds-user · Test ward', { exact: true }).waitFor()
      await page.keyboard.press('Escape')
      await modal.waitFor({ state: 'hidden' })
      assert.equal(await linked.isVisible(), true)
      await settings.getByRole('button', { name: '选择', exact: true }).click()
      await settings.getByRole('button', { name: '关闭', exact: true }).click()
      const selectedToolbar = page.getByRole('button', { name: 'NextCore', exact: true }).and(page.locator('[aria-haspopup="dialog"]'))
      await selectedToolbar.waitFor()
      assert.equal(await selectedToolbar.innerText(), 'NextCore')
      if (toolbarScreenshot) await selectedToolbar.screenshot({ path: toolbarScreenshot, animations: 'disabled' })
      await page.setViewportSize({ width: 390, height: 844 })
      assert.equal(await selectedToolbar.innerText(), 'NextCore')
      await page.setViewportSize({ width: 1450, height: 900 })
      const composer = page.locator('[data-composer-input][contenteditable="true"]').first()
      await composer.fill('查询最近的查房报告')
      await composer.press('Enter')
      await page.getByText('测试账号：暂无查房报告。', { exact: true }).waitFor()
      assert.deepEqual(reportRequests, [`Bearer ${token}`])
      await selectedToolbar.click()
      await page.getByRole('button', { name: '管理', exact: true }).click()
      await page.getByRole('button', { name: '断开连接', exact: true }).click()
      await page.getByText('未连接', { exact: true }).waitFor()
      assert.doesNotMatch(await readFile(join(home, '.credentials.yaml'), 'utf8'), new RegExp(token))
      await page.keyboard.press('Escape')
      await settings.getByRole('button', { name: '关闭', exact: true }).click()
      await toolbar.waitFor()
      await page.setViewportSize({ width: 390, height: 844 })
      await toolbar.waitFor()
      const bounds = await toolbar.boundingBox()
      assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 390)
      await toolbar.click()
      await add.click()
      await accountInput.waitFor()
    } finally {
      await browser.close()
    }
  } finally {
    const closed = child.exitCode === null ? once(child, 'close') : undefined
    child.kill()
    await closed
  }
})

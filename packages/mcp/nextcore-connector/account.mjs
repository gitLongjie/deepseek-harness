/** Owner-only account management and profile-scoped NextCore grants. */
import { createHash } from 'node:crypto'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import { readJson } from './reports.mjs'

const PATH = '/api/nextcore-connector'
const reply = (data, status = 200) => Response.json(data, { status, headers: { 'cache-control': 'no-store' } })

/** Read and update the NextCore grant owned by the active Harness profile. */
export function createAccount(ctx, target) {
  const profile = ctx.get('profileContext')?.name ?? 'default'
  const key = credentialKey('nextcore-connector', `profile-${createHash('sha256').update(profile).digest('hex').slice(0, 24)}`)
  let pending = Promise.resolve()
  const serialize = (operation) => {
    const result = pending.then(operation)
    pending = result.then(() => undefined, () => undefined)
    return result
  }
  const lifetime = new AbortController()
  ctx.effect(() => () => lifetime.abort())
  const get = async () => {
    const record = await ctx.credentials.readRecord(key)
    if (record?.kind !== 'grant') return undefined
    const grant = record.payload
    if (!grant || grant.baseUrl !== target.baseUrl || typeof grant.username !== 'string'
      || typeof grant.token !== 'string' || !Number.isSafeInteger(grant.expiresAt)) return undefined
    return grant
  }
  const view = (grant) => grant
    ? { status: grant.expiresAt <= Date.now() ? 'expired' : 'connected', username: grant.username, organization: grant.organization }
    : { status: 'disconnected' }

  async function login(request) {
    if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') return reply({ error: 'input' }, 400)
    let body
    try {
      body = await readJson(request, 4096)
    } catch {
      return reply({ error: 'input' }, 400)
    }
    if (body?.action === 'disconnect') {
      request.signal.throwIfAborted()
      lifetime.signal.throwIfAborted()
      await ctx.credentials.deleteRecord(key)
      return reply(view(undefined))
    }
    if (!body || typeof body.username !== 'string' || typeof body.password !== 'string'
      || !body.username.trim() || !body.password || body.username.length > 254 || body.password.length > 256) {
      return reply({ error: 'input' }, 400)
    }
    const signal = AbortSignal.any([request.signal, lifetime.signal, AbortSignal.timeout(target.timeoutMs)])
    let data
    try {
      const response = await fetch(`${target.baseUrl}/admin/auth/token`, {
        method: 'POST', redirect: 'manual', signal,
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({ username: body.username.trim(), password: body.password }),
      })
      if (!response.ok) {
        await response.body?.cancel()
        if (response.status === 401 || response.status === 403) return reply({ error: 'authentication' }, 401)
        if (response.status === 429) return reply({ error: 'rateLimit' }, 429)
        return reply({ error: 'unavailable' }, 502)
      }
      const result = await readJson(response, target.maxResponseBytes)
      if (result?.code !== 0) return reply({ error: 'unavailable' }, 502)
      data = result.data
    } catch {
      return reply({ error: 'unavailable' }, 502)
    }
    if (data?.password_change_required === true) return reply({ error: 'passwordChange' }, 409)
    if (typeof data?.access_token !== 'string' || !/^[A-Za-z0-9._~-]+$/.test(data.access_token)
      || typeof data.username !== 'string' || !data.username
      || !Number.isSafeInteger(data.expires_at * 1000) || data.expires_at * 1000 <= Date.now()) {
      return reply({ error: 'unavailable' }, 502)
    }
    const grant = {
      baseUrl: target.baseUrl, username: data.username, token: data.access_token, expiresAt: data.expires_at * 1000,
      ...(typeof data.org_name === 'string' && data.org_name ? { organization: data.org_name } : {}),
    }
    signal.throwIfAborted()
    await ctx.credentials.modifyRecord(key, async () => ({ kind: 'grant', payload: grant }))
    return reply(view(grant))
  }

  ctx.inject(['connection'], (child) => {
    child.effect(() => child.connection.fetch.register({
      path: PATH, methods: ['GET', 'POST'], requestBody: 'buffered',
      fetch: async (request) => {
        try {
          if (request.method === 'GET') return reply(view(await get()))
          return await serialize(() => login(request))
        } catch {
          return reply({ error: 'storage' }, 500)
        }
      },
    }))
  })
  return { get, key }
}

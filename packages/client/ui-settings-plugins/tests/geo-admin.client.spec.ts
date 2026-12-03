/**
 * The 深度云海 card controller: the staged section fields, the fixed password
 * reference, and what the card shows when the credentials domain cannot answer.
 */
import { describe, expect, it, vi } from 'vitest'
import { RemoteError, stubConfigForm } from '@deepseek-ai/dsh-client-test-runtime'
import {
  GEO_ADMIN_NS, GEO_ADMIN_PASSWORD_REF, GeoAdminCardController, type GeoAdminSettings,
} from '../src/client/geo-admin-card-controller.ts'

/** The card plugin's context, scripted down to the credentials namespace. */
function ctxWith(namespaces: object) {
  return { remote: namespaces } as never
}

/**
 * A credentials domain that reports one state and accepts writes.
 * @param configured - whether the Host reports a stored password.
 * @param writable - whether the Host accepts writes for it.
 * @returns the scripted context and its spies.
 */
function credentialsApi(configuredValue: boolean, writable = true) {
  let configured = configuredValue
  const describe = vi.fn(() => Promise.resolve({
    ok: true as const,
    value: { [GEO_ADMIN_PASSWORD_REF]: { configured, writable } },
  }))
  const set = vi.fn(() => {
    configured = true
    return Promise.resolve({ ok: true as const, value: undefined })
  })
  const unset = vi.fn((): Promise<{ ok: true; value: undefined } | { ok: false; error: RemoteError }> => {
    configured = false
    return Promise.resolve({ ok: true, value: undefined })
  })
  return { ctx: ctxWith({ credentials: { describe, set, unset } }), describe, set, unset }
}

/** A Host that accepts every settings write. */
function acceptingHost() {
  const host = stubConfigForm<GeoAdminSettings>()
  host.set.mockImplementation((field: string, value: unknown) => {
    host.publish({
      status: 'ready',
      writable: true,
      value: { ...host.scope.getSnapshot().value ?? {}, [field]: value },
      user: { ...host.scope.getSnapshot().user ?? {}, [field]: value },
    })
  })
  host.publish({ status: 'ready', writable: true, value: {}, base: {}, user: {} })
  return host
}

describe('GeoAdminCardController', () => {
  it('names the namespace and the fixed password reference', () => {
    expect(GEO_ADMIN_NS).toBe('geo-admin')
    expect(GEO_ADMIN_PASSWORD_REF).toBe('GEO_ADMIN_PASSWORD')
  })

  it('shows the committed section and whether a password is stored', async () => {
    const host = acceptingHost()
    const credentials = credentialsApi(true)
    const controller = new GeoAdminCardController(host.scope, credentials.ctx)
    host.publish({
      status: 'ready',
      writable: true,
      value: { baseUrl: 'http://localhost:8001', username: 'article-bot' },
      user: {},
    })

    await vi.waitFor(() => { expect(controller.inject().hooks.geoAdminCard.getSnapshot().passwordConfigured).toBe(true) })
    const state = controller.inject().hooks.geoAdminCard.getSnapshot()
    expect(state.fields.baseUrl?.text).toBe('http://localhost:8001')
    expect(state.fields.username?.text).toBe('article-bot')
    expect(state.password.text).toBe('')
    expect(state.passwordWritable).toBe(true)
    expect(state.available).toBe(true)
  })

  it('stages an edit and writes it on save', async () => {
    const host = acceptingHost()
    const credentials = credentialsApi(false)
    const controller = new GeoAdminCardController(host.scope, credentials.ctx)
    const face = controller.inject()
    face.edit('baseUrl', 'http://10.0.0.2:8001')

    expect(face.hooks.geoAdminCard.getSnapshot().dirty).toBe(true)
    face.save()

    await vi.waitFor(() => { expect(host.set).toHaveBeenCalledWith('baseUrl', 'http://10.0.0.2:8001') })
  })

  it('leaves the saving state when a settings write rejects', async () => {
    const host = acceptingHost()
    host.set.mockImplementationOnce(() => Promise.reject(new Error('disconnected')))
    const credentials = credentialsApi(false)
    const controller = new GeoAdminCardController(host.scope, credentials.ctx)
    const face = controller.inject()
    face.edit('baseUrl', 'http://10.0.0.2:8001')
    face.edit('password', 's3cret')

    face.save()

    await vi.waitFor(() => { expect(face.hooks.geoAdminCard.getSnapshot().saving).toBe(false) })
    const state = face.hooks.geoAdminCard.getSnapshot()
    expect(state.failed).toBe(true)
    expect(state.dirty).toBe(true)
    expect(state.fields.baseUrl?.text).toBe('http://10.0.0.2:8001')
    expect(state.password.text).toBe('s3cret')
    expect(credentials.set).not.toHaveBeenCalled()
  })

  it('writes the staged password through the credentials domain and re-reads it', async () => {
    const host = acceptingHost()
    const credentials = credentialsApi(false)
    const controller = new GeoAdminCardController(host.scope, credentials.ctx)
    const face = controller.inject()
    face.edit('password', 's3cret')

    face.save()

    await vi.waitFor(() => {
      expect(credentials.set).toHaveBeenCalledWith(GEO_ADMIN_PASSWORD_REF, 's3cret')
    })
    await vi.waitFor(() => { expect(face.hooks.geoAdminCard.getSnapshot().passwordConfigured).toBe(true) })
  })

  it('keeps a password saved with the account when an earlier status read settles afterwards', async () => {
    const host = acceptingHost()
    let configured = false
    const pending: Array<() => void> = []
    const describe = vi.fn(() => {
      const seen = configured
      return new Promise<{ ok: true; value: Record<string, { configured: boolean; writable: boolean }> }>((resolve) => {
        pending.push(() => {
          resolve({ ok: true, value: { [GEO_ADMIN_PASSWORD_REF]: { configured: seen, writable: true } } })
        })
      })
    })
    const set = vi.fn(() => {
      configured = true
      return Promise.resolve({ ok: true as const, value: undefined })
    })
    const controller = new GeoAdminCardController(host.scope, ctxWith({ credentials: { describe, set } }))
    const face = controller.inject()
    face.edit('username', 'editor')
    face.edit('password', 's3cret')

    face.save()
    await vi.waitFor(() => { expect(set).toHaveBeenCalledWith(GEO_ADMIN_PASSWORD_REF, 's3cret') })

    // Settle oldest-started reads last, so a status captured before the
    // password write arrives after the write's own confirmation. A later
    // read is not issued until the one ahead of it settles, and that issue
    // is a microtask, so wait out the queue before deciding it is idle.
    const drain = () => new Promise<void>((resolve) => { setTimeout(resolve, 0) })
    for (let step = 0; step < 10; step += 1) {
      if (pending.length === 0) {
        await drain()
        if (pending.length === 0) break
        continue
      }
      for (const resolve of pending.splice(0).reverse()) resolve()
    }
    expect(pending).toEqual([])

    await vi.waitFor(() => {
      const state = face.hooks.geoAdminCard.getSnapshot()
      expect(state.saving).toBe(false)
      expect(state.failed).toBe(false)
      expect(state.passwordConfigured).toBe(true)
      expect(state.fields.username?.text).toBe('editor')
      expect(state.password.text).toBe('')
    })
  })

  it('keeps the password edit when the confirmation read cannot answer', async () => {
    const host = acceptingHost()
    const describe = vi.fn(() => Promise.resolve({ ok: false as const, error: new RemoteError('gateway/internal', 'down', {}) }))
    const set = vi.fn(() => Promise.resolve({ ok: true as const, value: undefined }))
    const controller = new GeoAdminCardController(host.scope, ctxWith({ credentials: { describe, set } }))
    const face = controller.inject()
    face.edit('password', 's3cret')

    face.save()

    await vi.waitFor(() => { expect(face.hooks.geoAdminCard.getSnapshot().failed).toBe(true) })
    const state = face.hooks.geoAdminCard.getSnapshot()
    expect(state.passwordConfigured).toBe(false)
    expect(state.password.text).toBe('s3cret')
  })

  it('still confirms a password after a status read rejects', async () => {
    const host = acceptingHost()
    const describe = vi.fn()
      .mockRejectedValueOnce(new Error('socket'))
      .mockResolvedValue({ ok: true as const, value: { [GEO_ADMIN_PASSWORD_REF]: { configured: true, writable: true } } })
    const set = vi.fn(() => Promise.resolve({ ok: true as const, value: undefined }))
    const controller = new GeoAdminCardController(host.scope, ctxWith({ credentials: { describe, set } }))
    const face = controller.inject()
    face.edit('password', 's3cret')

    face.save()

    await vi.waitFor(() => { expect(face.hooks.geoAdminCard.getSnapshot().passwordConfigured).toBe(true) })
    expect(face.hooks.geoAdminCard.getSnapshot().failed).toBe(false)
  })

  it('retains a rejected password edit even if an older password is configured', async () => {
    const host = acceptingHost()
    const credentials = credentialsApi(true)
    credentials.set.mockResolvedValue({ ok: false, error: new RemoteError('gateway/internal', 'unavailable', {}) } as never)
    const controller = new GeoAdminCardController(host.scope, credentials.ctx)
    await vi.waitFor(() => { expect(controller.inject().hooks.geoAdminCard.getSnapshot().passwordConfigured).toBe(true) })
    const face = controller.inject()
    face.edit('password', 'replacement')
    face.save()
    await vi.waitFor(() => { expect(face.hooks.geoAdminCard.getSnapshot().failed).toBe(true) })
    expect(face.hooks.geoAdminCard.getSnapshot().password.text).toBe('replacement')
  })
  it('treats an absent credential answer as unconfigured but writable', async () => {
    const host = acceptingHost()
    const describe = vi.fn(() => Promise.resolve({ ok: true as const, value: {} }))
    const controller = new GeoAdminCardController(host.scope, ctxWith({ credentials: { describe, set: vi.fn() } }))

    await vi.waitFor(() => { expect(describe).toHaveBeenCalled() })
    const state = controller.inject().hooks.geoAdminCard.getSnapshot()
    expect(state.passwordConfigured).toBe(false)
    expect(state.passwordWritable).toBe(true)
  })

  it('keeps the last answer when the credentials domain fails', async () => {
    const host = acceptingHost()
    const describe = vi.fn()
      .mockResolvedValueOnce({ ok: true as const, value: { [GEO_ADMIN_PASSWORD_REF]: { configured: true, writable: true } } })
      .mockResolvedValue({ ok: false as const, error: new RemoteError('gateway/internal', 'down', {}) })
    const controller = new GeoAdminCardController(host.scope, ctxWith({ credentials: { describe, set: vi.fn() } }))

    await vi.waitFor(() => { expect(controller.inject().hooks.geoAdminCard.getSnapshot().passwordConfigured).toBe(true) })
    controller.refreshCredential(GEO_ADMIN_PASSWORD_REF)

    await vi.waitFor(() => { expect(describe).toHaveBeenCalledTimes(2) })
    expect(controller.inject().hooks.geoAdminCard.getSnapshot().passwordConfigured).toBe(true)
  })

  it('clears the account name and password on disconnect', async () => {
    const host = acceptingHost()
    const credentials = credentialsApi(true)
    const controller = new GeoAdminCardController(host.scope, credentials.ctx)
    await vi.waitFor(() => { expect(controller.inject().hooks.geoAdminCard.getSnapshot().passwordConfigured).toBe(true) })

    await expect(controller.disconnect()).resolves.toBe(true)

    expect(host.unset).toHaveBeenCalledWith('username')
    expect(credentials.unset).toHaveBeenCalledWith(GEO_ADMIN_PASSWORD_REF)
    expect(controller.inject().hooks.geoAdminCard.getSnapshot().passwordConfigured).toBe(false)
  })

  it('reports disconnect failure when the profile refuses the account name', async () => {
    const host = acceptingHost()
    host.unset.mockRejectedValueOnce(new Error('read-only'))
    const credentials = credentialsApi(true)
    const controller = new GeoAdminCardController(host.scope, credentials.ctx)
    await vi.waitFor(() => { expect(controller.inject().hooks.geoAdminCard.getSnapshot().passwordConfigured).toBe(true) })

    await expect(controller.disconnect()).resolves.toBe(false)
  })

  it('reports disconnect failure when the password cannot be cleared', async () => {
    const host = acceptingHost()
    const credentials = credentialsApi(true)
    credentials.unset.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'unavailable', {}) })
    const controller = new GeoAdminCardController(host.scope, credentials.ctx)
    await vi.waitFor(() => { expect(controller.inject().hooks.geoAdminCard.getSnapshot().passwordConfigured).toBe(true) })

    await expect(controller.disconnect()).resolves.toBe(false)
    expect(controller.inject().hooks.geoAdminCard.getSnapshot().passwordConfigured).toBe(true)
  })

  it('reports disconnect failure when the credentials domain cannot be reached', async () => {
    const host = acceptingHost()
    const credentials = credentialsApi(true)
    credentials.unset.mockRejectedValueOnce(new Error('down'))
    const controller = new GeoAdminCardController(host.scope, credentials.ctx)
    await vi.waitFor(() => { expect(controller.inject().hooks.geoAdminCard.getSnapshot().passwordConfigured).toBe(true) })

    await expect(controller.disconnect()).resolves.toBe(false)
  })

  it('ignores a change report for another reference', () => {
    const host = acceptingHost()
    const credentials = credentialsApi(false)
    const controller = new GeoAdminCardController(host.scope, credentials.ctx)

    controller.refreshCredential('DEEPSEEK_API_KEY')

    expect(credentials.describe).toHaveBeenCalledTimes(1)
  })
})

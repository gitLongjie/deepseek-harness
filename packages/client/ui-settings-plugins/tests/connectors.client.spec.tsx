// @vitest-environment jsdom
/** Connected connectors can be chosen as the current one, including when that choice is already current. */

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConnectorButton, ConnectorsSection } from '../src/client/ConnectorsSection.tsx'
import { connectorsEn } from '../src/client/connectors-locales.ts'
import type { GeoAdminCardState } from '../src/client/geo-admin-card-controller.ts'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const t = (key: keyof typeof connectorsEn) => connectorsEn[key]

function selectedConnector(id: string | undefined) {
  return <T,>(select: (id: string | undefined) => T): T => select(id)
}

function geoState(patch: Partial<GeoAdminCardState> = {}): GeoAdminCardState {
  return {
    available: true, writable: true, dirty: false, invalid: false, saving: false, failed: false,
    fields: { username: { text: 'editor', overridden: true, invalid: false } },
    password: { text: '', overridden: false, invalid: false },
    passwordConfigured: true, passwordWritable: true,
    ...patch,
  }
}

function renderSection(
  selected: string | undefined,
  selectConnector = vi.fn(),
  options: { geo?: GeoAdminCardState; nextcore?: 'connected' | 'disconnected' | 'unavailable' | 'pending' } = {},
) {
  vi.stubGlobal('fetch', options.nextcore === 'pending'
    ? vi.fn(() => new Promise(() => {}))
    : vi.fn(async () => options.nextcore === 'unavailable'
      ? { ok: false, status: 502, json: async () => ({}) }
      : {
        ok: true,
        status: 200,
        json: async () => ({
          status: options.nextcore ?? 'connected',
          ...(options.nextcore === 'disconnected' ? {} : { username: 'rounds-user', organization: 'Ward' }),
        }),
      }))
  const props = {
    t,
    selectConnector,
    useConnectorSelection: selectedConnector(selected),
    useGeoAdmin: <T,>(select: (state: GeoAdminCardState | undefined) => T) => select(options.geo),
    editGeo: vi.fn(),
    saveGeo: vi.fn(),
    discardGeo: vi.fn(),
    disconnectGeo: vi.fn(async () => true),
  } as ComponentProps<typeof ConnectorsSection>
  const view = render(<ConnectorsSection {...props} />)
  return { ...view, selectConnector, props }
}

describe('ConnectorsSection', () => {
  it('selects the connector that is already current from Connected', async () => {
    const { rerender, selectConnector, props } = renderSection(undefined)

    expect(await screen.findByRole('tab', { name: 'Connected', selected: true })).toBeTruthy()
    const select = screen.getByRole('button', { name: 'Select' })
    expect(select.getAttribute('aria-pressed')).toBe('false')
    expect(select.hasAttribute('disabled')).toBe(false)

    fireEvent.click(select)
    expect(selectConnector).toHaveBeenCalledTimes(1)
    expect(selectConnector).toHaveBeenLastCalledWith('nextcore')

    rerender(<ConnectorsSection {...props} useConnectorSelection={selectedConnector('nextcore')} />)
    const current = screen.getByRole('button', { name: 'Select' })
    expect(current.getAttribute('aria-pressed')).toBe('true')
    expect(current.hasAttribute('disabled')).toBe(false)
    fireEvent.click(current)
    expect(selectConnector).toHaveBeenCalledTimes(2)
    expect(selectConnector).toHaveBeenLastCalledWith('nextcore')
  })

  it('selects 深度云海 from Connected and keeps that choice when NextCore is disconnected', async () => {
    const { selectConnector } = renderSection('geo-admin', vi.fn(), {
      nextcore: 'disconnected', geo: geoState(),
    })

    expect(await screen.findByRole('tab', { name: 'Connected', selected: true })).toBeTruthy()
    expect(selectConnector).not.toHaveBeenCalled()
    const select = screen.getByRole('button', { name: 'Select' })
    fireEvent.click(select)
    expect(selectConnector).toHaveBeenCalledTimes(1)
    expect(selectConnector).toHaveBeenLastCalledWith('geo-admin')
  })

  it('saves a 深度云海 account from the directory', async () => {
    const { props } = renderSection(undefined, vi.fn(), {
      nextcore: 'disconnected',
      geo: geoState({
        fields: { username: { text: '', overridden: false, invalid: false } },
        passwordConfigured: false,
      }),
    })
    const card = (await screen.findByRole('heading', { name: '深度云海 publishing' })).closest('li')
    if (card === null) throw new Error('missing 深度云海 card')
    fireEvent.click(within(card).getByRole('button', { name: 'Connect' }))
    const dialog = screen.getByRole('dialog', { name: '深度云海 publishing' })
    fireEvent.change(dialog.querySelector('input[name="username"]')!, { target: { value: ' editor ' } })
    fireEvent.change(dialog.querySelector('input[name="password"]')!, { target: { value: 'secret' } })
    fireEvent.submit(dialog.querySelector('form')!)

    expect(props.editGeo).toHaveBeenCalledWith('username', 'editor')
    expect(props.editGeo).toHaveBeenCalledWith('password', 'secret')
    expect(props.saveGeo).toHaveBeenCalledTimes(1)
  })

  it('disconnects a connected 深度云海 account', async () => {
    const { props } = renderSection(undefined, vi.fn(), { nextcore: 'disconnected', geo: geoState() })
    expect(await screen.findByRole('heading', { name: '深度云海 publishing' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Manage' }))
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
    expect(props.disconnectGeo).toHaveBeenCalledTimes(1)
  })

  it('shows 深度云海 while NextCore is still loading and reports a NextCore failure beside it', async () => {
    const loading = renderSection(undefined, vi.fn(), { nextcore: 'pending', geo: geoState() })
    expect(await screen.findByRole('heading', { name: '深度云海 publishing' })).toBeTruthy()
    expect(screen.queryByLabelText('Loading connectors')).toBeNull()
    loading.unmount()

    renderSection(undefined, vi.fn(), { nextcore: 'unavailable', geo: geoState() })
    expect((await screen.findByRole('alert')).textContent).toContain('Could not reach the NextCore connector')
    expect(screen.getByRole('heading', { name: '深度云海 publishing' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('filters the directory by the connector name', async () => {
    renderSection(undefined, vi.fn(), {
      nextcore: 'disconnected',
      geo: geoState({
        fields: { username: { text: '', overridden: false, invalid: false } },
        passwordConfigured: false,
      }),
    })
    expect(await screen.findByRole('heading', { name: 'NextCore' })).toBeTruthy()
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search connectors' }), { target: { value: 'publishing' } })
    expect(screen.queryByRole('heading', { name: 'NextCore' })).toBeNull()
    expect(screen.getByRole('heading', { name: '深度云海 publishing' })).toBeTruthy()
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search connectors' }), { target: { value: 'missing' } })
    expect(screen.getByText('No matching connectors.')).toBeTruthy()
  })

  it('shows the connected-list empty line and a failed NextCore load', async () => {
    renderSection(undefined, vi.fn(), { nextcore: 'disconnected' })
    expect(await screen.findByRole('heading', { name: 'NextCore' })).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Connected' }))
    expect(screen.getByText('No connected accounts.')).toBeTruthy()

    cleanup()
    renderSection(undefined, vi.fn(), { nextcore: 'unavailable' })
    expect((await screen.findByRole('alert')).textContent).toContain('Could not reach the NextCore connector')
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
  })

  it('reports a failed 深度云海 disconnect and drops a cancelled edit', async () => {
    const { props, rerender } = renderSection(undefined, vi.fn(), { nextcore: 'disconnected', geo: geoState() })
    expect(await screen.findByRole('heading', { name: '深度云海 publishing' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Manage' }))
    vi.mocked(props.disconnectGeo).mockResolvedValueOnce(false)
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
    expect((await screen.findByRole('alert')).textContent).toContain('did not accept this account')

    rerender(<ConnectorsSection {...props} useGeoAdmin={select => select(geoState({ saving: true }))} />)
    rerender(<ConnectorsSection {...props} useGeoAdmin={select => select(geoState({ saving: false, failed: false }))} />)
    rerender(<ConnectorsSection {...props} useGeoAdmin={select => select(geoState({ saving: true }))} />)
    rerender(<ConnectorsSection {...props} useGeoAdmin={select => select(geoState({ saving: false, failed: true }))} />)
    expect(screen.getByRole('alert').textContent).toContain('did not accept this account')

    fireEvent.click(screen.getByRole('button', { name: 'Sign in again' }))
    fireEvent.submit(screen.getByRole('dialog').querySelector('form')!)
    expect(props.editGeo).toHaveBeenCalledWith('username', 'editor')
    expect(props.saveGeo).toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(props.discardGeo).toHaveBeenCalled()
  })
})

describe('NextCore account dialog', () => {
  const face = {
    t,
    selectConnector: vi.fn(),
    useConnectorSelection: selectedConnector(undefined),
    useGeoAdmin: <T,>(select: (state: GeoAdminCardState | undefined) => T) => select(undefined),
    editGeo: vi.fn(),
    saveGeo: vi.fn(),
    discardGeo: vi.fn(),
    disconnectGeo: vi.fn(async () => true),
  } as ComponentProps<typeof ConnectorsSection>

  function respond(status: number, body: unknown, ok = status < 400) {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok, status, json: async () => body })))
  }

  it('walks connect, sign-in again, and disconnect', async () => {
    const calls: Array<RequestInit | undefined> = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      calls.push(init)
      const posted = init?.body === undefined ? undefined : JSON.parse(String(init.body)) as { action?: string; username?: string }
      if (posted?.action === 'disconnect') return { ok: true, status: 200, json: async () => ({ status: 'disconnected' }) }
      if (posted !== undefined) return { ok: true, status: 200, json: async () => ({ status: 'connected', username: posted.username }) }
      return { ok: true, status: 200, json: async () => ({ status: 'expired' }) }
    }))
    const selectConnector = vi.fn()
    render(<ConnectorsSection {...face} selectConnector={selectConnector} useConnectorSelection={selectedConnector('nextcore')} />)
    expect(await screen.findByRole('tab', { name: 'Connected', selected: true })).toBeTruthy()
    expect(selectConnector).toHaveBeenCalledWith(undefined)
    fireEvent.click(screen.getByRole('button', { name: 'Manage' }))
    const dialog = screen.getByRole('dialog', { name: 'NextCore' })
    fireEvent.change(dialog.querySelector('input[name="username"]')!, { target: { value: 'rounds-user' } })
    fireEvent.change(dialog.querySelector('input[name="password"]')!, { target: { value: 'secret' } })
    fireEvent.submit(dialog.querySelector('form')!)
    await screen.findByRole('button', { name: 'Sign in again' })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in again' }))
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
    expect(await screen.findByRole('button', { name: 'Connect' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog', { name: 'NextCore' })).toBeNull()
    expect(calls.some(call => call?.method === 'POST')).toBe(true)
  })

  it('keeps the NextCore dialog open while a sign-in is in progress', async () => {
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => init?.method === 'POST'
      ? new Promise(() => {})
      : Promise.resolve({ ok: true, status: 200, json: async () => ({ status: 'disconnected', username: 'rounds-user', organization: 'Ward' }) })))
    render(<ConnectorsSection {...face} />)
    expect(await screen.findByRole('heading', { name: 'NextCore' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
    fireEvent.submit(screen.getByRole('dialog').querySelector('form')!)
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.getByRole('dialog', { name: 'NextCore' })).toBeTruthy()
  })

  it('reports each refused sign-in and a missing connector', async () => {
    for (const code of ['authentication', 'passwordChange', 'rateLimit', 'input', 'storage'] as const) {
      cleanup()
      respond(401, { error: code }, false)
      render(<ConnectorsSection {...face} />)
      expect((await screen.findByRole('alert')).textContent).toBe(connectorsEn[code])
    }
    cleanup()
    respond(404, {}, false)
    render(<ConnectorsSection {...face} />)
    expect((await screen.findByRole('alert')).textContent).toBe(connectorsEn.disabled)
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    cleanup()
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('down') }))
    render(<ConnectorsSection {...face} />)
    expect((await screen.findByRole('alert')).textContent).toBe(connectorsEn.unavailable)
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    cleanup()
    respond(200, null)
    render(<ConnectorsSection {...face} />)
    expect((await screen.findByRole('alert')).textContent).toBe(connectorsEn.unavailable)
    cleanup()
    respond(200, 'nope')
    render(<ConnectorsSection {...face} />)
    expect((await screen.findByRole('alert')).textContent).toBe(connectorsEn.unavailable)
    cleanup()
    respond(500, { error: 'other' }, false)
    render(<ConnectorsSection {...face} />)
    expect((await screen.findByRole('alert')).textContent).toBe(connectorsEn.unavailable)
  })

  it('ignores a NextCore response that arrives after the directory unmounts', async () => {
    let finish: (value: unknown) => void = () => {}
    vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve) => { finish = resolve })))
    const view = render(<ConnectorsSection {...face} />)
    view.unmount()
    finish({ ok: true, status: 200, json: async () => ({ status: 'connected', username: 'late' }) })
    await Promise.resolve()
  })

  it('keeps a blank password when a connected 深度云海 account signs in again', async () => {
    const missing = renderSection(undefined, vi.fn(), {
      nextcore: 'disconnected',
      geo: geoState({ fields: {}, passwordConfigured: false }),
    })
    const missingCard = (await screen.findByRole('heading', { name: '深度云海 publishing' })).closest('li')
    if (missingCard === null) throw new Error('missing 深度云海 card')
    fireEvent.click(within(missingCard).getByRole('button', { name: 'Connect' }))
    fireEvent.submit(screen.getByRole('dialog').querySelector('form')!)
    missing.unmount()

    const { props } = renderSection(undefined, vi.fn(), { nextcore: 'disconnected', geo: geoState() })
    expect(await screen.findByRole('heading', { name: '深度云海 publishing' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Manage' }))
    fireEvent.click(screen.getByRole('button', { name: 'Sign in again' }))
    fireEvent.submit(screen.getByRole('dialog').querySelector('form')!)
    expect(props.editGeo).toHaveBeenCalledWith('username', 'editor')
    expect(props.editGeo).not.toHaveBeenCalledWith('password', expect.anything())
    vi.mocked(props.disconnectGeo).mockImplementation(() => new Promise(() => {}))
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(props.discardGeo).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: '深度云海 publishing' })).toBeTruthy()
  })

  it('drops a 深度云海 selection that is no longer connected', async () => {
    const selectConnector = vi.fn()
    renderSection('geo-admin', selectConnector, {
      nextcore: 'disconnected',
      geo: geoState({ passwordConfigured: false, fields: { username: { text: '   ', overridden: false, invalid: false } } }),
    })
    expect(await screen.findByRole('heading', { name: 'NextCore' })).toBeTruthy()
    expect(selectConnector).toHaveBeenCalledWith(undefined)
  })
})

function connectorButtonProps(
  selected: string | undefined,
  openConnectors = vi.fn(),
): ComponentProps<typeof ConnectorButton> {
  return {
    t,
    openConnectors,
    selectConnector: vi.fn(),
    editGeo: vi.fn(),
    saveGeo: vi.fn(),
    discardGeo: vi.fn(),
    disconnectGeo: vi.fn(async () => true),
    useConnectorSelection: selectedConnector(selected),
    useGeoAdmin: <T,>(select: (state: GeoAdminCardState | undefined) => T) => select(undefined),
  } as ComponentProps<typeof ConnectorButton>
}

describe('ConnectorButton', () => {
  it('names the current connector on the button and opens settings', () => {
    const openConnectors = vi.fn()
    render(<ConnectorButton {...connectorButtonProps('nextcore', openConnectors)} />)

    const button = screen.getByRole('button', { name: 'NextCore' })
    expect(button.textContent).toBe('NextCore')
    expect(screen.queryByRole('tooltip')).toBeNull()
    fireEvent.click(button)
    expect(openConnectors).toHaveBeenCalledTimes(1)
  })

  it('names the directory when no connector is current', () => {
    render(<ConnectorButton {...connectorButtonProps(undefined)} />)
    expect(screen.getByRole('button', { name: 'Connectors' }).textContent).toBe('Connectors')
  })

  it('names 深度云海 when that connector is current', () => {
    render(<ConnectorButton {...connectorButtonProps('geo-admin')} />)

    expect(screen.getByRole('button', { name: '深度云海 publishing' }).textContent).toBe('深度云海 publishing')
  })
})

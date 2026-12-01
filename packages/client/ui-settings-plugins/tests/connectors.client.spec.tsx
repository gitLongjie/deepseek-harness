// @vitest-environment jsdom
/** Connected connectors can be chosen as the current one, including when that choice is already current. */

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConnectorButton, ConnectorsSection } from '../src/client/ConnectorsSection.tsx'
import { connectorsEn } from '../src/client/connectors-locales.ts'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const t = (key: keyof typeof connectorsEn) => connectorsEn[key]

function selectedConnector(id: string | undefined) {
  return <T,>(select: (id: string | undefined) => T): T => select(id)
}

function renderSection(selected: string | undefined, selectConnector = vi.fn()) {
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ status: 'connected', username: 'rounds-user', organization: 'Ward' }),
  })))
  const props = {
    t,
    selectConnector,
    useConnectorSelection: selectedConnector(selected),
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
})

describe('ConnectorButton', () => {
  it('names the current connector on the button and opens settings', () => {
    const openConnectors = vi.fn()
    render(<ConnectorButton {...{
      t,
      openConnectors,
      selectConnector: vi.fn(),
      useConnectorSelection: selectedConnector('nextcore'),
    } as ComponentProps<typeof ConnectorButton>} />)

    const button = screen.getByRole('button', { name: 'NextCore' })
    expect(button.textContent).toBe('NextCore')
    expect(screen.queryByRole('tooltip')).toBeNull()
    fireEvent.click(button)
    expect(openConnectors).toHaveBeenCalledTimes(1)
  })
})

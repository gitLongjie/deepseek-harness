/** What the browser half registers, and that it all leaves with the fiber. */

import { readFile } from 'node:fs/promises'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { apply, inject } from '@deepseek-ai/dsh-client-ui-settings-plugins/client'
import type { PluginsSettingsSectionInjected } from '@deepseek-ai/dsh-client-ui-settings-plugins/client'
import { apply as hostApply } from '../src/index.ts'
import { stubConfigForm } from '@deepseek-ai/dsh-client-test-runtime'

// These specs assert the shipped Chinese copy. The lane has no jsdom `window`,
// so browser-language detection never runs and a fresh LocaleRuntime opens on
// FALLBACK_LOCALE (en); bench stages zh explicitly on the locale instead.

async function bench() {
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  const locale = new LocaleRuntime(ctx)
  locale.setLocale('zh')
  ctx.provide('locale', locale)
  return { ctx, slots: ctx.get('slots') as SlotRegistry }
}

/** The Settings shell's section slot, as its owner declares it. */
function declareRoot(slots: SlotRegistry): () => void {
  return slots.register({
    name: 'root',
    children: { 'settings.section': { kind: 'list', scope: 'root' } },
  } as never, () => null)
}

describe('ui-settings-plugins apply', () => {
  it('publishes the account as a connector when the host serves geo-admin', async () => {
    const { ctx, slots } = await bench()
    const form = stubConfigForm()
    form.publish({ status: 'ready', writable: true, value: {}, base: {}, user: {} })
    const describe = vi.fn(async () => ({ ok: true, value: {} }))
    const unset = vi.fn(async () => ({ ok: false as const, error: { message: 'refused' } }))
    ctx.provide('configForms', {
      get: () => form.scope,
      whileServed: (_namespaces: string[], register: (served: Set<string>) => () => void) => register(new Set(['geo-admin'])),
    } as never)
    let credentialChanged: (ref: string) => void = () => {}
    ctx.provide('remote', {
      credentials: { describe, unset },
      $on: (_event: string, listener: (ref: string) => void) => {
        credentialChanged = listener
        return () => {}
      },
    } as never)
    // The card fiber names this service; without it the nested inject never runs.
    ctx.provide('remote.credentials', { describe })
    declareRoot(slots)
    const fiber = ctx.plugin({ inject: [...inject], apply })
    await fiber.await()
    const connectors = slots.entries('settings.section').find(entry => entry.options.id === 'connectors')
    const face = (connectors?.inject as () => {
      openConnectors(): void
      selectConnector(id: string | undefined): void
      editGeo(field: string, text: string): void
      saveGeo(): void
      discardGeo(): void
      disconnectGeo(): Promise<boolean>
      hooks: {
        connectorSelection: { getSnapshot(): string | undefined }
        geoAdmin: { getSnapshot(): { available?: boolean } | undefined }
      }
    })()
    await vi.waitFor(() => {
      expect(face.hooks.geoAdmin.getSnapshot()?.available).toBe(true)
    })
    face.openConnectors()
    face.selectConnector('geo-admin')
    face.editGeo('username', 'editor')
    face.saveGeo()
    face.discardGeo()
    credentialChanged('GEO_ADMIN_PASSWORD')
    credentialChanged('OTHER')
    await expect(face.disconnectGeo()).resolves.toBe(false)
    expect(describe).toHaveBeenCalledWith(['GEO_ADMIN_PASSWORD'])
    expect(face.hooks.connectorSelection.getSnapshot()).toBe('geo-admin')
    expect(slots.entries('settings.plugins.tab')).toHaveLength(0)
    await fiber.dispose()
    face.editGeo('username', 'gone')
    face.saveGeo()
    face.discardGeo()
    await expect(face.disconnectGeo()).resolves.toBe(false)
    expect(face.hooks.geoAdmin.getSnapshot()).toBeUndefined()
    expect(face.hooks.connectorSelection.getSnapshot()).toBeUndefined()
    expect(slots.entries('settings.plugins.tab')).toHaveLength(0)
  })

  it('keeps connector edits inert until geo-admin is served', async () => {
    const { ctx, slots } = await bench()
    ctx.provide('configForms', {
      get: () => stubConfigForm().scope,
      whileServed: () => () => {},
    } as never)
    ctx.provide('remote', { credentials: { describe: vi.fn() }, $on: () => () => {} } as never)
    ctx.provide('remote.credentials', { describe: vi.fn() })
    slots.register({
      name: 'root',
      children: {
        'settings.section': { kind: 'list', scope: 'root' },
        'conversation.input.left': { kind: 'list', scope: 'session' },
      },
    } as never, () => null)
    await ctx.plugin({ inject: [...inject], apply }).await()
    const connectors = slots.entries('settings.section').find(entry => entry.options.id === 'connectors')
    const face = (connectors?.inject as () => {
      editGeo(field: string, text: string): void
      saveGeo(): void
      discardGeo(): void
      disconnectGeo(): Promise<boolean>
    })()
    face.editGeo('username', 'editor')
    face.saveGeo()
    face.discardGeo()
    await expect(face.disconnectGeo()).resolves.toBe(false)
    const button = slots.entries('conversation.input.left')[0]
    expect(button?.inject).toBeTypeOf('function')
    expect((button?.inject as () => unknown)()).toBeDefined()
  })

  it('keeps the host Loader entry inert', () => {
    expect(hostApply).not.toThrow()
  })

  it('declares the services it uses', () => {
    expect(inject).toEqual(['slots', 'locale'])
  })

  it('declares every Remote namespace the account card reads', async () => {
    // Cordis throws `cannot get property "remote.<ns>" without inject` when a
    // fiber reads a namespace it did not name. The unit bench's Remote double
    // is a plain object, so that throw never happens there; the declaration is
    // what the running client checks.
    const source = await readFile(new URL('../src/client/index.ts', import.meta.url), 'utf8')
    const declared = [...source.matchAll(/ctx\.inject\(\[([^\]]+)\]/g)].map(match => match[1]).join(',')
    const controllers = await Promise.all([
      readFile(new URL('../src/client/geo-admin-card-controller.ts', import.meta.url), 'utf8'),
      readFile(new URL('../src/client/h3-video-card-controller.ts', import.meta.url), 'utf8'),
    ])
    const used = [...controllers.join('\n').matchAll(/\bremote\.([A-Za-z_$][\w$]*)/g)]
      .map(match => match[1]!)
      .filter(name => !name.startsWith('$'))
    expect(used).toContain('credentials')
    expect(used.filter(name => !declared.includes(`'remote.${name}'`))).toEqual([])
  })

  it('registers independent Built-in plugins and Connectors sections', async () => {
    const { ctx, slots } = await bench()
    declareRoot(slots)

    await ctx.plugin({ inject: [...inject], apply }).await()

    const section = slots.entries('settings.section')[0]!
    expect(section.options).toMatchObject({ id: 'plugins', order: 15 })
    // The nav label is a locale-following thunk; owners resolve it at read time.
    expect(resolveSlotLabel(section.options.label)).toBe('内置插件')
    const connectors = slots.entries('settings.section').find(entry => entry.options.id === 'connectors')
    expect(resolveSlotLabel(connectors?.options.label)).toBe('连接器')
    expect(slots.spec('settings.plugins.tab')).toMatchObject({ kind: 'list', scope: 'root' })
    expect(slots.entries('settings.plugins.tab')).toHaveLength(0)
  })

  it('injects a live tab projection ordered by the contributions', async () => {
    const { ctx, slots } = await bench()
    declareRoot(slots)
    await ctx.plugin({ inject: [...inject], apply }).await()

    const section = slots.entries('settings.section')[0]!
    const sectionFace = (section.inject as () => Pick<PluginsSettingsSectionInjected, 'hooks'>)()
    const initialTabs = sectionFace.hooks.tabs.getSnapshot()
    expect(initialTabs).toEqual([])
    expect(sectionFace.hooks.tabs.getSnapshot()).toBe(initialTabs)

    const unsubscribe = sectionFace.hooks.tabs.subscribe(vi.fn())
    slots.register({ name: 'settings.plugins.tab', id: 'plain' } as never, () => null)
    slots.register({ name: 'settings.plugins.tab', id: 'first', order: -1 } as never, () => null)
    // Tabs follow their contribution's order, whatever order they registered in.
    expect(sectionFace.hooks.tabs.getSnapshot()).toEqual([
      { id: 'first', order: -1, label: '' },
      { id: 'plain', order: 0, label: '' },
    ])
    unsubscribe()
  })

  it('registers into a declaration that arrives after apply', async () => {
    const { ctx, slots } = await bench()
    await ctx.plugin({ inject: [...inject], apply }).await()

    declareRoot(slots)

    await vi.waitFor(() => { expect(slots.entries('settings.section')).toHaveLength(2) })
  })

  it('collapses the section on teardown', async () => {
    const { ctx, slots } = await bench()
    declareRoot(slots)
    const fiber = ctx.plugin({ inject: [...inject], apply })
    await fiber.await()
    expect(slots.entries('settings.section')).toHaveLength(2)

    await fiber.dispose()

    expect(slots.entries('settings.section')).toHaveLength(0)
  })

  it('leaves a different composer selection in place when the account leaves', async () => {
    const { ctx, slots } = await bench()
    const form = stubConfigForm()
    form.publish({ status: 'ready', writable: true, value: {}, base: {}, user: {} })
    ctx.provide('configForms', {
      get: () => form.scope,
      whileServed: (_namespaces: string[], register: (served: Set<string>) => () => void) => register(new Set(['geo-admin'])),
    } as never)
    ctx.provide('remote', { credentials: { describe: vi.fn(async () => ({ ok: true, value: {} })) }, $on: () => () => {} } as never)
    ctx.provide('remote.credentials', { describe: vi.fn() })
    declareRoot(slots)
    const fiber = ctx.plugin({ inject: [...inject], apply })
    await fiber.await()
    const connectors = slots.entries('settings.section').find(entry => entry.options.id === 'connectors')
    const face = (connectors?.inject as () => {
      selectConnector(id: string | undefined): void
      hooks: { connectorSelection: { getSnapshot(): string | undefined } }
    })()
    face.selectConnector('nextcore')
    await fiber.dispose()
    expect(face.hooks.connectorSelection.getSnapshot()).toBe('nextcore')
  })
})

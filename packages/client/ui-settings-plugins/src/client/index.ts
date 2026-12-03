/**
 * Built-in plugins settings section, browser half: the shell around the
 * feature-owned tabs registered into `settings.plugins.tab` (the read-only
 * inventory ships one). The configuration pages of the host-plane plugins
 * live in their own companion packages. The 深度云海 account is a connector,
 * published into the connector directory while its Host configuration is available.
 */

// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Type-only: the settings shell's SlotMap merge (the 'settings.section'
// entry). Cross-plugin collaboration goes through slots, never a value import
// (client bundle purity gate).
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots'
import { PluginsSettingsSection } from './PluginsSettingsSection.tsx'
import type { PluginsSettingsSectionInjected, PluginsSettingsTabEntry } from './PluginsSettingsSection.tsx'
import { en, ja, es, fr, de, ru, pt, zh } from './locales.ts'
import { GEO_ADMIN_NS, GeoAdminCardController, type GeoAdminCardState, type GeoAdminSettings } from './geo-admin-card-controller.ts'
import { ConnectorButton, ConnectorsSection, type ConnectorInjected } from './ConnectorsSection.tsx'
import { connectorsEn, connectorsLocale, connectorsZh } from './connectors-locales.ts'

export type { PluginsSettingsSectionInjected, PluginsSettingsSectionProps } from './PluginsSettingsSection.tsx'

/** Dictionary namespace owned by this plugin. */
const NS = 'settings.plugins'
const CONNECTORS_SECTION = 'connectors'

/** Required services (cordis fiber inject). */
export const inject = ['slots', 'locale']

/**
 * Mount the built-in plugins section.
 * @param ctx - the browser plugin context.
 */
export function apply(ctx: ClientContext): void {
  const t = ctx.locale.bind(NS)
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'ui-settings-plugins: section dictionaries')
  const connectorLabel = ctx.locale.bind(connectorsLocale)
  ctx.effect(() => ctx.locale.register(connectorsLocale, { en: connectorsEn, zh: connectorsZh }), 'ui-settings-plugins: connector dictionaries')
  const connectorSelection = createSnapshotStore<string | undefined>(undefined)
  const geoAdmin = createSnapshotStore<GeoAdminCardState | undefined>(undefined)
  const geoApi = {
    edit: (_field: string, _text: string) => {},
    save: () => {},
    discard: () => {},
    disconnect: (): Promise<boolean> => Promise.resolve(false),
  }
  const connectorFace: ConnectorInjected = {
    openConnectors: () => { ctx.emit('settings/open-section', CONNECTORS_SECTION) },
    selectConnector: (id) => { connectorSelection.set(id) },
    editGeo: (field, text) => { geoApi.edit(field, text) },
    saveGeo: () => { geoApi.save() },
    discardGeo: () => { geoApi.discard() },
    disconnectGeo: () => geoApi.disconnect(),
    hooks: { connectorSelection, geoAdmin },
  }
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: CONNECTORS_SECTION, order: 16,
    label: () => connectorLabel('nav'), locale: connectorsLocale,
    inject: () => connectorFace,
  }, ConnectorsSection))
  ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
    name: 'conversation.input.left', id: CONNECTORS_SECTION, locale: connectorsLocale,
    inject: () => connectorFace,
  }, ConnectorButton))

  // Cordis resolves `ctx.remote.credentials` only for a fiber that names that
  // service. `remote` alone throws on the first password read or write, and
  // the card then reports the save as refused.
  ctx.inject(['configForms', 'remote', 'remote.credentials'], (ctx) => {
    ctx.effect(() => ctx.configForms.whileServed([GEO_ADMIN_NS], () => {
      const card = new GeoAdminCardController(ctx.configForms.get<GeoAdminSettings>(GEO_ADMIN_NS), ctx)
      const face = card.inject()
      geoApi.edit = face.edit
      geoApi.save = face.save
      geoApi.discard = face.discard
      geoApi.disconnect = () => card.disconnect()
      const publish = () => { geoAdmin.set(face.hooks.geoAdminCard.getSnapshot()) }
      publish()
      const offCredential = ctx.remote.$on('credentials/reference-updated', (ref) => {
        card.refreshCredential(ref)
      })
      const offCard = face.hooks.geoAdminCard.subscribe(publish)
      return () => {
        offCredential()
        offCard()
        geoAdmin.set(undefined)
        if (connectorSelection.getSnapshot() === GEO_ADMIN_NS) connectorSelection.set(undefined)
        geoApi.edit = () => {}
        geoApi.save = () => {}
        geoApi.discard = () => {}
        geoApi.disconnect = () => Promise.resolve(false)
      }
    }), 'ui-settings-plugins: geo connector')
  })

  let tabsVersion = -1
  let tabsRevision = -1
  let tabs: readonly PluginsSettingsTabEntry[] = []
  const sectionInjected = (): PluginsSettingsSectionInjected => ({
    hooks: {
      tabs: {
        getSnapshot: () => {
          const version = ctx.slots.getVersion('settings.plugins.tab')
          const revision = ctx.locale.getSnapshot().revision
          if (version !== tabsVersion || revision !== tabsRevision) {
            tabsVersion = version
            tabsRevision = revision
            tabs = ctx.slots.entries('settings.plugins.tab')
              .map(entry => ({
                /* v8 ignore next -- list-slot registration requires id */
                id: entry.options.id ?? '',
                order: entry.options.order ?? 0,
                label: resolveSlotLabel(entry.options.label) ?? '',
              }))
              .sort((a, b) => a.order - b.order)
          }
          return tabs
        },
        subscribe: (listener) => {
          const offLedger = ctx.slots.subscribe('settings.plugins.tab', listener)
          const offLocale = ctx.locale.subscribe(listener)
          return () => {
            offLedger()
            offLocale()
          }
        },
      },
    },
  })

  // This package owns the one Built-in plugins navigation entry and the tab
  // chrome; feature plugins contribute pages without competing for Settings nav rows.
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'plugins',
    order: 15,
    label: () => t('nav'),
    locale: NS,
    inject: sectionInjected,
    children: { 'settings.plugins.tab': { kind: 'list', scope: 'root' } },
  }, PluginsSettingsSection))
}

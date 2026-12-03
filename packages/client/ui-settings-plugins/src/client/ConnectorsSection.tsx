/** Account controls for the connector directory. */
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import {
  Button, IconLinkOutlineRegular, IconPlusOutlineRegular, IconSearchOutlineRegular,
  Input, Modal, SegmentedTabs, StateDot, Tag,
} from '@deepseek-ai/dsh-client-ui-primitives'
import controls from './fields.module.css'
import actions from './PluginCard.module.css'
import css from './ConnectorsSection.module.css'
import { GEO_ADMIN_NS, type GeoAdminCardState } from './geo-admin-card-controller.ts'

import { connectorsLocale } from './connectors-locales.ts'

const connectorsRoute = '/api/nextcore-connector'
const currentConnectorId = 'nextcore'

/** Whether the saved 深度云海 account can sign in. */
function geoAccountConnected(state: GeoAdminCardState | undefined): boolean {
  if (state?.available !== true) return false
  return (state.fields.username?.text.trim() ?? '') !== '' && state.passwordConfigured
}

type ConnectorError = 'authentication' | 'passwordChange' | 'rateLimit' | 'input' | 'unavailable' | 'storage'

/** Selection shared by the composer control and the Connected list. */
export interface ConnectorInjected {
  /** Open the connector settings. */
  openConnectors: () => void
  /**
   * Make one connected connector the current one.
   * @param id - connector id, or undefined to clear the selection.
   */
  selectConnector: (id: string | undefined) => void
  /**
   * Stage one 深度云海 account field.
   * @param field - `username` or `password`.
   * @param text - the draft.
   */
  editGeo: (field: string, text: string) => void
  /** Write the staged 深度云海 account. */
  saveGeo: () => void
  /** Drop staged 深度云海 edits. */
  discardGeo: () => void
  /**
   * Clear the saved 深度云海 account name and password.
   * @returns whether both stores report the account gone.
   */
  disconnectGeo: () => Promise<boolean>
  hooks: {
    /** Id of the connector chosen as current, if the user has selected one. */
    connectorSelection: HostObservable<string | undefined>
    /** Live 深度云海 account, absent when this deployment does not serve it. */
    geoAdmin: HostObservable<GeoAdminCardState | undefined>
  }
}

/** Show the current connector and open its settings from the composer. */
export function ConnectorButton({
  t, openConnectors, useConnectorSelection,
}: PropsLocale<typeof connectorsLocale> & InjectFace<ConnectorInjected>) {
  const selected = useConnectorSelection(id => id)
  const label = selected === currentConnectorId ? t('nextcore') : selected === GEO_ADMIN_NS ? t('geo') : t('nav')
  return (
    <button type="button" className={css.trigger} aria-label={label} data-selected={selected !== undefined} aria-haspopup="dialog" onClick={openConnectors}>
      <IconLinkOutlineRegular size={14} />
      <span className={css.triggerLabel}>{label}</span>
    </button>
  )
}

interface ConnectorStatus {
  status: 'connected' | 'disconnected' | 'expired'
  username?: string
  organization?: string
}
type ConnectorResult = { state: ConnectorStatus } | { error: ConnectorError | 'disabled' }

async function requestConnector(init?: RequestInit): Promise<ConnectorResult> {
  try {
    const response = await fetch(connectorsRoute, init)
    if (response.status === 404) return { error: 'disabled' }
    const body: unknown = await response.json()
    if (typeof body !== 'object' || body === null) return { error: 'unavailable' }
    if (response.ok && 'status' in body && (body.status === 'connected' || body.status === 'disconnected' || body.status === 'expired')) {
      const state: ConnectorStatus = { status: body.status }
      if ('username' in body && typeof body.username === 'string') state.username = body.username
      if ('organization' in body && typeof body.organization === 'string') state.organization = body.organization
      return { state }
    }
    if ('error' in body) {
      switch (body.error) {
        case 'authentication':
        case 'passwordChange':
        case 'rateLimit':
        case 'input':
        case 'storage':
          return { error: body.error }
      }
    }
  } catch {
    // A failed carrier request presents the same retry action as an unavailable backend.
  }
  return { error: 'unavailable' }
}

/** Whether every label contains the search text. An empty search matches. */
function matchesQuery(query: string, texts: readonly string[]): boolean {
  const needle = query.trim().toLocaleLowerCase()
  return texts.some(text => text.toLocaleLowerCase().includes(needle))
}

/** Browse connectors and manage each account in its connection dialog. */
export function ConnectorsSection({
  t, selectConnector, useConnectorSelection, useGeoAdmin, editGeo, saveGeo, discardGeo, disconnectGeo,
}: PropsRuntime<'settings.section'> & PropsLocale<typeof connectorsLocale> & InjectFace<ConnectorInjected>) {
  const tabsId = useId()
  const [tab, setTab] = useState<'directory' | 'linked'>('directory')
  const [query, setQuery] = useState('')
  const [dialog, setDialog] = useState(false)
  const [state, setState] = useState<ConnectorStatus>()
  const [error, setError] = useState<ConnectorError | 'disabled'>()
  const [pending, setPending] = useState(false)
  const [editing, setEditing] = useState(false)
  const [username, setUsername] = useState('')
  const [geoDialog, setGeoDialog] = useState(false)
  const [geoEditing, setGeoEditing] = useState(false)
  const [geoUsername, setGeoUsername] = useState('')
  const [geoFailed, setGeoFailed] = useState(false)
  const [geoPending, setGeoPending] = useState(false)
  const geo = useGeoAdmin(snapshot => snapshot)
  const selectedId = useConnectorSelection(id => id)
  const selectedRef = useRef(selectedId)
  selectedRef.current = selectedId
  const geoConnected = geoAccountConnected(geo)
  const geoBusy = geoPending || geo?.saving === true

  function publish(result: ConnectorResult) {
    if ('state' in result) {
      setError(undefined)
      setState(result.state)
      setUsername(result.state.username ?? '')
      setEditing(false)
      if (result.state.status !== 'connected' && selectedRef.current === currentConnectorId) selectConnector(undefined)
    } else {
      setError(result.error)
    }
  }

  const placed = useRef(false)
  useEffect(() => {
    const controller = new AbortController()
    void requestConnector({ signal: controller.signal }).then((result) => {
      if (!controller.signal.aborted) publish(result)
    })
    return () => { controller.abort() }
  }, [])
  useEffect(() => {
    if (state === undefined || placed.current) return
    placed.current = true
    if (state.status !== 'disconnected' || geoAccountConnected(geo)) setTab('linked')
  }, [state, geo])
  useEffect(() => {
    if (selectedId === GEO_ADMIN_NS && !geoAccountConnected(geo)) selectConnector(undefined)
  }, [geo, selectedId, selectConnector])
  const geoSaveSeen = useRef(false)
  useEffect(() => {
    if (geo?.saving === true) {
      geoSaveSeen.current = true
      return
    }
    if (!geoSaveSeen.current) return
    geoSaveSeen.current = false
    if (geo?.failed === true) setGeoFailed(true)
    else setGeoEditing(false)
  }, [geo])

  async function perform(init?: RequestInit) {
    setPending(true)
    setError(undefined)
    try {
      publish(await requestConnector(init))
    } finally {
      setPending(false)
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const password = new FormData(event.currentTarget).get('password')
    event.currentTarget.reset()
    void perform({
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password }),
    })
  }

  function submitGeo(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const password = new FormData(event.currentTarget).get('password')
    event.currentTarget.reset()
    setGeoFailed(false)
    editGeo('username', geoUsername.trim())
    if (typeof password === 'string' && password !== '') editGeo('password', password)
    else if (geoConnected) setGeoEditing(false)
    saveGeo()
  }

  async function disconnectGeoAccount() {
    setGeoPending(true)
    setGeoFailed(false)
    try {
      const cleared = await disconnectGeo()
      if (!cleared) setGeoFailed(true)
      else setGeoEditing(false)
    } finally {
      setGeoPending(false)
    }
  }

  const showForm = state !== undefined && (state.status !== 'connected' || editing)
  const connected = state !== undefined && state.status !== 'disconnected'
  const current = selectedId === currentConnectorId
  const geoListed = geo?.available === true
  const nextcoreMatches = matchesQuery(query, [t('nextcore'), t('category'), t('nextcoreDescription')])
  const geoMatches = geoListed && matchesQuery(query, [t('geo'), t('geoCategory'), t('geoDescription')])
  const nextcoreVisible = state !== undefined && nextcoreMatches && (tab === 'directory' || connected)
  const geoVisible = geoMatches && (tab === 'directory' || geoConnected)
  const showGrid = nextcoreVisible || geoVisible
  const searchMiss = !nextcoreMatches && !geoMatches
  const showGeoForm = geo !== undefined && (!geoConnected || geoEditing)
  const openDialog = () => {
    setError(undefined)
    setEditing(false)
    setDialog(true)
  }
  const openGeoDialog = () => {
    setGeoFailed(false)
    setGeoEditing(false)
    setGeoUsername(geo?.fields.username?.text ?? '')
    setGeoDialog(true)
  }
  const loading = state === undefined && error === undefined
  return (
    <section className={css.section} aria-label={t('nav')}>
      <header className={css.toolbar}>
        <SegmentedTabs
          size="sm" label={t('nav')} value={tab} onChange={setTab}
          items={[
            { value: 'directory', id: `${tabsId}-directory`, panelId: `${tabsId}-directory-panel`, label: t('directory') },
            { value: 'linked', id: `${tabsId}-linked`, panelId: `${tabsId}-linked-panel`, label: t('linked') },
          ]}
        />
        <div className={css.toolbarActions}>
          <Input type="search" icon={<IconSearchOutlineRegular size={14} />} value={query} aria-label={t('search')}
            placeholder={t('search')} onChange={(event) => { setQuery(event.currentTarget.value) }} />
          <Button variant="primary" size="sm" icon={<IconPlusOutlineRegular size={14} />} disabled={state === undefined} onClick={openDialog}>{t('add')}</Button>
        </div>
      </header>
      {(['directory', 'linked'] as const).map(panel => (
        <div key={panel} className={css.panel} role="tabpanel" hidden={panel !== tab}
          id={`${tabsId}-${panel}-panel`} aria-labelledby={`${tabsId}-${panel}`} aria-busy={loading}>
          {panel !== tab ? null : loading && !geoVisible ? (
            <div className={css.empty} role="status" aria-label={t('loading')}><StateDot state="ongoing" /></div>
          ) : state === undefined && error !== undefined && !geoVisible ? (
            <div className={css.empty}>
              <p role="alert">{t(error)}</p>
              {error !== 'disabled' && <Button variant="outline" size="sm" disabled={pending} onClick={() => { void perform() }}>{t('retry')}</Button>}
            </div>
          ) : showGrid ? (
            <>
              {state === undefined && error !== undefined && (
                <div className={css.empty}>
                  <p role="alert">{t(error)}</p>
                  {error !== 'disabled' && <Button variant="outline" size="sm" disabled={pending} onClick={() => { void perform() }}>{t('retry')}</Button>}
                </div>
              )}
              <ul className={css.grid}>
                {nextcoreVisible && (
                  <li className={current && tab === 'linked' ? `${css.card} ${css.cardCurrent}` : css.card}>
                    <div className={css.cardHeader}>
                      <span className={css.artwork} aria-hidden="true"><IconLinkOutlineRegular size={22} /></span>
                      <div className={css.cardName}>
                        <h2 className={css.title}>{t('nextcore')}</h2>
                        <Tag tone="neutral">{t('category')}</Tag>
                      </div>
                    </div>
                    <p className={css.description}>{t('nextcoreDescription')}</p>
                    <div className={css.cardActions}>
                      {state !== undefined && connected && <span className={css.status}>{t(state.status)}</span>}
                      {tab === 'linked' && state?.status === 'connected' && (
                        <Button variant="outline" size="sm" aria-pressed={current} onClick={() => { selectConnector(currentConnectorId) }}>{t('select')}</Button>
                      )}
                      <Button variant="outline" size="sm" onClick={openDialog}>{t(connected ? 'manage' : 'connect')}</Button>
                    </div>
                  </li>
                )}
                {geoVisible && (
                  <li className={selectedId === GEO_ADMIN_NS && tab === 'linked' ? `${css.card} ${css.cardCurrent}` : css.card}>
                    <div className={css.cardHeader}>
                      <span className={css.artwork} aria-hidden="true"><IconLinkOutlineRegular size={22} /></span>
                      <div className={css.cardName}>
                        <h2 className={css.title}>{t('geo')}</h2>
                        <Tag tone="neutral">{t('geoCategory')}</Tag>
                      </div>
                    </div>
                    <p className={css.description}>{t('geoDescription')}</p>
                    <div className={css.cardActions}>
                      {geoConnected && <span className={css.status}>{t('connected')}</span>}
                      {tab === 'linked' && geoConnected && (
                        <Button variant="outline" size="sm" aria-pressed={selectedId === GEO_ADMIN_NS} onClick={() => { selectConnector(GEO_ADMIN_NS) }}>{t('select')}</Button>
                      )}
                      <Button variant="outline" size="sm" onClick={openGeoDialog}>{t(geoConnected ? 'manage' : 'connect')}</Button>
                    </div>
                  </li>
                )}
              </ul>
            </>
          ) : <p className={css.empty}>{t(searchMiss ? 'emptySearch' : 'emptyLinked')}</p>}
        </div>
      ))}
      <Modal open={dialog} onClose={() => { if (!pending) setDialog(false) }} title={t('nextcore')} closeLabel={t('close')}>
        <div aria-busy={pending}>
          {state !== undefined && (
            <p className={css.status} role="status">
              {[t(state.status), state.username, state.organization].filter(Boolean).join(' · ')}
            </p>
          )}
          {error !== undefined && <p role="alert" className={actions.failed}>{t(error)}</p>}
          {showForm && (
            <form onSubmit={submit}>
              <label className={controls.field}>
                <span className={controls.label}>{t('username')}</span>
                <input className={controls.input} name="username" autoComplete="username" required value={username} disabled={pending}
                  data-modal-autofocus onChange={(event) => { setUsername(event.currentTarget.value) }} />
              </label>
              <label className={controls.field}>
                <span className={controls.label}>{t('password')}</span>
                <input className={controls.input} type="password" name="password" autoComplete="current-password" required disabled={pending} />
              </label>
              <div className={css.actions}>
                <button className={actions.save} type="submit" disabled={pending}>{t(state.status === 'disconnected' ? 'connect' : 'reconnect')}</button>
              </div>
            </form>
          )}
          {state !== undefined && state.status !== 'disconnected' && (
            <div className={css.actions}>
              {!showForm && (
                <button className={actions.discard} type="button" disabled={pending} onClick={() => { setEditing(true) }}>{t('reconnect')}</button>
              )}
              <button className={actions.discard} type="button" disabled={pending} onClick={() => {
                void perform({
                  method: 'POST', headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({ action: 'disconnect' }),
                })
              }}>
                {t('disconnect')}
              </button>
            </div>
          )}
        </div>
      </Modal>
      <Modal open={geoDialog} onClose={() => { if (!geoBusy) { discardGeo(); setGeoDialog(false) } }} title={t('geo')} closeLabel={t('close')}>
        <div aria-busy={geoBusy}>
          {geo !== undefined && (
            <p className={css.status} role="status">
              {[geoConnected ? t('connected') : t('disconnected'), geo.fields.username?.text].filter(Boolean).join(' · ')}
            </p>
          )}
          {geoFailed && <p role="alert" className={actions.failed}>{t('geoSaveFailed')}</p>}
          {showGeoForm && (
            <form onSubmit={submitGeo}>
              <label className={controls.field}>
                <span className={controls.label}>{t('username')}</span>
                <input className={controls.input} name="username" autoComplete="username" required value={geoUsername} disabled={geoBusy}
                  data-modal-autofocus onChange={(event) => { setGeoUsername(event.currentTarget.value) }} />
              </label>
              <label className={controls.field}>
                <span className={controls.label}>{t('password')}</span>
                <input className={controls.input} type="password" name="password" autoComplete="current-password" required={geo?.passwordConfigured !== true} disabled={geoBusy} />
              </label>
              <div className={css.actions}>
                <button className={actions.save} type="submit" disabled={geoBusy}>{t(geoConnected ? 'reconnect' : 'connect')}</button>
              </div>
            </form>
          )}
          {geoConnected && (
            <div className={css.actions}>
              {!showGeoForm && (
                <button className={actions.discard} type="button" disabled={geoBusy} onClick={() => { setGeoEditing(true) }}>{t('reconnect')}</button>
              )}
              <button className={actions.discard} type="button" disabled={geoBusy} onClick={() => { void disconnectGeoAccount() }}>
                {t('disconnect')}
              </button>
            </div>
          )}
        </div>
      </Modal>
    </section>
  )
}

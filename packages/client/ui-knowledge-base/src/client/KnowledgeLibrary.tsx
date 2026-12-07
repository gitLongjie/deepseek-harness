/**
 * The knowledge page: the conversation-area view that stands in for the
 * session surface while the page is open — the deployment's base list in the
 * left pane, the selected base's document browser in the right pane (ima's
 * library layout). The left pane owns the base read; the right pane is the
 * document browser. Any Session navigation closes the page (UiKnowledgeService
 * watches the Session list).
 */
import { useEffect, useState } from 'react'
import clsx from 'clsx'
import { IconEllipsisOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { KnowledgeBaseRow, KnowledgeLibraryProps } from './contract/slots.ts'
import { KnowledgeBrowser } from './KnowledgeBrowser.tsx'
import css from './KnowledgeLibrary.module.css'

/** The message a failed read carries. An empty rejection keeps the locale fallback. */
function reportedFailure(error: unknown): string {
  return error instanceof Error && error.message !== '' ? error.message : ''
}

/** Console URL the page load attaches when the base list fails. */
function reportedWebUi(error: unknown): string | null {
  if (typeof error !== 'object' || error === null || !('webUiUrl' in error)) return null
  const url = error.webUiUrl
  return typeof url === 'string' && url !== '' ? url : null
}

/**
 * Render a wire failure. https URLs in the message become links.
 * @param props - the failure text.
 * @returns the message, with its URLs linked.
 */
function FailureText({ message }: { message: string }) {
  const parts = message.split(/(https:\/\/[^\s]+)/)
  return parts.map((part, index) => (
    part.startsWith('https://')
      ? <a key={index} href={part} target="_blank" rel="noreferrer">{part}</a>
      : part
  ))
}

/**
 * Render the knowledge page.
 * @param props - composed slot props (owner share + page-state hook + injected actions).
 * @returns the page element tree.
 */
export function KnowledgeLibrary({
  useView,
  load,
  listDocuments,
  readDocument,
  uploadDocument,
  createBase,
  renameBase,
  cancelRename,
  deleteBase,
  cancelDelete,
  openBaseMenu,
  useContextMenu,
  useContextMenuTarget,
  startSession,
  closeBase,
  openBase,
  t,
}: KnowledgeLibraryProps) {
  const browsed = useView(s => s.base)

  // undefined = the base read is in flight; error switches the list for a
  // retry row until a read succeeds.
  const [bases, setBases] = useState<readonly KnowledgeBaseRow[] | undefined>(undefined)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const [webUiUrl, setWebUiUrl] = useState<string | null>(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [createName, setCreateName] = useState('')
  const [createDescription, setCreateDescription] = useState('')
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)
  const renaming = useView(s => s.renaming)
  const deleting = useView(s => s.deleting)
  const [renameDraft, setRenameDraft] = useState('')
  const [renameError, setRenameError] = useState<string | null>(null)
  const [renamingBusy, setRenamingBusy] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [deletingBusy, setDeletingBusy] = useState(false)
  const { getTriggerProps } = useContextMenu()
  const openMenuId = useContextMenuTarget(target => target?.kind === 'knowledgeBase' ? target.value.id : '')

  const renamingId = renaming?.id
  const renamingName = renaming?.name
  useEffect(() => {
    if (renamingId === undefined || renamingName === undefined) return
    setRenameDraft(renamingName)
    setRenameError(null)
  }, [renamingId, renamingName])

  useEffect(() => {
    const reader = new AbortController()
    load()
      .then((result) => {
        if (reader.signal.aborted) return
        setBases(result.bases)
        setWebUiUrl(result.webUiUrl)
        setLoadError(null)
      })
      .catch((error: unknown) => {
        if (reader.signal.aborted) return
        const url = reportedWebUi(error)
        if (url !== null) setWebUiUrl(url)
        setLoadError(reportedFailure(error))
      })
    return () => { reader.abort() }
  }, [load, reloadToken])

  const retry = () => {
    setLoadError(null)
    setReloadToken(token => token + 1)
  }

  const submitCreate = () => {
    const name = createName.trim()
    const description = createDescription.trim()
    if (name.length < 1 || name.length > 25) {
      setCreateError(t('create.error.name'))
      return
    }
    if (description.length > 150) {
      setCreateError(t('create.error.description'))
      return
    }
    setCreating(true)
    setCreateError(null)
    void createBase({ name, ...(description === '' ? {} : { description }) })
      .then((created) => {
        setBases((current) => {
          const rows = current ?? []
          return rows.some(row => row.id === created.id) ? rows : [created, ...rows]
        })
        setCreateOpen(false)
        setCreateName('')
        setCreateDescription('')
        openBase(created)
      })
      .catch((error: unknown) => {
        const message = reportedFailure(error)
        setCreateError(message !== '' ? message : t('error.message'))
      })
      .finally(() => { setCreating(false) })
  }

  const submitRename = () => {
    if (renaming === undefined || renamingBusy) return
    const name = renameDraft.trim()
    if (name.length < 1 || name.length > 25) {
      setRenameError(t('create.error.name'))
      return
    }
    setRenameError(null)
    setRenamingBusy(true)
    renameBase({ id: renaming.id, name, currentName: renaming.name })
      .then((updated) => {
        setBases(current => current?.map(row => row.id === updated.id ? { ...row, name: updated.name } : row))
        if (browsed?.id === updated.id) openBase({ ...browsed, name: updated.name })
        cancelRename()
      })
      .catch((error: unknown) => {
        const message = reportedFailure(error)
        setRenameError(message !== '' ? message : t('error.message'))
      })
      .finally(() => { setRenamingBusy(false) })
  }

  const submitDelete = () => {
    if (deleting === undefined || deletingBusy) return
    setDeleteError(null)
    setDeletingBusy(true)
    const id = deleting.id
    deleteBase({ id, currentName: deleting.name })
      .then(() => {
        setBases(current => current?.filter(row => row.id !== id))
        if (browsed?.id === id) closeBase()
        cancelDelete()
      })
      .catch((error: unknown) => {
        const message = reportedFailure(error)
        setDeleteError(message !== '' ? message : t('error.message'))
      })
      .finally(() => { setDeletingBusy(false) })
  }

  const visible = bases ?? []
  return (
    <div className={css.root}>
      <div className={css.listPane}>
        <div className={css.listHeader}>
          <span className={css.listTitle}>{t('section.knowledge')}</span>
          <button
            type="button"
            className={css.createButton}
            onClick={() => { setCreateOpen(open => !open); setCreateError(null) }}
          >
            {t('create.button')}
          </button>
          {webUiUrl !== null && (
            <a className={css.manageLink} href={webUiUrl} target="_blank" rel="noreferrer">
              {t('manage')}
            </a>
          )}
        </div>
        {createOpen && (
          <form
            className={css.createForm}
            onSubmit={(event) => { event.preventDefault(); submitCreate() }}
          >
            <label className={css.createField}>
              <span className={css.createLabel}>{t('create.name')}</span>
              <input
                className={css.createInput}
                aria-label={t('create.name')}
                placeholder={t('create.name')}
                value={createName}
                disabled={creating}
                onChange={(event) => { setCreateName(event.target.value) }}
              />
            </label>
            <label className={css.createField}>
              <span className={css.createLabel}>{t('create.description')}</span>
              <input
                className={css.createInput}
                aria-label={t('create.description')}
                placeholder={t('create.descriptionPlaceholder')}
                value={createDescription}
                disabled={creating}
                onChange={(event) => { setCreateDescription(event.target.value) }}
              />
            </label>
            {createError !== null && createError !== '' && (
              <div className={css.statusRow}>{createError}</div>
            )}
            <div className={css.createActions}>
              <button type="submit" className={css.createSubmit} disabled={creating}>
                {creating ? t('create.creating') : t('create.submit')}
              </button>
              <button
                type="button"
                className={css.createCancel}
                disabled={creating}
                onClick={() => { setCreateOpen(false); setCreateError(null) }}
              >
                {t('create.cancel')}
              </button>
            </div>
          </form>
        )}
        <div className={css.listBody}>
          {loadError !== null && (
            <div className={css.statusRow}>
              <span><FailureText message={loadError !== '' ? loadError : t('error.message')} /></span>
              <button type="button" className={css.retryButton} onClick={() => { retry() }}>
                {t('error.retry')}
              </button>
            </div>
          )}
          {loadError === null && bases === undefined && <div className={css.statusRow}>{t('loading')}</div>}
          {loadError === null && bases !== undefined && visible.length === 0 && (
            <div className={css.statusRow}>{t('empty.none')}</div>
          )}
          {visible.map(base => (
            deleting?.id === base.id ? (
              <form
                key={base.id}
                className={css.renameForm}
                onSubmit={(event) => { event.preventDefault(); submitDelete() }}
              >
                <p className={css.deletePrompt}>{t('delete.confirm', { name: base.name })}</p>
                {deleteError !== null && deleteError !== '' && (
                  <div className={css.statusRow}>{deleteError}</div>
                )}
                <div className={css.createActions}>
                  <button type="submit" className={css.deleteSubmit} disabled={deletingBusy}>
                    {deletingBusy ? t('delete.deleting') : t('delete.submit')}
                  </button>
                  <button
                    type="button"
                    className={css.createCancel}
                    disabled={deletingBusy}
                    onClick={() => { cancelDelete() }}
                  >
                    {t('create.cancel')}
                  </button>
                </div>
              </form>
            ) : renaming?.id === base.id ? (
              <form
                key={base.id}
                className={css.renameForm}
                onSubmit={(event) => { event.preventDefault(); submitRename() }}
              >
                <input
                  className={css.createInput}
                  aria-label={t('create.name')}
                  value={renameDraft}
                  disabled={renamingBusy}
                  onChange={(event) => { setRenameDraft(event.target.value) }}
                />
                {renameError !== null && renameError !== '' && (
                  <div className={css.statusRow}>{renameError}</div>
                )}
                <div className={css.createActions}>
                  <button type="submit" className={css.createSubmit} disabled={renamingBusy}>
                    {renamingBusy ? t('rename.saving') : t('rename.submit')}
                  </button>
                  <button
                    type="button"
                    className={css.createCancel}
                    disabled={renamingBusy}
                    onClick={() => { cancelRename() }}
                  >
                    {t('create.cancel')}
                  </button>
                </div>
              </form>
            ) : (
              <div
                key={base.id}
                className={clsx(css.baseRow, browsed?.id === base.id && css.baseRowActive, openMenuId === base.id && css.baseRowMenu)}
                {...getTriggerProps({ kind: 'knowledgeBase', value: { id: base.id, name: base.name } })}
              >
                <button
                  type="button"
                  className={css.baseOpen}
                  aria-label={t('row.aria', { name: base.name })}
                  title={base.description}
                  onClick={() => { openBase(base) }}
                >
                  <span className={css.baseName}>{base.name}</span>
                </button>
                <Tooltip label={t('row.menu', { name: base.name })} side="bottom" align="end" delayMs={500} portal>
                  <button
                    type="button"
                    className={css.rowMenu}
                    data-context-menu-trigger
                    aria-label={t('row.menu', { name: base.name })}
                    aria-haspopup="menu"
                    aria-expanded={openMenuId === base.id}
                    onClick={(event) => {
                      event.stopPropagation()
                      const rect = event.currentTarget.getBoundingClientRect()
                      openBaseMenu(base.id, base.name, { x: rect.left, y: rect.bottom })
                    }}
                  >
                    <IconEllipsisOutlineRegular />
                  </button>
                </Tooltip>
              </div>
            )
          ))}
        </div>
      </div>

      <div className={css.browserPane}>
        {browsed !== undefined ? (
          <KnowledgeBrowser
            base={browsed}
            listDocuments={listDocuments}
            readDocument={readDocument}
            onUpload={file => uploadDocument(browsed.id, file)}
            onAsk={() => { startSession(browsed) }}
            onClose={() => { closeBase() }}
            t={t}
          />
        ) : (
          <div className={css.placeholder}>{t('page.pickBase')}</div>
        )}
      </div>
    </div>
  )
}

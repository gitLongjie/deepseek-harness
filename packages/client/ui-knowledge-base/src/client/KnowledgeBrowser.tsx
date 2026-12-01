/**
 * The document-browser pane of the knowledge page: header (back, base title,
 * inline search) over the document table (名称/类型/更新时间). The pane owns
 * its read state — load, filter, retry — and reports the header's actions back
 * to the page (ask starts a Session, back returns to the base list). Header,
 * search, and state conventions mirror the sidebar rows so the surfaces read
 * as one feature.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import clsx from 'clsx'
import {
  IconChevronLeftOutline14, IconChevronRightOutline14, IconLibraryOutline16, IconSearchOutline16,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import type { KnowledgeDocumentRow } from './contract/slots.ts'
import css from './KnowledgeBrowser.module.css'
import answerCss from './KnowledgeAnswer.module.css'

/** Backend filter debounce for the keyword input. */
const SEARCH_DEBOUNCE_MS = 300

/** The message a failed read carries. An empty rejection keeps the locale fallback. */
function reportedFailure(error: unknown): string {
  return error instanceof Error && error.message !== '' ? error.message : ''
}

/**
 * The title the reader shows. A content title that is only the document id
 * keeps the name the list already displayed.
 * @param content - the loaded page, when the read has finished.
 * @param doc - the row that was opened.
 * @returns the title text.
 */
function readerTitle(
  content: { title: string } | undefined,
  doc: KnowledgeDocumentRow,
): string {
  if (content !== undefined && content.title !== '' && content.title !== doc.id) return content.title
  return doc.title
}

/**
 * Encode a picked file as standard base64.
 * @param file - the file the picker returned.
 * @returns the base64 body, without a data-URL prefix.
 */
async function fileBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ''
  const step = 0x2000
  for (let index = 0; index < bytes.length; index += step) {
    binary += String.fromCharCode(...bytes.subarray(index, index + step))
  }
  return btoa(binary)
}

/** Locale seat shape of the pane: knowledge keys with substitution params. */
type PaneTranslate = TranslateNS<'knowledge'>

/** Render the 类型 cell: the extension uppercased, or the entry kind's label. */
function typeLabel(doc: KnowledgeDocumentRow, t: PaneTranslate): string {
  if (doc.kind === 'url') return t('type.url')
  if (doc.kind === 'manual') return t('type.manual')
  return (doc.fileType ?? '').toUpperCase()
}

/** Render the 更新时间 cell as the short month/day stamp. */
function updatedAt(doc: KnowledgeDocumentRow, t: PaneTranslate): string {
  if (doc.updatedAt === undefined) return ''
  const parsed = new Date(doc.updatedAt)
  if (Number.isNaN(parsed.getTime())) return ''
  return t('date.short', { m: String(parsed.getMonth() + 1), d: String(parsed.getDate()) })
}

/** Props of the document-browser pane. */
export interface KnowledgeBrowserProps {
  /** The base whose documents this pane lists. */
  base: { id: string; name: string }
  /**
   * List the base's documents, optionally keyword-filtered by the backend.
   * @param baseId - the base id to read.
   * @param keyword - backend-matched filter; empty means unfiltered.
   */
  listDocuments: (baseId: string, keyword?: string) => Promise<{
    documents: readonly KnowledgeDocumentRow[]
    total: number
  }>
  /**
   * Read one document's assembled content, one page of blocks at a time.
   * @param documentId - the document id from a double-clicked row.
   * @param page - 1-based page number; omission reads the first page.
   */
  readDocument: (documentId: string, page?: number) => Promise<{
    id: string
    title: string
    summary?: string
    sourceUrl?: string
    chunks: readonly { index: number; content: string }[]
    total: number
    page: number
    pageSize: number
  }>
  /**
   * Upload one file into this base.
   * @param file - the file name and its base64 body, without a data-URL prefix.
   */
  onUpload: (file: { fileName: string; dataBase64: string }) => Promise<void>
  /** The header's ask action: start a New Session grounded in this base. */
  onAsk: () => void
  /** The header's back action: return to the base list. */
  onClose: () => void
  /** The locale seat. */
  t: PaneTranslate
}

/**
 * Render the document-browser pane.
 * @param props - pane props.
 * @returns the browser element tree.
 */
export function KnowledgeBrowser({
  base,
  listDocuments,
  readDocument,
  onUpload,
  onAsk,
  onClose,
  t,
}: KnowledgeBrowserProps) {
  // undefined = the read for the current keyword is in flight; error switches
  // the table for a retry row until a read succeeds.
  const [documents, setDocuments] = useState<readonly KnowledgeDocumentRow[] | undefined>(undefined)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const [query, setQuery] = useState('')
  const [searchExpanded, setSearchExpanded] = useState(false)
  const searchInput = useRef<HTMLInputElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  // The document under read (double-clicked row); undefined shows the table.
  const [reading, setReading] = useState<KnowledgeDocumentRow | undefined>(undefined)
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState<string | null>(null)

  useEffect(() => {
    const reader = new AbortController()
    const timer = window.setTimeout(() => {
      listDocuments(base.id, query.trim())
        .then((page) => {
          if (reader.signal.aborted) return
          setDocuments(page.documents)
          setLoadError(null)
        })
        .catch((error: unknown) => {
          if (reader.signal.aborted) return
          setLoadError(reportedFailure(error))
        })
    }, query === '' ? 0 : SEARCH_DEBOUNCE_MS)
    return () => {
      reader.abort()
      window.clearTimeout(timer)
    }
  }, [base.id, query, listDocuments, reloadToken])

  const retry = useCallback(() => {
    setLoadError(null)
    setReloadToken(token => token + 1)
  }, [])

  const upload = useCallback(async (list: FileList | null) => {
    const file = list === null || list.length === 0 ? undefined : list[0]
    if (file === undefined) return
    setUploading(true)
    setUploadError(null)
    try {
      await onUpload({ fileName: file.name, dataBase64: await fileBase64(file) })
      setReloadToken(token => token + 1)
    } catch (error: unknown) {
      setUploadError(reportedFailure(error))
    } finally {
      setUploading(false)
      if (fileInput.current !== null) fileInput.current.value = ''
    }
  }, [onUpload])

  // A document under read replaces the table; back returns to it.
  if (reading !== undefined) {
    return (
      <DocumentReader
        doc={reading}
        readDocument={readDocument}
        onClose={() => { setReading(undefined) }}
        t={t}
      />
    )
  }

  const visible = documents ?? []
  return (
    <div className={css.root}>
      <div className={css.browserHeader}>
        <button
          type="button"
          className={css.backButton}
          aria-label={t('browser.back')}
          onClick={() => { onClose() }}
        >
          <IconChevronLeftOutline14 size={14} />
        </button>
        <span className={css.browserTitle}>{base.name}</span>
        <div className={clsx(css.searchSlot, searchExpanded && css.searchSlotExpanded)}>
          <div
            className={clsx(css.search, searchExpanded && css.searchExpanded)}
            onClick={() => { setSearchExpanded(true); searchInput.current?.focus() }}
          >
            <button
              type="button"
              className={css.searchButton}
              aria-label={t('search.aria')}
              aria-expanded={searchExpanded}
              onClick={(e) => { e.stopPropagation(); setSearchExpanded(true) }}
            >
              <IconSearchOutline16 size={searchExpanded ? 11 : 14} />
            </button>
            <input
              ref={searchInput}
              className={css.searchInput}
              type="text"
              placeholder={t('browser.search.placeholder')}
              value={query}
              tabIndex={searchExpanded ? 0 : -1}
              onChange={(e) => { setQuery(e.target.value) }}
              onKeyDown={(e) => {
                if (e.key !== 'Escape') return
                setQuery('')
                setSearchExpanded(false)
              }}
            />
          </div>
        </div>
        <input
          ref={fileInput}
          className={css.fileInput}
          type="file"
          aria-label={t('browser.upload')}
          onChange={(event) => { void upload(event.currentTarget.files) }}
        />
        <button
          type="button"
          className={css.askButton}
          disabled={uploading}
          onClick={() => { fileInput.current?.click() }}
        >
          {uploading ? t('browser.uploading') : t('browser.upload')}
        </button>
        <span className={answerCss.hint}>{t('browser.answering', { name: base.name })}</span>
        <button
          type="button"
          className={css.askButton}
          onClick={() => { onAsk() }}
        >
          {t('browser.ask')}
        </button>
      </div>
      {uploadError !== null && uploadError !== '' && (
        <div className={css.statusRow}>{uploadError}</div>
      )}

      <div className={css.tableHead}>
        <span className={css.columnName}>{t('column.name')}</span>
        <span className={css.columnType}>{t('column.type')}</span>
        <span className={css.columnUpdated}>{t('column.updated')}</span>
      </div>

      <div className={css.tableBody}>
        {loadError !== null && (
          <div className={css.statusRow}>
            <span>{loadError !== '' ? loadError : t('error.message')}</span>
            <button type="button" className={css.retryButton} onClick={() => { retry() }}>
              {t('error.retry')}
            </button>
          </div>
        )}
        {loadError === null && documents === undefined && <div className={css.statusRow}>{t('loading')}</div>}
        {loadError === null && documents !== undefined && visible.length === 0 && (
          <div className={css.statusRow}>{query.trim() === '' ? t('empty.documents') : t('empty.noMatches')}</div>
        )}
        {visible.map(doc => (
          <div
            key={doc.id}
            className={css.docRow}
            title={doc.title}
            role="button"
            tabIndex={0}
            onDoubleClick={() => { setReading(doc) }}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return
              setReading(doc)
            }}
          >
            <span className={css.docName}>
              <IconLibraryOutline16 size={14} className={css.docIcon} />
              <span className={css.docTitle}>{doc.title}</span>
            </span>
            <span className={css.docType}>{typeLabel(doc, t)}</span>
            <span className={css.docUpdated}>{updatedAt(doc, t)}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

/** One page of a document's assembled content, as the reader fetches it. */
interface DocumentContentPage {
  readonly id: string
  readonly title: string
  readonly summary?: string
  readonly sourceUrl?: string
  readonly chunks: readonly { index: number; content: string }[]
  readonly total: number
  readonly page: number
  readonly pageSize: number
}

/** A picture embedded in a Word body, carried as a data URL marker. */
const DOCUMENT_IMAGE = /\[\[dsh-image:(data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+)\]\]/g

/**
 * Render one content block, splitting Word picture markers into images.
 * @param props - the block text and the image alt text.
 * @returns the paragraphs and images in document order.
 */
function ReaderChunk({ content, imageAlt }: { content: string; imageAlt: string }) {
  const nodes: ReactNode[] = []
  const pattern = new RegExp(DOCUMENT_IMAGE.source, 'g')
  let last = 0
  let key = 0
  let match = pattern.exec(content)
  while (match !== null) {
    const index = match.index
    if (index > last) {
      const text = content.slice(last, index)
      if (text.trim() !== '') {
        nodes.push(<p key={key} className={css.readerChunk}>{text}</p>)
        key += 1
      }
    }
    nodes.push(<img key={key} className={css.readerImage} alt={imageAlt} src={match[1]} />)
    key += 1
    last = index + match[0].length
    match = pattern.exec(content)
  }
  const tail = content.slice(last)
  if (tail.trim() !== '') nodes.push(<p key={key} className={css.readerChunk}>{tail}</p>)
  return <>{nodes}</>
}

/** Props of the document reader pane. */
export interface DocumentReaderProps {
  /** The double-clicked document row. */
  doc: KnowledgeDocumentRow
  /**
   * Read the document's assembled content, one page of blocks at a time.
   * @param documentId - the document id to read.
   * @param page - 1-based page number; omission reads the first page.
   */
  readDocument: (documentId: string, page?: number) => Promise<DocumentContentPage>
  /** The header's back action: return to the document table. */
  onClose: () => void
  /** The locale seat. */
  t: PaneTranslate
}

/**
 * Render the document reader: title and summary over the page's content
 * blocks, with page navigation and the original-source link for web entries.
 * @param props - reader props.
 * @returns the reader element tree.
 */
export function DocumentReader({
  doc,
  readDocument,
  onClose,
  t,
}: DocumentReaderProps) {
  const [page, setPage] = useState(1)
  // undefined = the page read is in flight; error switches the body for a
  // retry row until a read succeeds.
  const [content, setContent] = useState<DocumentContentPage | undefined>(undefined)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)

  useEffect(() => {
    const reader = new AbortController()
    readDocument(doc.id, page)
      .then((result) => {
        if (reader.signal.aborted) return
        setContent(result)
        setLoadError(null)
      })
      .catch((error: unknown) => {
        if (reader.signal.aborted) return
        setLoadError(reportedFailure(error))
      })
    return () => { reader.abort() }
  }, [doc.id, page, readDocument, reloadToken])

  const retry = () => {
    setLoadError(null)
    setReloadToken(token => token + 1)
  }

  const pageSize = content?.pageSize ?? 1
  const pages = content === undefined ? 1 : Math.max(1, Math.ceil(content.total / pageSize))
  return (
    <div className={css.root}>
      <div className={css.browserHeader}>
        <button
          type="button"
          className={css.backButton}
          aria-label={t('browser.back')}
          onClick={() => { onClose() }}
        >
          <IconChevronLeftOutline14 size={14} />
        </button>
        <span className={css.browserTitle}>{readerTitle(content, doc)}</span>
        {content?.sourceUrl !== undefined && (
          <a className={css.sourceLink} href={content.sourceUrl} target="_blank" rel="noreferrer">
            {t('reader.source')}
          </a>
        )}
        <span className={css.pageNav}>
          <button
            type="button"
            className={css.pageButton}
            aria-label={t('reader.prev')}
            disabled={page <= 1 || content === undefined}
            onClick={() => { setPage(current => Math.max(1, current - 1)) }}
          >
            <IconChevronLeftOutline14 size={14} />
          </button>
          <span className={css.pageLabel}>{t('reader.page', { page: String(page), pages: String(pages) })}</span>
          <button
            type="button"
            className={css.pageButton}
            aria-label={t('reader.next')}
            disabled={content === undefined || page >= pages}
            onClick={() => { setPage(current => Math.min(pages, current + 1)) }}
          >
            <IconChevronRightOutline14 size={14} />
          </button>
        </span>
      </div>

      <div className={css.readerBody}>
        {loadError !== null && (
          <div className={css.statusRow}>
            <span>{loadError !== '' ? loadError : t('error.message')}</span>
            <button type="button" className={css.retryButton} onClick={() => { retry() }}>
              {t('error.retry')}
            </button>
          </div>
        )}
        {loadError === null && content === undefined && <div className={css.statusRow}>{t('loading')}</div>}
        {loadError === null && content !== undefined && content.chunks.length === 0 && (
          <div className={css.statusRow}>{t('reader.empty')}</div>
        )}
        {content?.summary !== undefined && (
          <p className={css.readerSummary}>{content.summary}</p>
        )}
        {content?.chunks.map(chunk => (
          <ReaderChunk key={chunk.index} content={chunk.content} imageAlt={t('reader.image')} />
        ))}
      </div>
    </div>
  )
}

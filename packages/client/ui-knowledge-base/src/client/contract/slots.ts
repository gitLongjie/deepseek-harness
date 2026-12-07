/**
 * ui-knowledge-base contract: two occupants of host-declared holes plus their
 * per-entry reactive sources. `KnowledgeNav` fills the sidebar shell's
 * `sidebar.knowledge` hole (the entry row); `KnowledgeLibrary` fills
 * ui-conversation's `conversation.knowledge.browser` hole (the full page:
 * base list beside the document browser). Business data and actions arrive
 * through this package's own inject factories over the Host's knowledgeBase
 * Remote face and the navigation service. Export discipline:
 * packages/client/AGENTS.md.
 */
import type { PropsHooks, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
// Type-only: pull the owner SlotMap merges into programs that resolve the
// runtime share below (the browser hole is declared by ui-conversation).
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
// Type-only: pulls the Session root standard-hook merge (GlobalStandardProps).
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type { ContextMenus } from '@deepseek-ai/dsh-client-ui-context-menu/client'
import type { KnowledgePageState } from '../navigation.ts'

declare module '@deepseek-ai/dsh-client-ui-context-menu/client' {
  interface ContextMenuTargetMap {
    /** One knowledge-base row in the library list. */
    knowledgeBase: { readonly id: string; readonly name: string }
  }
}

/**
 * One knowledge base as this package renders it: the structural wire shape of
 * a `knowledgeBase.list` entry. Ids stay opaque strings here; branded wire
 * identities are the gateway's declaration.
 */
export interface KnowledgeBaseRow {
  readonly id: string
  readonly name: string
  readonly description?: string
}

/**
 * One document of a knowledge base as this package renders it: the structural
 * wire shape of a `knowledgeBase.listDocuments` entry. Ids stay opaque strings
 * here; branded wire identities are the gateway's declaration.
 */
export interface KnowledgeDocumentRow {
  readonly id: string
  /** Display title; the backend's file name when it stores no title. */
  readonly title: string
  /** Entry kind; absent when the backend does not classify the entry. */
  readonly kind?: 'file' | 'url' | 'manual'
  /** Lowercase file extension (`pdf`, `docx`); absent for non-file entries. */
  readonly fileType?: string
  /** File size in bytes, when the backend reports one. */
  readonly fileSize?: number
  /** Last update timestamp (ISO 8601), when the backend reports one. */
  readonly updatedAt?: string
}

/**
 * The page-state reactive source both occupants bind: open flag plus the
 * base whose documents the browser pane shows.
 */
export type KnowledgeViewInjected = {
  hooks: {
    view: {
      getSnapshot(): KnowledgePageState
      subscribe(listener: () => void): () => void
    }
  }
}

/** Component-side view of the page-state source: the bound selector hook. */
export type KnowledgeViewHooks = PropsHooks<KnowledgeViewInjected['hooks']>

/**
 * Nav-row-private injected share: the row toggles the knowledge page; the
 * deployment console opens through the page's manage action instead.
 */
export type KnowledgeNavInjected = {
  /** Open the knowledge page in the conversation area. */
  openPage: () => void
  /** Close the knowledge page; the session surface stands again. */
  closePage: () => void
}

/** Full nav-row props: shell owner share + page-state hook + injected action + the locale seat. */
export type KnowledgeNavProps =
  PropsRuntime<'sidebar.knowledge'>
  & KnowledgeNavInjected
  & KnowledgeViewHooks
  & PropsLocale<'knowledge'>

/**
 * Page-private injected share: the two data reads and the actions the page's
 * panes drive.
 */
export type KnowledgePageInjected = {
  /** List the bases the deployment credential can see, plus the console URL (null when unconfigured). */
  load: () => Promise<{ bases: readonly KnowledgeBaseRow[]; webUiUrl: string | null }>
  /**
   * List one base's documents, optionally keyword-filtered by the backend.
   * @param baseId - the structural base id of the selected base.
   * @param keyword - backend-matched filter over titles and content; empty
   *   means unfiltered.
   */
  listDocuments: (baseId: string, keyword?: string) => Promise<{
    documents: readonly KnowledgeDocumentRow[]
    total: number
  }>
  /**
   * Read one document's assembled content, one page of blocks at a time.
   * @param documentId - the structural document id from a list row.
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
   * Upload one file into a knowledge base.
   * @param baseId - the structural base id of the selected base.
   * @param file - the file name and its base64 body, without a data-URL prefix.
   */
  uploadDocument: (baseId: string, file: { fileName: string; dataBase64: string }) => Promise<void>
  /**
   * Create a personal knowledge base and return it.
   * @param input - the display name and an optional description.
   */
  createBase: (input: { name: string; description?: string }) => Promise<KnowledgeBaseRow>
  /**
   * Rename one knowledge base.
   * @param input - the base, the new name, and the name currently shown.
   */
  renameBase: (input: { id: string; name: string; currentName?: string }) => Promise<KnowledgeBaseRow>
  /** Close the rename editor without changing the name. */
  cancelRename: () => void
  /**
   * Delete one knowledge base. The page has already asked the user.
   * @param input - the base and the name currently shown.
   */
  deleteBase: (input: { id: string; currentName?: string }) => Promise<{ id: string }>
  /** Close the delete confirmation without removing the base. */
  cancelDelete: () => void
  /**
   * Open or close the shared menu for one base row.
   * @param id - the base the menu acts on.
   * @param name - the name captured with that base.
   * @param point - viewport position of the menu, at the control that opened it.
   */
  openBaseMenu: (id: string, name: string, point: { x: number; y: number }) => void
  /**
   * Start a New Session that answers from one base. The composer names that base,
   * and its tool row keeps the same name after the page closes.
   * @param base - the base whose documents are on screen.
   */
  startSession: (base: KnowledgeBaseRow) => void
  /** Return from a base's documents to the base list. */
  closeBase: () => void
  /** Select a base in the list; its documents fill the browser pane. */
  openBase: (base: KnowledgeBaseRow) => void
}

/** The shared menu's captured target, so a row can mark its own menu open. */
export type KnowledgeMenuInjected = {
  hooks: {
    contextMenuTarget: ContextMenus['active']
  }
}

/** Full page props: owner share + page-state hook + injected actions + the locale seat. */
export type KnowledgeLibraryProps =
  PropsRuntime<'conversation.knowledge.browser'>
  & KnowledgePageInjected
  & KnowledgeViewHooks
  & PropsHooks<KnowledgeMenuInjected['hooks']>
  & PropsLocale<'knowledge'>

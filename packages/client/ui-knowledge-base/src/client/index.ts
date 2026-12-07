/**
 * Knowledge-base plugin, browser half. KnowledgeNav fills the sidebar shell's
 * `sidebar.knowledge` hole (the entry row), KnowledgeLibrary fills
 * ui-conversation's `conversation.knowledge.browser` hole (the full page: base
 * list beside the document browser), and KnowledgeComposerLabel shows the
 * session's bound base in the composer. `UiKnowledgeService` owns the page
 * state and its close-on-session policy. Data arrives through the Host's
 * knowledgeBase Remote face. Export discipline: packages/client/AGENTS.md.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
// Type-only: pulls the Controller service merges.
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Type-only: pulls the SlotRegistry service merge (ctx.slots).
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Type-only: pulls the Remote namespaces (ctx.remote.knowledgeBase).
import type {} from '@deepseek-ai/dsh-api-remotes/client'
// Type-only: pulls the Session root standard-props merge.
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type { ContextMenus } from '@deepseek-ai/dsh-client-ui-context-menu/client'
import { UiKnowledgeService } from './navigation.ts'
import type { KnowledgeBaseRow } from './contract/slots.ts'
import {
  KnowledgeLibrary,
} from './KnowledgeLibrary.tsx'
import { KnowledgeComposerLabel } from './KnowledgeComposerLabel.tsx'
import { knowledgeMentionSource } from './mention.ts'
import { KnowledgeNav } from './KnowledgeNav.tsx'
import { en, zh, type KnowledgeKey } from './locales.ts'

export type { KnowledgeKey } from './locales.ts'
export type {
  KnowledgeBaseRow, KnowledgeDocumentRow, KnowledgeLibraryProps, KnowledgeNavProps,
} from './contract/slots.ts'
export type { UiKnowledge } from './navigation.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Knowledge-base section and page copy. */
    knowledge: KnowledgeKey
  }
}

/** Dictionary namespace owned by this plugin. */
export const NS = 'knowledge'

/**
 * Required services (cordis fiber inject). The target slots are declared by
 * the ui-sidebar and ui-conversation applies, whose activation order relative
 * to this one is NOT constrained: apply therefore depends on each declaration
 * through `slots.inject()` instead of assuming order.
 */
export const inject = ['slots', 'locale', 'remote', 'remote.knowledgeBase', 'layout', 'uiWorkspace', 'sessions', 'contextMenus']

/**
 * Register the nav row and the page once their slot declarations are on the
 * ledger. The inject factories return plain callbacks; wire failures surface
 * as thrown errors the components render as their retry states.
 * @param ctx - client root context.
 */
export function apply(ctx: Context): void {
  const contextMenus = ctx.get('contextMenus') as ContextMenus
  const workspaceNavigation = ctx.get('uiWorkspace') as unknown as {
    startSession(workspaceId?: unknown, options?: { prompt?: string; whenDraftExists?: 'replace' | 'append' | 'keep' }): void
  }
  const sessions = ctx.get('sessions') as ISessions
  const uiKnowledge = new UiKnowledgeService(ctx, sessions, ctx.layout)
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-knowledge-base: dictionaries')
  ctx.inject(['inputTriggers'], (triggerCtx) => {
    const inputTriggers = triggerCtx.get('inputTriggers') as {
      registerSource(source: ReturnType<typeof knowledgeMentionSource>): () => void
    }
    const source = knowledgeMentionSource({
      listBases: async (signal) => {
        const list = await call('knowledgeBase.list', () => ctx.remote.knowledgeBase.list())
        if (signal.aborted) return []
        return list.bases
      },
      bind: (sessionId, base) => { uiKnowledge.bindAnswer(sessionId, base) },
      prompt: base => ctx.locale.bind(NS)('ask.prompt', { name: base.name, id: base.id }),
      section: () => ctx.locale.bind(NS)('section.knowledge'),
    })
    triggerCtx.effect(() => inputTriggers.registerSource(source), 'ui-knowledge-base: @ source')
  })
  ctx.effect(() => contextMenus.register({
    id: 'knowledge.rename',
    target: 'knowledgeBase',
    order: 10,
    resolve: target => [{
      id: 'rename',
      label: ctx.locale.bind(NS)('rename.action'),
      run: () => { uiKnowledge.beginRename({ id: target.id, name: target.name }) },
    }, {
      id: 'delete',
      label: ctx.locale.bind(NS)('delete.action'),
      danger: true,
      separatorBefore: true,
      run: () => { uiKnowledge.beginDelete({ id: target.id, name: target.name }) },
    }],
  }), 'ui-knowledge-base: rename menu')

  type CallResult<T> = { ok: true; value: T } | { ok: false; error: { code: string; message: string } }
  const call = async <T>(namespace: string, operation: () => Promise<CallResult<T>>): Promise<T> => {
    const result = await operation()
    if (!result.ok) throw new Error(`${namespace} failed: ${result.error.code}: ${result.error.message}`)
    return result.value
  }

  const navInjected = () => ({
    openPage: () => { uiKnowledge.openPage() },
    closePage: () => { uiKnowledge.closePage() },
    hooks: { view: uiKnowledge.view },
  })

  const pageInjected = () => ({
    load: async () => {
      // A describe failure degrades to a hidden manage action. A list failure
      // still carries that console URL so the retry row can open it.
      const webUiUrl = await call('knowledgeBase.describe', () => ctx.remote.knowledgeBase.describe())
        .then(describe => describe.webUiUrl)
        .catch(() => null)
      try {
        const list = await call('knowledgeBase.list', () => ctx.remote.knowledgeBase.list())
        return { bases: list.bases, webUiUrl }
      } catch (error) {
        const failure = error instanceof Error ? error : new Error('knowledgeBase.list failed')
        Object.assign(failure, { webUiUrl })
        throw failure
      }
    },
    listDocuments: async (baseId: string, keyword?: string) => {
      const page = await call('knowledgeBase.listDocuments', () => ctx.remote.knowledgeBase.listDocuments({
        baseId: baseId as never,
        ...(keyword === undefined || keyword === '' ? {} : { query: { keyword } }),
      }))
      return { documents: page.documents, total: page.total }
    },
    readDocument: async (documentId: string, page?: number) => {
      const content = await call('knowledgeBase.readDocument', () => ctx.remote.knowledgeBase.readDocument({
        documentId: documentId as never,
        ...(page === undefined ? {} : { query: { page } }),
      }))
      return content
    },
    uploadDocument: async (baseId: string, file: { fileName: string; dataBase64: string }) => {
      await call('knowledgeBase.uploadDocument', () => ctx.remote.knowledgeBase.uploadDocument({
        baseId: baseId as never,
        fileName: file.fileName,
        dataBase64: file.dataBase64,
      }))
    },
    createBase: async (input: { name: string; description?: string }) => {
      const created = await call('knowledgeBase.create', () => ctx.remote.knowledgeBase.create({
        name: input.name,
        ...(input.description === undefined ? {} : { description: input.description }),
      }))
      return {
        id: created.id,
        name: created.name,
        ...(created.description === undefined ? {} : { description: created.description }),
      }
    },
    renameBase: async (input: { id: string; name: string; currentName?: string }) => {
      const renamed = await call('knowledgeBase.rename', () => ctx.remote.knowledgeBase.rename({
        id: input.id as never,
        name: input.name,
        ...(input.currentName === undefined ? {} : { currentName: input.currentName }),
      }))
      return { id: renamed.id, name: renamed.name }
    },
    cancelRename: () => { uiKnowledge.cancelRename() },
    deleteBase: async (input: { id: string; currentName?: string }) => {
      const removed = await call('knowledgeBase.delete', () => ctx.remote.knowledgeBase.delete({
        id: input.id as never,
        ...(input.currentName === undefined ? {} : { currentName: input.currentName }),
      }))
      return { id: removed.id }
    },
    cancelDelete: () => { uiKnowledge.cancelDelete() },
    openBaseMenu: (id: string, name: string, point: { x: number; y: number }) => {
      const target = contextMenus.active.getSnapshot()
      if (target?.kind === 'knowledgeBase' && target.value.id === id) contextMenus.close()
      else contextMenus.open({ kind: 'knowledgeBase', value: { id, name } }, point)
    },
    startSession: (base: KnowledgeBaseRow) => {
      // The prompt names the base in the composer. The composer control keeps
      // the name after the page closes on the new session.
      uiKnowledge.prepareAnswer({ id: base.id, name: base.name })
      uiKnowledge.closePage()
      workspaceNavigation.startSession(undefined, {
        prompt: ctx.locale.bind(NS)('ask.prompt', { name: base.name, id: base.id }),
        whenDraftExists: 'replace',
      })
    },
    closeBase: () => { uiKnowledge.closeBase() },
    openBase: (base: KnowledgeBaseRow) => { uiKnowledge.openBase(base) },
    hooks: { view: uiKnowledge.view, contextMenuTarget: contextMenus.active },
  })

  ctx.slots.inject('conversation.input.right', () => ctx.slots.register(
    {
      name: 'conversation.input.right',
      id: 'knowledge-base',
      order: 30,
      inject: () => ({ hooks: { view: uiKnowledge.view } }),
      locale: NS,
    },
    KnowledgeComposerLabel,
  ))
  ctx.slots.inject('sidebar.knowledge', () => ctx.slots.register(
    {
      name: 'sidebar.knowledge',
      inject: navInjected,
      locale: NS,
    },
    KnowledgeNav,
  ))
  ctx.slots.inject('conversation.knowledge.browser', () => ctx.slots.register(
    {
      name: 'conversation.knowledge.browser',
      inject: pageInjected,
      locale: NS,
    },
    KnowledgeLibrary,
  ))
}

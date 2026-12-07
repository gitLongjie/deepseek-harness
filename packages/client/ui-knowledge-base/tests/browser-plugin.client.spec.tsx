/** Knowledge-base sidebar section slot registration and its injected actions. */
import { Context, Service } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup } from '@testing-library/react'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { apply, inject, NS } from '../src/client/index.ts'
import type {
  KnowledgeNavInjected, KnowledgePageInjected,
} from '../src/client/contract/slots.ts'

afterEach(cleanup)

type RemoteStub = {
  list: ReturnType<typeof vi.fn>
  listDocuments: ReturnType<typeof vi.fn>
  readDocument: ReturnType<typeof vi.fn>
  uploadDocument: ReturnType<typeof vi.fn>
  describe: ReturnType<typeof vi.fn>
}

function stub(): RemoteStub {
  return {
    list: vi.fn(async () => ({ ok: true, value: { bases: [{ id: 'kb-1', name: '产品文档' }] } })),
    listDocuments: vi.fn(async () => ({ ok: true, value: { documents: [], total: 0 } })),
    readDocument: vi.fn(async () => ({
      ok: true,
      value: { id: 'doc-1', title: '指南', chunks: [{ index: 1, content: '第一步。' }], total: 1, page: 1, pageSize: 20 },
    })),
    uploadDocument: vi.fn(async () => ({ ok: true, value: { id: 'media-new' } })),
    describe: vi.fn(async () => ({ ok: true, value: { webUiUrl: 'http://kb.internal:8080' } })),
  }
}

function menuStub() {
  return {
    register: (_input: { resolve: (target: { id: string; name: string }) => { id: string; run?: () => void }[] }) => () => {},
    open: vi.fn(),
    close: vi.fn(),
    active: {
      getSnapshot: (): { kind: string; value: { id: string } } | null => null,
      subscribe: () => () => {},
    },
  }
}

async function bench(remote: RemoteStub, contextMenus: ReturnType<typeof menuStub> = menuStub()) {
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  const locale = new LocaleRuntime(ctx)
  ctx.provide('locale', locale)
  const uiWorkspace = { startSession: vi.fn() }
  const panelListeners: Array<(panelId: unknown) => void> = []
  const layout = {
    selectPanel: vi.fn(),
    onPanelSelection: vi.fn((listener: (panelId: unknown) => void) => {
      panelListeners.push(listener)
      return () => {
        const at = panelListeners.indexOf(listener)
        if (at >= 0) panelListeners.splice(at, 1)
      }
    }),
  }
  ctx.provide('layout', layout as never)
  ctx.provide('uiWorkspace', uiWorkspace as never)
  const listeners = new Set<() => void>()
  let snapshot: { ids: string[]; byId: Record<string, { retainedBy: { mainView: number } }> } = { ids: [], byId: {} }
  const sessions = {
    list: {
      getSnapshot: () => snapshot,
      subscribe: (listener: () => void) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    },
  }
  ctx.provide('sessions', sessions as never)
  class RemoteService extends Service {
    constructor(serviceCtx: Context) {
      super(serviceCtx, 'remote')
    }
  }
  new RemoteService(ctx)
  ctx.provide('remote.knowledgeBase', remote)
  ctx.provide('contextMenus', contextMenus as never)
  return {
    ctx,
    slots: ctx.get('slots') as SlotRegistry,
    locale,
    uiWorkspace,
    panelListeners,
    showSession(id: string | undefined) {
      snapshot = id === undefined
        ? { ids: [], byId: {} }
        : { ids: [id], byId: { [id]: { retainedBy: { mainView: 1 } } } }
      for (const listener of listeners) listener()
    },
  }
}

function declare(slots: SlotRegistry): () => void {
  // The shell (ui-sidebar) owns the sidebar declaration and claims the
  // knowledge hole in its children table; the bench mirrors that claim.
  return slots.register({
    name: 'root',
    children: {
      'sidebar': { kind: 'single', scope: 'root' },
      'sidebar.knowledge': { kind: 'single', scope: 'root' },
      'conversation.knowledge.browser': { kind: 'single', scope: 'root' },
      'conversation.input.right': { kind: 'list', scope: 'session' },
    },
  } as never, () => null)
}

describe('ui-knowledge-base browser plugin', () => {
  it('registers an @ source once the trigger service exists', async () => {
    let registered = false
    const b = await bench(stub())
    b.ctx.provide('inputTriggers', {
      registerSource: () => {
        registered = true
        return () => {}
      },
    } as never)
    declare(b.slots)
    await b.ctx.plugin({ inject: [...inject], apply }).await()
    await vi.waitFor(() => { expect(registered).toBe(true) })
    await b.ctx.fiber.dispose()
  })

  it('opens a rename editor from the knowledge-base menu', async () => {
    let resolveMenu: ((target: { id: string; name: string }) => { id: string; run?: () => void }[]) | undefined
    let current: { kind: string; value: { id: string } } | null = null
    const menus = menuStub()
    menus.register = (input: { resolve: (target: { id: string; name: string }) => { id: string; run?: () => void }[] }) => {
      resolveMenu = input.resolve
      return () => {}
    }
    menus.active = { getSnapshot: () => current, subscribe: () => () => {} }
    const b = await bench(stub(), menus)
    declare(b.slots)
    await b.ctx.plugin({ inject: [...inject], apply }).await()
    await vi.waitFor(() => { expect(resolveMenu).toBeTypeOf('function') })
    const matched = resolveMenu?.({ id: 'kb-1', name: '旧名称' }) ?? []
    const action = matched[0]
    expect(action?.id).toBe('rename')
    action?.run?.()
    const knowledge = b.ctx.get('uiKnowledge')
    if (knowledge === undefined) throw new Error('uiKnowledge missing')
    expect(knowledge.view.getSnapshot().renaming).toEqual({ id: 'kb-1', name: '旧名称' })
    expect(matched[1]?.id).toBe('delete')
    matched[1]?.run?.()
    expect(knowledge.view.getSnapshot().deleting).toEqual({ id: 'kb-1', name: '旧名称' })
    expect(knowledge.view.getSnapshot().renaming).toBeUndefined()
    const page = (b.slots.entries('conversation.knowledge.browser')[0]!.inject as unknown as () => KnowledgePageInjected)()
    page.openBaseMenu('kb-1', '旧名称', { x: 4, y: 8 })
    expect(menus.open).toHaveBeenCalledWith({ kind: 'knowledgeBase', value: { id: 'kb-1', name: '旧名称' } }, { x: 4, y: 8 })
    current = { kind: 'knowledgeBase', value: { id: 'kb-1' } }
    page.openBaseMenu('kb-1', '旧名称', { x: 4, y: 8 })
    expect(menus.close).toHaveBeenCalledOnce()
    await b.ctx.fiber.dispose()
  })

  it('declares only the services used by the knowledge contributions', () => {
    expect(NS).toBe('knowledge')
    expect(inject).toEqual(['slots', 'locale', 'remote', 'remote.knowledgeBase', 'layout', 'uiWorkspace', 'sessions', 'contextMenus'])
  })

  it('registers the nav row, page, and composer control without reading the Remote eagerly', async () => {
    const remote = stub()
    const b = await bench(remote)
    declare(b.slots)
    await b.ctx.plugin({ inject: [...inject], apply }).await()

    expect(b.slots.entries('sidebar.knowledge')).toHaveLength(1)
    expect(b.slots.entries('conversation.knowledge.browser')).toHaveLength(1)
    expect(b.slots.entries('conversation.input.right')).toHaveLength(1)
    expect(remote.list).not.toHaveBeenCalled()

    // The nav row opens the page through the navigation service.
    const nav = (b.slots.entries('sidebar.knowledge')[0]!.inject as unknown as () => KnowledgeNavInjected)()
    nav.openPage()
    const uiKnowledge = b.ctx.get('uiKnowledge') as unknown as {
      view: { getSnapshot(): { open: boolean; base: unknown } }
    }
    expect(uiKnowledge.view.getSnapshot().open).toBe(true)
    await b.ctx.fiber.dispose()
  })

  it('stands the expert page down when the nav row opens the knowledge page', async () => {
    const b = await bench(stub())
    // The sibling is an optional mount: present here, absent in the test
    // above, and both openings must hold.
    const closeExpert = vi.fn()
    b.ctx.provide('uiExpert', { closePage: closeExpert } as never)
    declare(b.slots)
    await b.ctx.plugin({ inject: [...inject], apply }).await()

    const nav = (b.slots.entries('sidebar.knowledge')[0]!.inject as unknown as () => KnowledgeNavInjected)()
    nav.openPage()
    expect(closeExpert).toHaveBeenCalledOnce()
    await b.ctx.fiber.dispose()
  })

  it('closes the page when a global panel is selected, and keeps it when the Conversation returns', async () => {
    const b = await bench(stub())
    declare(b.slots)
    await b.ctx.plugin({ inject: [...inject], apply }).await()

    const nav = (b.slots.entries('sidebar.knowledge')[0]!.inject as unknown as () => KnowledgeNavInjected)()
    const uiKnowledge = b.ctx.get('uiKnowledge') as unknown as {
      view: { getSnapshot(): { open: boolean } }
    }
    nav.openPage()
    expect(uiKnowledge.view.getSnapshot().open).toBe(true)

    // The scheduled-work panel replaces the conversation area, so the page
    // stands down and its nav row goes dark beside the panel row.
    for (const notify of b.panelListeners) notify('schedule-work')
    expect(uiKnowledge.view.getSnapshot().open).toBe(false)

    // Returning to the Conversation is not a panel selection: the page keeps
    // its own state.
    nav.openPage()
    for (const notify of b.panelListeners) notify(null)
    expect(uiKnowledge.view.getSnapshot().open).toBe(true)
    await b.ctx.fiber.dispose()
  })

  it('drives the page through the page injected share', async () => {
    const remote = stub()
    remote.listDocuments.mockResolvedValueOnce({
      ok: true,
      value: { documents: [{ id: 'doc-1', title: '指南' }], total: 1 },
    })
    const b = await bench(remote)
    declare(b.slots)
    await b.ctx.plugin({ inject: [...inject], apply }).await()

    const page = (b.slots.entries('conversation.knowledge.browser')[0]!.inject as unknown as () => KnowledgePageInjected)()

    // Selecting a base in the list fills the browser pane.
    page.openBase({ id: 'kb-1', name: '产品文档' })
    await expect(page.listDocuments('kb-1', '指南')).resolves.toEqual({
      documents: [{ id: 'doc-1', title: '指南' }],
      total: 1,
    })
    expect(remote.listDocuments).toHaveBeenCalledWith({ baseId: 'kb-1', query: { keyword: '指南' } })
    await page.uploadDocument('kb-1', { fileName: 'note.txt', dataBase64: 'YQ==' })
    expect(remote.uploadDocument).toHaveBeenCalledWith({
      baseId: 'kb-1',
      fileName: 'note.txt',
      dataBase64: 'YQ==',
    })

    // Asking starts a session through the Workspace UI's shared action; the
    // session watcher closes the page on that navigation.
    page.startSession({ id: 'kb-1', name: '产品文档' })
    expect(b.uiWorkspace.startSession).toHaveBeenLastCalledWith(undefined, {
      prompt: 'Answer only from the knowledge base "产品文档". When you need its documents, call search_knowledge with baseId kb-1 and do not switch to another knowledge base. When the user asks to import a file, call import_knowledge with the same baseId and the file\'s absolute path. When the user asks to rename the knowledge base, call rename_knowledge with the same baseId and the new name. When the user asks to delete the knowledge base, call delete_knowledge with the same baseId and the current name. That tool asks the user and deletes only after they confirm.',
      whenDraftExists: 'replace',
    })
    b.showSession('session-1')
    const bound = (b.ctx.get('uiKnowledge') as unknown as {
      view: { getSnapshot(): { answers: Record<string, { id: string; name: string }>; pendingAnswer: unknown } }
    }).view.getSnapshot()
    expect(bound.answers['session-1']).toEqual({ id: 'kb-1', name: '产品文档' })
    expect(bound.pendingAnswer).toBeUndefined()
    b.showSession('session-1')

    // Back returns to the base list without closing the page.
    page.closeBase()
    await b.ctx.fiber.dispose()
  })

  it('degrades a describe failure to a hidden manage action, keeping the listing', async () => {
    const remote = stub()
    remote.describe.mockResolvedValueOnce({ ok: false, error: { code: 'REMOTE_ERROR', message: 'unavailable' } })
    const b = await bench(remote)
    declare(b.slots)
    await b.ctx.plugin({ inject: [...inject], apply }).await()
    const page = (b.slots.entries('conversation.knowledge.browser')[0]!.inject as unknown as () => KnowledgePageInjected)()
    await expect(page.load()).resolves.toEqual({ bases: [{ id: 'kb-1', name: '产品文档' }], webUiUrl: null })
  })

  it('surfaces a list failure as a rejected load the page renders as its retry state', async () => {
    const remote = stub()
    remote.list.mockResolvedValueOnce({ ok: false, error: { code: 'REMOTE_ERROR', message: 'unreachable' } })
    const b = await bench(remote)
    declare(b.slots)
    await b.ctx.plugin({ inject: [...inject], apply }).await()
    const page = (b.slots.entries('conversation.knowledge.browser')[0]!.inject as unknown as () => KnowledgePageInjected)()
    await expect(page.load()).rejects.toThrow('knowledgeBase.list failed: REMOTE_ERROR: unreachable')
  })

  it('removes the entries on teardown and re-registers after a late declaration', async () => {
    const b = await bench(stub())
    const fiber = b.ctx.plugin({ inject: [...inject], apply })
    await fiber.await()
    expect(b.slots.entries('sidebar.knowledge')).toHaveLength(0)
    expect(b.slots.entries('conversation.knowledge.browser')).toHaveLength(0)
    expect(b.slots.entries('conversation.chat.turnTail')).toHaveLength(0)

    const stop = declare(b.slots)
    await vi.waitFor(() => {
      expect(b.slots.entries('sidebar.knowledge')).toHaveLength(1)
      expect(b.slots.entries('conversation.knowledge.browser')).toHaveLength(1)
      expect(b.slots.entries('conversation.input.right')).toHaveLength(1)
    })
    stop()
    expect(b.slots.entries('sidebar.knowledge')).toHaveLength(0)
    expect(b.slots.entries('conversation.knowledge.browser')).toHaveLength(0)
    expect(b.slots.entries('conversation.chat.turnTail')).toHaveLength(0)
    declare(b.slots)
    await vi.waitFor(() => {
      expect(b.slots.entries('conversation.knowledge.browser')).toHaveLength(1)
      expect(b.slots.entries('conversation.input.right')).toHaveLength(1)
    })

    await fiber.dispose()
    expect(b.slots.entries('sidebar.knowledge')).toHaveLength(0)
    expect(b.slots.entries('conversation.knowledge.browser')).toHaveLength(0)
    expect(b.slots.entries('conversation.chat.turnTail')).toHaveLength(0)
    await b.ctx.fiber.dispose()
  })
})

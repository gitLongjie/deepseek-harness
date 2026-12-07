/**
 * Cross-surface knowledge navigation: the knowledge-library page (base list
 * beside the document browser) shown in the conversation area, and the policy
 * that closes it. The page is ephemeral — it never survives a reload, and any
 * Session navigation (open, archive-clear, New Session) or global-panel
 * selection (the scheduled-work page) closes it, because the Session surface
 * and the global panels always win the conversation area.
 */
import { Context, Service } from '@deepseek-ai/cordis'
import type { ISessions, SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ILayout } from '@deepseek-ai/dsh-client-ui-layout/client'
import { defineStore, type StoreInstance } from '@deepseek-ai/dsh-client-store'
import type { KnowledgeBaseRow } from './contract/slots.ts'

/** The knowledge base a session's answers are limited to. */
export type KnowledgeAnswerTarget = {
  readonly id: string
  readonly name: string
}

/** Knowledge-page state published to the conversation area. */
export type KnowledgePageState = {
  /** Whether the knowledge page replaces the session surface. */
  open: boolean
  /** The base whose documents the page's browser pane shows, or undefined while none is picked. */
  base: KnowledgeBaseRow | undefined
  /** The base the next opened session should answer from, until that session is current. */
  pendingAnswer: KnowledgeAnswerTarget | undefined
  /** Session id to the base its answers use. */
  answers: Readonly<Record<string, KnowledgeAnswerTarget>>
  /** The base row currently being renamed, or undefined when no rename is open. */
  renaming: KnowledgeAnswerTarget | undefined
  /** The base row waiting for a delete confirmation, or undefined when none is open. */
  deleting: KnowledgeAnswerTarget | undefined
}

/**
 * Annotation twin of the actions literal below (the export needs a declared
 * return type); drift fails assignability at the defineStore call.
 */
type KnowledgePageActions = {
  setOpen: (draft: KnowledgePageState, open: boolean) => void
  setBase: (draft: KnowledgePageState, base: KnowledgeBaseRow | undefined) => void
  prepareAnswer: (draft: KnowledgePageState, target: KnowledgeAnswerTarget) => void
  assignAnswer: (draft: KnowledgePageState, sessionId: string) => void
  bindAnswer: (draft: KnowledgePageState, sessionId: string, target: KnowledgeAnswerTarget) => void
  beginRename: (draft: KnowledgePageState, target: KnowledgeAnswerTarget) => void
  cancelRename: (draft: KnowledgePageState) => void
  beginDelete: (draft: KnowledgePageState, target: KnowledgeAnswerTarget) => void
  cancelDelete: (draft: KnowledgePageState) => void
}

/**
 * Create the knowledge-page store handle.
 * @returns the store handle (spec + type + identity + factory in one).
 */
export function createKnowledgePageStore(): {
  create(): StoreInstance<KnowledgePageState, KnowledgePageActions>
} {
  const handle = defineStore({
    init: (): KnowledgePageState => ({
      open: false, base: undefined, pendingAnswer: undefined, answers: {}, renaming: undefined, deleting: undefined,
    }),
    actions: {
      setOpen: (d, open: boolean) => { d.open = open },
      setBase: (d, base: KnowledgeBaseRow | undefined) => { d.base = base },
      prepareAnswer: (d, target: KnowledgeAnswerTarget) => { d.pendingAnswer = target },
      assignAnswer: (d, sessionId: string) => {
        const pending = d.pendingAnswer
        if (pending === undefined) return
        d.answers = { ...d.answers, [sessionId]: pending }
        d.pendingAnswer = undefined
      },
      bindAnswer: (d, sessionId: string, target: KnowledgeAnswerTarget) => {
        d.answers = { ...d.answers, [sessionId]: target }
      },
      beginRename: (d, target: KnowledgeAnswerTarget) => { d.renaming = target; d.deleting = undefined },
      cancelRename: (d) => { d.renaming = undefined },
      beginDelete: (d, target: KnowledgeAnswerTarget) => { d.deleting = target; d.renaming = undefined },
      cancelDelete: (d) => { d.deleting = undefined },
    },
  })
  return { create: () => handle.create() }
}

/** Cross-surface knowledge-page navigation capability. */
export interface UiKnowledge {
  /**
   * Open the knowledge page (base list beside the document browser). Any
   * global panel and the expert page stand down first: the sidebar entries
   * switch the conversation area, they never stack.
   */
  openPage(): void
  /** Close the knowledge page; the session surface (hero or session) stands again. */
  closePage(): void
  /** Return from a base's documents to the base list (the page stays open). */
  closeBase(): void
  /**
   * Show one base's documents in the page's browser pane.
   * @param base - the base row to browse.
   */
  openBase(base: KnowledgeBaseRow): void
  /**
   * Remember the base the next current session should answer from.
   * @param target - the base the ask action opened.
   */
  prepareAnswer(target: KnowledgeAnswerTarget): void
  /**
   * Limit one session's answers to a knowledge base picked in the composer.
   * @param sessionId - the session whose composer received the pick.
   * @param target - the base the @ menu inserted.
   */
  bindAnswer(sessionId: string, target: KnowledgeAnswerTarget): void
  /**
   * Open the rename editor for one base row.
   * @param target - the base the menu captured.
   */
  beginRename(target: KnowledgeAnswerTarget): void
  /** Close the rename editor without changing the name. */
  cancelRename(): void
  /**
   * Open the delete confirmation for one base row.
   * @param target - the base the menu captured.
   */
  beginDelete(target: KnowledgeAnswerTarget): void
  /** Close the delete confirmation without removing the base. */
  cancelDelete(): void
  /** Page state bound by the knowledge page. */
  readonly view: StoreInstance<KnowledgePageState, KnowledgePageActions>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Cross-surface knowledge-page navigation capability. */
    uiKnowledge: UiKnowledge
  }
}

/** Implements knowledge-page navigation and its session policy. */
export class UiKnowledgeService extends Service implements UiKnowledge {
  private readonly page: StoreInstance<KnowledgePageState, KnowledgePageActions>

  /**
   * @param ctx - Client root Context.
   * @param sessions - pure Session Controller, for the close-on-navigation policy.
   * @param layout - panel actions, so opening the page leaves any global panel.
   */
  constructor(
    ctx: Context,
    private readonly sessions: ISessions,
    private readonly layout: ILayout,
  ) {
    super(ctx, 'uiKnowledge')
    this.page = createKnowledgePageStore().create()
    ctx.effect(() => this.watchSessionNavigation(), 'ui-knowledge-base: page session policy')
    ctx.effect(() => this.watchPanelSelection(), 'ui-knowledge-base: page panel policy')
  }

  /** The page-state observable bound as the conversation area's `useKnowledgePage` hook. */
  get view(): StoreInstance<KnowledgePageState, KnowledgePageActions> {
    return this.page
  }

  openPage(): void {
    // The page lives in the conversation area, so a global panel (the
    // scheduled-work page) covering the column must stand down first.
    this.layout.selectPanel(null)
    // The expert page shares this area, and the sidebar entries switch it, so
    // the sibling stands down and the two pages never stack. Optional lookup:
    // ui-expert is an optional mount, the same per-use rule ui-conversation
    // applies to its view source.
    ;(this.ctx.get('uiExpert') as unknown as { closePage(): void } | undefined)?.closePage()
    this.page.actions.setOpen(true)
  }

  closePage(): void {
    this.page.actions.setOpen(false)
    this.page.actions.setBase(undefined)
    this.page.actions.cancelRename()
    this.page.actions.cancelDelete()
  }

  closeBase(): void {
    this.page.actions.setBase(undefined)
  }

  openBase(base: KnowledgeBaseRow): void {
    this.page.actions.setOpen(true)
    this.page.actions.setBase(base)
  }

  /**
   * Remember the base the next current session should answer from.
   * @param target - the base the ask action opened.
   */
  prepareAnswer(target: KnowledgeAnswerTarget): void {
    this.page.actions.prepareAnswer(target)
  }

  /**
   * Limit one session's answers to a knowledge base picked in the composer.
   * @param sessionId - the session whose composer received the pick.
   * @param target - the base the @ menu inserted.
   */
  bindAnswer(sessionId: string, target: KnowledgeAnswerTarget): void {
    this.page.actions.bindAnswer(sessionId, target)
  }

  beginRename(target: KnowledgeAnswerTarget): void {
    this.page.actions.beginRename(target)
  }

  cancelRename(): void {
    this.page.actions.cancelRename()
  }

  beginDelete(target: KnowledgeAnswerTarget): void {
    this.page.actions.beginDelete(target)
  }

  cancelDelete(): void {
    this.page.actions.cancelDelete()
  }

  /**
   * Any current-Session change — open, archive-clear, or New Session — closes
   * the page, so the Session surface is never found hidden under it.
   * @returns the subscription disposer.
   */
  private watchSessionNavigation(): () => void {
    let last = mainViewSessionId(this.sessions.list.getSnapshot())
    const dispose = this.sessions.list.subscribe(() => {
      const current = mainViewSessionId(this.sessions.list.getSnapshot())
      if (current !== undefined) this.page.actions.assignAnswer(current)
      if (current === last) return
      last = current
      this.closePage()
    })
    return dispose
  }

  /**
   * Any global-panel selection — the scheduled-work page — closes the page,
   * so its nav row never stays lit beside the panel row that replaced it.
   * Returning to the Conversation (null) leaves the page as it is.
   * @returns the subscription disposer.
   */
  private watchPanelSelection(): () => void {
    return this.layout.onPanelSelection((panelId) => {
      if (panelId !== null) this.closePage()
    })
  }
}

/** Session the workspace is showing: the list row retained by the main view. */
function mainViewSessionId(state: SessionListState): string | undefined {
  return state.ids.find(id => (state.byId[id]?.retainedBy.mainView ?? 0) > 0)
}

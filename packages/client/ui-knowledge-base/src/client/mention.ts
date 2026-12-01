/**
 * `@` menu source for knowledge bases. A pick inserts a chip named for the
 * base; submitting the draft tells the model to search only that base.
 */
import { IconLibraryOutline16 } from '@deepseek-ai/dsh-client-ui-primitives'

/** One knowledge base the menu can insert. */
export interface KnowledgeMentionBase {
  readonly id: string
  readonly name: string
}

/** Collaborators the source needs from the knowledge plugin. */
export interface KnowledgeMentionDeps {
  /** List the bases the credential can see. */
  listBases(signal: AbortSignal): Promise<readonly KnowledgeMentionBase[]>
  /**
   * Record the base on the session that picked it.
   * @param sessionId - composer session.
   * @param base - the picked base.
   */
  bind(sessionId: string, base: KnowledgeMentionBase): void
  /**
   * Model text for one picked base.
   * @param base - the picked base.
   * @returns the instruction that names the base and its id.
   */
  prompt(base: KnowledgeMentionBase): string
  /** Localized heading for the menu section. */
  section(): string
}

interface MentionCandidate {
  readonly name: string
  readonly value: string
  readonly section: string
  readonly icon: typeof IconLibraryOutline16
}

interface MentionInsert {
  readonly source: string
  readonly ref: string
  readonly label: string
  readonly clipboardText: string
}

interface MentionSource {
  readonly trigger: '@'
  readonly name: string
  readonly order: number
  readonly showGroupTitle: false
  candidates(
    session: { readonly sessionId: string },
    req: { readonly query: string; readonly quoted?: boolean; readonly signal: AbortSignal },
  ): Promise<readonly MentionCandidate[]>
  onPick(pick: {
    readonly candidate: { readonly value?: string }
    readonly session: { readonly sessionId: string }
  }): { readonly insert: MentionInsert } | undefined
  readonly codec: {
    clipboardText(ref: string): string
    serialize(ref: string, signal: AbortSignal): Promise<string>
  }
}

/**
 * Read a reference this source wrote.
 * @param ref - chip reference payload.
 * @returns the base, or undefined when the payload is not one of ours.
 */
export function decodeKnowledgeMention(ref: string): KnowledgeMentionBase | undefined {
  let value: unknown
  try {
    value = JSON.parse(ref)
  } catch (error) {
    // Restored drafts can carry a reference this source did not write.
    if (error instanceof SyntaxError) return undefined
    throw error
  }
  if (typeof value !== 'object' || value === null) return undefined
  const id = 'id' in value ? value.id : undefined
  const name = 'name' in value ? value.name : undefined
  if (typeof id !== 'string' || id === '' || typeof name !== 'string' || name === '') return undefined
  return { id, name }
}

/**
 * Build the `@` source that lists knowledge bases.
 * @param deps - listing, session binding, and copy.
 * @returns a trigger source named `knowledge`.
 */
export function knowledgeMentionSource(deps: KnowledgeMentionDeps): MentionSource {
  let cached: readonly KnowledgeMentionBase[] | undefined
  let pending: Promise<readonly KnowledgeMentionBase[]> | undefined

  const load = (signal: AbortSignal): Promise<readonly KnowledgeMentionBase[]> => {
    if (cached !== undefined) return Promise.resolve(cached)
    pending ??= deps.listBases(signal).then(
      (bases) => {
        cached = bases
        pending = undefined
        return bases
      },
      (error: unknown) => {
        pending = undefined
        throw error
      },
    )
    return pending
  }

  return {
    trigger: '@',
    name: 'knowledge',
    order: 20,
    showGroupTitle: false,
    async candidates(_session, req) {
      if (req.quoted === true) return []
      const bases = await load(req.signal)
      if (req.signal.aborted) return []
      const needle = req.query.trim().toLowerCase()
      const section = deps.section()
      return bases
        .filter(base => needle === '' || base.name.toLowerCase().includes(needle))
        .map(base => ({
          name: base.name,
          value: JSON.stringify(base),
          section,
          icon: IconLibraryOutline16,
        }))
    },
    onPick({ candidate, session }) {
      if (candidate.value === undefined) return undefined
      const base = decodeKnowledgeMention(candidate.value)
      if (base === undefined) return undefined
      deps.bind(session.sessionId, base)
      return {
        insert: {
          source: 'knowledge',
          ref: candidate.value,
          label: base.name,
          clipboardText: `@${base.name}`,
        },
      }
    },
    codec: {
      clipboardText(ref) {
        const base = decodeKnowledgeMention(ref)
        return base === undefined ? ref : `@${base.name}`
      },
      serialize(ref) {
        const base = decodeKnowledgeMention(ref)
        return Promise.resolve(base === undefined ? ref : deps.prompt(base))
      },
    },
  }
}

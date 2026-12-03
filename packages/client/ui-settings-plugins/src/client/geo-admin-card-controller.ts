/**
 * The 深度云海 card's staged form over the `geo-admin` settings namespace.
 *
 * The section carries the backend address and the publishing account; the
 * password is the one control that does not live there — its literal never
 * rides a response — so the card learns only whether one is configured and
 * writes it through the credentials domain under a fixed reference.
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
// Type-only: pulls the ctx.remote merge into this program.
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import {
  CardForm, textField,
  type CardActions, type CardFieldSpec, type CardFieldState, type CardShell,
} from './card-form.ts'

/**
 * Namespace of the 深度云海 configuration. Spelled here rather than imported:
 * a client package must not depend on a Host package.
 */
export const GEO_ADMIN_NS = 'geo-admin'

/** Credential reference resolving the publishing account's password. */
export const GEO_ADMIN_PASSWORD_REF = 'GEO_ADMIN_PASSWORD'

/** The fields this card edits; field names mirror the Host namespace. */
export interface GeoAdminSettings {
  /** Backend origin. */
  baseUrl?: string
  /** Publishing account name. */
  username?: string
}

/** Every section field this card edits, in display order. */
const FIELDS: readonly CardFieldSpec[] = [textField('baseUrl'), textField('username')]

/** What the credentials domain last reported for the fixed reference. */
interface CredentialState {
  /** Whether any layer supplies a value for it. */
  configured: boolean
  /** Whether `credentials/set` can affect it; false disables the control. */
  writable: boolean
}

/** What the 深度云海 card renders. */
export interface GeoAdminCardState extends CardShell {
  /** The section fields, keyed by field name. */
  fields: Record<string, CardFieldState>
  /** The staged password. */
  password: CardFieldState
  /** Whether the Host reports a stored password. */
  passwordConfigured: boolean
  /** Whether the credentials domain accepts a write for the password. */
  passwordWritable: boolean
}

/** The registration-side face the card's slot entry injects. */
export interface GeoAdminCardFace extends CardActions {
  hooks: {
    /** Card snapshot bound by the renderer. */
    geoAdminCard: SnapshotStore<GeoAdminCardState>
  }
}

/** Bridges the `geo-admin` scope and the credentials domain onto the connector. */
export class GeoAdminCardController {
  private readonly form: CardForm<GeoAdminSettings>
  private readonly store: SnapshotStore<GeoAdminCardState>
  private credential: CredentialState | undefined
  /**
   * How many status reads are queued. Saving the account publishes the settings
   * scope and starts a read before the password write; that read must finish
   * before the write's own read asks, so its answer cannot land afterwards.
   */
  private credentialReads = 0
  /** Settlement of the latest queued status read. */
  private credentialTail: Promise<void> = Promise.resolve()

  /**
   * @param scope - the bound settings scope for the `geo-admin` namespace.
   * @param ctx - the card plugin's context, whose `remote.credentials` domain
   *   answers for the fixed password reference.
   */
  constructor(
    private readonly scope: ConfigForm<GeoAdminSettings>,
    private readonly ctx: ClientContext,
  ) {
    this.form = new CardForm(
      scope,
      [...FIELDS],
      [{ field: 'password', write: (text: string) => this.writePassword(text) }],
    )
    this.store = this.form.bind(() => this.projection())
    scope.subscribe(() => { void this.readCredential() })
    void this.readCredential()
  }

  /**
   * Build the face the card's slot registration injects.
   * @returns the card's snapshot and its form actions.
   */
  inject(): GeoAdminCardFace {
    return { hooks: { geoAdminCard: this.store }, ...this.form.actions() }
  }

  /**
   * Clear the saved account name and password.
   * @returns whether both stores report the account gone afterwards.
   */
  async disconnect(): Promise<boolean> {
    this.form.actions().discard()
    let settingsOk = false
    try {
      settingsOk = await this.scope.unset('username')
    } catch (_rejected: unknown) {
      // The profile refused the account-name clear. The password clear still
      // runs, and the caller reports the disconnect as failed.
      settingsOk = false
    }
    let response: { ok: boolean } | undefined
    try {
      response = await this.ctx.remote.credentials.unset(GEO_ADMIN_PASSWORD_REF)
    } catch (_unreachable: unknown) {
      // The credentials domain did not answer. The caller reports the disconnect as failed.
      response = undefined
    }
    await this.readCredential()
    const passwordCleared = response !== undefined && response.ok && this.credential?.configured !== true
    return settingsOk && passwordCleared
  }

  /**
   * Re-read after the Host reports a change to a reference this card watches.
   * @param ref - the reference the Host reports as changed.
   */
  refreshCredential(ref: string): void {
    if (ref !== GEO_ADMIN_PASSWORD_REF) return
    void this.readCredential()
  }

  /** Rebuild the card's state from the form and the last credential answer. */
  private projection(): GeoAdminCardState {
    const fields: Record<string, CardFieldState> = {}
    for (const spec of FIELDS) fields[spec.field] = this.form.field(spec.field)
    return {
      ...this.form.shell(),
      fields,
      password: this.form.field('password'),
      passwordConfigured: this.credential?.configured ?? false,
      passwordWritable: this.credential?.writable ?? true,
    }
  }

  /**
   * Ask the credentials domain whether the password reference is configured.
   * @returns settlement after this read has published, or been skipped because
   *   the domain could not answer.
   */
  private readCredential(): Promise<void> {
    const queued = this.credentialReads > 0
    this.credentialReads += 1
    const follow = queued ? this.credentialTail.then(() => this.fetchCredential()) : this.fetchCredential()
    const run = follow.finally(() => { this.credentialReads -= 1 })
    this.credentialTail = run.then(() => undefined)
    return run
  }

  /** Publish one credential answer. A failure leaves the last published answer. */
  private async fetchCredential(): Promise<void> {
    // A failed status call keeps the last answer and must not reject the queue.
    const response = await this.ctx.remote.credentials.describe([GEO_ADMIN_PASSWORD_REF])
      .catch((_unreachable: unknown) => undefined)
    if (response === undefined || !response.ok) return
    const view = response.value[GEO_ADMIN_PASSWORD_REF]
    const configured = view?.configured ?? false
    // An unknown reference is treated as writable: the control stays usable
    // and the Host is what refuses, rather than the card guessing a refusal.
    const writable = view?.writable ?? true
    if (this.credential?.configured === configured && this.credential.writable === writable) return
    this.credential = { configured, writable }
    this.store.set(this.projection())
  }

  /**
   * Write the staged password, then re-read whether the Host now holds it.
   * @param value - the staged password.
   * @returns whether the Host reports a stored password afterwards.
   */
  private async writePassword(value: string): Promise<boolean> {
    // A refusal surfaces through the re-read below: the Host is the only
    // authority on whether the credential now exists.
    const response = await this.ctx.remote.credentials.set(GEO_ADMIN_PASSWORD_REF, value)
    if (!response.ok) return false
    await this.readCredential()
    return this.credential?.configured ?? false
  }
}

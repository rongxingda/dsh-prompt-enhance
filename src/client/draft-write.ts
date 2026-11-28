/**
 * The single place that fills a draft back into the composer, so the command
 * chip survives the write on both the apply path and the undo path.
 * @module dsh-prompt-enhance/client/draft-write
 */

/** The one input action a fill-back needs. */
export interface DraftActions {
  setDraft(text: string): void
}

/** The semantic draft write the session input implements, wider than the published type. */
interface CommandDraft {
  readonly text: string
  readonly references: readonly never[]
  readonly command: { readonly token: string }
}

/**
 * Fill a draft back, restoring its command chip when it has one.
 *
 * `InputActions.setDraft` is published as `(text: string) => void`, but the
 * session input it is bound to resolves a semantic document: the host's
 * `resolveDraftInput()` reads `text`, `references`, `quotes` and
 * `command.token`, and the token path records a `pendingCommand` and calls
 * `restoreCommand()` so the chip is rebuilt. Writing a claimed draft back as a
 * plain string is lossy — the chip is not rebuilt, and the submit machine is
 * left holding a claim whose token span no longer exists.
 *
 * The wider shape is therefore reached through exactly one cast, confined to
 * this function, and only for drafts that actually carry a token. A host that
 * drops it degrades to the plain string (the text survives, the chip does not)
 * instead of throwing out of the click handler. Checked against the
 * `dsh-client-ui-conversation` builds for `0.2.1-rc.5` and `0.2.2-rc.5`.
 * @param actions - the session's public input actions.
 * @param text - the complete draft to write, token included.
 * @param commandToken - the leading chip token, or undefined for an ordinary draft.
 */
export function writeDraft(actions: DraftActions, text: string, commandToken?: string): void {
  if (commandToken === undefined || commandToken === '') {
    actions.setDraft(text)
    return
  }
  const writeDocument = actions.setDraft as unknown as (draft: CommandDraft) => void
  try {
    writeDocument({ text, references: [], command: { token: commandToken } })
  } catch {
    actions.setDraft(text)
  }
}

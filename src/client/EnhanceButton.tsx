/**
 * The composer enhance button (conversation.input.right): reads the live
 * draft through the session standard kit, applies every local guard
 * (empty / over-length / images-only / command-or-reference chips / busy),
 * then calls the host route and shows the preview panel. Applying the
 * result remembers the original on the undo stack before setDraft, so one
 * click restores it. The button never blocks the composer: on any failure
 * the draft stays exactly as the user typed it.
 * @module dsh-prompt-enhance/client/EnhanceButton
 */

import { useCallback, useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { InputState } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { EnhanceError } from '../shared/protocol'
import { checkInputText } from '../shared/validate'
import { EnhanceClientError, requestEnhance, requestEnhanceStream } from './enhance-client'
import { ResultPanel } from './ResultPanel'
import * as ui from './ui-state'
import { getClientSettings, subscribeClientSettings } from './settings'
import { useSessionKey, serverSessionId } from './session-key'

/** Props of the input.right entry: the InputZone owner share + session kit + locale seat. */
export type EnhanceButtonProps = PropsRuntime<'conversation.input.right'> & PropsLocale<'prompt-enhance'>

/**
 * Read the length of an optional array-shaped field out of the host's input
 * state.
 *
 * Attachment ids are part of the conversation input snapshot in the dsh lines
 * this plugin targets, but the field was RENAMED between generations
 * (`imageIds` on the 0.1.x line, `attachmentIds` from 0.2.0 on) and a slot host
 * is not obliged to expose either. Reading `.length` off a missing field throws
 * *during render* — which React answers by unmounting the whole slot entry
 * behind its error boundary, so the composer loses the button and the console
 * fills with a stack trace instead of a usable feature. Reading defensively
 * turns an absent or malformed field into "no such count", which only disables
 * the corresponding advisory guard; the enhancement itself still runs.
 * @param value - the untrusted field.
 * @returns the array length, or 0 when the field is absent/not an array.
 */
function countOf(value: unknown): number {
  return Array.isArray(value) ? value.length : 0
}

/**
 * Read a field that downstream code requires to be a string. `draft` drives
 * `checkInputText`, which iterates the text — an absent field would throw on
 * click instead of on render, but it is the same class of brittleness against
 * an unknown host state shape.
 * @param value - the untrusted field.
 * @returns the string, or `''` when the field is absent/not a string.
 */
function stringOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/**
 * The leading slash token of a claimed draft, for hosts that publish the
 * submit phase but not the claim object itself.
 *
 * Every dsh line this plugin targets publishes `phase: 'claimed'` when a
 * command chip sits at the start of the draft, but only the 0.2.x lines also
 * publish `claim.token`. The chip's own text is the token without its trailing
 * separator (`/计划`), so the draft reads `<token><separator><body>` and the
 * leading `/`-token is exactly the part that must not be rewritten.
 * @param draft - the composer draft.
 * @returns the leading token, or undefined when the draft does not start with one.
 */
function leadingCommandOf(draft: string): string | undefined {
  const match = /^\/[^\s/]+/.exec(draft)
  return match === null ? undefined : match[0]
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
 * `InputActions.setDraft` is declared `(text: string) => void`, but the session
 * input it is bound to resolves a semantic document: the host's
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
function writeDraft(actions: EnhanceButtonProps['inputActions'], text: string, commandToken: string | undefined): void {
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

/** One composer's enhance trigger. */
export function EnhanceButton(props: EnhanceButtonProps): ReactNode {
  const { t, sessionId, useInput, inputActions } = props
  // 0.1.1-rc.2 carries sessionId on the props; 0.1.2-rc.1 dropped it. Use the
  // host id for UI keying when present, else a stable per-mount fallback.
  const uiKey = useSessionKey(sessionId, inputActions)
  const wireId = serverSessionId(sessionId)
  const draft = useInput((state: InputState) => stringOf((state as { draft?: unknown }).draft))
  const phase = useInput((state: InputState) => (state as { phase?: unknown }).phase)
  const occurrenceCount = useInput((state: InputState) => countOf((state as { occurrences?: unknown }).occurrences))
  // `attachmentIds` is the 0.2.x field; `imageIds` is its 0.1.x predecessor.
  // Both are read defensively so one binary serves both generations.
  const attachmentCount = useInput((state: InputState) => {
    const record = state as { attachmentIds?: unknown; imageIds?: unknown }
    return countOf(record.attachmentIds) + countOf(record.imageIds)
  })
  // The command chip in front of the draft, when the host publishes one. Its
  // token is what the user sees (`/计划`) and it is NOT part of the prompt:
  // rewriting it would turn a command into prose. Read defensively — an absent
  // claim only means this host does not publish one, and the draft-prefix
  // fallback below still covers `phase: 'claimed'`.
  const claimToken = useInput((state: InputState) => {
    const claim = (state as { claim?: { token?: unknown } }).claim
    return claim !== null && typeof claim === 'object' && typeof claim.token === 'string' && claim.token !== ''
      ? claim.token
      : undefined
  })
  const settings = useSyncExternalStore(subscribeClientSettings, getClientSettings)
  const panel = useSyncExternalStore(ui.subscribe, ui.getPanel)
  const rootRef = useRef<HTMLButtonElement | null>(null)
  const busy = panel !== undefined && panel.sessionId === uiKey && panel.phase === 'loading'
  // The preview panel is a single shared slot, so the UI admits exactly ONE
  // in-flight enhancement at a time across all sessions: `anyBusy` disables
  // every other composer's button while one request is loading. This is
  // deliberately stricter than the host `maxConcurrent` cap (default 2) —
  // that cap protects the /enhance command plane and multi-client callers,
  // while the single-panel UI cannot show two loading states anyway.
  const anyBusy = panel !== undefined && panel.phase === 'loading'
  // The OTHER composer is the one loading. See the button render below: a
  // cross-session busy state used to disable this button with no explanation,
  // which reads as "broken" in a multi-session layout.
  const otherBusy = anyBusy && !busy

  /** Guard chain + fetch + panel transition for this session. */
  const start = useCallback((): void => {
    if (anyBusy) return
    if (!settings.enabled) {
      const disabled = t('error.disabled')
      ui.openError(uiKey, draft, { code: 'rejected', localized: disabled })
      return
    }
    if (attachmentCount > 0 && draft.trim() === '') {
      const attachmentsOnly = t('error.attachmentsOnly')
      ui.openError(uiKey, draft, { code: 'rejected', localized: attachmentsOnly })
      return
    }
    // A claimed command chip is NOT a busy composer: the submit machine uses
    // `claimed` for "a leading command is waiting for its arguments", which is
    // exactly the state a user is in right after picking /计划 and starting to
    // type. Only the genuinely busy phases refuse.
    if (phase !== 'plain' && phase !== 'claimed') {
      const busyPhase = t('error.phase')
      ui.openError(uiKey, draft, { code: 'rejected', localized: busyPhase })
      return
    }
    // What actually gets rewritten: the draft minus a leading command token.
    // The token is a command, not prose — sending it to the model would have
    // the rewrite consume it, and filling the result back would leave a
    // half-rewritten command line behind.
    let prefix = ''
    let body = draft
    if (phase === 'claimed') {
      const spelling = (claimToken ?? leadingCommandOf(draft))?.trimEnd()
      if (spelling === undefined || spelling === '' || !draft.startsWith(spelling)) {
        // The split cannot be proven, so refuse instead of rewriting blindly.
        const unsupported = t('error.commandUnsupported')
        ui.openError(uiKey, draft, { code: 'rejected', localized: unsupported })
        return
      }
      prefix = spelling
      body = draft.slice(spelling.length).replace(/^\s+/, '')
      if (body.trim() === '') {
        const commandEmpty = t('error.commandEmpty')
        ui.openError(uiKey, draft, { code: 'rejected', localized: commandEmpty })
        return
      }
    }
    const check = checkInputText(body, settings.maxInputChars)
    if (!check.ok) {
      const message = check.code === 'empty'
        ? t('error.empty')
        : t('error.tooLong', { count: check.count, max: check.max })
      ui.openError(uiKey, draft, { code: 'rejected', localized: message })
      return
    }
    if (occurrenceCount > 0) {
      const occurrences = t('error.occurrences')
      ui.openError(uiKey, draft, { code: 'rejected', localized: occurrences })
      return
    }
    const controller = new AbortController()
    ui.openLoading({ sessionId: uiKey, original: draft, ...(prefix === '' ? {} : { prefix }), abort: () => controller.abort() })
    const settle = (result: Parameters<typeof ui.settleResult>[1]): void => ui.settleResult(uiKey, result)
    const fail = (error: unknown): void => {
      const detail: EnhanceError = error instanceof EnhanceClientError
        ? error.detail
        : { code: 'internal', message: error instanceof Error ? error.message : String(error) }
      ui.settleError(uiKey, detail)
    }
    // Progressive display when enabled: the panel fills in as the model
    // writes, and degrades to the one-shot call on its own when the host or
    // the transport cannot stream.
    if (settings.streaming) {
      requestEnhanceStream({ sessionId: wireId, text: body }, {
        signal: controller.signal,
        onDelta: (delta: string): void => ui.appendDelta(uiKey, delta),
      }).then(settle, fail)
      return
    }
    requestEnhance({ sessionId: wireId, text: body }, controller.signal).then(settle, fail)
  }, [anyBusy, claimToken, draft, attachmentCount, occurrenceCount, phase, settings, uiKey, wireId, t])

  // The session registry holds a stable identity; run always dispatches to
  // the latest start callback. The refresh rides an effect (never the render
  // phase, which is unsafe under React 18 concurrent rendering).
  const runRef = useRef(start)
  useEffect(() => {
    runRef.current = start
  })
  useEffect(() => {
    const entry: ui.SessionEntry = {
      root: rootRef.current,
      run: () => runRef.current(),
    }
    return ui.registerSession(uiKey, entry)
  }, [uiKey])

  // Draft changed after the request started → flag (or clear) the result
  // panel's stale marker so the user knows the result is based on the
  // pre-enhance text.
  useEffect(() => {
    if (panel !== undefined && panel.sessionId === uiKey && panel.phase === 'result') {
      ui.setStale(uiKey, draft !== panel.original)
    }
  }, [draft, panel, uiKey])

  /** Apply the enhanced result: remember the CURRENT draft (pre-apply, so
   * undo restores exactly this state even if the user typed during the
   * request), then fill the enhanced text back. A leading command token is
   * kept in front of the result — only the body was rewritten, so the command
   * must keep working after the fill-back. */
  const apply = useCallback((): void => {
    if (panel === undefined || panel.phase !== 'result' || panel.result === undefined) return
    const next = panel.prefix === undefined || panel.prefix === ''
      ? panel.result.text
      : `${panel.prefix} ${panel.result.text}`
    ui.pushUndo(uiKey, { original: draft, applied: next })
    // The chip must be rebuilt after the fill-back, so a claimed draft goes
    // through the semantic-document write; a draft with no published claim
    // keeps the plain string (there is nothing to restore).
    const token = panel.prefix !== undefined && panel.prefix !== '' && claimToken !== undefined
      ? panel.prefix
      : undefined
    writeDraft(inputActions, next, token)
    ui.closePanel()
  }, [claimToken, draft, inputActions, panel, uiKey])

  if (!settings.enabled) return null

  const owned = panel !== undefined && panel.sessionId === uiKey ? panel : undefined
  return (
    <>
      <button
        ref={rootRef}
        type="button"
        className={`dsh-pe-btn${busy ? ' is-busy' : ''}`}
        title={busy ? t('button.busy') : otherBusy ? t('button.otherBusy') : t('button.title')}
        aria-label={otherBusy ? t('button.otherBusy') : t('button.title')}
        // `aria-disabled` instead of `disabled`: a disabled button is skipped by
        // the keyboard and by screen readers, so the reason this composer is
        // inert (another session's enhancement occupies the single preview
        // panel) would be unreachable exactly for the users who need it. The
        // click is a no-op either way (`start` returns early on `anyBusy`).
        aria-disabled={otherBusy || undefined}
        onClick={start}
      >
        <span className="dsh-pe-btn-icon" aria-hidden>{busy ? '◌' : '✨'}</span>
      </button>
      {owned !== undefined && (
        createPortal(
          <ResultPanel
            state={owned}
            t={t}
            onApply={apply}
            onCancel={() => ui.closePanel()}
            onRetry={owned.phase === 'error' ? start : undefined}
          />,
          document.body,
        )
      )}
    </>
  )
}

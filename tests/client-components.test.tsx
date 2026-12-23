// @vitest-environment jsdom
/**
 * Component-level regression tests for the composer enhance flow: the guard
 * chain, the loading → result → apply → undo loop (including the apply/
 * pushUndo/setDraft/UndoBar ordering that must survive React batching),
 * stale marking both ways, and busy-state behavior. The host route is
 * mocked; the ui-state module is the real one.
 * @module tests/client-components
 */

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import { EnhanceButton, type EnhanceButtonProps } from '../src/client/EnhanceButton'
import { UndoBar, type UndoBarProps } from '../src/client/UndoBar'
import { requestEnhance, requestEnhanceStream } from '../src/client/enhance-client'
import { zh } from '../src/client/locales'
import * as ui from '../src/client/ui-state'
import { DEFAULT_CLIENT_SETTINGS, setClientSettings } from '../src/client/settings'

/**
 * The slice of the conversation input machine this suite drives.
 *
 * Written out rather than imported: `InputState` lives in
 * `dsh-client-ui-conversation/lib/types/client/input/contract.ts` and is
 * deliberately NOT re-exported from the package root or its `./client` entry
 * (its own doc calls that three-tier visibility intentional), so importing it
 * from the package name is a type error — and it cannot be recovered from the
 * slot prop either, because `SnapshotSelectorHook<T>` is itself generic in the
 * selector's result, which erases the state type. Literal types are the honest
 * stand-in; the props below are built as `never` and the double is exercised
 * against the real `EnhanceButton`, so a contract drift still surfaces.
 */
interface InputState {
  readonly draft: string
  /** 0.2.x field name for composer attachments. */
  readonly attachmentIds: readonly unknown[]
  /** 0.1.x predecessor of {@link attachmentIds}; both are exercised below. */
  readonly imageIds?: readonly unknown[]
  readonly occurrences: readonly { readonly hint?: string }[]
  readonly phase: 'plain' | 'adjudicating' | 'claimed' | 'submitting'
  /** The leading command claim a 0.2.x host publishes alongside the chip. */
  readonly claim?: { readonly token: string }
  readonly draftRev: number
  readonly queue: readonly unknown[]
}

vi.mock('../src/client/enhance-client', () => ({
  EnhanceClientError: class extends Error {
    detail: { code: string; message: string }
    constructor(detail: { code: string; message: string }) {
      super(detail.message)
      this.detail = detail
    }
  },
  requestEnhance: vi.fn(),
  requestEnhanceStream: vi.fn(),
}))

const t = ((key: string, params?: Record<string, unknown>): string => {
  let s = (zh as Record<string, string>)[key] ?? key
  for (const [name, value] of Object.entries(params ?? {})) s = s.split(`{${name}}`).join(String(value))
  return s
}) as TranslateNS<'prompt-enhance'>

/** Minimal fake of the per-session input machine store: synchronous, like the real one. */
function makeFakeInput(initial: Partial<InputState> & { draft: string }) {
  let state: InputState = {
    phase: 'plain',
    occurrences: [],
    attachmentIds: [],
    draftRev: 0,
    queue: [],
    ...initial,
  } as InputState
  const subscribers = new Set<() => void>()
  function useInput<S>(selector: (s: InputState) => S): S {
    return useSyncExternalStore(
      (onStoreChange) => {
        subscribers.add(onStoreChange)
        return () => {
          subscribers.delete(onStoreChange)
        }
      },
      () => selector(state),
    )
  }
  return {
    useInput,
    /** Simulate one machine publish: new snapshot object, all subscribers notified. */
    set(partial: Partial<InputState>): void {
      state = { ...state, ...partial }
      for (const notify of subscribers) notify()
    },
  }
}

function renderComposer(
  input: ReturnType<typeof makeFakeInput>,
  inputActions: Parameters<typeof EnhanceButton>[0]['inputActions'],
  sessionId: string | undefined,
): void {
  const props = { t, sessionId, useInput: input.useInput, inputActions } as unknown as EnhanceButtonProps & UndoBarProps
  render(
    <>
      <EnhanceButton {...props} />
      <UndoBar {...props} />
    </>,
  )
}

const enhanceButton = (): HTMLButtonElement => screen.getByRole('button', { name: zh['button.title'] }) as HTMLButtonElement

// The one-shot path is the baseline every existing assertion was written
// against; the incremental path gets its own describe with streaming on.
beforeEach(() => {
  vi.mocked(requestEnhance).mockReset()
  vi.mocked(requestEnhanceStream).mockReset()
  setClientSettings({ ...DEFAULT_CLIENT_SETTINGS, streaming: false })
})

describe('dsh 0.1.2-rc.1 dual-compat (host omits sessionId)', () => {
  afterEach(cleanup)

  // rc.1 dropped `sessionId` from the input slot standard props. The button
  // (input.right) and the undo bar (input.dock) are separate component trees,
  // so both must still land on the SAME fallback key — otherwise the undo bar
  // silently never appears after an apply.
  it('keys the button and the undo bar to the same composer and drops the session route', async () => {
    const input = makeFakeInput({ draft: '旧原文' })
    const setDraft = vi.fn((text: string) => input.set({ draft: text }))
    renderComposer(input, { setDraft } as never, undefined)
    vi.mocked(requestEnhance).mockResolvedValue({ text: '增强文本', provider: 'p', model: 'm', elapsedMs: 5 })

    fireEvent.click(enhanceButton())
    expect(await screen.findByText('增强文本')).toBeTruthy()
    // No host id → the server degrades to the harness default model route.
    expect(requestEnhance).toHaveBeenCalledWith({ sessionId: undefined, text: '旧原文' }, expect.anything())

    fireEvent.click(screen.getByRole('button', { name: zh['panel.apply'] }))
    expect(setDraft).toHaveBeenCalledWith('增强文本')
    expect(screen.getByText(zh['undo.applied'])).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: zh['undo.undo'] }))
    expect(setDraft).toHaveBeenLastCalledWith('旧原文')
    expect(screen.queryByText(zh['undo.applied'])).toBeNull()
  })
})

describe('EnhanceButton guard chain', () => {
  afterEach(cleanup)

  it('refuses an empty draft with the localized empty message', () => {
    const input = makeFakeInput({ draft: '   ' })
    renderComposer(input, { setDraft: vi.fn() } as never, 's1')
    fireEvent.click(enhanceButton())
    expect(screen.getByText(zh['error.empty'])).toBeTruthy()
    expect(requestEnhance).not.toHaveBeenCalled()
  })

  it('refuses attachment-only drafts (0.2.x `attachmentIds`)', () => {
    const input = makeFakeInput({ draft: '', attachmentIds: ['att1' as never] })
    renderComposer(input, { setDraft: vi.fn() } as never, 's1')
    fireEvent.click(enhanceButton())
    expect(screen.getByText(zh['error.attachmentsOnly'])).toBeTruthy()
  })

  // The guard must keep working on hosts from the 0.1.x line, whose input state
  // still calls the same field `imageIds`.
  it('refuses attachment-only drafts on the legacy `imageIds` field', () => {
    const input = makeFakeInput({ draft: '', imageIds: ['img1' as never] })
    renderComposer(input, { setDraft: vi.fn() } as never, 's1')
    fireEvent.click(enhanceButton())
    expect(screen.getByText(zh['error.attachmentsOnly'])).toBeTruthy()
  })

  it('refuses drafts containing reference chips', () => {
    const input = makeFakeInput({ draft: '文本', occurrences: [{}] as never })
    renderComposer(input, { setDraft: vi.fn() } as never, 's1')
    fireEvent.click(enhanceButton())
    expect(screen.getByText(zh['error.occurrences'])).toBeTruthy()
  })

  // Regression: attachment ids / `occurrences` are part of the input snapshot
  // in the dsh lines this plugin targets, but a slot host need not expose them.
  // Reading `.length` off a missing field throws DURING RENDER, and React
  // answers that by unmounting the whole slot entry behind its error boundary —
  // the composer silently loses the button and the console fills with a stack
  // trace (observed live as "slot entry crashed in 'conversation.input.right'").
  it('renders when the host input state omits attachment ids and occurrences', () => {
    const input = makeFakeInput({ draft: '旧原文' })
    const bare = {
      useInput: <S,>(selector: (s: { draft: string; phase: string }) => S): S => selector({ draft: '旧原文', phase: 'plain' }),
      set: () => {},
    }
    expect(() => {
      const bareProps = { t, sessionId: 's1', useInput: bare.useInput, inputActions: { setDraft: vi.fn() } } as unknown as EnhanceButtonProps & UndoBarProps
      render(
        <>
          <EnhanceButton {...bareProps} />
          <UndoBar {...bareProps} />
        </>,
      )
    }).not.toThrow()
    // The button is on screen and none of the advisory guards misfired.
    expect(enhanceButton()).toBeTruthy()
    expect(screen.queryByText(zh['error.attachmentsOnly'])).toBeNull()
    expect(screen.queryByText(zh['error.occurrences'])).toBeNull()
    expect(input).toBeDefined()
  })
})

describe('claimed command chip (/plan)', () => {
  afterEach(cleanup)

  // Regression: the composer's submit machine reports `phase: 'claimed'` while
  // a leading command chip waits for its arguments — the exact state a user is
  // in after picking /计划 and typing their request. The guard chain used to
  // treat it as "busy (submitting)" and refused outright, so the enhancement
  // was unusable for the whole class of prompts that start with a command.
  it('enhances only the body and keeps the command in front of the result', async () => {
    const input = makeFakeInput({ draft: '/计划 把登录页做成暗色主题', phase: 'claimed', claim: { token: '/计划 ' } })
    const setDraft = vi.fn((text: string | { text: string }) => input.set({ draft: typeof text === 'string' ? text : text.text }))
    renderComposer(input, { setDraft } as never, 's3')
    vi.mocked(requestEnhance).mockResolvedValue({ text: '增强后的正文', provider: 'p', model: 'm', elapsedMs: 3 })

    fireEvent.click(enhanceButton())
    expect(await screen.findByText('增强后的正文')).toBeTruthy()
    // The command token is not part of the prompt the model sees.
    expect(requestEnhance).toHaveBeenCalledWith({ sessionId: 's3', text: '把登录页做成暗色主题' }, expect.anything())

    fireEvent.click(screen.getByRole('button', { name: zh['panel.apply'] }))
    const applied = setDraft.mock.calls[0]?.[0] as string | { text: string; command?: { token: string } }
    const next = typeof applied === 'string' ? applied : applied.text
    expect(next).toBe('/计划 增强后的正文')
    // The host is handed the semantic form so it can rebuild the chip instead
    // of leaving the token behind as literal text.
    expect(typeof applied).toBe('object')
    expect((applied as { command?: { token: string } }).command).toEqual({ token: '/计划' })

    // Undo restores the full original draft, command included — through the
    // same semantic write, so the chip comes back instead of the spelling.
    fireEvent.click(screen.getByRole('button', { name: zh['undo.undo'] }))
    const undone = setDraft.mock.lastCall?.[0] as string | { text: string; command?: { token: string } }
    expect(typeof undone === 'object' ? undone.text : undone).toBe('/计划 把登录页做成暗色主题')
    expect(typeof undone === 'object' ? undone.command : undefined).toEqual({ token: '/计划' })
  })

  // The wider draft shape is a host implementation detail, not a published
  // contract: a host that rejects it must still receive the text, and the click
  // must not throw out of the handler.
  it('falls back to the plain draft when the host rejects the semantic form', async () => {
    const input = makeFakeInput({ draft: '/计划 把登录页做成暗色主题', phase: 'claimed', claim: { token: '/计划 ' } })
    const setDraft = vi.fn((draft: string | { text: string }) => {
      if (typeof draft !== 'string') throw new TypeError('draft must be a string')
      input.set({ draft })
    })
    renderComposer(input, { setDraft } as never, 's7')
    vi.mocked(requestEnhance).mockResolvedValue({ text: '正文', provider: 'p', model: 'm', elapsedMs: 2 })

    fireEvent.click(enhanceButton())
    expect(await screen.findByText('正文')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: zh['panel.apply'] }))

    expect(setDraft).toHaveBeenCalledTimes(2)
    expect(setDraft).toHaveBeenLastCalledWith('/计划 正文')
  })

  it('refuses a claimed command with no body yet, and calls no model', () => {
    const input = makeFakeInput({ draft: '/计划 ', phase: 'claimed', claim: { token: '/计划 ' } })
    renderComposer(input, { setDraft: vi.fn() } as never, 's4')

    fireEvent.click(enhanceButton())
    expect(screen.getByText(zh['error.commandEmpty'])).toBeTruthy()
    expect(requestEnhance).not.toHaveBeenCalled()
    expect(requestEnhanceStream).not.toHaveBeenCalled()
  })

  // Hosts on the 0.1.x line publish `phase` but not the claim object; the draft
  // prefix carries the same information.
  it('splits the token from the draft when the host publishes no claim', async () => {
    const input = makeFakeInput({ draft: '/计划 写一份周报', phase: 'claimed' })
    renderComposer(input, { setDraft: vi.fn() } as never, 's5')
    vi.mocked(requestEnhance).mockResolvedValue({ text: '改写', provider: 'p', model: 'm', elapsedMs: 1 })

    fireEvent.click(enhanceButton())
    expect(await screen.findByText('改写')).toBeTruthy()
    expect(requestEnhance).toHaveBeenCalledWith({ sessionId: 's5', text: '写一份周报' }, expect.anything())
  })

  // A command claim must not weaken the genuine busy guard: a send in flight
  // still refuses.
  it('still refuses a genuinely busy phase', () => {
    const input = makeFakeInput({ draft: '文本', phase: 'submitting' })
    renderComposer(input, { setDraft: vi.fn() } as never, 's6')

    fireEvent.click(enhanceButton())
    expect(screen.getByText(zh['error.phase'])).toBeTruthy()
    expect(requestEnhance).not.toHaveBeenCalled()
  })
})

describe('enhance → apply → undo loop', () => {
  afterEach(cleanup)

  it('runs the full loop: loading → result → apply fills back and raises the undo bar → undo restores', async () => {
    const input = makeFakeInput({ draft: '旧原文' })
    const setDraft = vi.fn((text: string) => input.set({ draft: text }))
    renderComposer(input, { setDraft } as never, 's1')
    vi.mocked(requestEnhance).mockResolvedValue({ text: '增强文本', provider: 'p', model: 'm', elapsedMs: 5 })

    fireEvent.click(enhanceButton())
    expect(await screen.findByText('增强文本')).toBeTruthy()
    expect(requestEnhance).toHaveBeenCalledWith({ sessionId: 's1', text: '旧原文' }, expect.anything())

    fireEvent.click(screen.getByRole('button', { name: zh['panel.apply'] }))
    expect(setDraft).toHaveBeenCalledWith('增强文本')
    // The undo bar must survive React batching: the pushed entry stays even
    // though the draft just changed to the applied text (regression lock for
    // the apply → pushUndo → setDraft → UndoBar ordering).
    expect(screen.getByText(zh['undo.applied'])).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: zh['undo.undo'] }))
    expect(setDraft).toHaveBeenLastCalledWith('旧原文')
    expect(screen.queryByText(zh['undo.applied'])).toBeNull()
  })

  it('marks the result stale (both ways) when the draft changes after the request started', async () => {
    const input = makeFakeInput({ draft: '旧原文' })
    renderComposer(input, { setDraft: vi.fn() } as never, 's1')
    vi.mocked(requestEnhance).mockResolvedValue({ text: '增强文本', provider: 'p', model: 'm', elapsedMs: 5 })

    fireEvent.click(enhanceButton())
    await screen.findByText('增强文本')
    // User edits during the result view → stale warning appears…
    act(() => { input.set({ draft: '编辑后的新文本' }) })
    expect(await screen.findByText(`⚠ ${zh['panel.stale.warn']}`)).toBeTruthy()
    // …and disappears again when the draft matches the source text.
    act(() => { input.set({ draft: '旧原文' }) })
    await screen.findByText(zh['panel.enhanced'])
    expect(screen.queryByText(`⚠ ${zh['panel.stale.warn']}`)).toBeNull()
  })

  it('applying over a diverged draft pushes the CURRENT draft as undo original', async () => {
    const input = makeFakeInput({ draft: '旧原文' })
    const setDraft = vi.fn((text: string) => input.set({ draft: text }))
    renderComposer(input, { setDraft } as never, 's1')
    vi.mocked(requestEnhance).mockResolvedValue({ text: '增强文本', provider: 'p', model: 'm', elapsedMs: 5 })

    fireEvent.click(enhanceButton())
    await screen.findByText('增强文本')
    act(() => { input.set({ draft: '用户编辑的新文本' }) })
    fireEvent.click(screen.getByRole('button', { name: zh['panel.apply'] }))
    expect(setDraft).toHaveBeenLastCalledWith('增强文本')
    // Undo restores the user's latest edits, not the stale pre-enhance text.
    fireEvent.click(screen.getByRole('button', { name: zh['undo.undo'] }))
    expect(setDraft).toHaveBeenLastCalledWith('用户编辑的新文本')
  })

  it('ignores a click while this session is already enhancing (no orphaned panel swap)', async () => {
    const input = makeFakeInput({ draft: '草稿' })
    renderComposer(input, { setDraft: vi.fn() } as never, 's1')
    vi.mocked(requestEnhance).mockReturnValue(new Promise(() => {}))

    fireEvent.click(enhanceButton())
    expect(await screen.findByText(zh['panel.loading'])).toBeTruthy()
    fireEvent.click(enhanceButton())
    // The loading panel is untouched — no error panel swap, request not orphaned.
    expect(screen.getByText(zh['panel.loading'])).toBeTruthy()
    expect(screen.queryByText(zh['error.phase'])).toBeNull()
  })
})

describe('incremental streaming display', () => {
  afterEach(cleanup)

  it('shows partial text while the call is in flight and settles on the final body', async () => {
    setClientSettings({ ...DEFAULT_CLIENT_SETTINGS, streaming: true })
    const input = makeFakeInput({ draft: '旧原文' })
    renderComposer(input, { setDraft: vi.fn() } as never, 's2')
    const result = { text: '增强文本', provider: 'p', model: 'm', elapsedMs: 5 }
    let release!: (value: typeof result) => void
    const gate = new Promise<typeof result>((resolve) => { release = resolve })
    vi.mocked(requestEnhanceStream).mockImplementation(async (_body, options) => {
      options.onDelta('增强')
      return gate
    })

    fireEvent.click(enhanceButton())
    // The first tokens are on screen long before the call settles.
    expect(await screen.findByText('增强')).toBeTruthy()
    expect(screen.getByText(zh['panel.streaming'])).toBeTruthy()
    expect(requestEnhance).not.toHaveBeenCalled()

    release(result)
    // …and the settled panel replaces the partial view with the real result.
    expect(await screen.findByText(zh['panel.enhanced'])).toBeTruthy()
    expect(screen.queryByText(zh['panel.streaming'])).toBeNull()
  })

  it('drops deltas that arrive after the panel moved on', async () => {
    ui.openLoading({ sessionId: 'late', original: 'x', abort: () => {} })
    ui.settleResult('late', { text: 'done', provider: 'p', model: 'm', elapsedMs: 1 })
    ui.appendDelta('late', 'stale text')
    // The stale delta is buffered behind a microtask flush; the panel must
    // still be streaming-undefined after the flush has run.
    await Promise.resolve()
    expect(ui.getPanel()?.streaming).toBeUndefined()
    ui.closePanel()
  })

  // Regression for the P1-1 batching optimization: 50 deltas in the same JS
  // turn must collapse into a single panelState mutation + one subscriber
  // notification, so React re-renders the preview panel exactly once instead
  // of 50 times during a fast model's first second of output.
  it('batches many same-turn deltas into a single panel update', async () => {
    const listener = vi.fn()
    const unsubscribe = ui.subscribe(listener)
    try {
      ui.openLoading({ sessionId: 'batch', original: 'x', abort: () => {} })
      const beforeBatching = listener.mock.calls.length
      for (let i = 0; i < 50; i++) ui.appendDelta('batch', `tok${i} `)
      // Synchronously, the panel is still the pre-batch snapshot — the
      // batching has scheduled the flush but not run it.
      expect(ui.getPanel()?.streaming).toBeUndefined()
      // No listener fire happened yet: the buffer absorbed everything.
      expect(listener.mock.calls.length).toBe(beforeBatching)
      await Promise.resolve()
      expect(ui.getPanel()?.streaming).toBe('tok0 tok1 tok2 tok3 tok4 tok5 tok6 tok7 tok8 tok9 tok10 tok11 tok12 tok13 tok14 tok15 tok16 tok17 tok18 tok19 tok20 tok21 tok22 tok23 tok24 tok25 tok26 tok27 tok28 tok29 tok30 tok31 tok32 tok33 tok34 tok35 tok36 tok37 tok38 tok39 tok40 tok41 tok42 tok43 tok44 tok45 tok46 tok47 tok48 tok49 ')
      // One notify for the whole batch, not 50.
      expect(listener.mock.calls.length).toBe(beforeBatching + 1)
    } finally {
      unsubscribe()
      ui.closePanel()
    }
  })
})

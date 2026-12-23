/**
 * The `/enhance` slash command: rewrites its argument text through the same
 * host routine as the composer button and shows the result in the command
 * plane (copyable, never entering model history). Enhancing the composer
 * draft itself stays a client-side concern (button / shortcut), because the
 * draft lives in the browser.
 * @module dsh-prompt-enhance/enhance-command
 */

import type { Context } from '@deepseek-ai/cordis'
import type { CommandDefinition, CommandInvocation } from '@deepseek-ai/dsh-commands'
import { checkInputText, formatInputCheck, type HostLocale } from './shared/validate'
import { type Config } from './config'
import { formatEnhanceError, toEnhanceError } from './enhancer'
import { runEnhance, sessionRouteOf } from './orchestrate'

/** Structural face of the commands registry (optional service). */
interface CommandsFace {
  register(definition: CommandDefinition): () => void
}

/** Pick Chinese or English host reply text based on the command argument. */
function detectCommandLocale(raw: string): HostLocale {
  if (/[\u3400-\u9fff\uf900-\ufaff]/.test(raw)) return 'zh'
  if (/[A-Za-z]/.test(raw)) return 'en'
  return 'zh'
}

/**
 * Register the /enhance command on the (optional) commands service. Absent
 * service is a silent no-op so the plugin still loads in UI-less spines.
 * @param ctx - registrant context.
 * @param readConfig - per-call config reader.
 */
export function registerEnhanceCommand(ctx: Context, readConfig: () => Config): void {
  const commands = ctx.get('commands') as unknown as CommandsFace | undefined
  if (commands === undefined) return
  const definition: CommandDefinition = {
    name: 'enhance',
    description: '提示词增强 / Prompt enhance: /enhance <text>',
    input: { hint: '要增强的文本 / Text to enhance (use button or shortcut for composer draft)' },
    recordInput: false,
    async handler(invocation: CommandInvocation) {
      const raw = invocation.rawInput.trim()
      if (raw === '') {
        return {
          kind: 'error',
          text: '用法：/enhance <文本>（增强输入框草稿请用右侧按钮或快捷键）。\nUsage: /enhance <text> (use the composer button or shortcut for drafts).',
        }
      }
      const locale = detectCommandLocale(raw)
      // Everything below reads config, and `resolveConfig` throws on the
      // invariants the schema cannot express (provider without model, an
      // out-of-range value left by hand-editing). Reading it outside the try
      // turned those into an uncaught handler throw — the user got a raw
      // exception instead of the localized message the route already shows.
      try {
        const config = readConfig()
        if (!config.enabled) {
          return {
            kind: 'error',
            text: locale === 'en'
              ? 'Prompt enhance is disabled in plugin settings.'
              : '提示词增强已在插件设置中关闭。',
          }
        }
        const check = checkInputText(raw, config.maxInputChars)
        if (!check.ok) {
          return { kind: 'error', text: formatInputCheck(check, locale) }
        }
        const value = await runEnhance(ctx, config, {
          text: raw,
          sessionRoute: sessionRouteOf(ctx, invocation.agent.session.id),
          signal: invocation.signal,
          sessionId: invocation.agent.session.id,
        })
        return { kind: 'success', text: value.text }
      } catch (error) {
        return { kind: 'error', text: formatEnhanceError(toEnhanceError(error), locale) }
      }
    },
  }
  ctx.effect(() => commands.register(definition))
}

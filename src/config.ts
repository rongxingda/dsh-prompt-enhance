/**
 * Plugin configuration: one schemastery schema rendered automatically by
 * Settings → 插件配置, plus pure resolution/validation shared by the host
 * route, the slash command, and (mirrored defaults) the browser half.
 * @module dsh-prompt-enhance/config
 */

import z from '@deepseek-ai/schemastery'
import { normalizeTrustedHost } from './loopback'

/** Settings namespace of the plugin section. */
export const PROMPT_ENHANCE_NAMESPACE = 'prompt-enhance'

/** Built-in rewrite prompt style preset. */
export type PromptStyle = 'structured' | 'concise'

/** How a non-empty `systemPrompt` combines with the built-in strategy. */
export type StrategyMode = 'replace-default' | 'extend-default'

/**
 * Reasoning budget forwarded to the rewrite call.
 *
 * A rewrite is a short, well-specified text transformation, so the cheap
 * efforts return the same quality as the expensive one. `inherit` leaves the
 * field unset so the route's own default applies — the field is omitted rather
 * than guessed.
 */
export type ReasoningEffortChoice = 'off' | 'low' | 'high' | 'inherit'

/** The plugin's deployed configuration. */
export interface Config {
  /** Master switch; off hides the composer button and disables all triggers. */
  enabled: boolean
  /** Explicit provider override; must be paired with `model`. */
  provider?: string
  /** Explicit model override; must be paired with `provider`. */
  model?: string
  /** Sampling temperature; low keeps the rewrite faithful to the original. */
  temperature: number
  /**
   * Reasoning budget for the rewrite, forwarded to the model call.
   *
   * A rewrite does not need deep reasoning, and the route's own default can be
   * expensive. Measured on deepseek-flash with one ordinary draft: `off` spent
   * 252 output tokens and returned 439 characters of text, `low` spent 619, and
   * the route default (`high`) spent 2897 for 979 characters. `off` is
   * therefore the default here, which is also why the plugin must send it
   * EXPLICITLY — omitting the field silently inherits the expensive route
   * default.
   *
   * `inherit` omits the field entirely, for routes that reject an explicit
   * effort.
   */
  reasoningEffort: ReasoningEffortChoice
  /** Output token budget of one enhancement call. */
  maxOutputTokens: number
  /** Input character cap; over-length drafts are rejected, never truncated. */
  maxInputChars: number
  /** End-to-end deadline of one enhancement call. */
  timeoutMs: number
  /** Built-in prompt preset used when `systemPrompt` is empty (or in extend mode). */
  promptStyle: PromptStyle
  /** System prompt; default is the built-in enhancement strategy. */
  systemPrompt: string
  /**
   * How a non-empty `systemPrompt` combines with the built-in strategy.
   * `replace-default` (the default, matching earlier versions) swaps the
   * built-in strategy out entirely — its hard rules are NOT retained and must
   * be carried into the custom text. `extend-default` appends the custom text
   * after the built-in strategy, keeping those rules in force.
   */
  strategyMode: StrategyMode
  /** Composer keyboard shortcut, e.g. "ctrl+alt+e"; empty disables it. */
  shortcut: string
  /** Max concurrently running enhancements (host-side resource cap). */
  maxConcurrent: number
  /** Sliding-window rate cap: enhancements per minute (host-side). */
  rateLimitPerMinute: number
  /**
   * Show the model's output in the panel as it streams instead of waiting for
   * the whole rewrite. Display-only: the final text is still the normalized
   * full result, so the output the user applies never changes.
   */
  streaming: boolean
  /**
   * Read the current conversation's recent history and use it to ground the
   * rewrite (resolve references, supply the established stack/constraints).
   * With no session, no history, or this switch off, the call degrades to the
   * original single-prompt enhancement.
   */
  contextAware: boolean
  /** Context window breadth: how many recent turns may ground the rewrite; 0 admits none. */
  contextMaxMessages: number
  /** Context window depth: character budget of the assembled history snippet; 0 admits none. */
  contextMaxChars: number
  /**
   * Extra `host` or `host:port` authorities admitted by the plugin's fallback
   * fence on older hosts (`dsh <= 0.2.2`) that lack route-level peer auth.
   * Empty by default (loopback-only). On `dsh >= 0.2.3`, the host webserver
   * authenticates requests and passes `peer`, so this list is not needed.
   */
  trustedHosts: string[]
}

/** Field defaults, the source of truth for schema defaults and client mirrors. */
export const DEFAULT_CONFIG: Config = {
  enabled: true,
  temperature: 0.3,
  // A rewrite does not need deep reasoning, and the route default is expensive
  // (measured: 2897 output tokens at `high` vs 252 at `off` for the same draft).
  // Sent explicitly, because omitting the field inherits that route default.
  reasoningEffort: 'off',
  maxOutputTokens: 8192,
  maxInputChars: 12000,
  timeoutMs: 60000,
  promptStyle: 'structured',
  systemPrompt: '',
  strategyMode: 'replace-default',
  shortcut: 'ctrl+alt+e',
  maxConcurrent: 2,
  rateLimitPerMinute: 10,
  streaming: true,
  contextAware: true,
  contextMaxMessages: 8,
  contextMaxChars: 4000,
  trustedHosts: [],
}

/**
 * The settings section schema (rendered by the built-in plugin config page).
 *
 * Every field is marked `.volatile()`, and that mark is load-bearing, not
 * decoration: the host builds the config page from `SettingsForms.describe()`,
 * which projects each entry through its internal `volatileForm()` and **drops
 * the entire entry** when no field carries `meta.volatile`. A schema without
 * it therefore renders no page at all, and a write against it throws
 * `Plugin entry "…" has no volatile fields`. Marking a field volatile is also
 * a promise that the plugin re-reads it without a remount — which is exactly
 * what this one does (`apply` hands every request a `readConfig()` closure).
 *
 * Deliberately left to inference instead of annotated `z<Config>`: the object
 * schema's `meta.default` carries `Volatile<…>` variants that are not
 * assignable to a plain `Config` default type, so an explicit annotation
 * rejects an otherwise valid schema. The runtime contract (a schemastery
 * schema the loader renders) is what matters here; the interface above stays
 * the compile-time shape of the values this plugin reads.
 *
 * Imported from `@deepseek-ai/schemastery`, not the plain `schemastery`: only
 * the fork carries `.volatile()` (and the placement checks that go with it).
 */
export const Config = z.object({
  enabled: z.boolean().default(DEFAULT_CONFIG.enabled).description('总开关：关闭后隐藏输入框增强按钮并停用所有触发方式').volatile(),
  provider: z.string().description('覆盖模型路由的 provider（与「模型」必须成对填写；留空跟随当前会话模型）').volatile(),
  model: z.string().description('覆盖模型路由的 model（与「provider」必须成对填写；留空跟随当前会话模型）').volatile(),
  temperature: z.number().min(0).max(1).step(0.05).default(DEFAULT_CONFIG.temperature).description('采样温度；低温改写更忠实于原意').volatile(),
  reasoningEffort: z.union(['off', 'low', 'high', 'inherit']).default(DEFAULT_CONFIG.reasoningEffort).description('推理预算：改写是短而明确的任务，不需要深度思考，而模型自身的默认档往往很贵（同一句话：off 约 252 输出 token，high 约 2897）。off/low 最省；inherit 表示不传该字段、完全跟随模型的默认档').volatile(),
  maxOutputTokens: z.number().step(1).min(256).max(32768).default(DEFAULT_CONFIG.maxOutputTokens).description('单次增强的输出 token 上限').volatile(),
  maxInputChars: z.number().step(1).min(200).max(200000).default(DEFAULT_CONFIG.maxInputChars).description('输入字数上限；超限拒绝而不截断，避免改变原意').volatile(),
  timeoutMs: z.number().step(1).min(5000).max(600000).default(DEFAULT_CONFIG.timeoutMs).description('单次增强的超时（毫秒）').volatile(),
  promptStyle: z.union(['structured', 'concise']).default(DEFAULT_CONFIG.promptStyle).description('内置改写风格：structured（默认，六段结构化模板）或 concise（精简高密度：目标与验收标准必写，其余按需，减少角色/步骤套话）').volatile(),
  systemPrompt: z.string().role('textarea').default(DEFAULT_CONFIG.systemPrompt).description('系统提示词；留空使用内置增强策略').volatile(),
  strategyMode: z.union(['replace-default', 'extend-default']).default(DEFAULT_CONFIG.strategyMode).description('自定义系统提示词的组合方式：整体替换内置策略（默认；内置策略的不编造、只输出正文等硬性约束不会自动保留），或把自定义文本追加在内置策略之后（硬性约束继续生效）').volatile(),
  shortcut: z.string().default(DEFAULT_CONFIG.shortcut).description('触发快捷键（如 ctrl+alt+e；须包含 ctrl/alt/meta 中至少一个修饰键，shift 仅可作附加，纯字母/数字或 shift+字母会被忽略；留空禁用）').volatile(),
  maxConcurrent: z.number().step(1).min(1).max(16).default(DEFAULT_CONFIG.maxConcurrent).description('宿主侧并发上限：同时进行的增强调用数，超出的请求返回 429').volatile(),
  rateLimitPerMinute: z.number().step(1).min(1).max(600).default(DEFAULT_CONFIG.rateLimitPerMinute).description('每分钟增强次数上限（滑动窗口），超出返回 429').volatile(),
  streaming: z.boolean().default(DEFAULT_CONFIG.streaming).description('增量展示：模型边写边在面板显示（仅影响显示节奏，最终结果不变；宿主或网络不支持时自动回退为一次性返回）').volatile(),
  contextAware: z.boolean().default(DEFAULT_CONFIG.contextAware).description('上下文感知：读取当前会话近期对话，用于消解指代、补全省略与术语约束；无历史或历史不足时自动回退为单条增强，不臆造信息').volatile(),
  contextMaxMessages: z.number().step(1).min(0).max(50).default(DEFAULT_CONFIG.contextMaxMessages).description('上下文窗口（条数）：最多参考最近多少条 user/assistant 轮次；0 表示不参考').volatile(),
  contextMaxChars: z.number().step(1).min(0).max(100000).default(DEFAULT_CONFIG.contextMaxChars).description('上下文窗口（字数）：历史片段的字符预算，从最新一条向前装配；0 表示不参考').volatile(),
  trustedHosts: z.array(z.string()).default(DEFAULT_CONFIG.trustedHosts).description('仅用于 dsh <= 0.2.2 经反向代理/远程访问时额外放行的 Host 白名单（填裸 host 或 host:port，如 dsh.example.com、192.168.1.10:3080，勿带协议与路径；默认空，仅允许本机回环）。dsh >= 0.2.3 由宿主统一鉴权自动放行，无需填写。安全提示：旧版 dsh 插件路由无独立 token，请确保反向代理层已启用访问鉴权并透传原始 Host').volatile(),
})

/** Validated reasoning choices; `inherit` means "send no effort field at all". */
const REASONING_CHOICES: readonly ReasoningEffortChoice[] = ['off', 'low', 'high', 'inherit']

/**
 * Normalize a stored reasoning choice. Anything unrecognized — a section stored
 * before the field existed, or a hand-edited value — falls back to the shipped
 * default, which is the cheapest one; an unknown string must never reach the
 * adapter as an effort id it will reject.
 * @param value - untrusted stored value.
 * @returns the validated choice.
 */
function resolveReasoningEffort(value: unknown): ReasoningEffortChoice {
  return REASONING_CHOICES.find((choice) => choice === value) ?? DEFAULT_CONFIG.reasoningEffort
}

/**
 * Validate and normalize `trustedHosts`. Tolerates an absent field (sections
 * saved before this option existed degrade to `[]`, i.e. loopback-only), but
 * fails loud on non-array values or malformed entries so typos surface
 * immediately instead of silently 403ing or broadening trust.
 */
function resolveTrustedHosts(value: unknown): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) {
    throw new Error('prompt-enhance: trustedHosts 必须是字符串数组')
  }
  const seen = new Set<string>()
  const normalized: string[] = []
  for (const entry of value) {
    if (typeof entry !== 'string') {
      throw new Error('prompt-enhance: trustedHosts 每一项必须是字符串')
    }
    const host = normalizeTrustedHost(entry)
    if (!seen.has(host)) {
      seen.add(host)
      normalized.push(host)
    }
  }
  return normalized
}

/**
 * Validate and detach one resolved config. Unknown keys (leftovers from older
 * versions) are stripped — only the schema-known fields survive.
 *
 * Absent fields (`undefined`) fall back to `DEFAULT_CONFIG` — live reads from
 * `SettingsForms.describe()` return the raw section without filling schema
 * defaults, so a partial `cordis.patch.yml` (hand-edited or caught mid-write)
 * must not knock the plugin offline until restart. Present-but-invalid values
 * still throw loud at the boundary (invalid types, out-of-range numbers,
 * half-filled provider/model pairs, malformed `trustedHosts`).
 * @param config - untrusted resolved section (may be sparse).
 * @returns the validated config, unknown keys removed.
 * @throws Error describing the first violated invariant.
 */
export function resolveConfig(config: Partial<Config>): Config {
  if (config === null || typeof config !== 'object') throw new Error('prompt-enhance: configuration is required')
  const enabled = config.enabled === undefined ? DEFAULT_CONFIG.enabled : config.enabled
  if (typeof enabled !== 'boolean') throw new Error('prompt-enhance: enabled 必须是布尔值')
  const hasProvider = config.provider !== undefined && config.provider !== ''
  const hasModel = config.model !== undefined && config.model !== ''
  if (hasProvider !== hasModel) {
    throw new Error('prompt-enhance: provider 与 model 必须成对填写（要么都填，要么都留空以跟随当前会话模型）')
  }
  const provider = hasProvider ? (config.provider ?? '').trim() : config.provider
  const model = hasModel ? (config.model ?? '').trim() : config.model
  if ((hasProvider && provider === '') || (hasModel && model === '')) {
    throw new Error('prompt-enhance: provider/model 覆盖必须是非空字符串')
  }
  const temperature = config.temperature === undefined ? DEFAULT_CONFIG.temperature : config.temperature
  if (typeof temperature !== 'number' || !Number.isFinite(temperature) || temperature < 0 || temperature > 1) {
    throw new Error('prompt-enhance: temperature 必须是 0–1 之间的有限数字')
  }
  // Whitespace-only is "absent", not "set": the explicit pair is definitionally
  // non-empty, so a blank override strips away as `undefined` rather than
  // surviving as `''` and reading as "an override exists" downstream.
  const pairOrUndefined = (value: string | undefined): string | undefined => {
    if (value === undefined) return undefined
    const trimmed = value.trim()
    return trimmed === '' ? undefined : trimmed
  }
  const intInRange = (value: unknown, name: string, min: number, max: number, fallback: number): number => {
    if (value === undefined) return fallback
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
      throw new Error(`prompt-enhance: ${name} 必须是 ${min}–${max} 之间的整数`)
    }
    return value
  }
  return {
    enabled,
    provider: pairOrUndefined(provider),
    model: pairOrUndefined(model),
    temperature,
    // Absent (a section stored before this field existed) means the cheapest
    // shipped default; an unrecognized hand-edited value degrades the same way
    // rather than reaching the model call as a rejected effort id.
    reasoningEffort: resolveReasoningEffort(config.reasoningEffort),
    maxOutputTokens: intInRange(config.maxOutputTokens, 'maxOutputTokens', 256, 32768, DEFAULT_CONFIG.maxOutputTokens),
    maxInputChars: intInRange(config.maxInputChars, 'maxInputChars', 200, 200000, DEFAULT_CONFIG.maxInputChars),
    timeoutMs: intInRange(config.timeoutMs, 'timeoutMs', 5000, 600000, DEFAULT_CONFIG.timeoutMs),
    promptStyle: config.promptStyle === 'concise' ? 'concise' : DEFAULT_CONFIG.promptStyle,
    systemPrompt: typeof config.systemPrompt === 'string' ? config.systemPrompt : DEFAULT_CONFIG.systemPrompt,
    // Tolerate absent or hand-edited values: anything but the extend literal
    // means replace, so stored sections from earlier versions keep exactly
    // the behavior they were saved under.
    strategyMode: config.strategyMode === 'extend-default' ? 'extend-default' : 'replace-default',
    shortcut: config.shortcut === undefined
      ? DEFAULT_CONFIG.shortcut
      : (typeof config.shortcut === 'string' ? config.shortcut : ''),
    maxConcurrent: intInRange(config.maxConcurrent, 'maxConcurrent', 1, 16, DEFAULT_CONFIG.maxConcurrent),
    rateLimitPerMinute: intInRange(config.rateLimitPerMinute, 'rateLimitPerMinute', 1, 600, DEFAULT_CONFIG.rateLimitPerMinute),
    streaming: typeof config.streaming === 'boolean' ? config.streaming : DEFAULT_CONFIG.streaming,
    contextAware: typeof config.contextAware === 'boolean' ? config.contextAware : DEFAULT_CONFIG.contextAware,
    contextMaxMessages: intInRange(config.contextMaxMessages, 'contextMaxMessages', 0, 50, DEFAULT_CONFIG.contextMaxMessages),
    contextMaxChars: intInRange(config.contextMaxChars, 'contextMaxChars', 0, 100000, DEFAULT_CONFIG.contextMaxChars),
    trustedHosts: resolveTrustedHosts(config.trustedHosts),
  }
}

/**
 * The effective system prompt. An empty override always means the built-in
 * strategy. A non-empty override follows `strategyMode`: `replace-default`
 * swaps the built-in strategy out entirely (its hard rules are not retained),
 * while `extend-default` appends the custom text after the built-in strategy,
 * so those rules stay in force. Tolerates an absent field (older stored
 * sections predate the schema default).
 * @param config - the resolved config.
 * @param builtin - the built-in strategy prompt.
 * @returns the system prompt of the next call.
 */
export function effectiveSystemPrompt(config: Config, builtin: string): string {
  const custom = (config.systemPrompt ?? '').trim()
  if (custom === '') return builtin
  if (config.strategyMode === 'extend-default') {
    return `${builtin}\n\nOperator additions (follow them where they do not conflict with the rules above):\n${custom}`
  }
  return custom
}

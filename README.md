# dsh-prompt-enhance

[![CI](https://github.com/rongxingda/dsh-prompt-enhance/actions/workflows/ci.yml/badge.svg)](https://github.com/rongxingda/dsh-prompt-enhance/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/dsh-prompt-enhance)](https://www.npmjs.com/package/dsh-prompt-enhance)
[![license](https://img.shields.io/badge/license-Apache--2.0-blue)](./LICENSE)

**Prompt enhancement for the [DeepSeek Harness](https://github.com/deepseek-ai) web GUI** — one click turns a rough composer draft into a well-structured prompt: explicit role and goal, executable steps, output format, acceptance criteria, and edge cases. Your intent is never changed, nothing is fabricated, and the original draft is always preserved.

English | [简体中文](./README.zh-CN.md)

---

## Why

Good agent prompts state *who the model should be*, *what to deliver*, *in what format*, and *how success is judged*. Most drafts don't. This plugin adds a **WorkBuddy-style "enhance" affordance** to the dsh composer: it sends your draft through a low-temperature rewrite pass (via the harness's own LLM service), shows the result next to the original, and lets you apply, copy, or discard it. Undo is one click away, and every failure path leaves your draft exactly as you typed it.

## Features

| | |
|---|---|
| ✨ **Composer button** | A small button in the input box's tool row (next to the send button), always at hand |
| 🔀 **Preview panel** | Original vs. enhanced side by side, with model name and elapsed time |
| ↩️ **One-click undo** | After applying, a quiet bar above the composer restores the original draft |
| ⌨️ **Shortcut** | Default `Ctrl+Alt+E`, fully configurable, acts on the composer you are working in |
| 💬 **`/enhance` command** | Rewrite any text from the slash-command plane; the result never enters model history |
| 🧠 **Model routing** | Settings pair → current session model → harness default model, in that order |
| 🔑 **Zero credential setup** | Calls ride the harness LLM service; keys come from the harness credential store |
| ⚙️ **Live settings** | Every knob (model override, temperature, budgets, system prompt, shortcut) hot-applies from Settings → 插件配置 |
| 🛡️ **Draft safety** | Empty, over-length, images-only, and command-chip inputs are rejected locally; upstream failures are mapped to readable messages; the draft is never mutated on failure |

![The preview panel running in dsh web: original and enhanced prompt side by side with model info, fill-back and copy actions](https://raw.githubusercontent.com/rongxingda/dsh-prompt-enhance/main/docs/evidence-prompt-enhance-panel.png)

## How it works

```mermaid
flowchart LR
    A[Composer draft] --> B{Local guards<br/>empty / length / chips / busy}
    B -- pass --> C["POST /prompt-enhance/enhance<br/>(loopback-fenced host route)"]
    B -- reject --> P[Preview panel:<br/>readable error, draft untouched]
    C --> D["ctx.llm.stream<br/>rewrite with system strategy"]
    D --> E[Normalize:<br/>strip fences, trim, refuse empty]
    E --> F[Preview panel:<br/>original / enhanced]
    F -- Apply --> G["setDraft(enhanced)<br/>original pushed to undo stack"]
    F -- Cancel / Copy --> H[Draft untouched]
    G --> U[Undo bar: one click restores]
```

The plugin is one npm package with two halves, following the dsh plugin conventions:

- **Host half** (`exports "."`, Node): declares the `prompt-enhance` settings schema (schemastery, every field marked `.volatile()` — the host's `describe()` **drops any entry with no volatile field**, so that mark is both what makes the config page appear and the contract for "edits apply to the next request"; the plugin **re-reads it on every request** instead of caching the boot snapshot), registers the `POST /prompt-enhance/enhance` route on the shared webserver (loopback-fenced, body-capped), and the `/enhance` slash command. The model call goes through `ctx.llm.stream` with a normalized output pass — the same auxiliary-call discipline the harness applies to session titles: deadline + caller cancellation rechecked during and after the stream, terminal-finish validation, tool-call rejection.
- **Browser half** (`exports "./client"`): registers the enhance button into the `conversation.input.right` slot and the undo bar into `conversation.input.dock`, binds a live mirror of the settings namespace, and installs the global shortcut. All copy is localized (zh/en) through the harness locale system.

## Requirements

- `dsh >= 0.1.1-rc.2 < 0.5.0-0` — the range states what has actually been exercised, not an open-ended promise.
- Boot-verified on `0.1.1-rc.2`, `0.1.2-alpha.3`, `0.1.7-rc.2`, `0.2.0-rc.2`, `0.2.1-rc.2`, `0.2.1-rc.5`, and **`0.2.2-rc.5`**, and contract-/gate-verified against **`0.2.3-alpha.4`** and **`0.3.0-rc.4` / `0.3.0-rc.5`** (layer mounts, enhance route answers, client bundle builds; on alpha the plugin takes the newer `ctx.settings.installSection` registration path, and on `0.2.0-rc.2+` it passes the runtime's plugin-compatibility gate). `0.2.1-rc.5` was checked by diffing every `@deepseek-ai/dsh-*` package the plugin builds against: apart from `dsh-client-ui-conversation`, whose `lib/` gained a View-tabs More menu and a `whenDraftExists` option on draft initialization, the published trees are **byte-identical** to `0.2.1-rc.2`, and none of the additions touch a contract this plugin uses. On a temporary profile at `rc.5` the plugin composed into the loader tree, `/prompt-enhance/enhance` answered with a real model result, `/enhance-stream` emitted live SSE deltas, and the host's own schema dump showed the entry as `config100` with **every field carrying `x-cordis.volatile`** — 16 of 16 on that run, 17 of 17 once `reasoningEffort` landed — the exact condition `SettingsForms.describe()` checks before it renders a page. The `0.2.1-rc.2` check is a **real-host end-to-end smoke**: with the local build installed into a temporary profile, the enhance route returned a real model result; setting that profile's `maxInputChars` to `300` made a 400-character draft fail with `422 {count: 400, max: 300}`, and after editing the same profile to `20000` — **without restarting** — the identical draft went through, so a settings edit reaches the *next* request instead of staying at the boot-time snapshot. The `0.2.0-rc.2` checks include the **dsh desktop application** — the environment this plugin is normally used in. On a `0.2.x` runtime expect some *other* plugins to disappear from the UI: the gate skips any bundle whose `peerDependencies` pin an older `@deepseek-ai/dsh-*` range (observed: `dshmarket`, `dsh-find-plugin`, `dsh-better-sidebar`). The harness has broken several of the APIs this plugin touches: `@deepseek-ai/dsh-settings` changed its registration entry between the two early lines, from `0.1.5-rc.3` the settings service became `SettingsForms` (no synchronous `get`), and `0.2.x` **deleted the `installSettingsSection` / `settingsNamespace` exports outright**; `dsh-agent-default-model` moved the harness default model behind its own `ctx.agentDefaultModel.currentSelection()` service; and the browser-side settings mirror moved from `ctx.settingsScope` to `ctx.configForms`. The plugin probes every generation at runtime and adapts, no configuration needed.
- **`0.2.2-rc.5`** (npm `latest` from 2026-11-18) runs the 0.3.4 build **unchanged**: `typecheck` clean, 24 files / 256 cases green, and a rebuild reproduces the released `lib/` byte for byte — this line needed no version of its own. The plugin builds against 11 `@deepseek-ai/dsh-*` packages; diffing their `0.2.1-rc.5` and `0.2.2-rc.5` tarballs leaves `InputActions.setDraft(text: string)`, the `conversation.input.right` / `.dock` slots, the entire `dsh-settings` type tree, and `GenerateOptions` (`temperature`, `reasoningEffort`, `maxTokens`, `sessionId`) **unchanged** — what was added on this line is an `llm/models-updated` event and model-badge metadata the plugin never reads. The one contract that moved is `InputState.phase`, which gained `'sending'`; the button guard is `phase !== 'plain'`, so the new value **fails closed** instead of being mistaken for an idle composer. In a real host the layer mounted, `/prompt-enhance/enhance` returned a rewritten draft in 2.5 s, `/enhance-stream` emitted live deltas, and the schema dump showed the entry with **17 of 17 fields volatile** (listed as `config125` on that build — the `$defs` index is generated per build and is evidence, not a stable name). Two harness behaviours changed around the composer and are worth knowing: the draft is cleared only once the host acknowledges the message and the composer stays read-only while sending, and attachments now upload as soon as they enter the composer — the plugin already declines to enhance while any attachment is present.
- **`0.3.0-rc.4` / `0.3.0-rc.5`** (current npm `latest` / `next`): the build and test gates now compile and run against `@deepseek-ai/dsh-*@^0.3.0-rc.4` (`0.3.0-rc.5`), `@deepseek-ai/cordis@^4.2.1`, `@deepseek-ai/schemastery@3.20.1`, and **React 19.3** (`@types/react` `~19.3.0`, matching the client runtime move from React 18 to React 19 in `0.2.3-alpha.2`). `@deepseek-ai/dsh-client-ui-slots` type imports target the `/client` entry, `@deepseek-ai/dsh-session-store` replaces `@deepseek-ai/dsh-session` in devDependencies, and `lib/` rebuilds with **19 of 19 fields volatile** (including `promptStyle`), stamps `purpose: 'prompt-enhance'` on every `ctx.llm.stream` call, and tolerates sparse live config sections by falling back absent fields to `DEFAULT_CONFIG`.
- **`0.4.0-rc.1`** (current npm `next`, up from `0.4.0-alpha.1`): build and test gates now compile and run against `@deepseek-ai/dsh-*@^0.4.0-rc.1`, `@deepseek-ai/cordis@^4.3.0`, `@deepseek-ai/schemastery@^3.18.5 || ^3.20.2-alpha.3` (resolved to `3.21.0`), and **React 19.3**. Diffing all 15 `@deepseek-ai/*` packages between `0.4.0-alpha.1` and `0.4.0-rc.1` shows 9 packages byte-identical in `.d.ts` (including `dsh-settings`, `dsh-host-webserver`, `dsh-session-store`, `dsh-app-boot`, `dsh-client-ui-slots`, and `schemastery`), and only additive / internal refactors in the remaining 6 (`dsh-client-ui-conversation`, `dsh-llm`, `dsh-commands`, `dsh-typert-protocol`, `dsh-client-locale`, `cordis`). Runtime contracts (`conversation.input.right` / `.dock`, `resolveDraftInput`, `restoreCommand`, `InputState.phase`, `PeerScope`, `LlmRequestPurposeMap`, `MessageSourceMap`, `evaluatePluginCompatibility`, `readPluginMeta`) remain intact, and `lib/` rebuilds byte-identically with 25 files / 292 cases green.
- The ceiling covers the whole `0.4.x` line (including its prereleases), while `< 0.5.0-0` excludes untested `0.5.x` releases and prereleases alike. Top-level `engines.dsh` **is enforced** by `@deepseek-ai/dsh-app-boot`: the host's boot preflight marks a mismatched entry `disabled = true`, and only an explicit exemption / `--accept-risk` gets past the refusal. A wrong range means the plugin does not load — not that it loads with a warning.
- Node `^22.19.0 || >=24.0.0` (for building from source)
- Browser peers `react` / `react-dom` (`^18.2.0 || ^19.0.0`, covering React 18 on `dsh <= 0.2.2` and React 19 on `dsh >= 0.2.3-alpha.2`) come from the web shell's module registry. The host-half module `@deepseek-ai/dsh-llm` is a **runtime module supplied by the dsh host and is not installed from npm** (the `lib/` bundles keep every package import external), so it is declared as an *optional* peer: an install that does not provide it produces no warning, and the plugin reports a normal error at enhance time rather than failing to load.

| | |
|---|---|
| dsh | `>= 0.1.1-rc.2 < 0.5.0-0` |
| Node | `^22.19.0 \|\| >=24.0.0` |
| Plugin | `0.4.x` |

## Install

From npm (recommended):

```bash
dsh plugin --profile web add dsh-prompt-enhance
# restart dsh web
```

From GitHub (the built `lib/` is committed, so no local build happens):

```bash
dsh plugin --profile web add github:rongxingda/dsh-prompt-enhance
```

From a local checkout (for development — changes rebuild + restart take effect):

```bash
git clone https://github.com/rongxingda/dsh-prompt-enhance.git
cd dsh-prompt-enhance && npm install && npm run build
dsh plugin --profile web add link:C:\path\to\dsh-prompt-enhance
```

Uninstall:

```bash
dsh plugin --profile web remove dsh-prompt-enhance
# check the profile's package.json `dsh.profile.bundles` array for a leftover
# "dsh-prompt-enhance" row and remove it if present, then restart dsh web
```

## Usage

**Composer button / shortcut** — type (or leave) a draft, hit ✨ or `Ctrl+Alt+E`:

1. Local guards run first: empty drafts, over-length drafts (never auto-truncated — that would change your meaning) and images-only drafts are refused with a clear message. A **file-reference** chip in the draft is refused too (filling back would destroy it); a **command** chip at the start (e.g. `/计划`) is not — only the text after the token is enhanced, and the token is kept in front of the result.
2. The preview panel opens with a cancellable spinner. Your draft stays untouched — the hint says so.
3. The result phase shows both texts side by side. **Apply** fills the enhanced text back and raises the undo bar; **Copy** puts it on the clipboard; **Cancel** (or `Esc`, or clicking the overlay) discards everything.
4. The undo bar sits above the composer: one click restores the original. If you keep typing after applying, the bar quietly retires itself so stale text can never overwrite newer edits. Undo entries live **only in the current page's memory** (up to 3 per session) — a page reload, a web restart, or a session switch clears them.

**`/enhance <text>`** — rewrite any text from the slash menu. The result renders in the command plane (copyable) and never enters the conversation history or the model's context. To enhance the *composer draft itself*, use the button or shortcut — the draft lives in the browser. Cancelling a running `/enhance` follows the harness command plane; if the client offers no cancel affordance, the call simply runs to completion or times out.

**Language consistency**: the strategy instructs the model to mirror the input language (Chinese in → Chinese out). This is a best-effort instruction, not a hard guarantee.

## Configuration

Everything lives in the `prompt-enhance` settings namespace, edited from the web GUI's **Settings → 插件配置** page. Changes apply to the very next call — no restart. Every enhancement is one billable LLM call: `reasoningEffort` and `maxOutputTokens` bound how many tokens it spends, and the host-side concurrency/rate caps bound how often calls can be made.

| Field | Default | Description |
|---|---|---|
| `enabled` | `true` | Master switch; off hides the button and disables every trigger |
| `provider` + `model` | empty | Explicit route override; must be filled as a **pair** (or both empty to follow the current session model) |
| `temperature` | `0.3` | Low temperature keeps the rewrite faithful to the original |
| `reasoningEffort` | `off` | Reasoning budget sent with the call: `off` / `low` / `high` / `inherit` (omit the field and follow the model's own default). A rewrite is a short, well-specified task, so the model's default budget is pure waste — measured on one and the same draft: `high` spent **2897** output tokens where `off` spent **252**, an 11× difference for the same rewrite. Models that declare no reasoning capability are handled: the harness rejects an explicit effort with `UNSUPPORTED_REASONING_EFFORT`, and the call is retried once with the field omitted, so this setting never breaks such a route |
| `maxOutputTokens` | `8192` | Output token budget of one enhancement call |
| `maxInputChars` | `12000` | Input character cap (counted in Unicode code points — an emoji is one character); over-limit drafts are **rejected, never truncated** |
| `timeoutMs` | `60000` | End-to-end deadline of one call |
| `promptStyle` | `structured` | Built-in rewrite preset used when `systemPrompt` is empty (or in `extend-default` mode): `structured` (default six-part template: role, context, steps, format, acceptance criteria, boundaries) or `concise` (high-density: goal & deliverable + acceptance criteria required; role, context, steps, format, and boundaries added only on demand) |
| `systemPrompt` | built-in strategy | Custom strategy text; how it combines with the built-in strategy is set by `strategyMode` |
| `strategyMode` | `replace-default` | How a custom strategy combines with the built-in one: `replace-default` **swaps it out entirely** (backward compatible, but the built-in hard rules — preserve intent, never fabricate, body-only output, language mirroring — are not retained and must be carried into your own text); `extend-default` **appends your text after the built-in strategy**, keeping those rules in force |
| `shortcut` | `ctrl+alt+e` | Global shortcut spec (at least one modifier + one alphanumeric/function key — bare keys are ignored so normal typing can never be swallowed); empty disables it |
| `maxConcurrent` | `2` | Concurrency cap **within a single host process**; extra requests answer `429` (`concurrency-limit`). The browser UI admits exactly one in-flight request (a single preview panel), so this cap mainly protects the `/enhance` command plane and multi-client callers |
| `rateLimitPerMinute` | `10` | Sliding-window rate cap per minute, **within a single host process**, counting **successful calls only** — failures (timeout / upstream error / cancellation) never consume the window, so a run of failures cannot rate-limit you out; extra requests answer `429` (`rate-limit`) with a `Retry-After` in seconds |
| `streaming` | `true` | Show the model's output as it streams instead of waiting for the whole rewrite — **display-only**, the final text is still the normalized full result, and the client transparently falls back to the one-shot JSON route when the host or network does not support `text/event-stream` |
| `contextAware` | `true` | Read the current conversation's recent history and use it to ground the rewrite (resolve pronouns, fill in stated constraints, mirror the established stack and terminology). With no session, no history, or this switch off, the call degrades to the original single-prompt enhancement — context is an optimization, never a prerequisite. **Privacy:** the assembled history snippet is sent to the configured LLM alongside the draft — if the conversation contains secrets, tokens, or other sensitive content, switch `contextAware` off (or scope the conversation before enhancing). |
| `contextMaxMessages` | `8` | Context window breadth — how many recent `user`/`assistant` turns may ground the rewrite; `0` admits none |
| `contextMaxChars` | `4000` | Context window depth — character budget of the assembled history snippet, spent newest-first so the most recent turns win when the budget is tight; `0` admits none |
| `trustedHosts` | `[]` | **Legacy-host opt-in (`dsh <= 0.2.2`)** — extra bare `host` or `host:port` authorities (e.g. `dsh.example.com`, `192.168.1.10:3080`; no scheme, path, wildcard, or loopback literal) admitted when accessing `dsh web` through a reverse proxy or over a LAN. On **`dsh >= 0.2.3`**, leave this empty: the host webserver authenticates requests (including host `--trusted-host` and owner token/cookie) and passes a verified `peer` directly. **Security note:** legacy `dsh <= 0.2.2` plugin routes carry no route-level auth token, so only add hosts behind an authenticated proxy that forwards the original `Host` header |
| `provider` + `model` values | — | Match the harness settings: each key under `llm-pi-ai.providers` (e.g. `zhipu`, `muyuu`) is a provider and each `models[].id` under it (e.g. `glm-5.3-flash`) is a model. Example pair: `provider: zhipu` + `model: glm-5.3-flash` |

**Model routing precedence:** explicit settings pair → the route recorded in the current session's request header → the harness-wide default model (`agent-default-model`). If none of them names a route (e.g. a fresh session with no default model), the plugin fails with an actionable message instead of guessing.

## The built-in enhancement strategy

The default system prompt instructs the model to be a prompt-rewriting expert and to apply what the draft actually needs:

1. **Role and goal** — state who the assistant acts as and what the deliverable is.
2. **Context and constraints** — add only what the draft implies; never invent facts, data, names, or requirements.
3. **Steps** — break vague or multi-part requests into numbered, executable steps.
4. **Output format** — specify structure, language, length, and style where implied.
5. **Acceptance criteria** — state how to recognize a correct result.
6. **Boundary conditions** — list edge cases and what to do when information is missing.

Hard rules: preserve intent exactly (never remove, alter, or contradict user information); never fabricate — insert an explicit placeholder like `(待补充：…)` / `(TBD: …)` for unknown details; keep the scope unchanged; output **only** the rewritten body (no explanations, fences, or pleasantries); mirror the input language; stay within roughly 1–3× the original length; lightly polish already-well-formed prompts instead of inflating them.

Set `systemPrompt` in the settings to use your own strategy; `strategyMode` decides how it combines. The default `replace-default` is a **complete replacement** — the built-in safety constraints (preserve intent, never fabricate, body-only output, mirror the input language, treat the framed draft as data) are not retained automatically, so your own strategy must include them. Switching to `extend-default` appends your text after the built-in strategy instead, keeping those rules in force.

## Error handling & edge cases

| Case | Behavior |
|---|---|
| Empty / whitespace / invisible-only draft | Local refusal: "input box is empty" |
| Draft over `maxInputChars` | Rejected locally and at the route with exact counts; **no auto-truncation** |
| Images attached but no text | Refused: text-only feature |
| Command chip at the start of the draft (e.g. `/计划`) | Supported: the token stays out of the rewrite and is put back in front of the result **as a chip, on apply and on undo**; a command with no text after it is refused with its own message |
| File-reference chips in the draft | Refused: fill-back would destroy the chips |
| Submitting / busy phase or a request already in flight | Refused with "try again in a moment" |
| Per-minute cap exceeded | `429` (`rate-limit`) with a `Retry-After` in seconds; the host message names the exact wait. The window counts successful calls only — failures do not consume it |
| Concurrency cap full | `429` (`concurrency-limit`), no `Retry-After` — a slot frees whenever an in-flight call settles |
| 3 consecutive failed enhancements | Failure breaker: `429` (`cooldown`) with a 30 s pause and `Retry-After`, so a wrong API key / provider cannot be hammered by a retry loop; caller cancellations do not count, and any success resets the streak |
| Upstream model failure | Stable codes mapped to readable hints: `AUTH` → check API key, `RATE_LIMIT` → retry later, `QUOTA_EXCEEDED` → check balance, `CONTEXT_WINDOW_EXCEEDED` → shorten input, `NO_ADAPTER`/unconfigured → configure a model |
| Output reaches `maxOutputTokens` | Refused with a hint to raise the cap or shorten the draft |
| Route's model declares no reasoning capability | The `UNSUPPORTED_REASONING_EFFORT` refusal is not shown: the effort is dropped and the call retried once. `reasoningEffort: inherit` never sends the field, so it never hits this path |
| Model returns empty / fence-wrapped / tool-call output | Normalized (fences stripped) or refused; retryable |
| Timeout | `504`-mapped message with the configured seconds; retryable |
| Browser tab closed mid-flight | The host route detects the disconnect and aborts the model call |
| Session switch | Panel state, undo stack, and shortcut targeting are per-session; switching closes the panel and clears its undo entries |

Every failure surfaces inside the plugin's own panel; the composer draft is never modified by a failed call, so manual input continues undisturbed.

## Error codes & localization

The host route answers structured errors of the shape `{ code, message?, params? }`: the browser renders its localized primary line from `code` + `params` using the current language dictionary, and `message` — when present — is an optional diagnostic detail (the provider's raw failure text, a config error) shown verbatim beneath the primary line. The `/enhance` command plane has no locale dictionary; a host-side renderer of the same errors produces the Chinese text directly.

| Error code | HTTP status | Browser primary copy (dictionary key) | Params |
|---|---|---|---|
| `rejected` | 403 / 413 / 415 / 422 | generic `error.rejected`; with `{ count, max }` it reuses `error.tooLong` | over-length input: `{ count, max }` |
| `rate-limit` | 429 | `error.rateLimit` | `{ limit, retryAfterSeconds }` |
| `concurrency-limit` | 429 | `error.concurrencyLimit` | `{ max }` |
| `cooldown` | 429 | `error.cooldown` | `{ retryAfterSeconds, failures }` |
| `timeout` | 504 | `error.timeout` | `{ seconds }` |
| `unconfigured` | 409 | `error.unconfigured` | — |
| `upstream` | 502 | generic `error.upstream`; with `reason` it uses `error.upstream.{reason}` (`auth` / `invalidCredential` / `rateLimit` / `quota` / `empty` / `contextWindow` / `toolCall` / `maxTokens`) | `{ reason }` |
| `internal` | 500 / 502 | `error.internal` | — |

## Troubleshooting

**Button missing / shortcut dead**
Settings → 插件配置 → `prompt-enhance` section: is `enabled` true? Is the plugin installed (`dsh plugin --profile web list`) and `dsh web` restarted? Any apply error in the browser console?

**"No model resolved for the enhancement"**
Routing follows settings pair → session model → harness default; if all three are empty there is nothing to call. Pair `provider`/`model` in the settings, or send a message in the current session first so it carries a model route. Check the `agent-default-model` settings section.

**Authentication failures**
The `message` detail line carries the concrete cause (e.g. 401). Check the provider's API key in the harness credential store; quota/balance problems surface as the `quota` hint.

**Paused (429 `cooldown`) after a run of failures**
That is the failure breaker, not the rate limit: after 3 consecutive failed calls (timeout / upstream error) the route pauses for 30 s so a misconfigured route does not keep hammering the provider. Check the API key and provider/model settings using the detail line in the panel, then retry after the advertised wait. The per-minute `rate-limit` window counts successes only; if you hit `rate-limit` without failures, check whether several profiles/processes are mounted (each counts independently and stacks up) or whether `rateLimitPerMinute` is set too low.

**Poor rewrites (fabrication, dropped requirements, broken formatting)**
With `strategyMode` set to `replace-default`, a custom `systemPrompt` replaces the built-in strategy entirely — its hard rules (never fabricate, body-only output, mirror the input language) are not retained automatically; carry them into your own text or switch to `extend-default`.

**Behavior changed after upgrading**
Since 0.1.6 the host no longer sends Chinese primary-line copy: the browser localizes errors by code (`message` is now only a diagnostic detail), and the `rate-limit` window counts successful calls only. No configuration change needed.

## Security model

The enhance route is served by your own dsh host and is **loopback-only by default**, with two explicit remote-access paths depending on your host generation:

- **Host-authenticated admission (`dsh >= 0.2.3`)** — newer hosts run `webserver/authorize` on every registered route by default (`auth: 'required'`), verifying host `--trusted-host` / `Host` / `Origin` / `Sec-Fetch-Site` plus the owner session token/cookie (or remote-relay peer auth) before dispatching and passing a live `peer` scope to the handler. When a `peer` carrying a `principal` identity is present, the plugin trusts that admission directly (any other third-argument shape falls back to the plugin's own fence) — remote/mobile access works out of the box with no extra plugin config, while `enabled`, method, `Content-Type`, body cap, concurrency, and rate-limit guards remain in force.
- **Socket fence (default on `dsh <= 0.2.2`)** — when no host `peer` is passed and `trustedHosts` is empty, requests from non-loopback addresses are refused (`127.0.0.1` / `::1` only). Note this means *any local process* can call the route on legacy hosts; it carries no user authentication.
- **Host allowlist & DNS-rebinding defense** — on the default loopback path, the route validates `Host` against `localhost` / `127.0.0.1` / `[::1]` and refuses `Sec-Fetch-Site: cross-site`. Responses are `cache-control: no-store`.
- **Abuse caps** — an `Origin` gate refuses browser calls from non-local pages, and from pages served by *any other* local port (the origin's port must equal the port the request was addressed to, so a dev tool on `localhost:4000` cannot spend your model quota); the route enforces a concurrency cap (`maxConcurrent`, default 2) and a per-minute rate limit (`rateLimitPerMinute`, default 10), answering `429` beyond either. Both counters live **in a single host process's memory**: multiple processes, a cluster, or several profiles mounting the plugin each count independently, so the global cap would be exceeded — this plugin supports single-process deployments only and ships no shared rate-limit store.
- **Proxy headers & opt-in `trustedHosts` (`dsh <= 0.2.2`)** — requests carrying `X-Forwarded-For` / `Forwarded` headers are refused by default. If you run an older host (`<= 0.2.2`) behind a reverse proxy or remote relay, you can explicitly list its external `host` or `host:port` in `trustedHosts` (empty by default). Along this opt-in path, `Host` must match an allowlisted authority, `Sec-Fetch-Site: cross-site` is refused, and any browser `Origin` must match `Host` verbatim (exact authority under its scheme). Because `<= 0.2.2` hosts do not attach route-level auth tokens, **always enforce authentication at your reverse proxy/relay** and configure it to forward the original `Host` header (e.g. `proxy_set_header Host $http_host;` in Nginx). Prefer upgrading to `dsh >= 0.2.3` where host-level auth covers the route natively.
- **Request-level timeouts are the host's and Node's job** — the plugin bounds the body size (including a Content-Length fast reject) and the per-call `timeoutMs`; connection-level timeouts (headers / request timeout / keep-alive) are server-level settings on the shared `http.Server` that a prefix route must not touch, so they fall to the host and Node's defaults (60 s headers / 300 s request).
- **Prompt-injection boundary** — the draft is framed between `<raw_prompt>` tags, literal framing tags inside the draft (including whitespace-padded spellings) are neutralized, and the strategy prompt treats the framed text as pure data. This lowers the risk of simple tag-escape; prompt-based boundaries are best-effort, not a guarantee. Enhancements run with your own credentials and the result is only ever shown back to you.
- **Conversation-context data sharing** — when `contextAware` is on (default), the plugin assembles the recent `user`/`assistant` history of the current session (capped by `contextMaxMessages` / `contextMaxChars`) and sends it to the configured LLM alongside the draft. That history may carry secrets the user typed earlier in the session — API keys, tokens, internal hostnames, customer names — which the LLM provider will see verbatim. Treat the switch as the privacy boundary: turn it off (or end the session and start a fresh one before enhancing) when the conversation should not leave the machine. The hard rules on context use in the strategy prompt forbid introducing facts the raw prompt does not support, but they cannot un-share what has already been sent.

## Architecture

```
src/
├── index.ts            host apply(): settings section + route + command
├── config.ts           schemastery schema + resolution (paired route validation)
├── prompts.ts          built-in strategy system prompt + <raw_prompt> framing
├── enhancer.ts         the ctx.llm auxiliary call (route resolution, deadline
│                       racing, finish validation, structured errors + host render)
├── enhance-routes.ts   POST /prompt-enhance/enhance + /enhance-stream (loopback
│                       fence, body cap, admission gate)
├── enhance-command.ts  /enhance slash command (host command registry)
├── orchestrate.ts      shared route resolution + context assembly for both entries
├── context.ts          bounded, neutralized <conversation_context> snippet
├── loopback.ts         127.0.0.1/::1 fence for the route
├── http.ts             bounded JSON body reader / writer
├── sse.ts              backpressure-aware SSE frame writer
├── shared/             wire protocol types, input checks, output normalization
│                       (imported by both halves)
└── client/             browser half
    ├── index.tsx       slots registration + settings mirror + shortcut listener
    ├── EnhanceButton   conversation.input.right entry: guards + call orchestration
    ├── ResultPanel     overlay panel: compare / apply / copy / cancel / retry
    ├── UndoBar         conversation.input.dock entry: restore affordance
    ├── ui-state.ts     external store shared by components (panel, undo, sessions)
    ├── enhance-client  fetch client with abort + typed errors (SSE + one-shot)
    ├── undo-stack.ts   per-session LIFO (depth 3, global cap 60, LRU eviction)
    ├── session-key.ts  per-composer UI key (host sessionId, else stable fallback)
    ├── shortcut.ts     pure combo parsing / matching
    ├── settings.ts     client mirror of the settings namespace
    ├── locales.ts      zh + en dictionaries (harness locale namespace)
    └── styles.ts       self-injected stylesheet (dsh-pe- prefixed classes)
```

Build outputs: `lib/index.js` (host half, ESM, package imports kept external) and `lib/client.js` (browser half bundled to CJS inside the `window.__ModuleLoader__.load({ id, factory })` envelope the dsh web shell expects). Both are committed so GitHub installs need no build step; CI fails if `lib/` drifts from `src/`.

## Development

Daily debug loop (link install + watch): install once via `dsh plugin --profile web add link:...`, run `npm run watch`, and restart `dsh web` after host-half changes — see [CONTRIBUTING.md](./CONTRIBUTING.md).

```bash
npm install
npm run typecheck     # tsc --noEmit
npm test              # unit + real-http + component suites
npm run build         # typecheck + both halves
npm run watch         # esbuild watch for both halves
```

**Test coverage:** input validation, output normalization, the enhancer against stubbed `ctx.llm` streams, a real-`node:http` route suite (loopback Host fence, disconnect abort, error envelopes), the loopback/Host fence units, prompt framing, config resolution, the undo stack, shortcut parsing, client settings, and React component tests locking the enhance → apply → undo flow (guards, stale marking, diverged-draft undo semantics).

**Release process (maintainers):**

```bash
npm version patch   # or minor / major — bumps package.json and tags
npm run build       # make lib/ match src/
git push --follow-tags
npm publish         # with 2FA OTP, or a granular token with "bypass 2FA" checked
```

CI runs typecheck + tests + build on every push/PR and rejects merges where `lib/` differs from the committed build.

## FAQ

**Why is my draft rejected when it contains `@references`? What about a leading `/command`?**
File-reference chips are still refused: the fill-back cannot rebuild them, so remove them, enhance, then re-insert. A leading command chip (e.g. `/plan`) is supported since 0.3.5: only the body after it is rewritten, and both apply and undo rebuild the chip.

**Why isn't over-length input auto-truncated?**
Truncation silently changes your meaning — the plugin refuses and shows the exact counts instead.

**Can I pin a specific model?**
Fill `provider` and `model` **as a pair** in the settings (e.g. your harness-configured provider route). Leave both empty to follow the current session's model.

**Where does my draft go?**
Browser → your own dsh host over a loopback-only route → the harness LLM service → the configured model provider. Nothing is sent anywhere else, and the enhancement never enters the session's model history.

**Does it work with the official DeepSeek route?**
Yes — it rides `ctx.llm`, so any provider the harness serves (DeepSeek official, OpenAI-compatible gateways) works.

## Manual smoke checklist

After installing and restarting `dsh web`:

1. Settings → 插件配置 shows the `prompt-enhance` section.
2. The ✨ button sits next to the send button; `Ctrl+Alt+E` triggers the same flow.
3. Empty input → refusal panel; a valid draft → preview with model info; Apply fills back; Undo restores; Copy works.
4. `/enhance <text>` renders a copyable result without touching model history.
5. All three model routes work: pinned settings pair, a session's model, and the harness default.

## Acknowledgments

Plugin structure, the loopback fence, and the settings-section pattern follow the conventions established by the dsh plugin family — in particular [`@linxin666/dsh-tool-describe-image`](https://www.npmjs.com/package/@linxin666/dsh-tool-describe-image).

## License

[Apache-2.0](./LICENSE)

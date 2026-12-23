/**
 * The POST /prompt-enhance/enhance host route: the browser half's single
 * seam. Loopback-fenced, body-capped, per-request config re-read (settings
 * changes land on the very next call), route resolved by precedence
 * (settings pair → session request header → harness default model).
 * @module dsh-prompt-enhance/enhance-routes
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import { ENHANCE_ENDPOINT, ENHANCE_PREFIX, ENHANCE_STREAM_ENDPOINT } from './shared/protocol'
import { createStreamNormalizer } from './shared/stream-text'
import { createSseWriter } from './sse'
import { checkInputText } from './shared/validate'
import { type Config } from './config'
import { toEnhanceError } from './enhancer'
import { runEnhance, sessionRouteOf } from './orchestrate'
import { isTrustedRequest } from './loopback'
import { readBoundedJson, writeJson, endResponse } from './http'

/** Envelope slack over the UTF-8 text cap: JSON quoting can inflate ~2-6x in the worst case. */
const bodyCapOf = (maxInputChars: number): number => maxInputChars * 6 + 4096

/**
 * Consecutive FAILED calls that trip the cool-down, and how long it lasts.
 *
 * The sliding window below counts successful calls only, so a run of timeouts
 * never burns the user's quota (see the gate note in serveEnhance). That
 * leaves one hole: a deterministic upstream failure — a wrong API key, a
 * mistyped provider, a model the account cannot reach — fails in
 * milliseconds, and a retry loop against such a failure is bounded only by
 * the concurrency cap, i.e. barely at all. Three consecutive failures are
 * enough to tell "the model is flaky" from "this route cannot work", so the
 * route pauses instead of hammering the provider.
 */
const FAILURE_STREAK_LIMIT = 3
const FAILURE_COOLDOWN_MS = 30_000

/** Per-mount admission state: sliding-window rate stamps, active-call count, failure breaker. */
interface AdmissionGate {
  stamps: number[]
  active: number
  /** Consecutive failed calls since the last success. */
  failures: number
  /** Epoch millis until which every call is refused with `cooldown`. */
  cooldownUntil: number
}

/**
 * Whether the host webserver already admitted the request through its own
 * authentication pipeline. `dsh >= 0.2.3` runs `webserver/authorize` (host
 * `--trusted-host` / Origin / Sec-Fetch-Site plus owner token/cookie) before
 * dispatching to a route handler and passes a live `PeerScope` object as the
 * third argument. Older hosts (`<= 0.2.2`) invoke `handler(req, res)` with two
 * arguments, leaving `peer` undefined so the plugin's own fence stays in force.
 *
 * Any object is NOT enough: a future host passing some other third argument
 * (route metadata, an options bag) must not silently disable the fence. Only
 * a value carrying the `PeerScope` identity — a `principal` with a string
 * `kind` — counts; anything else falls back to the plugin's own check.
 */
function isHostAuthenticated(peer: unknown): boolean {
  if (peer === undefined || peer === null || typeof peer !== 'object') return false
  const principal = (peer as { principal?: unknown }).principal
  if (principal === undefined || principal === null || typeof principal !== 'object') return false
  return typeof (principal as { kind?: unknown }).kind === 'string'
}

/**
 * Serve one enhance POST against the request envelope.
 * @param ctx - registrant context (llm, optional sessions/settings).
 * @param readConfig - per-request config reader.
 * @param gate - per-mount admission state.
 * @param pathname - the request path, already parsed by the prefix handler.
 * @param req - the incoming request.
 * @param res - the outgoing response.
 * @param stream - whether to answer with an SSE stream of incremental frames
 *   instead of one JSON envelope. Both modes share the whole admission path;
 *   only the response shape differs.
 * @param peer - host-authenticated peer scope on `dsh >= 0.2.3`, or `undefined`
 *   on older hosts that perform no route-level authentication.
 */
async function serveEnhance(ctx: Context, readConfig: () => Config, gate: AdmissionGate, pathname: string, req: IncomingMessage, res: ServerResponse, stream: boolean, peer?: unknown): Promise<void> {
  let cachedConfig: Config | undefined
  const getConfig = (): Config => {
    if (cachedConfig === undefined) cachedConfig = readConfig()
    return cachedConfig
  }
  if (!isHostAuthenticated(peer)) {
    let trusted = isTrustedRequest(req)
    let hasAllowlist = false
    if (!trusted) {
      let trustedHosts: readonly string[] = []
      try {
        trustedHosts = getConfig().trustedHosts
      } catch {
        // An invalid section must fail closed (403) for untrusted callers
        // rather than leaking config diagnostics before the fence.
        trustedHosts = []
      }
      hasAllowlist = trustedHosts.length > 0
      if (hasAllowlist) trusted = isTrustedRequest(req, trustedHosts)
    }
    if (!trusted) {
      writeJson(res, 403, {
        ok: false,
        // `rejected`, not `internal`: the caller was refused by policy, which
        // is not a plugin fault and must not render as an internal error.
        error: { code: 'rejected', message: hasAllowlist ? 'forbidden: untrusted host' : 'forbidden: loopback-only' },
      })
      return
    }
  }
  // One route, two exact endpoints (one-shot JSON / incremental SSE):
  // anything else under the prefix is unknown.
  if (pathname !== ENHANCE_ENDPOINT && pathname !== ENHANCE_STREAM_ENDPOINT) {
    writeJson(res, 404, { ok: false, error: { code: 'internal', message: 'not found' } })
    return
  }
  if (req.method !== 'POST') {
    writeJson(res, 405, { ok: false, error: { code: 'internal', message: 'only POST is allowed' } })
    return
  }
  const contentType = req.headers['content-type']
  if (contentType !== undefined && !String(contentType).toLowerCase().startsWith('application/json')) {
    writeJson(res, 415, { ok: false, error: { code: 'rejected', message: '仅支持 application/json 请求体。' } })
    return
  }
  let config: Config
  try {
    config = getConfig()
  } catch (error) {
    // resolveConfig fails loud on an invalid section — surface it instead of
    // letting the rejection escape the handler.
    writeJson(res, 500, { ok: false, error: { code: 'internal', message: `prompt-enhance 配置无效：${error instanceof Error ? error.message : String(error)}` } })
    return
  }
  // Fail before reading the body when the plugin is switched off.
  if (!config.enabled) {
    writeJson(res, 403, { ok: false, error: { code: 'rejected', message: '提示词增强已在设置中关闭。' } })
    return
  }
  // Fast reject on a declared body that already exceeds the cap: refuse before
  // reading a single byte. The streamed cap inside readBoundedJson stays as the
  // backstop for chunked bodies, which carry no Content-Length at all. A caller
  // that declares megabytes and dribbles them (or never sends them) must not
  // hold the connection open, so the socket is destroyed once the 413 lands.
  const cap = bodyCapOf(config.maxInputChars)
  const declaredLength = Number(req.headers['content-length'])
  if (Number.isFinite(declaredLength) && declaredLength > cap) {
    // `connection: close` instead of destroying the socket: the 413 still has
    // to reach the caller, and a blunt destroy also kills whatever else rides
    // this keep-alive connection. Declaring the connection non-reusable lets
    // Node discard the unread body and close on its own schedule.
    res.setHeader('connection', 'close')
    writeJson(res, 413, { ok: false, error: { code: 'rejected', message: '请求体超过大小上限。' } })
    return
  }
  let body: unknown
  try {
    body = await readBoundedJson(req, cap)
  } catch (error) {
    const tooLarge = error instanceof Error && error.message === 'body too large'
    writeJson(res, tooLarge ? 413 : 422, {
      ok: false,
      error: { code: 'rejected', message: tooLarge ? '请求体超过大小上限。' : '请求体不是有效的 JSON。' },
    })
    return
  }
  const record = body as { sessionId?: unknown; text?: unknown } | null
  if (record === null || typeof record !== 'object' || typeof record.text !== 'string') {
    writeJson(res, 422, { ok: false, error: { code: 'rejected', message: '请求体必须是 { sessionId?, text } JSON。' } })
    return
  }
  const sessionId = typeof record.sessionId === 'string' && record.sessionId !== '' ? record.sessionId : undefined
  const check = checkInputText(record.text, config.maxInputChars)
  if (!check.ok) {
    // The over-length case carries structured counts so the client renders
    // its localized too-long message (matching the client-side guard);
    // empty text (server-side only — the client guards it first) stays generic.
    writeJson(res, 422, {
      ok: false,
      error: check.code === 'too-long'
        ? { code: 'rejected', params: { count: check.count, max: check.max } }
        : { code: 'rejected' },
    })
    return
  }
  // Admission gate (after validation, so only real calls consume budget):
  // sliding-window rate cap, then concurrency cap. Rejected calls answer 429
  // with the configured limits so the user can act.
  //
  // The rate window counts SUCCESSFUL calls only — a stamp lands after the
  // 200 has been written, never on failure. Counting attempts instead would
  // burn the user's window on a run of timeouts/upstream errors and lock
  // them out right when the model recovers. The concurrency cap below still
  // bounds in-flight calls regardless of outcome, so failed calls cannot be
  // used to hammer the upstream either.
  const now = Date.now()
  // Failure breaker first: a host stuck on a broken route must refuse before
  // it spends a window slot or reaches the model, and the wait is advertised
  // so the panel can say when to try again. (The body has already been read
  // and validated at this point, so malformed requests never trip or probe it.)
  if (now < gate.cooldownUntil) {
    const retryAfterSeconds = Math.max(1, Math.ceil((gate.cooldownUntil - now) / 1000))
    res.setHeader('Retry-After', String(retryAfterSeconds))
    writeJson(res, 429, {
      ok: false,
      error: { code: 'cooldown', params: { retryAfterSeconds, failures: FAILURE_STREAK_LIMIT } },
    })
    return
  }
  // Trim the window in one splice instead of a `while (shift)` loop: with the
  // configured cap at 600 the worst case drops from O(N²) array shifts to a
  // single O(N) relocation. The cap is bounded, so this stays cheap in
  // absolute terms; the point is to avoid the quadratic shape on every call.
  const stamps = gate.stamps
  const cut = now - 60000
  let validFrom = 0
  while (validFrom < stamps.length && (stamps[validFrom] ?? cut) < cut) validFrom++
  if (validFrom > 0) stamps.splice(0, validFrom)
  if (stamps.length >= config.rateLimitPerMinute) {
    // The window is bounded, so the oldest surviving stamp tells exactly when
    // a slot frees up — advertise it instead of making the user guess.
    const oldest = stamps[0] ?? now
    const retryAfterSeconds = Math.max(1, Math.ceil((60000 - (now - oldest)) / 1000))
    res.setHeader('Retry-After', String(retryAfterSeconds))
    writeJson(res, 429, {
      ok: false,
      error: { code: 'rate-limit', params: { limit: config.rateLimitPerMinute, retryAfterSeconds } },
    })
    return
  }
  // No Retry-After here: a busy slot frees whenever some in-flight call
  // settles, which is not a delay this route can predict.
  if (gate.active >= config.maxConcurrent) {
    writeJson(res, 429, {
      ok: false,
      error: { code: 'concurrency-limit', params: { max: config.maxConcurrent } },
    })
    return
  }
  gate.active += 1
  // Cancel the model call when the browser goes away mid-flight. `res.close`
  // also fires after a normal response completes, so guard with
  // `writableEnded` — only a premature close aborts the call.
  const callerAbort = new AbortController()
  const onConnectionClosed = (): void => {
    if (!res.writableEnded) callerAbort.abort()
  }
  res.on('close', onConnectionClosed)
  try {
    const runOptions = {
      text: record.text,
      sessionRoute: sessionRouteOf(ctx, sessionId),
      signal: callerAbort.signal,
      ...sessionId !== undefined ? { sessionId } : {},
    }
    if (stream) {
      // The stream already opens before the model call, so the client sees
      // the first token instead of waiting for the whole rewrite. Frames go
      // through the backpressure-aware writer: a slow reader pauses the delta
      // path instead of letting the socket buffer grow without bound.
      const sse = createSseWriter(res)
      try {
        sse.open()
        // Display-only normalization: withhold a fence the final body will not
        // have. The authoritative text still comes from `normalizeOutput` at
        // the end, so this cannot change what the user applies.
        const display = createStreamNormalizer()
        const value = await runEnhance(ctx, config, {
          ...runOptions,
          onDelta: async (delta: string): Promise<void> => {
            const safe = display.push(delta)
            if (safe === '') return
            await sse.write(`event: delta\ndata: ${JSON.stringify({ type: 'delta', text: safe })}\n\n`)
          },
        })
        // End the display stream: release whatever the fence heuristic was
        // still withholding, so the incremental view shows the same text the
        // done frame is about to carry (the model may end inside a fence).
        const tail = display.finish()
        if (tail !== '') {
          await sse.write(`event: delta\ndata: ${JSON.stringify({ type: 'delta', text: tail })}\n\n`)
        }
        await sse.write(`event: done\ndata: ${JSON.stringify({ type: 'done', value })}\n\n`)
        // Terminate the response. Without this the chunked body never receives
        // its closing `0\r\n\r\n`, so the connection stays half-open: a browser
        // client survives only because it returns on the `done` frame and
        // cancels the reader, but any whole-body reader (`response.text()`, a
        // curl, a proxy) waits forever, and the socket can never be reused.
        endResponse(res)
      } finally {
        // Always release the transport listener, success or failure.
        sse.dispose()
      }
    } else {
      const value = await runEnhance(ctx, config, runOptions)
      writeJson(res, 200, { ok: true, value })
    }
    // Count only on success: failed calls must not consume the sliding window
    // (see the gate note above). `Date.now()` at completion, not admission,
    // keeps the window honest — a slow success still counts as one call.
    stamps.push(Date.now())
    gate.failures = 0
  } catch (error) {
    // A caller that walked away is not a failing route: aborting mid-flight
    // must never move the breaker toward its cool-down.
    if (!callerAbort.signal.aborted) {
      gate.failures += 1
      if (gate.failures >= FAILURE_STREAK_LIMIT) {
        gate.cooldownUntil = Date.now() + FAILURE_COOLDOWN_MS
        gate.failures = 0
      }
    }
    const wire = toEnhanceError(error)
    if (stream && res.headersSent) {
      // Headers are already out: the failure has to ride the same stream, and
      // the stream has to be closed the same way the success path closes it.
      // Writing the `error` frame alone leaves the chunked body unterminated —
      // the frame reaches a browser (which acts on it), while a whole-body
      // reader keeps waiting for the closing chunk that never comes.
      if (!res.writableEnded) {
        try {
          res.write(`event: error\ndata: ${JSON.stringify({ type: 'error', error: wire })}\n\n`)
        } catch {
          // Socket already gone: the write is moot, the end below still applies.
        }
      }
      endResponse(res)
    } else {
      writeJson(res, wire.code === 'timeout' ? 504 : wire.code === 'unconfigured' ? 409 : 502, { ok: false, error: wire })
    }
  } finally {
    res.off('close', onConnectionClosed)
    gate.active -= 1
  }
}

/**
 * Contexts that already own the route. The admission gate is created per
 * registration, so mounting twice on one context would silently double the
 * effective limits — exactly the drift a re-applied plugin (reload, re-link)
 * must not introduce.
 *
 * The recorded mount carries the webserver it was registered on: if the host
 * ever rebuilds that service while reusing the same context, a bare "already
 * mounted" flag would leave the plugin alive with no route at all (button
 * present, every click 404). Comparing identities lets the registration heal
 * itself instead of staying silently absent.
 */
interface RouteMount {
  webserver: unknown
  dispose: () => void
}

const mounts = new WeakMap<Context, RouteMount>()

/**
 * Register the /prompt-enhance prefix route on the shared webserver.
 *
 * Two lifetime rules, both learned the hard way:
 *
 * 1. The webserver is a *dependency*, not something to snapshot. Reading it
 *    once at apply time would leave the plugin routeless in any composition
 *    that loads the webserver later, and would keep serving from a dead
 *    service after the host rebuilds it. `ctx.inject` scopes a child fiber to
 *    the service, so this block re-runs on replacement and is torn down when
 *    the service goes away.
 * 2. The registration must live exactly as long as that fiber.
 *    `webServer.register` only hands back a "drop from the table" function; the
 *    service does not reclaim it on unload. Left to a module-level map, an
 *    unloaded plugin keeps answering requests with a stale config reader and a
 *    stale admission gate, and a reload throws `duplicate prefix route`.
 *    `ctx.effect` is what actually reclaims it.
 *
 * @param ctx - registrant context.
 * @param readConfig - per-request config reader so settings changes apply immediately.
 */
export function registerEnhanceRoute(ctx: Context, readConfig: () => Config): void {
  ctx.inject(['webServer'], (routeCtx: Context) => {
    const webserver = routeCtx.get('webServer') as unknown as {
      register(route: unknown): unknown
    } | undefined
    if (webserver === undefined) return
    const existing = mounts.get(ctx)
    // Already mounted on this very service (a second apply on a live fiber, or
    // a re-link): a second registration would also double the effective rate
    // and concurrency limits, which is exactly the drift a reload must not add.
    if (existing !== undefined && existing.webserver === webserver) return
    if (existing !== undefined) {
      // The service was rebuilt: drop the stale registration (it belongs to a
      // webserver that no longer serves) and mount on the live one.
      try {
        existing.dispose()
      } catch {
        // Already torn down with the old service.
      }
      mounts.delete(ctx)
    }
    const gate: AdmissionGate = { stamps: [], active: 0, failures: 0, cooldownUntil: 0 }
    routeCtx.effect(() => {
      const dispose = webserver.register({
        kind: 'prefix',
        path: ENHANCE_PREFIX,
        handler: (req: IncomingMessage, res: ServerResponse, peer?: unknown): Promise<void> => {
          const pathname = new URL(req.url ?? '/', 'http://x').pathname
          return serveEnhance(ctx, readConfig, gate, pathname, req, res, pathname === ENHANCE_STREAM_ENDPOINT, peer)
        },
      })
      const disposed = typeof dispose === 'function' ? dispose as () => void : (): void => {}
      mounts.set(ctx, { webserver, dispose: disposed })
      return (): void => {
        // Only the owner clears the record: after a service swap a newer mount
        // may already own it, and deleting that would make the next apply
        // register a duplicate on a live table.
        if (mounts.get(ctx)?.dispose === disposed) mounts.delete(ctx)
        try {
          disposed()
        } catch {
          // Already torn down with the old service.
        }
      }
    }, 'prompt-enhance: enhance route')
  })
}

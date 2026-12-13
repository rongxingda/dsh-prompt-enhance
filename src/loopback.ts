/**
 * Host-route trust fence: the enhance route forwards drafts to a configured
 * model provider, so untrusted callers must be turned away regardless of method
 * or content-type (same baseline fence policy as the describe-image route
 * family).
 *
 * On `dsh >= 0.2.3`, the host webserver authenticates requests before invoking
 * the route handler and passes a live `peer` scope; the route trusts that
 * admission directly. On older hosts (`<= 0.2.2`) — which have no route-level
 * auth — this module is the sole fence: loopback-only by default, with an
 * explicit opt-in `trustedHosts` allowlist for reverse-proxy / remote-access
 * deployments.
 * @module dsh-prompt-enhance/loopback
 */

import type { IncomingMessage } from 'node:http'

/** Hostnames a browser (or local process) may use to reach the loopback server. */
const TRUSTED_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1'])

/** Whether the request arrived on a loopback socket address. */
export function isLoopbackRequest(req: IncomingMessage): boolean {
  const address = req.socket.remoteAddress ?? ''
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

/** Strip the port (and IPv6 brackets) from a Host header value. */
function hostnameOf(hostHeader: string): string {
  const trimmed = hostHeader.trim().toLowerCase()
  if (trimmed.startsWith('[')) {
    const end = trimmed.indexOf(']')
    return end === -1 ? trimmed : trimmed.slice(1, end)
  }
  const colon = trimmed.lastIndexOf(':')
  return colon === -1 ? trimmed : trimmed.slice(0, colon)
}

/**
 * Port named by a Host header value, or `null` when it carries none (which
 * means the request arrived on the scheme's default port).
 */
function portOf(hostHeader: string): string | null {
  const trimmed = hostHeader.trim().toLowerCase()
  if (trimmed.startsWith('[')) {
    const end = trimmed.indexOf(']')
    if (end === -1) return null
    const rest = trimmed.slice(end + 1)
    return rest.startsWith(':') ? rest.slice(1) || null : null
  }
  const colon = trimmed.lastIndexOf(':')
  return colon === -1 ? null : trimmed.slice(colon + 1) || null
}

/** `URL.hostname` keeps the brackets on IPv6 literals; the allowlist does not. */
function bareHostname(url: URL): string {
  const host = url.hostname.toLowerCase()
  return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host
}

/** Port an Origin implies, filling in the scheme default when it omits one. */
function effectivePort(url: URL): string {
  if (url.port !== '') return url.port
  return url.protocol === 'https:' ? '443' : '80'
}

/** Parse a bare `host` or `host:port` authority under a special scheme. */
function parseAuthority(authority: string, scheme: 'http:' | 'https:' = 'http:'): URL | undefined {
  try {
    return new URL(`${scheme}//${authority}`)
  } catch {
    return undefined
  }
}

/**
 * Canonical `hostname` or `hostname:port` of a parsed authority.
 * Checks both `http:` and `https:` so an explicit default port (`:80`, `:443`)
 * is preserved instead of silently stripped by WHATWG normalization.
 */
function canonicalAuthority(entry: string, entryUrl: URL): string {
  const otherScheme = entryUrl.protocol === 'http:' ? 'https:' : 'http:'
  const port = entryUrl.port !== '' ? entryUrl.port : new URL(`${otherScheme}//${entry}`).port
  return port === '' ? entryUrl.hostname : `${entryUrl.hostname}:${port}`
}

/**
 * Validate and normalize one configured `trustedHosts` entry.
 *
 * Accepts only bare canonical `host` or `host:port` authorities for
 * non-loopback hosts (e.g. `dsh.example.com`, `dsh.example.com:8443`,
 * `192.168.1.10:3080`, `[fd00::1]:8443`). Refuses schemes (`https://...`),
 * paths/userinfo, wildcards (`*`), trailing colons, zero-padded ports,
 * non-canonical IP spellings, and loopback literals (already allowed by
 * default without weakening the local `X-Forwarded-For` fence).
 */
export function normalizeTrustedHost(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed === '') {
    throw new Error('prompt-enhance: trustedHosts 条目不能为空（格式为 host 或 host:port，如 dsh.example.com）')
  }
  if (trimmed.includes('*')) {
    throw new Error(`prompt-enhance: trustedHosts 不支持通配符：${JSON.stringify(raw)}`)
  }
  const lower = trimmed.toLowerCase()
  const entryUrl = parseAuthority(lower)
  if (entryUrl === undefined || canonicalAuthority(lower, entryUrl) !== lower) {
    throw new Error(`prompt-enhance: trustedHosts 条目 ${JSON.stringify(raw)} 必须是裸 host 或 host:port（不含协议与路径）`)
  }
  if (TRUSTED_HOSTNAMES.has(bareHostname(entryUrl))) {
    throw new Error(`prompt-enhance: trustedHosts 仅用于远程/反向代理域名或 IP（本机回环地址 ${JSON.stringify(raw)} 默认已允许）`)
  }
  return lower
}

/**
 * Origins a web page may come from to call the loopback server (same-app
 * pages). The port must match the one the request was addressed to when the
 * Host header names a port: without that, every other local server — any dev
 * tool, any playground page on `localhost:4000` — becomes a same-app page and
 * may spend the user's model quota through this route. A Host header with no
 * port (default-port server, or HTTP/1.0 without Host) leaves only the
 * hostname check, since there is no port to pin against.
 */
function isTrustedOrigin(origin: string, expectedPort: string | null): boolean {
  try {
    const url = new URL(origin)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
    if (!TRUSTED_HOSTNAMES.has(bareHostname(url))) return false
    return expectedPort === null || effectivePort(url) === expectedPort
  } catch {
    return false
  }
}

/**
 * Parse a browser Origin for the `trustedHosts` path and verify it names the
 * exact same authority as the request's `Host` header under the Origin's
 * scheme. Returns the Origin's scheme on match, or `null` when untrusted.
 */
function matchOriginScheme(origin: string, host: string): 'http:' | 'https:' | null {
  let originUrl: URL
  try {
    originUrl = new URL(origin)
  } catch {
    return null
  }
  const scheme = originUrl.protocol === 'https:' ? 'https:'
    : originUrl.protocol === 'http:' ? 'http:'
      : null
  if (scheme === null) return null
  const trimmedHost = host.trim()
  const hostUrl = parseAuthority(trimmedHost, scheme)
  if (hostUrl === undefined || canonicalAuthority(trimmedHost, hostUrl) !== trimmedHost.toLowerCase()) return null
  return originUrl.host === hostUrl.host ? scheme : null
}

/**
 * Whether a validated request `Host` authority matches any entry in
 * `trustedHosts`. An entry with an explicit port matches that exact authority
 * (normalized under `scheme`); a port-less entry matches the hostname on any
 * port. Loopback and malformed entries are ignored even if passed unvalidated.
 */
function matchesTrustedHosts(host: string, trustedHosts: readonly string[], scheme: 'http:' | 'https:'): boolean {
  const trimmedHost = host.trim()
  const hostUrl = parseAuthority(trimmedHost, scheme)
  if (hostUrl === undefined || canonicalAuthority(trimmedHost, hostUrl) !== trimmedHost.toLowerCase()) return false
  return trustedHosts.some((raw) => {
    const entry = raw.trim().toLowerCase()
    if (entry === '' || entry.includes('*')) return false
    const entryUrl = parseAuthority(entry, scheme)
    if (entryUrl === undefined) return false
    const canonical = canonicalAuthority(entry, entryUrl)
    if (canonical !== entry) return false
    if (TRUSTED_HOSTNAMES.has(bareHostname(entryUrl))) return false
    return canonical === entryUrl.hostname
      ? entryUrl.hostname === hostUrl.hostname
      : entryUrl.host === hostUrl.host
  })
}

/**
 * Full trust check for the plugin's host routes when the host webserver has
 * not already authenticated the request:
 *
 * 1. Cross-site browser requests (`Sec-Fetch-Site: cross-site`) are always
 *    refused.
 * 2. **Default loopback path**: the socket must be loopback, no proxy headers
 *    (`X-Forwarded-For` / `Forwarded`) may be present, `Host` (when sent) must
 *    name a loopback host (defeating DNS rebinding), and any `Origin` must be
 *    a loopback page on the same port.
 * 3. **Opt-in `trustedHosts` path** (for `dsh <= 0.2.2` behind a reverse proxy
 *    or reachable over a LAN): only active when `trustedHosts` is non-empty.
 *    Requires a valid `Host` matching an allowlisted authority; any browser
 *    `Origin` must match `Host` verbatim (exact same authority under its
 *    scheme). Proxy headers and non-loopback sockets are admitted only along
 *    this path.
 */
export function isTrustedRequest(req: IncomingMessage, trustedHosts: readonly string[] = []): boolean {
  const secFetchSite = req.headers['sec-fetch-site']
  if (typeof secFetchSite === 'string' && secFetchSite.trim().toLowerCase() === 'cross-site') return false

  const hasProxyHeader = req.headers['x-forwarded-for'] !== undefined || req.headers.forwarded !== undefined
  const host = req.headers.host
  const origin = req.headers.origin

  // Path A: default loopback-only fence (unchanged when `trustedHosts` is empty).
  if (!hasProxyHeader && isLoopbackRequest(req)) {
    if (typeof host !== 'string' || host.trim() === '') return true
    if (TRUSTED_HOSTNAMES.has(hostnameOf(host))) {
      if (typeof origin === 'string' && origin.trim() !== '' && !isTrustedOrigin(origin, portOf(host))) return false
      return true
    }
  }

  // Path B: explicit opt-in allowlist for reverse-proxy / remote deployments on
  // hosts that do not provide route-level peer authentication.
  if (trustedHosts.length === 0) return false
  if (typeof host !== 'string' || host.trim() === '') return false
  let scheme: 'http:' | 'https:' = 'http:'
  if (typeof origin === 'string' && origin.trim() !== '') {
    const matched = matchOriginScheme(origin, host)
    if (matched === null) return false
    scheme = matched
  }
  return matchesTrustedHosts(host, trustedHosts, scheme)
}

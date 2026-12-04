/**
 * Engineering Phase E4A — download ONE official manual named in a reviewed manifest, from the operator's machine.
 *
 * WHY: the manual library copies manufacturer files into Mulemark storage. A person reviewed the URL in the manifest,
 * but not the server behind it, nor wherever that server redirects. This fetcher is deliberately narrow so it cannot be
 * turned into a probe of private networks (SSRF) or into a crawler:
 *   - https only, no user name or password, port 443 only, and the host must be on the manifest's allowlist exactly.
 *     An IP-literal host is refused outright, in every spelling WHATWG URL normalises (https://2130706433/ is 127.0.0.1).
 *   - every address the host resolves to must be public, and the socket is pinned to the address that was checked, so a
 *     second DNS answer (rebinding) cannot move the connection. TLS is still verified against the host name.
 *   - redirects are followed by hand, a few at most, and each hop is checked from scratch: scheme, credentials, port,
 *     allowlist, DNS.
 *   - one deadline covers every hop, and DECODED bytes are capped, so a small gzip body cannot expand without limit.
 *   - no cookies, no Authorization, no pooled sockets, no proxy: `agent: false` gives each request a fresh Agent.
 *     https.request never reads HTTP(S)_PROXY itself; with NODE_USE_ENV_PROXY=1, recent Node releases send the GLOBAL
 *     agent through HTTPS_PROXY (seen on Node 24.16), and this module never uses the global agent.
 *   - a header probe (`headBytes`, Engineering Phase E4B) checks a candidate without downloading it: it asks for the
 *     first bytes only, keeps at most that many, and closes the connection as soon as it has them, under every guard
 *     above.
 * Errors carry a stable `code` and may name a host, never a full URL: query strings can hold signed tokens.
 */
import dns from "node:dns";
import https from "node:https";
import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import zlib from "node:zlib";

export const DEFAULT_MAX_BYTES = 50 * 1024 * 1024;
export const DEFAULT_TIMEOUT_MS = 60_000;
export const DEFAULT_MAX_REDIRECTS = 3;

/** Every header ever sent: nothing that identifies the operator or carries a credential. */
export const REQUEST_HEADERS = Object.freeze({
  Accept: "application/pdf,image/*;q=0.8,*/*;q=0.1",
  "Accept-Encoding": "gzip, deflate, br, identity",
  "User-Agent": "Mulemark-content-fetch/1.0",
});

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
/** Content-Encoding token → zlib decoder factory (null: nothing to decode). A Map, so "constructor" is not a token. */
const DECODERS = new Map([
  ["identity", null],
  ["gzip", zlib.createGunzip],
  ["x-gzip", zlib.createGunzip],
  ["deflate", zlib.createInflate],
  ["br", zlib.createBrotliDecompress],
]);

/**
 * A refusal or a failure, with a stable `code`. The message may name a host, never a full URL. `status` is the HTTP
 * status for code http_status (so a caller can tell 401/403 from 404), else null.
 */
export class ContentFetchError extends Error {
  /** @param {string} code  @param {string} message  @param {{ status?: number }} [details] */
  constructor(code, message, details = {}) {
    super(message);
    this.name = "ContentFetchError";
    this.code = code;
    this.status = details.status ?? null;
  }
}

// ---------------------------------------------------------------------------
// Addresses
// ---------------------------------------------------------------------------

/** Strict dotted-quad IPv4 → 4 bytes, or null. No leading zeros: other parsers read those as octal. */
function parseIPv4(text) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  const bytes = m?.slice(1).map((part) => (part.length > 1 && part.startsWith("0") ? NaN : Number(part)));
  return bytes?.every((b) => b <= 255) ? bytes : null;
}

/** Any textual IPv6 form (compressed, either case, dotted-quad tail) → 16 bytes, or null. A zone id ("%eth0") is null. */
function parseIPv6(text) {
  if (!/^[0-9a-f:.]+$/i.test(text)) return null;
  let body = text;
  if (body.includes(".")) {
    const at = body.lastIndexOf(":");
    const v4 = at === -1 ? null : parseIPv4(body.slice(at + 1));
    if (!v4) return null;
    body = `${body.slice(0, at + 1)}${(v4[0] * 256 + v4[1]).toString(16)}:${(v4[2] * 256 + v4[3]).toString(16)}`;
  }
  const halves = body.split("::");
  if (halves.length > 2) return null;
  const [head, tail = []] = halves.map((half) => (half === "" ? [] : half.split(":")));
  if (![...head, ...tail].every((group) => /^[0-9a-f]{1,4}$/i.test(group))) return null;
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  return [...head, ...Array(halves.length === 1 ? 0 : missing).fill("0"), ...tail].flatMap((group) => {
    const word = parseInt(group, 16);
    return [word >> 8, word & 0xff];
  });
}

/** "a.b.c.d/n" or "x::/n" → [bytes, prefix length]. */
function cidr(text) {
  const [base, bits] = text.split("/");
  return [parseIPv4(base) ?? parseIPv6(base), Number(bits)];
}

function inRange(bytes, [base, bits]) {
  if (bytes.length !== base.length) return false;
  for (let i = 0; i < bits; i++) if (((bytes[i >> 3] ^ base[i >> 3]) >> (7 - (i & 7))) & 1) return false;
  return true;
}

/** Every IPv4 range that is not the public internet (the IANA special-purpose registry). */
const IPV4_NON_PUBLIC = [
  "0.0.0.0/8", // "this network"
  "10.0.0.0/8", // private
  "100.64.0.0/10", // carrier-grade NAT
  "127.0.0.0/8", // loopback
  "169.254.0.0/16", // link-local, including the 169.254.169.254 cloud metadata service
  "172.16.0.0/12", // private
  "192.0.0.0/24", // IETF protocol assignments
  "192.0.2.0/24", // documentation (TEST-NET-1)
  "192.88.99.0/24", // 6to4 relay anycast
  "192.168.0.0/16", // private
  "198.18.0.0/15", // benchmarking
  "198.51.100.0/24", // documentation (TEST-NET-2)
  "203.0.113.0/24", // documentation (TEST-NET-3)
  "224.0.0.0/4", // multicast
  "240.0.0.0/4", // reserved, including the 255.255.255.255 broadcast address
].map(cidr);

/**
 * IPv6 is judged by allowlist: only global unicast (2000::/3) can be public, which already excludes ::, ::1, 100::/64,
 * fc00::/7, fe80::/10 and ff00::/8. Inside 2000::/3, these ranges are not public either.
 */
const IPV6_GLOBAL_UNICAST = cidr("2000::/3");
const IPV6_NON_PUBLIC = [
  "2001::/23", // IETF protocol assignments, including Teredo (2001::/32) and benchmarking (2001:2::/48)
  "2001:db8::/32", // documentation
  "2002::/16", // 6to4: a tunnel to an arbitrary IPv4 address
  "3fff::/20", // documentation (RFC 9637)
].map(cidr);
/** These carry an IPv4 address in their last 32 bits, and connecting to them reaches it. */
const IPV6_CARRYING_IPV4 = ["::ffff:0:0/96" /* IPv4-mapped */, "64:ff9b::/96" /* NAT64 */].map(cidr);

/**
 * Whether an address, as DNS returns it, is on the public internet. False for every private, loopback, link-local,
 * shared, documentation, benchmarking, multicast and reserved range. IPv4-mapped and NAT64 addresses are judged by the
 * IPv4 address they carry. Anything that does not parse, including a zone id such as `fe80::1%eth0`, is false.
 * @param {string} address
 * @returns {boolean}
 */
export function isPublicAddress(address) {
  if (typeof address !== "string") return false;
  const v4 = parseIPv4(address);
  if (v4) return !IPV4_NON_PUBLIC.some((range) => inRange(v4, range));
  const v6 = parseIPv6(address);
  if (!v6) return false;
  if (IPV6_CARRYING_IPV4.some((range) => inRange(v6, range))) return isPublicAddress(v6.slice(12).join("."));
  return inRange(v6, IPV6_GLOBAL_UNICAST) && !IPV6_NON_PUBLIC.some((range) => inRange(v6, range));
}

// ---------------------------------------------------------------------------
// URLs
// ---------------------------------------------------------------------------

/** Lower case, one trailing dot removed: the form in which hosts are compared, resolved and sent. */
const normalizeHost = (host) => String(host).toLowerCase().replace(/\.$/, "");

/**
 * Parse a URL and refuse it unless it is https, carries no user name or password, uses the default port, and names a
 * host (never an IP literal) that is exactly one of `allowHosts` (lower-case, one trailing dot ignored on either side).
 * @param {string} url
 * @param {string[]} allowHosts
 * @returns {URL}
 * @throws {ContentFetchError} code url, scheme, credentials, port, ip_literal or host_not_allowed
 */
export function checkUrl(url, allowHosts) {
  if (!Array.isArray(allowHosts) || allowHosts.length === 0) {
    throw new TypeError("allowHosts must be a non-empty array of host names");
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new ContentFetchError("url", "not a valid URL");
  }
  const host = normalizeHost(parsed.hostname);
  if (parsed.protocol !== "https:") {
    throw new ContentFetchError("scheme", `${host || "a URL without a host"}: only https is fetched`);
  }
  if (parsed.username || parsed.password) {
    throw new ContentFetchError("credentials", `${host}: a URL carrying a user name or password is refused`);
  }
  if (parsed.port !== "") throw new ContentFetchError("port", `${host}: port ${parsed.port} is refused; only 443`);
  if (host.startsWith("[") || parseIPv4(host)) {
    throw new ContentFetchError("ip_literal", `${host}: an IP address is refused; name an allowed host`);
  }
  if (!allowHosts.some((allowed) => normalizeHost(allowed) === host)) {
    throw new ContentFetchError("host_not_allowed", `${host} is not on the allowlist`);
  }
  return parsed;
}

// ---------------------------------------------------------------------------
// Fetching
// ---------------------------------------------------------------------------

/** One header's value from Node-style headers (any case), or null. */
function headerValue(headers, name) {
  for (const [key, value] of Object.entries(headers ?? {})) {
    if (key.toLowerCase() === name) return Array.isArray(value) ? value.join(", ") : String(value);
  }
  return null;
}

/** Stop reading a response that will not be used. For a real response this destroys the socket. */
function discard(body) {
  if (typeof body?.destroy === "function") body.destroy();
  else if (typeof body?.return === "function") Promise.resolve(body.return()).catch(() => {});
}

/** `promise`, unless `signal` aborts first; then the abort reason. The loser still settles, handled and unobserved. */
function untilAborted(promise, signal) {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/** Resolve EVERY address of `host` and refuse unless all are public. Returns the first: the one to pin to. */
async function resolvePublic(host, lookup) {
  let answers;
  try {
    answers = await lookup(host, { all: true, verbatim: true });
  } catch (err) {
    throw new ContentFetchError("dns", `${host}: DNS lookup failed (${err?.code ?? "no code"})`);
  }
  const addresses = [answers ?? []].flat().map((answer) => (typeof answer === "string" ? answer : answer?.address));
  if (addresses.length === 0) throw new ContentFetchError("dns", `${host}: DNS returned no address`);
  const blocked = addresses.filter((address) => !isPublicAddress(address));
  if (blocked.length > 0) {
    throw new ContentFetchError("non_public_address", `${host} resolves to a non-public address (${String(blocked[0]).slice(0, 64)})`);
  }
  return addresses[0];
}

/** The response's Content-Encoding token, lower case; "identity" when none is declared. */
const contentEncoding = (headers) => (headerValue(headers, "content-encoding") ?? "").trim().toLowerCase() || "identity";

/**
 * A decoder for `encoding`, or null when there is nothing to decode. `truncated`: the body may be cut short (a ranged
 * read), so its end is flushed instead of refused as incomplete.
 */
function createDecoder(encoding, truncated) {
  const factory = DECODERS.get(encoding);
  if (!factory) return null;
  if (!truncated) return factory();
  const brotli = factory === zlib.createBrotliDecompress;
  return factory({ finishFlush: brotli ? zlib.constants.BROTLI_OPERATION_FLUSH : zlib.constants.Z_SYNC_FLUSH });
}

/** "bytes 0-1023/4298192" → { start, end, total } (total null for "/*"); anything else → null. */
function parseContentRange(value) {
  const m = /^bytes\s+(\d{1,15})-(\d{1,15})\/(\d{1,15}|\*)$/i.exec((value ?? "").trim());
  return m ? { start: Number(m[1]), end: Number(m[2]), total: m[3] === "*" ? null : Number(m[3]) } : null;
}

/**
 * The whole file's size as the server declares it for a header probe: Content-Range's total, else a 200's
 * Content-Length. Null when it is not declared, or when the body is content-encoded (the sizes are then not the file's).
 */
function declaredTotalBytes(status, headers) {
  if (contentEncoding(headers) !== "identity") return null;
  const range = parseContentRange(headerValue(headers, "content-range"));
  if (range) return range.total;
  const length = (headerValue(headers, "content-length") ?? "").trim();
  return status === 200 && /^\d{1,15}$/.test(length) ? Number(length) : null;
}

/**
 * Read a 2xx body, decoding it as declared, and refuse it the moment the DECODED size passes `maxBytes`.
 * With `headBytes`, keep only the first `headBytes` decoded bytes instead and stop there: the pipeline is torn down,
 * which destroys the response and its socket, so the rest of the file is never read. A probe never refuses for size.
 */
async function readBody(body, headers, { host, maxBytes, headBytes = null, signal }) {
  const encoding = contentEncoding(headers);
  if (!DECODERS.has(encoding)) throw new ContentFetchError("encoding", `${host}: unsupported Content-Encoding`);
  const tooLarge = () => new ContentFetchError("too_large", `${host}: the file is larger than ${maxBytes} bytes`);
  const declared = (headerValue(headers, "content-length") ?? "").trim();
  if (!headBytes && /^\d+$/.test(declared) && Number(declared) > maxBytes) throw tooLarge();

  const chunks = [];
  let size = 0;
  const enough = new Error("the head is read"); // this call's own stop signal, never surfaced
  const sink = new Writable({
    write(chunk, _encoding, callback) {
      if (headBytes) {
        const part = chunk.subarray(0, headBytes - size);
        chunks.push(part);
        size += part.length;
        return size >= headBytes ? callback(enough) : callback();
      }
      size += chunk.length;
      if (size > maxBytes) return callback(tooLarge()); // the pipeline then destroys the source, and with it the socket
      chunks.push(chunk);
      callback();
    },
  });
  const decoder = createDecoder(encoding, Boolean(headBytes));
  try {
    await pipeline(body, ...(decoder ? [decoder] : []), sink, { signal });
  } catch (err) {
    if (err === enough) return Buffer.concat(chunks, size);
    if (signal.aborted) throw signal.reason;
    if (err instanceof ContentFetchError) throw err;
    if (/^(Z_|ERR__)/.test(err?.code ?? "")) {
      throw new ContentFetchError("encoding", `${host}: the ${encoding} body could not be decoded`);
    }
    throw new ContentFetchError("network", `${host}: the download failed (${err?.code ?? "no code"})`);
  }
  return Buffer.concat(chunks, size);
}

/**
 * The options the real transport hands to https.request; exported so the pinning is unit-tested. `lookup` gives
 * net.connect the validated address and nothing else (in both callback shapes: Node asks for `all` when
 * autoSelectFamily is on). `servername` keeps SNI and the certificate check on the host name, so pinning does not
 * weaken TLS.
 */
export function httpsRequestOptions({ url, address, headers, signal }) {
  const host = normalizeHost(url.hostname);
  const family = address.includes(":") ? 6 : 4;
  return {
    method: "GET",
    host,
    port: 443,
    path: `${url.pathname}${url.search}`,
    headers,
    servername: host,
    lookup: (_hostname, opts, callback) =>
      opts?.all ? callback(null, [{ address, family }]) : callback(null, address, family),
    agent: false,
    rejectUnauthorized: true,
    signal,
  };
}

/** The real network path: one GET over TLS to the pinned address. */
function httpsTransport(request) {
  return new Promise((resolve, reject) => {
    const req = https.request(httpsRequestOptions(request));
    req.on("error", reject);
    req.on("response", (res) => {
      res.on("error", () => {}); // reported by the body reader, never as an uncaught 'error' event
      resolve({ status: res.statusCode, headers: res.headers, body: res });
    });
    req.end();
  });
}

/**
 * Download one URL under every guard in the module note.
 *
 * `transport` is the test seam: `({ url, address, headers, signal }) => Promise<{ status, headers, body }>`, where `url`
 * is the checked URL, `address` the validated IP to connect to, and `body` an AsyncIterable<Buffer> or a Readable.
 * Everything else (checks, DNS, redirects, size, decoding, the deadline) is shared by the real path and the fake one.
 *
 * `headBytes: n` makes it a header probe: every hop also sends `Range: bytes=0-(n-1)` and `Accept-Encoding: identity`
 * (so byte positions are the file's own); the final response must be 200 or 206; at most n bytes are kept and the
 * connection is closed as soon as they arrive; `maxBytes` is not consulted (a probe never reads further). A 206 must
 * cover the file from byte 0. The result adds `totalBytes`, the file size from Content-Range or a 200's Content-Length,
 * else null.
 *
 * @param {string} url
 * @param {{ allowHosts: string[], maxBytes?: number, timeoutMs?: number, maxRedirects?: number, headBytes?: number|null,
 *           lookup?: (host: string, options: { all: true, verbatim: true }) => Promise<{ address: string }[]>,
 *           transport?: (request: { url: URL, address: string, headers: Record<string, string>, signal: AbortSignal })
 *             => Promise<{ status: number, headers: Record<string, string|string[]>, body: AsyncIterable<Buffer> }> }} options
 * @returns {Promise<{ bytes: Buffer, finalUrl: string, contentType: string|null, status: number, redirects: string[],
 *   totalBytes?: number|null }>}
 *   `redirects` lists every redirect target followed, in order. `totalBytes` is present for a header probe only.
 * @throws {ContentFetchError} a checkUrl code, or dns, non_public_address, network, too_many_redirects,
 *   redirect_without_location, http_status (with `status`), range, too_large, encoding, timeout
 */
export async function guardedFetch(url, options = {}) {
  const {
    allowHosts,
    maxBytes = DEFAULT_MAX_BYTES,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxRedirects = DEFAULT_MAX_REDIRECTS,
    headBytes = null,
    lookup = (host, opts) => dns.promises.lookup(host, opts),
    transport = httpsTransport,
  } = options;
  for (const [name, value, least] of [["maxBytes", maxBytes, 1], ["timeoutMs", timeoutMs, 1], ["maxRedirects", maxRedirects, 0]]) {
    if (!Number.isSafeInteger(value) || value < least) throw new TypeError(`${name} must be a whole number, at least ${least}`);
  }
  if (headBytes !== null && (!Number.isSafeInteger(headBytes) || headBytes < 1)) {
    throw new TypeError("headBytes must be a whole number, at least 1");
  }
  const requestHeaders = headBytes
    ? { ...REQUEST_HEADERS, "Accept-Encoding": "identity", Range: `bytes=0-${headBytes - 1}` }
    : { ...REQUEST_HEADERS };
  let current = checkUrl(url, allowHosts);
  const deadline = new AbortController();
  const timer = setTimeout(() => {
    const host = normalizeHost(current.hostname);
    deadline.abort(new ContentFetchError("timeout", `${host}: no complete response within ${timeoutMs} ms`));
  }, timeoutMs);

  const run = async () => {
    const redirects = [];
    for (;;) {
      const host = normalizeHost(current.hostname);
      const address = await resolvePublic(host, lookup);
      deadline.signal.throwIfAborted();
      let response;
      try {
        response = await transport({ url: current, address, headers: { ...requestHeaders }, signal: deadline.signal });
      } catch (err) {
        if (err instanceof ContentFetchError) throw err;
        throw new ContentFetchError("network", `${host}: the request failed (${err?.code ?? "no code"})`);
      }
      const { status, headers, body } = response;
      try {
        if (REDIRECT_STATUSES.has(status)) {
          if (redirects.length >= maxRedirects) {
            throw new ContentFetchError("too_many_redirects", `${host}: more than ${maxRedirects} redirects`);
          }
          const location = headerValue(headers, "location");
          if (!location) {
            throw new ContentFetchError("redirect_without_location", `${host}: HTTP ${status} without a Location header`);
          }
          let next;
          try {
            next = new URL(location, current);
          } catch {
            throw new ContentFetchError("url", `${host}: redirect to an invalid URL`);
          }
          current = checkUrl(next.href, allowHosts);
          redirects.push(current.href);
          discard(body);
          continue;
        }
        const accepted = headBytes ? status === 200 || status === 206 : status >= 200 && status <= 299;
        if (!accepted) throw new ContentFetchError("http_status", `${host}: HTTP ${status}`, { status });
        if (headBytes && status === 206 && (parseContentRange(headerValue(headers, "content-range"))?.start ?? 0) !== 0) {
          throw new ContentFetchError("range", `${host}: HTTP 206 for a range that does not start at byte 0`);
        }
        const bytes = await readBody(body, headers, { host, maxBytes, headBytes, signal: deadline.signal });
        const result = { bytes, finalUrl: current.href, contentType: headerValue(headers, "content-type"), status, redirects };
        return headBytes ? { ...result, totalBytes: declaredTotalBytes(status, headers) } : result;
      } catch (err) {
        discard(body);
        throw err;
      }
    }
  };

  try {
    return await untilAborted(run(), deadline.signal);
  } finally {
    clearTimeout(timer);
  }
}

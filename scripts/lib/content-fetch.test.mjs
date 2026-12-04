import { Readable } from "node:stream";
import zlib from "node:zlib";

import { describe, expect, it } from "vitest";

import {
  ContentFetchError,
  REQUEST_HEADERS,
  checkUrl,
  guardedFetch,
  httpsRequestOptions,
  isPublicAddress,
} from "./content-fetch.mjs";

// The guarded manual fetcher (scripts/lib/content-fetch.mjs, Engineering Phase E4A). Hermetic: DNS and the network are
// fakes, so nothing here leaves the machine.

const HOST = "manuals.example.com";
const CDN = "cdn.example.net";
const ALLOW = [HOST, CDN];
const PUBLIC_V4 = "93.184.216.34";
const PUBLIC_V6 = "2606:2800:220:1:248:1893:25c8:1946";
/** Stands in for a signed token in a query string: it must never reach an error message. */
const QUERY = "?sig=do-not-echo-this";
const A = `https://${HOST}/docs/a.pdf${QUERY}`;
const PDF = Buffer.from("%PDF-1.7\n% a small but exact payload\n");

/** Fake DNS: host → addresses (default: one public IPv4) or an Error to throw. Records every call. */
function fakeLookup(table = {}) {
  const calls = [];
  async function lookup(host, options) {
    calls.push({ host, options });
    const answer = table[host] ?? [PUBLIC_V4];
    if (answer instanceof Error) throw answer;
    return answer.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
  }
  return { lookup, calls };
}

/** Fake network: URL → (request → response). Unknown URLs answer 404. Records what each request carried. */
function fakeTransport(routes) {
  const calls = [];
  async function transport(request) {
    calls.push({ url: request.url.href, address: request.address, headers: { ...request.headers } });
    const route = routes[request.url.href];
    return route ? route(request) : { status: 404, headers: {}, body: Readable.from([]) };
  }
  return { transport, calls };
}

function setup(routes, dnsTable = {}) {
  const net = fakeTransport(routes);
  const resolver = fakeLookup(dnsTable);
  const fetch = (url, options = {}) =>
    guardedFetch(url, { allowHosts: ALLOW, lookup: resolver.lookup, transport: net.transport, ...options });
  return { fetch, net, resolver };
}

const ok = (bytes = PDF, headers = { "content-type": "application/pdf" }) => () => ({
  status: 200,
  headers,
  body: Readable.from([bytes]),
});
const redirectTo = (location, status = 302) => () => ({
  status,
  headers: location === undefined ? {} : { location },
  body: Readable.from([]),
});
const respond = (headers, body) => () => ({ status: 200, headers, body });

/** Await a refusal: a ContentFetchError with `code` whose message names no full URL and no query string. */
async function refusal(promise, code) {
  const err = await promise.then(
    () => null,
    (e) => e
  );
  expect(err).toBeInstanceOf(ContentFetchError);
  expect(err.code).toBe(code);
  expect(err.message).not.toContain("do-not-echo-this");
  expect(err.message).not.toMatch(/https?:\/\//);
  return err;
}

describe("isPublicAddress", () => {
  it.each([
    "0.0.0.0", "0.255.255.255", "10.0.0.1", "10.255.255.255", "100.64.0.1", "100.127.255.254", "127.0.0.1",
    "127.255.255.255", "169.254.0.1", "169.254.169.254", "172.16.0.1", "172.31.255.255", "192.0.0.8", "192.0.2.10",
    "192.88.99.1", "192.168.0.1", "192.168.255.255", "198.18.0.1", "198.19.255.255", "198.51.100.20", "203.0.113.5",
    "224.0.0.251", "239.255.255.250", "240.0.0.1", "255.255.255.255",
  ])("refuses the non-public IPv4 address %s", (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each([
    "::", "::1", "0:0:0:0:0:0:0:1", "0000:0000:0000:0000:0000:0000:0000:0001",
    // IPv4-mapped and NAT64 addresses are judged by the IPv4 address they carry
    "::ffff:127.0.0.1", "::ffff:7f00:1", "::FFFF:10.1.2.3", "0:0:0:0:0:ffff:a9fe:a9fe", "::ffff:169.254.169.254",
    "64:ff9b::a9fe:a9fe", "64:ff9b::10.0.0.1", "64:ff9b::7f00:1",
    "100::1", "100::ffff:ffff:ffff:ffff", "2001:db8::1", "2001:DB8:85A3::8A2E:370:7334", "2002:c000:204::1", "2002::1",
    "fc00::1", "fd12:3456:789a::1", "fe80::1", "febf:ffff::1", "ff02::1", "ff05::1:3",
    // outside the spec's list but still not public: IPv4-compatible, Teredo, benchmarking, RFC 9637 documentation, SRv6
    "::127.0.0.1", "2001::1", "2001:2::1", "3fff::1", "5f00::1",
  ])("refuses the non-public IPv6 address %s", (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each([
    "8.8.8.8", "1.1.1.1", PUBLIC_V4, "9.255.255.255", "11.0.0.0", "100.63.255.255", "100.128.0.0", "169.253.255.255",
    "169.255.0.0", "172.15.255.255", "172.32.0.0", "192.0.1.255", "192.88.98.255", "192.169.0.0", "198.17.255.255",
    "198.20.0.0", "223.255.255.255",
    "2606:4700:4700::1111", "2001:4860:4860::8888", "2A00:1450:4001:80B::200E", PUBLIC_V6,
    "::ffff:8.8.8.8", "::ffff:808:808", "64:ff9b::8.8.8.8",
  ])("accepts the public address %s", (address) => {
    expect(isPublicAddress(address)).toBe(true);
  });

  it.each([
    "", "localhost", "example.com", "1.2.3", "1.2.3.4.5", "256.0.0.1", "01.2.3.4", "1.2.3.04", "0x7f.0.0.1",
    "2130706433", " 8.8.8.8", "8.8.8.8 ", "fe80::1%eth0", "fe80::1%25eth0", "2606:4700::1111%1", "[::1]", ":::", "::1::",
    "1::2::3", "1:2:3:4:5:6:7:8:9", "1:2:3:4:5:6:7:8::", "1:2:3:4:5:6:7", "12345::1", "g::1", "::ffff:1.2.3",
    "::ffff:1.2.3.256", "1.2.3.4::", ":1:2:3:4:5:6:7", null, undefined, 134744072,
  ])("refuses %j, which does not parse as an address", (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });
});

describe("checkUrl", () => {
  it("returns the parsed URL for an allowed https host, query and all", () => {
    const parsed = checkUrl(A, ALLOW);
    expect(parsed).toBeInstanceOf(URL);
    expect(parsed.href).toBe(A);
  });

  it("compares hosts lower-case, ignoring one trailing dot on either side, and accepts an explicit :443", () => {
    expect(checkUrl("https://MANUALS.Example.COM/a.pdf", ALLOW).hostname).toBe(HOST);
    expect(checkUrl(`https://${HOST}./a.pdf`, ALLOW).hostname).toBe(`${HOST}.`);
    expect(checkUrl(`https://${HOST}/a.pdf`, ["Manuals.Example.com."]).hostname).toBe(HOST);
    expect(checkUrl(`https://${HOST}:443/a.pdf`, ALLOW).port).toBe("");
  });

  it.each([
    ["not a url", "url"],
    [`http://${HOST}/a.pdf${QUERY}`, "scheme"],
    [`ftp://${HOST}/a.pdf`, "scheme"],
    ["javascript:alert(1)", "scheme"],
    ["file:///etc/passwd", "scheme"],
    [`https://operator:hunter2@${HOST}/a.pdf${QUERY}`, "credentials"],
    [`https://operator@${HOST}/a.pdf`, "credentials"],
    [`https://${HOST}:8443/a.pdf`, "port"],
    [`https://${HOST}:80/a.pdf`, "port"],
    ["https://evil.example.org/a.pdf", "host_not_allowed"],
    [`https://sub.${HOST}/a.pdf`, "host_not_allowed"],
    [`https://${HOST}.evil.example.org/a.pdf`, "host_not_allowed"],
    ["https://example.com./a.pdf", "host_not_allowed"],
    [`https://${HOST}../a.pdf`, "host_not_allowed"],
    // IP literals are refused even when the allowlist names them; WHATWG normalises every spelling to dotted decimal
    ["https://127.0.0.1/a.pdf", "ip_literal"],
    ["https://2130706433/a.pdf", "ip_literal"],
    ["https://0x7f.1/a.pdf", "ip_literal"],
    ["https://0177.0.0.1/a.pdf", "ip_literal"],
    ["https://8.8.8.8/a.pdf", "ip_literal"],
    ["https://[::1]/a.pdf", "ip_literal"],
    ["https://[::ffff:169.254.169.254]/latest/meta-data/", "ip_literal"],
  ])("refuses %s (%s)", (url, code) => {
    let err = null;
    try {
      checkUrl(url, [...ALLOW, "127.0.0.1", "8.8.8.8", "[::1]"]);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ContentFetchError);
    expect(err.code).toBe(code);
    expect(err.message).not.toContain("do-not-echo-this");
    expect(err.message).not.toContain("hunter2");
  });

  it("needs a non-empty allowlist", () => {
    expect(() => checkUrl(A, [])).toThrow(TypeError);
    expect(() => checkUrl(A)).toThrow(TypeError);
  });
});

describe("guardedFetch", () => {
  it("returns the exact bytes, the final URL and the response details, sending only the three fixed headers", async () => {
    const { fetch, net, resolver } = setup({ [A]: ok() });
    const result = await fetch(A);
    expect(result.bytes.equals(PDF)).toBe(true);
    expect(result).toMatchObject({ finalUrl: A, contentType: "application/pdf", status: 200, redirects: [] });
    expect(resolver.calls).toEqual([{ host: HOST, options: { all: true, verbatim: true } }]);
    expect(net.calls).toEqual([{ url: A, address: PUBLIC_V4, headers: { ...REQUEST_HEADERS } }]);
  });

  it("pins the connection to the first validated address", async () => {
    const { fetch, net } = setup({ [A]: ok() }, { [HOST]: [PUBLIC_V6, PUBLIC_V4] });
    await fetch(A);
    expect(net.calls[0].address).toBe(PUBLIC_V6);
  });

  it("refuses a host when ANY address it resolves to is not public, before connecting", async () => {
    const { fetch, net } = setup({ [A]: ok() }, { [HOST]: [PUBLIC_V4, "10.0.0.7"] });
    await refusal(fetch(A), "non_public_address");
    expect(net.calls).toEqual([]);
  });

  it.each(["127.0.0.1", "169.254.169.254", "::1", "::ffff:127.0.0.1", "fd00::1", "64:ff9b::a9fe:a9fe"])(
    "refuses a host resolving to %s",
    async (address) => {
      const { fetch, net } = setup({ [A]: ok() }, { [HOST]: [address] });
      await refusal(fetch(A), "non_public_address");
      expect(net.calls).toEqual([]);
    }
  );

  it("reports a failed or empty DNS answer", async () => {
    const notFound = Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" });
    const err = await refusal(setup({ [A]: ok() }, { [HOST]: notFound }).fetch(A), "dns");
    expect(err.message).toContain("ENOTFOUND");
    await refusal(setup({ [A]: ok() }, { [HOST]: [] }).fetch(A), "dns");
  });

  it("follows a relative redirect, re-checking DNS on every hop, and lists the hops", async () => {
    const B = `https://${HOST}/files/a-v2.pdf`;
    const C = `https://${CDN}/store/a-v2.pdf?exp=1`;
    const { fetch, net, resolver } = setup({
      [A]: redirectTo("../files/a-v2.pdf", 301),
      [B]: redirectTo(C, 307),
      [C]: ok(),
    });
    const result = await fetch(A);
    expect(result.bytes.equals(PDF)).toBe(true);
    expect(result.finalUrl).toBe(C);
    expect(result.redirects).toEqual([B, C]);
    expect(resolver.calls.map((call) => call.host)).toEqual([HOST, HOST, CDN]);
    expect(net.calls.map((call) => call.url)).toEqual([A, B, C]);
  });

  it.each([
    ["a host off the allowlist", "https://evil.example.org/a.pdf", "host_not_allowed"],
    ["plain http", `http://${HOST}/a.pdf`, "scheme"],
    ["an IP literal", "https://169.254.169.254/latest/meta-data/", "ip_literal"],
    ["a URL with credentials", `https://user:pw@${HOST}/a.pdf`, "credentials"],
    ["another port", `https://${HOST}:8443/a.pdf`, "port"],
  ])("refuses a redirect to %s", async (_name, location, code) => {
    const { fetch, net } = setup({ [A]: redirectTo(location) });
    await refusal(fetch(A), code);
    expect(net.calls).toHaveLength(1);
  });

  it("refuses a redirect to an allowed host that resolves to a private address", async () => {
    const C = `https://${CDN}/a.pdf`;
    const { fetch, net, resolver } = setup({ [A]: redirectTo(C), [C]: ok() }, { [CDN]: ["192.168.1.20"] });
    await refusal(fetch(A), "non_public_address");
    expect(resolver.calls.map((call) => call.host)).toEqual([HOST, CDN]);
    expect(net.calls).toHaveLength(1);
  });

  it("follows at most maxRedirects (3 by default)", async () => {
    const hop = (n) => `https://${HOST}/hop/${n}.pdf`;
    const three = { [A]: redirectTo(hop(1)), [hop(1)]: redirectTo(hop(2)), [hop(2)]: redirectTo(hop(3)), [hop(3)]: ok() };
    expect((await setup(three).fetch(A)).redirects).toEqual([hop(1), hop(2), hop(3)]);

    const four = setup({ ...three, [hop(3)]: redirectTo(hop(4)), [hop(4)]: ok() });
    await refusal(four.fetch(A), "too_many_redirects");
    expect(four.net.calls).toHaveLength(4);

    await refusal(setup(three).fetch(A, { maxRedirects: 0 }), "too_many_redirects");
  });

  it("refuses a redirect without a Location header", async () => {
    await refusal(setup({ [A]: redirectTo(undefined, 302) }).fetch(A), "redirect_without_location");
  });

  it.each([404, 403, 500, 304, 300])("refuses HTTP %i", async (status) => {
    const { fetch } = setup({ [A]: () => ({ status, headers: {}, body: Readable.from([Buffer.from("nope")]) }) });
    const err = await refusal(fetch(A), "http_status");
    expect(err.message).toContain(String(status));
    expect(err.status).toBe(status);
  });

  it("refuses a declared Content-Length over the cap without reading the body", async () => {
    let started = false;
    const body = (async function* () {
      started = true;
      yield PDF;
    })();
    const { fetch } = setup({ [A]: respond({ "content-length": "1001" }, body) });
    await refusal(fetch(A, { maxBytes: 1000 }), "too_large");
    expect(started).toBe(false);
  });

  it("stops reading a streamed body (no Content-Length) the moment it passes the cap", async () => {
    let pulled = 0;
    const endless = (async function* () {
      for (;;) {
        pulled += 1;
        yield Buffer.alloc(256, 0x41);
      }
    })();
    const { fetch } = setup({ [A]: respond({}, endless) });
    await refusal(fetch(A, { maxBytes: 1000 }), "too_large");
    expect(pulled).toBeLessThan(16);
  });

  it("counts DECODED bytes: a small gzip body that expands past the cap is refused", async () => {
    const maxBytes = 1024 * 1024;
    const bomb = zlib.gzipSync(Buffer.alloc(16 * maxBytes));
    expect(bomb.length).toBeLessThan(maxBytes / 8); // honest Content-Length, far under the cap
    const headers = { "content-encoding": "gzip", "content-length": String(bomb.length) };
    await refusal(setup({ [A]: respond(headers, Readable.from([bomb])) }).fetch(A, { maxBytes }), "too_large");
  });

  it.each([
    ["gzip", zlib.gzipSync],
    ["x-gzip", zlib.gzipSync],
    ["GZip", zlib.gzipSync],
    ["deflate", zlib.deflateSync],
    ["br", zlib.brotliCompressSync],
    ["identity", (bytes) => bytes],
  ])("decodes a %s body to the exact bytes", async (encoding, encode) => {
    const { fetch } = setup({ [A]: respond({ "content-encoding": encoding }, Readable.from([encode(PDF)])) });
    expect((await fetch(A)).bytes.equals(PDF)).toBe(true);
  });

  it.each(["compress", "zstd", "gzip, br", "constructor"])("refuses the Content-Encoding %j", async (encoding) => {
    const { fetch } = setup({ [A]: respond({ "content-encoding": encoding }, Readable.from([PDF])) });
    await refusal(fetch(A), "encoding");
  });

  it("refuses a body that does not decode as declared", async () => {
    const { fetch } = setup({ [A]: respond({ "content-encoding": "gzip" }, Readable.from([PDF])) });
    await refusal(fetch(A), "encoding");
  });

  it("enforces one deadline over the whole download, even when the body ignores the abort signal", async () => {
    const stalled = (async function* () {
      yield Buffer.from("%PDF-");
      await new Promise((resolve) => setTimeout(resolve, 2_000));
    })();
    const { fetch } = setup({ [A]: respond({}, stalled) });
    const started = Date.now();
    await refusal(fetch(A, { timeoutMs: 50 }), "timeout");
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("enforces the deadline while DNS hangs, and never connects", async () => {
    const net = fakeTransport({ [A]: ok() });
    const hung = () => new Promise(() => {});
    await refusal(guardedFetch(A, { allowHosts: ALLOW, lookup: hung, transport: net.transport, timeoutMs: 30 }), "timeout");
    expect(net.calls).toEqual([]);
  });

  it("never sends a cookie or an Authorization header, even after a response sets a cookie", async () => {
    const B = `https://${HOST}/b.pdf`;
    const challenge = () => ({
      status: 302,
      headers: { location: B, "set-cookie": ["session=abc; Path=/"], "www-authenticate": "Basic realm=x" },
      body: Readable.from([]),
    });
    const { fetch, net } = setup({ [A]: challenge, [B]: ok() });
    await fetch(A);
    expect(net.calls).toHaveLength(2);
    for (const call of net.calls) {
      expect(call.headers).toEqual({ ...REQUEST_HEADERS });
      const names = Object.keys(call.headers).map((name) => name.toLowerCase());
      expect(names).not.toContain("cookie");
      expect(names).not.toContain("authorization");
    }
  });

  it("reports a connection failure by its code, never echoing the underlying message", async () => {
    const refused = () => Promise.reject(Object.assign(new Error(`connect ECONNREFUSED while fetching ${A}`), { code: "ECONNREFUSED" }));
    const err = await refusal(setup({ [A]: refused }).fetch(A), "network");
    expect(err.message).toContain("ECONNREFUSED");
  });

  it("refuses nonsensical limits instead of running without them", async () => {
    const { fetch, net } = setup({ [A]: ok() });
    for (const limits of [{ maxBytes: Number.NaN }, { maxBytes: "50" }, { timeoutMs: 0 }, { maxRedirects: -1 }, { maxRedirects: 1.5 }]) {
      await expect(fetch(A, limits)).rejects.toThrow(TypeError);
    }
    expect(net.calls).toEqual([]);
  });
});

describe("guardedFetch header probe (headBytes, Engineering Phase E4B)", () => {
  const PROBE_HEADERS = (n) => ({ ...REQUEST_HEADERS, "Accept-Encoding": "identity", Range: `bytes=0-${n - 1}` });
  const partial = (bytes, headers) => () => ({ status: 206, headers, body: Readable.from([bytes]) });

  it("sends Range and identity on every hop, accepts a 206 and returns the first bytes and the size from Content-Range", async () => {
    const B = `https://${HOST}/files/a.pdf`;
    const { fetch, net } = setup({
      [A]: redirectTo(B),
      [B]: partial(PDF.subarray(0, 16), { "content-type": "application/pdf", "content-range": "bytes 0-15/4298192" }),
    });
    const result = await fetch(A, { headBytes: 16 });
    expect(result.bytes.equals(PDF.subarray(0, 16))).toBe(true);
    expect(result).toMatchObject({ finalUrl: B, contentType: "application/pdf", status: 206, redirects: [B], totalBytes: 4298192 });
    expect(net.calls.map((call) => call.headers)).toEqual([PROBE_HEADERS(16), PROBE_HEADERS(16)]);
  });

  it("accepts a 200 that ignores the range, keeps only headBytes and closes the body at once, however large the file", async () => {
    let pulled = 0;
    let closed = false;
    const whole = (async function* () {
      try {
        yield PDF;
        for (;;) {
          pulled += 1;
          yield Buffer.alloc(256, 0x41);
        }
      } finally {
        closed = true;
      }
    })();
    const headers = { "content-type": "application/pdf", "content-length": String(10 * 1024 * 1024) };
    const { fetch } = setup({ [A]: respond(headers, whole) });
    const result = await fetch(A, { headBytes: 1024, maxBytes: 1000 }); // a probe never refuses for size
    expect(result.bytes).toHaveLength(1024);
    expect(result.bytes.subarray(0, PDF.length).equals(PDF)).toBe(true);
    expect(result).toMatchObject({ status: 200, totalBytes: 10 * 1024 * 1024 });
    expect(pulled).toBeLessThan(8);
    expect(closed).toBe(true);
  });

  it("returns a file shorter than headBytes whole", async () => {
    const { fetch } = setup({ [A]: ok(PDF, { "content-type": "application/pdf", "content-length": String(PDF.length) }) });
    const result = await fetch(A, { headBytes: 1024 });
    expect(result.bytes.equals(PDF)).toBe(true);
    expect(result.totalBytes).toBe(PDF.length);
  });

  it.each([204, 401, 403, 404, 416])("refuses HTTP %i, carrying the status", async (status) => {
    const { fetch } = setup({ [A]: () => ({ status, headers: {}, body: Readable.from([Buffer.from("nope")]) }) });
    const err = await refusal(fetch(A, { headBytes: 1024 }), "http_status");
    expect(err.status).toBe(status);
  });

  it("refuses a 206 whose range does not start at byte 0", async () => {
    const { fetch } = setup({ [A]: partial(PDF.subarray(5, 21), { "content-range": "bytes 5-20/4298192" }) });
    await refusal(fetch(A, { headBytes: 16 }), "range");
  });

  it("reports no size when none is declared", async () => {
    const unknownTotal = setup({ [A]: partial(PDF.subarray(0, 16), { "content-range": "bytes 0-15/*" }) });
    expect((await unknownTotal.fetch(A, { headBytes: 16 })).totalBytes).toBeNull();
    const undeclared = setup({ [A]: ok(PDF, {}) });
    expect((await undeclared.fetch(A, { headBytes: 16 })).totalBytes).toBeNull();
  });

  it("decodes an encoded body that the range cut short, and then reports no size", async () => {
    const file = Buffer.concat([PDF, Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 7919) % 251))]);
    const encoded = zlib.gzipSync(file);
    const cut = encoded.subarray(0, Math.floor(encoded.length / 2));
    const headers = { "content-encoding": "gzip", "content-length": String(cut.length), "content-range": `bytes 0-${cut.length - 1}/${encoded.length}` };
    // headBytes larger than the cut decodes to: the body ends mid-stream, which a probe accepts
    const result = await setup({ [A]: partial(cut, headers) }).fetch(A, { headBytes: 64 * 1024 });
    expect(result.bytes.length).toBeGreaterThan(PDF.length);
    expect(result.bytes.length).toBeLessThan(file.length);
    expect(result.bytes.equals(file.subarray(0, result.bytes.length))).toBe(true);
    expect(result.totalBytes).toBeNull();
    // a full download of the same cut body is still refused as undecodable
    await refusal(setup({ [A]: respond({ "content-encoding": "gzip" }, Readable.from([cut])) }).fetch(A), "encoding");
  });

  it("keeps every guard: the allowlist on each redirect, public addresses only, and the deadline", async () => {
    const offList = setup({ [A]: redirectTo("https://evil.example.org/a.pdf") });
    await refusal(offList.fetch(A, { headBytes: 16 }), "host_not_allowed");
    expect(offList.net.calls).toHaveLength(1);

    const privateHost = setup({ [A]: ok() }, { [HOST]: ["10.1.2.3"] });
    await refusal(privateHost.fetch(A, { headBytes: 16 }), "non_public_address");
    expect(privateHost.net.calls).toEqual([]);

    const stalled = (async function* () {
      yield Buffer.from("%PDF-");
      await new Promise((resolve) => setTimeout(resolve, 2_000));
    })();
    await refusal(setup({ [A]: respond({}, stalled) }).fetch(A, { headBytes: 1024, timeoutMs: 50 }), "timeout");
  });

  it("refuses a nonsensical headBytes instead of reading the whole file", async () => {
    const { fetch, net } = setup({ [A]: ok() });
    for (const headBytes of [0, -1, 1.5, "1024", Number.NaN]) {
      await expect(fetch(A, { headBytes })).rejects.toThrow(TypeError);
    }
    expect(net.calls).toEqual([]);
  });
});

describe("httpsRequestOptions (the real transport)", () => {
  it("pins the socket to the validated address while SNI and the certificate check keep the host name", () => {
    const controller = new AbortController();
    const url = checkUrl(`https://${HOST}./docs/a.pdf${QUERY}`, ALLOW);
    const options = httpsRequestOptions({ url, address: PUBLIC_V6, headers: { ...REQUEST_HEADERS }, signal: controller.signal });
    expect(options).toMatchObject({
      method: "GET",
      host: HOST,
      port: 443,
      path: `/docs/a.pdf${QUERY}`,
      headers: REQUEST_HEADERS,
      servername: HOST,
      agent: false,
      rejectUnauthorized: true,
      signal: controller.signal,
    });
    const answers = [];
    options.lookup("rebound.example", { all: true }, (err, addresses) => answers.push([err, addresses]));
    options.lookup("rebound.example", {}, (err, address, family) => answers.push([err, address, family]));
    expect(answers).toEqual([
      [null, [{ address: PUBLIC_V6, family: 6 }]],
      [null, PUBLIC_V6, 6],
    ]);
  });
});

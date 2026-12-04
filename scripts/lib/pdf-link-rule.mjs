/**
 * Engineering Phase E4A/E4B — which link targets a hosted manual may carry. Shared by both PDF parsers
 * (content-inspect-worker.mjs, pdf-lib; content-inspect-pdfjs-worker.mjs, pdf.js) so a link is judged the same way
 * whichever of them finds it.
 */

/** Link schemes a manual may use. A target with no scheme (a relative name) is allowed; a network share is not. */
export const SAFE_LINK_SCHEMES = new Set(["http", "https", "mailto", "tel"]);

/**
 * The target as a browser's URL parser reads it: control characters and spaces at either end are dropped, and tabs and
 * line breaks anywhere are removed, so "\x01file:…" and "fi\tle:…" are file: links. Other leading white space (which
 * a URL parser keeps) is dropped too, which can only make the rule stricter.
 */
function asParsed(text) {
  const target = String(text).trim().replace(/[\t\n\r]/g, "");
  let start = 0;
  let end = target.length;
  while (start < end && target.charCodeAt(start) <= 0x20) start++;
  while (end > start && target.charCodeAt(end - 1) <= 0x20) end--;
  return target.slice(start, end);
}

/** Whether a link target could reach a file, a network share or another program (file:, smb:, javascript:, ms-…:). */
export function unsafeLink(text) {
  const target = asParsed(text);
  // A Windows path (a network share starts with two backslashes), or //host or /\host without a scheme.
  if (/^(\\|\/[\\/])/.test(target)) return true;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(target)?.[1]?.toLowerCase();
  return scheme !== undefined && !SAFE_LINK_SCHEMES.has(scheme);
}

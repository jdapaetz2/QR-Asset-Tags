/**
 * Engineering Phase E4B: the ONE answer to "is this the same asset code?".
 *
 * Used by the dashboard import (duplicates inside one file), the onboarding batch planner (duplicates inside a
 * package and against the organization's existing machines) and mirrored by the intake kit (`kitCodeKey` and
 * `kitLookalikeKey` in scripts/phase-e/intake/readiness.mjs; the parity test in code-key.test.ts keeps them equal).
 *
 * The code itself is always stored exactly as given (trimmed): leading zeros, punctuation and case survive. The key
 * only decides sameness. A code that differs from another only in compatibility forms (full-width digits, ligatures)
 * is a NEAR match: reported for a person to confirm, never treated as the same machine automatically.
 */

/** Control, zero-width, bidi and other invisible characters: refused in a code rather than normalized away. */
const HIDDEN_CHARACTERS = /[\u0000-\u001f\u007f­​-‏‪-‮⁠-⁩﻿]/u;

/** Why a code cannot be used as typed, or null. */
export function assetCodeProblem(code: string): string | null {
  if (HIDDEN_CHARACTERS.test(code)) return "asset_code contains a hidden or control character. Retype it.";
  return null;
}

/** Sameness key: Unicode NFC, trimmed, inner whitespace collapsed, lower case (locale-independent). */
export function assetCodeKey(code: string): string {
  return code.normalize("NFC").trim().replace(/\s+/gu, " ").toLowerCase();
}

/** Looser key that also folds compatibility forms; equal here but not under `assetCodeKey` means a near match. */
export function assetCodeLookalikeKey(code: string): string {
  return code.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
}

export type CodeMatch =
  | { kind: "exact"; code: string }
  | { kind: "near"; code: string }
  | { kind: "none" };

export type CodeIndex = {
  exact: ReadonlySet<string>;
  byKey: ReadonlyMap<string, string>;
  byLookalike: ReadonlyMap<string, string>;
};

/** Index existing codes once, then match many. */
export function indexCodes(codes: Iterable<string>): CodeIndex {
  const exact = new Set<string>();
  const byKey = new Map<string, string>();
  const byLookalike = new Map<string, string>();
  for (const raw of codes) {
    const code = raw.trim();
    if (!code) continue;
    exact.add(code);
    if (!byKey.has(assetCodeKey(code))) byKey.set(assetCodeKey(code), code);
    if (!byLookalike.has(assetCodeLookalikeKey(code))) byLookalike.set(assetCodeLookalikeKey(code), code);
  }
  return { exact, byKey, byLookalike };
}

/**
 * Exact: the very same stored code exists (the database key would refuse a second one).
 * Near: equal under the sameness or look-alike key but not character for character (EX-1 vs ex-1, ０１ vs 01).
 */
export function matchCode(code: string, index: CodeIndex): CodeMatch {
  const trimmed = code.trim();
  if (index.exact.has(trimmed)) return { kind: "exact", code: trimmed };
  const sameKey = index.byKey.get(assetCodeKey(trimmed));
  if (sameKey !== undefined) return { kind: "near", code: sameKey };
  const lookalike = index.byLookalike.get(assetCodeLookalikeKey(trimmed));
  if (lookalike !== undefined) return { kind: "near", code: lookalike };
  return { kind: "none" };
}

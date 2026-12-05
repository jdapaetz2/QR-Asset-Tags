/**
 * Engineering Phase E5A: the launch gate's and the launch functions' errors in plain words (migration 0044). Pure.
 *
 * The gate raises SQLSTATE MH001 ("launch_hold_active: …") whenever something would make a held machine visible to
 * renters; the launch functions raise ML001–ML006, 42501 or 22023 with a "launch_<kind>:" prefix. Server actions show
 * these lines and never the database text.
 */

export const LAUNCH_HOLD_MESSAGE = "This machine goes live when its launch approval is released.";

type DbError = { code?: string | null; message?: string | null } | null | undefined;

/** True for the gate's refusal (a held machine). */
export function isLaunchHoldError(error: DbError): boolean {
  if (!error) return false;
  return error.code === "MH001" || /^launch_hold_active\b/.test(error.message ?? "");
}

const PLAIN: Record<string, string> = {
  launch_forbidden: "Only an active Administrator of this company can do that.",
  launch_not_open: "This version is no longer open. Reload the page to see the current one.",
  launch_replay: "This version is already approved.",
  launch_mismatch: "The version on your screen is not the current one. Reload the page and check it again.",
  launch_stale: "Something changed after this version was prepared, so it can't be approved. Mulemark will prepare a new version.",
  launch_capacity: "The plan doesn't cover enough machines for this release.",
  launch_lease: "Another release of this version is running.",
};

/**
 * A plain line for a launch function's error, or null when it is not one. Validation errors (22023) carry their own
 * plain text after the prefix ("launch_invalid: the title must be 1 to 120 characters").
 */
export function launchErrorMessage(error: DbError): string | null {
  if (!error) return null;
  if (isLaunchHoldError(error)) return LAUNCH_HOLD_MESSAGE;
  const m = /^(launch_[a-z_]+):\s*([\s\S]*)$/.exec(error.message ?? "");
  if (!m) return null;
  if (m[1] === "launch_invalid") {
    const text = m[2].trim();
    return text ? `${text.charAt(0).toUpperCase()}${text.slice(1)}${/[.!?]$/.test(text) ? "" : "."}` : "Check the form and try again.";
  }
  return PLAIN[m[1]] ?? null;
}

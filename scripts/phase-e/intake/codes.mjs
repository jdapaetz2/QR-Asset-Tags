/**
 * Engineering Phase E3 — unit numbers (asset codes) in short form, shared by the fill, the check and the email drafts;
 * and (E4B) the note that ties a machine on ASSETS to its row in the customer's own list.
 */

/** All digits, without a leading zero: what a unit number looks like after a spreadsheet dropped its zeros. */
export const isPlainNumber = (code) => /^[1-9]\d*$/.test(String(code ?? ""));

/** Whole numbers (rows) in short form: sorted, consecutive runs of three or more become a range (2–4, 9, 11). */
export function rangeSummary(numbers) {
  const sorted = [...new Set(numbers.map(Number).filter(Number.isInteger))].sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    if (j - i >= 2) out.push(`${sorted[i]}–${sorted[j]}`);
    else for (let k = i; k <= j; k++) out.push(String(sorted[k]));
    i = j + 1;
  }
  return out.join(", ");
}

/**
 * The line the fill writes in a machine's ASSETS notes: its row in the customer's own list, and the sheet when their
 * file had more than one. The check reads it back (listRowOf) so the questions email can say "row 12 of your list".
 */
export const listRowNote = (row, sheet = null) => `From their list: row ${row}${sheet ? `, sheet "${sheet}"` : ""}`;

/** { row, sheet } from a machine's notes, or null when the fill's line isn't there (typed by hand, or deleted). */
export function listRowOf(notes) {
  const m = /^From their list: row (\d+)(?:, sheet "(.*)")?$/m.exec(String(notes ?? ""));
  return m ? { row: Number(m[1]), sheet: m[2] ?? null } : null;
}

/**
 * Unit codes in a short form for an email: consecutive numeric codes of the same width collapse into a range
 * (00101–00140), everything else is listed, in the given order.
 */
export function codeSummary(codes) {
  const out = [];
  let run = null;
  const flush = () => {
    if (!run) return;
    out.push(run.count >= 3 ? `${run.first}–${run.last}` : run.items.join(", "));
    run = null;
  };
  for (const code of codes) {
    const digits = /^\d+$/.test(code);
    if (run && digits && code.length === run.width && Number(code) === Number(run.last) + 1) {
      run.last = code;
      run.count++;
      run.items.push(code);
      continue;
    }
    flush();
    if (digits) run = { first: code, last: code, width: code.length, count: 1, items: [code] };
    else out.push(code);
  }
  flush();
  return out.join(", ");
}

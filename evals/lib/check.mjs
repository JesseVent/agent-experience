// Binary-criterion helpers. Every eval check resolves to pass/fail with the
// expected and actual values recorded so reports stay reviewable.

/** Mirrors estimateTokens(chars) = round(chars/4) in plugins/.../scripts/audit.cjs. */
export const estimateTokens = (chars) => Math.round(chars / 4);

export const jsonChars = (value) => JSON.stringify(value)?.length ?? 0;

export function ok(pass, expected, actual, notes = "") {
  return { pass: !!pass, expected, actual, notes };
}

const fmt = (v) => (typeof v === "string" ? v : JSON.stringify(v));

export async function runCheck(suite, id, criterion, fn) {
  const base = { suite, id, criterion };
  try {
    const r = await fn();
    return {
      ...base,
      pass: !!r.pass,
      expected: fmt(r.expected),
      actual: fmt(r.actual),
      notes: r.notes ?? "",
      known: r.known ?? null,
    };
  } catch (e) {
    return {
      ...base,
      pass: false,
      expected: "check completes without throwing",
      actual: `${e?.constructor?.name ?? "Error"}: ${e?.message ?? String(e)}`,
      notes: "check threw",
      known: null,
    };
  }
}

/**
 * Root labels are assigned positionally by the server's --roots flag
 * (custom-1, custom-2, ...), so a subset of fixture roots re-indexes the
 * labels. Map the paths a suite passes to their expected labels.
 */
export const labelsFor = (paths) => new Map(paths.map((p, i) => [p, `custom-${i + 1}`]));

export const sameSet = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));

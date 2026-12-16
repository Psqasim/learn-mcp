// Pure display helpers, shared by the widgets. No DOM and no Number() on money:
// the server sends money as exact decimal strings, and a float would round them.

// "12345.5" -> "12,345.50". Anything that isn't a plain decimal comes back as
// it is, so an odd value is shown rather than hidden.
export function formatMoney(value: string): string {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value.trim());
  if (!match) return value;
  const [, sign = "", whole = "0", fraction = ""] = match;
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${sign}${grouped}.${fraction.padEnd(2, "0").slice(0, 2)}`;
}

// "1550.00" -> 155000n. Whole cents as a BigInt, so sums of prices are exact.
// null for anything that isn't a plain decimal with at most 2 decimals.
export function parseCents(value: string): bigint | null {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!match) return null;
  return BigInt(match[1]!) * 100n + BigInt((match[2] ?? "").padEnd(2, "0") || "0");
}

// 155000n -> "1,550.00".
export function formatCents(cents: bigint): string {
  const whole = (cents / 100n).toString();
  const fraction = (cents % 100n).toString().padStart(2, "0");
  return formatMoney(`${whole}.${fraction}`);
}

// The text of a tool result, for messages and for the server's error text.
export function resultText(result: { content?: ReadonlyArray<{ type: string; text?: string }> }): string {
  return (result.content ?? [])
    .filter((part) => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n");
}

// 1 -> "1 order", 3 -> "3 orders".
export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

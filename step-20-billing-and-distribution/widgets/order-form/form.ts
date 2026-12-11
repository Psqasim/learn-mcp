// The order form's logic, with no DOM: reading the server's answers, checking
// the form before it is sent, and the estimated total. Pure functions, so the
// tests run them directly.
//
// None of this is a security check. The server's create_order checks
// everything again (names, quantities, date, company); this only saves the
// person a round trip and a confusing error.
import { formatCents, parseCents, resultText } from "../shared/format";

export interface Options {
  customers: { name: string; city: string; ref: string }[];
  products: { name: string; listPrice: string; ambiguous: boolean }[];
  totalCustomers: number;
  totalProducts: number;
  today: string;
}

export interface Line {
  product: string; // an exact product name from the options, or "" if none chosen
  quantity: string; // as typed, so "1.5" can be reported rather than silently fixed
}

export interface FormState {
  customerRef: string; // a customer's ref from the options, or ""
  lines: Line[];
  date: string; // YYYY-MM-DD
}

export interface Prefill {
  customer: string | null;
  items: { product: string; quantity: number }[];
}

export interface Created {
  orderNumber: string;
  orderDate: string;
  customer: string;
  city: string;
  lines: { product: string; quantity: number; unitPrice: string; lineTotal: string }[];
  orderTotal: string;
}

export type View =
  | { kind: "loading" }
  | { kind: "no-host" }
  | { kind: "error"; message: string }
  | {
      kind: "form";
      options: Options;
      state: FormState;
      notes: string[]; // e.g. a prefilled name that isn't in the lists
      // idle: can be sent. saving: waiting for the server. unsure: no answer came
      // back, so we don't know whether it was saved.
      submit: "idle" | "saving" | "unsure";
      message: string | null;
    }
  | { kind: "saved"; created: Created };

export const MAX_LINES = 20;
export const MAX_QUANTITY = 10_000;

interface ToolResultLike {
  isError?: boolean;
  content?: ReadonlyArray<{ type: string; text?: string }>;
  structuredContent?: unknown;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

function whole(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : Number(value) || 0;
}

export function parseOptions(result: ToolResultLike): Options | { error: string } {
  if (result.isError) return { error: resultText(result) || "The form's choices could not be loaded." };
  const data = result.structuredContent as Partial<Record<keyof Options, unknown>> | undefined;
  if (!data || !Array.isArray(data.customers) || !Array.isArray(data.products)) {
    return { error: "The server's answer had no customers or products." };
  }
  return {
    customers: data.customers.map((c) => {
      const r = (c ?? {}) as Record<string, unknown>;
      return { name: text(r.name), city: text(r.city), ref: text(r.ref) };
    }),
    products: data.products.map((p) => {
      const r = (p ?? {}) as Record<string, unknown>;
      return { name: text(r.name), listPrice: text(r.listPrice), ambiguous: r.ambiguous === true };
    }),
    totalCustomers: whole(data.totalCustomers),
    totalProducts: whole(data.totalProducts),
    today: text(data.today),
  };
}

// create_order asks before it records. The person's click on "Record order" is
// that yes, for exactly what the form sent, so the form sends the token back.
// The question arrives as a result in some hosts. Others (ChatGPT) throw an
// error that quotes the result's text, so the token is read from either.
export function confirmationTokenIn(text: unknown): string | null {
  if (typeof text !== "string" || !text.includes("Confirmation needed.")) return null;
  return /confirmationToken set to ([A-Za-z0-9._~+/=-]+)/.exec(text)?.[1] ?? null;
}

export function confirmationTokenOf(result: ToolResultLike): string | null {
  return confirmationTokenIn((result.content?.[0] as { text?: unknown } | undefined)?.text);
}

// create_order's answer: the order exactly as saved.
export function parseCreated(result: ToolResultLike): Created | null {
  const data = result.structuredContent as Record<string, unknown> | undefined;
  if (result.isError || !data || typeof data.orderNumber !== "string" || !Array.isArray(data.lines)) return null;
  return {
    orderNumber: data.orderNumber,
    orderDate: text(data.orderDate),
    customer: text(data.customer),
    city: text(data.city),
    lines: data.lines.map((l) => {
      const r = (l ?? {}) as Record<string, unknown>;
      return {
        product: text(r.product),
        quantity: whole(r.quantity),
        unitPrice: text(r.unit_price),
        lineTotal: text(r.line_total),
      };
    }),
    orderTotal: text(data.orderTotal),
  };
}

const emptyLine = (): Line => ({ product: "", quantity: "1" });

// The form as first shown. A prefilled customer or product is used only if it
// matches a choice in the lists (letter case ignored); anything else is
// dropped and said so, never sent on.
export function initialState(options: Options, prefill: Prefill | null): { state: FormState; notes: string[] } {
  const notes: string[] = [];
  let customerRef = "";
  const lines: Line[] = [];
  if (prefill?.customer) {
    const wanted = prefill.customer.toLowerCase();
    // Matched on the ref, which is the name unless customers share it (then it
    // is the email). A shared name is never chosen for the person.
    const matches = options.customers.filter((c) => c.ref.toLowerCase() === wanted);
    if (matches.length === 1) customerRef = matches[0]!.ref;
    else if (options.customers.some((c) => c.name.toLowerCase() === wanted)) {
      notes.push(`More than one customer is called "${prefill.customer}": choose one below.`);
    } else notes.push(`The customer "${prefill.customer}" isn't in your list: choose one below.`);
  }
  for (const item of prefill?.items ?? []) {
    const match = options.products.find((p) => !p.ambiguous && p.name.toLowerCase() === item.product.toLowerCase());
    if (!match) {
      notes.push(`The product "${item.product}" isn't in your list, so it was left out.`);
    } else if (!lines.some((l) => l.product === match.name) && lines.length < MAX_LINES) {
      lines.push({ product: match.name, quantity: String(item.quantity) });
    }
  }
  return { state: { customerRef, lines: lines.length > 0 ? lines : [emptyLine()], date: options.today }, notes };
}

export function addLine(state: FormState): FormState {
  return state.lines.length >= MAX_LINES ? state : { ...state, lines: [...state.lines, emptyLine()] };
}

export function removeLine(state: FormState, index: number): FormState {
  const lines = state.lines.filter((_, i) => i !== index);
  return { ...state, lines: lines.length > 0 ? lines : [emptyLine()] };
}

export interface CreateOrderArgs {
  customer: string;
  items: { product: string; quantity: number }[];
  orderDate: string;
}

const isRealDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d);

// Everything wrong with the form, in the order the person fills it in; and
// the arguments for create_order when nothing is wrong.
export function validate(state: FormState, options: Options): { errors: string[]; args: CreateOrderArgs | null } {
  const errors: string[] = [];
  if (!options.customers.some((c) => c.ref === state.customerRef)) errors.push("Choose a customer.");

  const items: CreateOrderArgs["items"] = [];
  const seen = new Set<string>();
  state.lines.forEach((line, i) => {
    const n = i + 1;
    const product = options.products.find((p) => p.name === line.product);
    if (!product) return void errors.push(`Line ${n}: choose a product.`);
    if (product.ambiguous) return void errors.push(`Line ${n}: more than one product has this name. Ask for it in chat.`);
    if (seen.has(product.name.toLowerCase())) return void errors.push(`Line ${n}: ${product.name} is already on the order. Add the quantities together.`);
    seen.add(product.name.toLowerCase());
    if (!/^\d+$/.test(line.quantity.trim())) return void errors.push(`Line ${n}: the quantity must be a whole number.`);
    const quantity = Number(line.quantity.trim());
    if (quantity < 1 || quantity > MAX_QUANTITY) return void errors.push(`Line ${n}: the quantity must be 1 to ${MAX_QUANTITY}.`);
    items.push({ product: product.name, quantity });
  });

  if (!isRealDate(state.date)) errors.push("Enter the order date.");
  else if (state.date > options.today) errors.push(`The order date can't be after today (${options.today}).`);

  if (errors.length > 0) return { errors, args: null };
  return { errors, args: { customer: state.customerRef, items, orderDate: state.date } };
}

// The estimated total: today's list prices times the quantities, added in
// whole cents (BigInt), never as floats. Lines that aren't filled in yet are
// skipped. The saved order's own total, set by the server, is what counts.
export function estimateTotal(state: FormState, options: Options): string {
  let cents = 0n;
  for (const line of state.lines) {
    const product = options.products.find((p) => p.name === line.product);
    const price = product ? parseCents(product.listPrice) : null;
    if (price === null || !/^\d+$/.test(line.quantity.trim())) continue;
    cents += price * BigInt(line.quantity.trim());
  }
  return formatCents(cents);
}

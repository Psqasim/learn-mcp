// What the server writes about itself (step 17): one JSON object per line for
// Workers Logs, and named spans for Workers traces.
//
// Fields are ids, names of tools and queues, times and outcomes. Never an
// argument, a result, an email, a token or a secret: see OBSERVABILITY.md.
import { tracing } from "cloudflare:workers";

type Fields = Record<string, string | number | boolean | undefined>;

export function logEvent(event: string, fields: Fields): void {
  console.log(JSON.stringify({ event, ...fields }));
}

// Runs the work inside a span. The span ends when the work's promise settles,
// and anything the platform traces inside it (Hyperdrive, D1, KV) nests here.
export function inSpan<T>(name: string, attributes: Fields, work: () => T): T {
  return tracing.enterSpan(name, (span) => {
    for (const [key, value] of Object.entries(attributes)) {
      if (value !== undefined) span.setAttribute(key, value);
    }
    return work();
  });
}

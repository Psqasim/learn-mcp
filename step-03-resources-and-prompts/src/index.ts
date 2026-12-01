import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

// Created once, when the Worker starts. The handler keeps no request data:
// for every request it calls createServer() to build a fresh McpServer,
// so any copy of the Worker can answer any request.
//
// After a note is created or deleted, the server rings handler.notify, which
// sends notifications/resources/list_changed to clients with an open
// subscriptions/listen stream on THIS copy of the Worker only. Others see the
// change the next time they call resources/list, which always reads KV.
const handler = createMcpHandler(
  () => createServer(() => handler.notify.resourcesChanged()),
  { route: "/mcp" },
);

// Wrap the handler in an object instead of exporting it directly:
// Wrangler treats a function default export as a WorkerEntrypoint class.
export default {
  fetch(request, env, ctx) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;

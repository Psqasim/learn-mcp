import { McpServer } from "@modelcontextprotocol/server";
import { registerCompanyTools } from "./company-tools";
import { guardTools } from "./guard";
import { registerInventoryTools } from "./inventory-tools";
import { registerPlanTools } from "./plan-tools";
import { registerReference } from "./reference";
import type { TenantContext } from "./tenant";
import { registerWidgetResources } from "./widgets";

// The factory: called once per request, never shared between requests.
//
// tenant is the verified caller (company, user, role, request id) from the
// tenant module in index.ts. No tool takes a user or company id as input:
// every query is scoped with the tenant's company. Every input schema is strict,
// so a call with an extra argument (say, org_id) is refused instead of silently
// dropped: the model learns the company is not its to choose.
export function createServer(tenant: TenantContext): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-21", version: "0.21.1" });

  // Before any tool: plan and usage check, write scope, audit log and the
  // data-not-instructions note on every successful result.
  guardTools(server, tenant);

  // The screens tools can show. The same for every company: a screen is only the
  // empty frame, and the rows it shows arrive in a tool's result, which is
  // scoped to the caller's company like any other.
  registerWidgetResources(server);

  // Reference data and starter prompts (extra).
  registerReference(server, tenant);

  // Products, stock, suppliers and purchase orders.
  registerInventoryTools(server, tenant);

  // People, invitations, settings and the audit log.
  registerCompanyTools(server, tenant);

  // Plan, usage and upgrade (extra).
  registerPlanTools(server, tenant);

  return server;
}

import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { confirmAction, confirmationToken, SERVER_CONFIRMS } from "./confirm";
import { forTenant } from "./db";
import { AUDIT_SQL } from "./guard";
import { findMember, inviteMember, listMyCompanies, MemberRequestRejected, removeMember } from "./members";
import { errorClass } from "./observe";
import { rateLimit, toolError } from "./rate-limit";
import { getSettings, settingsSchema, updateSettings } from "./settings";
import type { TenantContext } from "./tenant";

// The company's people, invitations, settings and audit log. Roles: a company
// manager is a Better Auth admin or owner, and staff is a member.

// The database is down or a query failed: log the reason for us, and give the
// model a message without any SQL or connection details. Postgres error classes
// 42 (a missing table or column), 3F (a missing schema) and 28 (a refused
// login) mean the server is set up wrong, so waiting won't fix it.
export function databaseError(error: unknown) {
  console.error("Inventory database error:", errorClass(error));
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && /^(42|3F|28)/.test(code)) {
    return toolError(
      "The inventory database isn't set up correctly for this server (a table, schema or login is missing). " +
        "Retrying won't help: tell the user to contact the server's administrator.",
    );
  }
  return toolError("The inventory database is temporarily unavailable. Wait a moment and try again.");
}

export const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

function rowsAsText(rows: Record<string, string | number | boolean | null>[]): string {
  if (rows.length === 0) return "No rows.";
  return rows.map((row) => "- " + Object.entries(row).map(([key, value]) => `${key}: ${value ?? "none"}`).join(", ")).join("\n");
}

export function registerCompanyTools(server: McpServer, tenant: TenantContext): void {
  server.registerTool(
    "list_company_members",
    {
      title: "List company members (managers only)",
      description:
        "List the people in your company with their role (manager or staff). " +
        "Only company managers may call this; members get a permission error. " +
        "Emails are never returned.",
      inputSchema: z.object({}).strict(),
      outputSchema: z.object({
        members: z.array(
          z.object({
            name: z.string(),
            role: z.string().describe("admin means manager, member means staff."),
            userRef: z.string().describe("The first 8 characters of the member's user id, to tell people apart."),
            joinedAt: z.string(),
          }),
        ),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      // The role was looked up in D1 for this request (tenant.ts), so a
      // demoted admin is refused on their very next call. This is a 403-style
      // refusal: the caller is known, but not allowed.
      if (tenant.role !== "admin") {
        return toolError(
          "Permission denied (403): only company managers can list members. Your role is staff, so ask a manager of your company.",
        );
      }

      let rows;
      try {
        const result = await env.DB.prepare(
          `SELECT u.name AS name, m.role AS role, m.userId AS userId, m.createdAt AS joinedAt
             FROM member m JOIN user u ON u.id = m.userId
            WHERE m.organizationId = ?
            ORDER BY m.createdAt`,
        )
          .bind(tenant.orgId)
          .all<{ name: string; role: string; userId: string; joinedAt: string }>();
        rows = result.results;
      } catch {
        return toolError("The member list is temporarily unavailable. Wait a moment and try again.");
      }

      // Name, role and a short id only: no email leaves the server.
      const members = rows.map((r) => ({
        name: r.name,
        role: r.role,
        userRef: r.userId.slice(0, 8),
        joinedAt: String(r.joinedAt),
      }));
      const text =
        `${members.length} member(s) in your company:\n` +
        members.map((m) => `- ${m.name} (${m.role}, ${m.userRef})`).join("\n");
      return { content: [{ type: "text", text }], structuredContent: { members } };
    },
  );

  server.registerTool(
    "list_audit_log",
    {
      title: "Audit log (managers only)",
      description:
        "The latest tool calls in your company, newest first: when, who (the userRef that list_company_members " +
        "shows), which tool and how it ended (ok, refused, asked for confirmation, or error). Only company managers " +
        "may call it.",
      inputSchema: z
        .object({ limit: z.number().int().min(1).max(50).optional().describe("How many, 1 to 50. Default 20.") })
        .strict(),
      outputSchema: z.object({
        entries: z.array(z.object({ at: z.string(), userRef: z.string(), tool: z.string(), outcome: z.string() })),
      }),
      annotations: READ_ONLY,
    },
    async ({ limit }) => {
      if (tenant.role !== "admin") {
        return toolError("Permission denied (403): only company managers can read the audit log.");
      }
      let rows;
      try {
        rows = await forTenant(tenant, async (db) =>
          (
            await db.query<{ at: Date; user_id: string; tool: string; outcome: string }>(AUDIT_SQL.recent, [
              tenant.orgId,
              limit ?? 20,
            ])
          ).rows,
        );
      } catch (error) {
        return databaseError(error);
      }
      const entries = rows.map((r) => ({
        at: new Date(r.at).toISOString(),
        userRef: r.user_id.slice(0, 8),
        tool: r.tool,
        outcome: r.outcome,
      }));
      const text = entries.length === 0 ? "No tool calls recorded yet." : rowsAsText(entries);
      return { content: [{ type: "text", text }], structuredContent: { entries } };
    },
  );

  // ---- Your companies, members and invitations (D1). ----

  // The same 403-style refusal for every admin-only tool. The role was read
  // from D1 for this request, so a demoted admin is refused at once.
  function adminOnly(action: string) {
    return tenant.role === "admin"
      ? null
      : toolError(
          `Permission denied (403): only company managers can ${action}. Your role is staff, so ask a manager of your company.`,
        );
  }

  server.registerTool(
    "list_my_companies",
    {
      title: "List my companies",
      description:
        "List the companies you belong to, your role in each, and which one this connection is working in. " +
        "This connection works in one company only. To work in another, the user disconnects and reconnects " +
        "this server and picks that company when signing in.",
      inputSchema: z.object({}).strict(),
      outputSchema: z.object({
        companies: z.array(z.object({ name: z.string(), role: z.string(), current: z.boolean() })),
      }),
      annotations: READ_ONLY,
    },
    async () => {
      let companies;
      try {
        companies = await listMyCompanies(env.DB, tenant);
      } catch {
        return toolError("Your company list is temporarily unavailable. Wait a moment and try again.");
      }
      const text =
        `You belong to ${companies.length} company(ies):\n` +
        companies.map((c) => `- ${c.name} (${c.role})${c.current ? " ← this connection" : ""}`).join("\n") +
        (companies.length > 1
          ? "\nTo work in another one, disconnect and reconnect this server and pick it at sign-in."
          : "");
      return { content: [{ type: "text", text }], structuredContent: { companies } };
    },
  );

  server.registerTool(
    "invite_member",
    {
      title: "Invite someone to your company (managers only)",
      description:
        "Invite a person to your company by their Google email address, as staff or a manager. The server " +
        "sends no email: it returns an invitation link that the admin passes on. The link works for one week, " +
        "and only for someone signed in with Google under that exact address. " +
        SERVER_CONFIRMS,
      inputSchema: z
        .object({
          email: z.email().max(254).describe("The invitee's Google email address."),
          role: z.enum(["member", "admin"]).optional().describe("Their role: member is staff, admin is a manager. Default: member."),
          confirmationToken,
        })
        .strict(),
      outputSchema: z.object({ invitationLink: z.string(), role: z.string(), expiresAt: z.string() }),
      annotations: {
        readOnlyHint: false, // it adds an invitation
        destructiveHint: false, // it changes nothing that exists
        idempotentHint: false, // a second call for the same address is refused, not repeated
        openWorldHint: false,
      },
    },
    async ({ email, role, confirmationToken: token }, ctx) => {
      const limited = await rateLimit(tenant);
      if (limited) return limited;
      const denied = adminOnly("invite people");
      if (denied) return denied;
      const as = role ?? "member";
      const ask = await confirmAction(tenant, ctx, {
        tool: "invite_member",
        args: { email, role: as },
        summary: `This lets ${email} join your company as ${as} and see its data.`,
        word: as,
        token,
      });
      if (ask) return ask;
      let invitation;
      try {
        invitation = await inviteMember(env.DB, tenant, email, as);
      } catch (error) {
        if (error instanceof MemberRequestRejected) return toolError(error.message);
        return toolError("Invitations are temporarily unavailable. Wait a moment and try again.");
      }
      const invitationLink = `${env.BETTER_AUTH_URL}/invite/${invitation.invitationId}`;
      // The address isn't repeated back: the user already knows it.
      const text =
        `Invitation created as ${invitation.role}, valid until ${invitation.expiresAt}. ` +
        `Pass this link on to the person: ${invitationLink}`;
      return {
        content: [{ type: "text", text }],
        structuredContent: { invitationLink, role: invitation.role, expiresAt: invitation.expiresAt },
      };
    },
  );

  server.registerTool(
    "remove_member",
    {
      title: "Remove someone from your company (managers only)",
      description:
        "Remove a person from your company. They lose access on their very next request. Identify them by the " +
        "userRef that list_company_members shows. You can't remove yourself. This can't be " +
        "undone except by inviting them again. " +
        SERVER_CONFIRMS,
      inputSchema: z
        .object({
          userRef: z
            .string()
            .regex(/^[A-Za-z0-9_-]{8,64}$/)
            .describe("The member's userRef from list_company_members (8 or more characters)."),
          confirmationToken,
        })
        .strict(),
      outputSchema: z.object({ removed: z.object({ name: z.string(), role: z.string() }) }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true, // it removes a membership
        idempotentHint: true, // removing the same person again changes nothing more
        openWorldHint: false,
      },
    },
    async ({ userRef, confirmationToken: token }, ctx) => {
      const limited = await rateLimit(tenant);
      if (limited) return limited;
      const denied = adminOnly("remove people");
      if (denied) return denied;
      let removed;
      try {
        const target = await findMember(env.DB, tenant, userRef);
        const ask = await confirmAction(tenant, ctx, {
          tool: "remove_member",
          args: { userRef },
          summary: `This removes ${target.name} (${target.role}) from your company.`,
          word: userRef,
          token,
        });
        if (ask) return ask;
        removed = await removeMember(env.DB, tenant, userRef);
      } catch (error) {
        if (error instanceof MemberRequestRejected) return toolError(error.message);
        return toolError("Removing members is temporarily unavailable. Wait a moment and try again.");
      }
      const text = `Removed ${removed.name} (${removed.role}) from your company. Their next request will be refused.`;
      return { content: [{ type: "text", text }], structuredContent: { removed } };
    },
  );

  // ---- Company settings (Neon, cached in KV). ----

  server.registerTool(
    "get_company_settings",
    {
      title: "Company settings",
      description:
        "Your company's settings: the currency its amounts are in, the purchase order total at or above which " +
        "the approver must type the amount, and the percentage of a product's reorder point at which stock counts " +
        "as low. Use the currency when you present money values.",
      inputSchema: z.object({}).strict(),
      outputSchema: z.object({ settings: settingsSchema, source: z.enum(["cache", "database"]) }),
      annotations: READ_ONLY,
    },
    async () => {
      let result;
      try {
        result = await getSettings(tenant);
      } catch (error) {
        return databaseError(error);
      }
      const { settings } = result;
      const text =
        `Currency: ${settings.currency}. Purchase orders of ${settings.approvalThreshold} ${settings.currency} or more ` +
        `need the approver to type the amount. Stock counts as low at ${settings.lowStockPercent}% of the reorder point.` +
        (settings.updatedAt ? "" : " (These are the defaults: no manager has changed them yet.)");
      return { content: [{ type: "text", text }], structuredContent: result };
    },
  );

  server.registerTool(
    "update_company_settings",
    {
      title: "Change company settings (managers only)",
      description:
        "Change one or more of your company's settings. Give only the fields to change. Other people may see " +
        "the old values for up to a minute. " +
        SERVER_CONFIRMS,
      inputSchema: z
        .object({
          currency: z
            .string()
            .regex(/^[A-Z]{3}$/)
            .optional()
            .describe("A three-letter ISO 4217 code in capitals, for example PKR or USD."),
          approvalThreshold: z
            .number()
            .min(0)
            .max(9_999_999_999)
            .multipleOf(0.01)
            .optional()
            .describe("Purchase orders at or above this total need the approver to type the amount."),
          lowStockPercent: z
            .number()
            .int()
            .min(10)
            .max(300)
            .optional()
            .describe("Stock counts as low at this percentage of the reorder point (100 = at the reorder point)."),
          confirmationToken,
        })
        .strict()
        .refine(
          ({ confirmationToken: _, ...change }) => Object.keys(change).length > 0,
          "Give at least one setting to change.",
        ),
      outputSchema: z.object({ settings: settingsSchema }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false, // it replaces a setting with another valid one; nothing is lost
        idempotentHint: true, // the same change twice leaves the same settings
        openWorldHint: false,
      },
    },
    async ({ confirmationToken: token, ...change }, ctx) => {
      const limited = await rateLimit(tenant);
      if (limited) return limited;
      const denied = adminOnly("change company settings");
      if (denied) return denied;
      const values = Object.entries(change).map(([name, value]) => `${name} to ${value}`);
      const ask = await confirmAction(tenant, ctx, {
        tool: "update_company_settings",
        args: change,
        summary: `This changes your company's settings: ${values.join(", ")}. Everyone in the company sees it.`,
        word: "CHANGE",
        token,
      });
      if (ask) return ask;
      let settings;
      try {
        settings = await updateSettings(tenant, change);
      } catch (error) {
        return databaseError(error);
      }
      const text =
        `Saved. Currency: ${settings.currency}. Approval threshold: ${settings.approvalThreshold} ${settings.currency}. ` +
        `Low stock at ${settings.lowStockPercent}% of the reorder point.`;
      return { content: [{ type: "text", text }], structuredContent: { settings } };
    },
  );
}

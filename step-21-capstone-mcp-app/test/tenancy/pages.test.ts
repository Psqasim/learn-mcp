// The company picker and the invitation page: when the picker is shown, what
// an invitation link reveals to whom, and that both pages refuse made-up links.
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { needsCompanyPick } from "../../src/company-pick";
import { judgeInvitation, type InvitationRow, type SignedInUser } from "../../src/invitations";
import { invitePage } from "../../src/pages";

describe("needsCompanyPick: when sign-in shows the company picker", () => {
  it.each([
    // [companies, active company, coming back from the picker, show picker?]
    [["org-1"], "org-1", false, false], // one company: never asked
    [["org-1", "org-2"], "org-1", false, true], // two companies, new sign-in: asked
    [["org-1", "org-2"], "org-2", true, false], // back from the picker with a valid choice: done, no loop
    [["org-1", "org-2"], "org-9", true, true], // a choice that isn't theirs (or was removed): asked again
    [["org-1", "org-2"], null, false, true], // no active company: asked
    [["org-1"], "org-9", false, true], // active company they no longer belong to: asked
    [[], null, false, false], // no company at all: nothing to pick (consent then fails clearly)
  ] as const)("%j, active %s, continuation %s → %s", (companies, active, isContinuation, expected) => {
    expect(needsCompanyPick([...companies], active, isContinuation)).toBe(expected);
  });
});

describe("judgeInvitation: an invitation link shows the company only to its invitee", () => {
  const now = new Date("2026-12-05T12:00:00Z");
  const invitation: InvitationRow = {
    organizationId: "org-1",
    email: "invitee@example.test",
    role: "member",
    status: "pending",
    expiresAt: "2026-12-12T12:00:00Z",
    companyName: "Maryam Traders",
  };
  const invitee: SignedInUser = { id: "u-1", name: "Invitee", email: "Invitee@Example.test", emailVerified: true };
  const stranger: SignedInUser = { id: "u-2", name: "Stranger", email: "stranger@example.test", emailVerified: true };

  it("the invitee (any letter case) is offered the company and role", () => {
    expect(judgeInvitation(invitation, invitee, false, now)).toEqual({
      kind: "ready",
      companyName: "Maryam Traders",
      role: "member",
      signedInAs: "Invitee",
    });
  });

  it("anyone else is told it's for another account, with no company name", () => {
    const view = judgeInvitation(invitation, stranger, false, now);
    expect(view).toEqual({ kind: "wrong-account" });
    expect(JSON.stringify(view)).not.toContain("Maryam");
  });

  it("the wrong account can't tell a used or expired invitation from a valid one", () => {
    expect(judgeInvitation({ ...invitation, status: "accepted" }, stranger, false, now).kind).toBe("wrong-account");
    expect(judgeInvitation({ ...invitation, expiresAt: "2026-12-01T00:00:00Z" }, stranger, false, now).kind).toBe(
      "wrong-account",
    );
  });

  it("refuses when not signed in, not verified, expired, used, missing or already a member", () => {
    expect(judgeInvitation(invitation, null, false, now).kind).toBe("sign-in");
    expect(judgeInvitation(invitation, { ...invitee, emailVerified: false }, false, now).kind).toBe("unverified");
    expect(judgeInvitation({ ...invitation, expiresAt: "2026-12-01T00:00:00Z" }, invitee, false, now).kind).toBe("expired");
    expect(judgeInvitation({ ...invitation, status: "accepted" }, invitee, false, now).kind).toBe("used");
    expect(judgeInvitation(null, invitee, false, now).kind).toBe("not-found");
    expect(judgeInvitation(invitation, invitee, true, now).kind).toBe("already-member");
  });

  it("the page escapes the company name", async () => {
    const html = await invitePage(
      { kind: "ready", companyName: "<img src=x onerror=alert(1)>", role: "member", signedInAs: "Invitee" },
      "00000000-0000-4000-8000-000000000000",
    ).text();
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).not.toContain("<img");
  });
});

describe("the routes refuse what they shouldn't serve", () => {
  it("an invitation link with no session asks to sign in and shows nothing about the company", async () => {
    const response = await exports.default!.fetch(
      new Request("http://localhost:8787/invite/00000000-0000-4000-8000-000000000000"),
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("Sign in with Google");
    expect(html).toContain('"/invite/00000000-0000-4000-8000-000000000000"');
  });

  it("an /invite path that isn't an invitation id is a 404", async () => {
    for (const path of ["/invite/", "/invite/not-an-id", "/invite/00000000-0000-4000-8000-000000000000/extra"]) {
      const response = await exports.default!.fetch(new Request(`http://localhost:8787${path}`));
      expect(response.status, path).toBe(404);
    }
  });

  it("the company picker without Better Auth's signed redirect offers no company", async () => {
    const response = await exports.default!.fetch(new Request("http://localhost:8787/select-company?client_id=x"));
    const html = await response.text();
    expect(html).toContain("isn't valid");
    expect(html).not.toContain("data-company");
  });
});

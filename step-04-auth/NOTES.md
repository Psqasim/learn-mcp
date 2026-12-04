# Step 04: Auth with Better Auth and D1, my notes

**Live MCP URL:** https://learn-mcp-step-04.psqasim.workers.dev/mcp

**Done when:** Claude and ChatGPT make a user sign in with Google before any tool works; each user sees only their own notes (user A can't list, read or delete user B's notes, proven by tests and by two real accounts); only an admin can call `list_company_members`; and nothing in the code, screenshots or NOTES.md shows a secret or an email address.

**Defence video:** _link to be added_

## What it is

The Step 03 notes server, now behind OAuth sign-in. One Worker, `learn-mcp-step-04`, is both:

- **the OAuth server** (Better Auth, at `/api/auth/*`), which signs people in with Google and issues access tokens to Claude and ChatGPT, and
- **the MCP server** (at `/mcp`), which accepts only those tokens.

Every user belongs to a company (a tenant) with a role. The first sign-in creates a personal company, named "Personal workspace", with the user as its admin. Notes stay in Workers KV, now under per-user keys: `org:<orgId>:user:<userId>:note:<noteId>`. A new admin-only tool, `list_company_members`, shows a role check.

| Piece | Where | Job |
| --- | --- | --- |
| `src/auth.ts` | Better Auth config | Google sign-in, D1, organizations, `jwt()`, `mcp()` (the OAuth provider for MCP), `cimd()` |
| `src/identity.ts` | Who is calling | Reads the user and company from the verified token, the role from D1, and builds the storage prefix |
| `src/index.ts` | Routing | Auth routes, discovery metadata, the two pages, and `/mcp` behind `requireMcpAuth` |
| `src/pages.ts`, `src/consent.ts` | The sign-in and consent pages | Plain HTML; the consent page checks Better Auth's signature and shows the app's name and return host |
| `src/client-policy.ts`, `src/cimd-fetch.ts` | Which apps may connect | Redirect and CIMD allowlist (claude.ai, chatgpt.com, localhost), and a careful metadata fetch |
| `src/notes.ts`, `src/server.ts` | Notes and tools | Every helper takes the caller's prefix; tools, resources and the prompt are scoped to it |
| `migrations/0001_better_auth.sql` | D1 schema | 16 auth tables, generated from this exact config |

## Design decisions, and why

1. **The company comes from the token, never from tool input.** Better Auth records consent per company (`postLogin.consentReferenceId`) and puts the company in the access token (`customAccessTokenClaims`). No tool, resource or prompt has an `orgId` or `userId` field; a test checks this.
2. **The role is read from D1 on every `/mcp` request.** The token says who you are; the membership table says what you may do today. A removed or demoted user loses access on their next call, not when the token expires.
3. **One storage prefix, built in one place** (`tenantPrefix` in `identity.ts`). Listing reads only that prefix, so another user's note id simply reads as "not found". It never says "forbidden", so nobody can even learn that a note exists. The prefix builder refuses ids containing `:`.
4. **Client ID Metadata Documents (CIMD) first, Dynamic Client Registration (DCR) as a fallback.** The 2026-07-28 spec prefers CIMD. Both Claude (`claude.ai`) and ChatGPT (`https://chatgpt.com/oauth/client.json`) used CIMD when they connected.
5. **Tokens only go back to Claude, ChatGPT or localhost.** Registration is open (the apps register before anyone signs in), so `validateRedirectUri` also requires the redirect host to be on the allowlist. Without it, anyone could register a look-alike app and phish a token.
6. **The consent page shows who and where.** It verifies Better Auth's signed link first (no Allow button on a changed link), then shows the app's name, the host the token returns to, and the name of the signed-in account, all HTML-escaped.
7. **Google sign-in only, with `prompt: select_account`.** We never store a password, and Google asks which account to use every time.
8. **No email leaves our server.** The personal company is named "Personal workspace", and `list_company_members` returns name, role and a short user id, never the email.
9. **D1 migrations are a committed SQL file**, applied with `wrangler d1 migrations apply`, instead of a `/migrate` HTTP endpoint.

## Run, test and deploy

Run every command from `step-04-auth/`.

One-time setup (done by me, the values never go in a file in this repo):

- A Google Cloud OAuth client (type Web application) with redirect URIs `https://learn-mcp-step-04.psqasim.workers.dev/api/auth/callback/google` and `http://localhost:8787/api/auth/callback/google`; consent screen External, in Testing, with my two test accounts as test users.
- Secrets: `npx wrangler secret put BETTER_AUTH_SECRET` (a random value from `openssl rand -base64 32`), `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. For local work, the same three plus `BETTER_AUTH_URL=http://localhost:8787` go in `.dev.vars` (see `.dev.vars.example`).

```bash
npm install
npx wrangler d1 migrations apply learn-mcp-step-04-auth --local    # local D1
npm run typecheck
npm test                                                           # 43 tests, no Google needed
npx wrangler d1 migrations apply learn-mcp-step-04-auth --remote   # before the first deploy
npm run deploy
```

## Results

- **Tests: 43 of 43 pass**, in six files. The tests run as signed-in users through the same handler and the same `withIdentity()` as production, with fake test-only secrets.
  - `test/isolation.test.ts` (9): A and B can't list, read or delete each other's notes; resources are hidden too; two users of the same company stay apart; KV keys carry the prefix; no tool takes a company or user id; a member gets the 403-style error; an admin sees names and roles with no `@`; another company's admin sees nobody from company A.
  - `test/cimd-fetch.test.ts` (7): only Claude's and ChatGPT's metadata URLs are accepted; plain HTTP and POST are refused without a request; a redirect is refused; a body that announces or grows past 64 KB is refused, and reading stops at the limit.
  - `test/auth.test.ts` (11): no token, a garbage token, or a well-formed token signed with someone else's key returns 401 with `WWW-Authenticate`; discovery metadata; the pages don't echo URL text; a changed consent link has no Allow button; the redirect allowlist (8 cases); the consent page names the app, host and signed-in account, escaped; HTML escaping; role lookup in D1 (an owner counts as admin, a non-member gets nothing); no server without an identity; the prefix refuses `:`.
  - The 16 Step 02 and 03 tests, now running as user A.
- **Typecheck:** clean.
- **Live:** `/mcp` without a token returns `401` with `WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource/mcp"`. The metadata names our `/mcp` as the resource and `/api/auth` as the authorization server.
- **Claude (claude.ai), account A:**
  - Claude detected the OAuth sign-in and CIMD by itself.
  - Our sign-in page (`claude-2.png`), then Google, then the consent page "Allow Claude… you go back to claude.ai" (`claude-3.png`).
  - All five tools are listed, including the admin tool (`claude-4.png`).
  - `create_note` and then `list_notes` and `get_note` work (`claude.png`).
- **ChatGPT, account B (a different Google account):**
  - The consent page shows "Allow ChatGPT… chatgpt.com" (`chatgpt-2.png`).
  - `list_notes` returns "No notes found", and A's note id returns "Note not found" (`chatgpt.png`).
  - D1 then held 2 users, 2 companies and 2 memberships, which confirms that B really was a second user.
- **Grades (end-of-step review, by Claude):**

  | Area | Round 0 | Round 1 | Evidence |
  | --- | --- | --- | --- |
  | Correctness | 9.5 | 9.5 | 43/43 tests after the review fixes; Claude (A) and ChatGPT (B) work live; the KV list delay and an occasional CIMD fetch failure are platform limits, recorded below |
  | Security and tenant isolation | 9.3 | 9.5 | Live A-vs-B proof (2 users in D1, B gets "not found"); redirect allowlist; signed consent that now names the account; no secret or email in git. Open: no rate limit on registration (Step 16) |
  | Clarity | 9.2 | 9.5 | One shared test client instead of three copies; one `withIdentity()` for the identity handoff; comments explain why |

  Round 1 changed: the consent page shows the signed-in account's name; the three older test files use the shared test client; `withIdentity()` replaced two copies of the identity handoff. The second-AI review is below.

## Problems found while testing, and what I did

- **`list_notes` was empty right after `create_note` in Claude.** Workers KV `list()` is eventually consistent: a new key can take up to about 60 seconds to appear in a list, while `get` finds it at once. A minute later the list showed the note. Recorded as a known gap; KV is meant for data that may be a minute stale.
- **ChatGPT first connected as account A, not B.** Our server's sign-in cookie from the Claude test was still in the browser, so Better Auth skipped Google. I checked the user count in D1 (1 user) before calling it a leak, then reconnected B in a clean browser. Fix: the consent page now says which account is signed in.
- **Sign-in looped in Brave.** After Google, the OAuth flow fell back to `/sign-in` instead of continuing to consent, because the hidden state that carries the request was lost. Fix: the sign-in page now sends people back to our own `/api/auth/oauth2/authorize` with the app's original OAuth fields (a relative path; authorize checks every field again). A test covers it.
- **One `invalid_client: Failed to fetch metadata document` from ChatGPT.** Our Worker once failed to fetch `https://chatgpt.com/oauth/client.json`, though the same URL returned 200 from my machine and the next attempt worked. Recorded as a known gap.

## Second-AI review

ChatGPT (free, so not Codex) reviewed a zip of the step folder, without `NOTES.md`, `.dev.vars` or the screenshots, so it never saw Claude's grades. It reviewed the code statically and ran nothing.

**Its grades:** correctness 8.5, security and tenant isolation 7.5, clarity 9 (overall 8.3). Its main conclusion: identity comes from a verified token, the current role from D1, and every data access is scoped to the caller, which is the core of Step 04.

| Finding | Severity (its view) | My decision |
| --- | --- | --- |
| S2: the CIMD 64 KB limit was checked only after `arrayBuffer()` had read the whole body | High | **Fixed.** Refuse when `Content-Length` is too big, and read the stream in chunks, cancelling as soon as it passes 64 KB. |
| S4: no tests for the CIMD fetch | Medium | **Fixed.** New `test/cimd-fetch.test.ts` (7 tests). |
| S6: token tests only covered a missing or garbage token | Medium | **Partly fixed.** Added a well-formed token with our issuer and audience but someone else's signature, which gets 401. Issuer, audience and expiry checks are done by Better Auth's `requireMcpAuth`; a removed member is covered by the `resolveIdentity` test. |
| C4: no company picker; the first company is taken | Medium | **Documented** under Known gaps: one personal company per user in Step 04. |
| S3: no IP pinning for CIMD | Medium | **Kept as a known gap.** Not possible with `fetch` on Workers, and Workers can't reach private networks; the host allowlist and no-redirect rule remain. |
| S5: localhost redirects allow any port and path | Low | **Not changed.** A loopback redirect only reaches the user's own machine, OAuth for native apps (RFC 8252) allows any port, and the MCP Inspector's port varies. |
| C5: the `as unknown as ExecutionContext` cast | Minor | **Not changed.** It lives in one documented place, `withIdentity()`, because the agents handler takes a full `ExecutionContext`. |
| C6: `src/index.ts` does a lot | Minor | **Not changed.** About 70 lines of routing; the reviewer also said not to prioritise it. |

Its "could not verify" list (deployment, Google sign-in, Claude and ChatGPT, the production migration and secrets) is covered by the live checks and screenshots above. After the fixes: typecheck clean, 43/43 tests, redeployed.

## Known gaps

- **One company per user in Step 04.** The README talks about "the company they chose when they connected". Here every user has exactly one company (their personal one), so there is nothing to choose and the server takes it automatically. The token still carries the company, and every request re-checks membership, so a user who later belongs to several companies can't reach one they aren't in; they just can't pick between them yet. A company picker (Better Auth's `postLogin` page) belongs with real multi-company tenants in Step 07.
- **KV list delay:** a new note can take up to about a minute to show in `list_notes` and `resources/list`.
- **CIMD fetches can fail now and then** from the Worker. Address pinning, which Better Auth asks for, isn't possible with `fetch` on Workers; the host allowlist, HTTPS only, no redirects and a 5-second and 64 KB limit cover most of the risk.
- **Open registration has no rate limit.** Anyone can register DCR clients and fill the `oauthClient` table. Rate limiting arrives with hardening in Step 16.
- **The list-changed "doorbell"** rings for every listener on the same Worker copy, including other companies. It carries no data; each client re-reads its own scoped list.
- **Emails exist in D1** (`user.email`, Better Auth requires it). When a client asks for the `email` scope, it receives the signed-in user's own email; ChatGPT shows it under Connected accounts. Our tools, pages and logs never return an email.
- **A leftover session skips Google.** The consent page now names the signed-in account, but switching accounts still means Deny and a private window; there is no "sign out" button yet.

## Not verified

- Claude Desktop (only claude.ai was tested).
- The member 403 and a demotion taking effect live. Both are covered by tests, but every live user is the admin of their own personal company, and there is no invite flow yet.
- Refresh tokens over a long session.
- The optional SSO plugin and the Enterprise-Managed Authorization write-up (README prompt 9) were not done.

## What I learned

- **OAuth splits two jobs:** the authorization server (Better Auth) proves who you are and issues a token; the resource server (`/mcp`) only checks the token's signature, issuer, audience and expiry.
- **Identity must come from the token, never from the model.** If a tool took a user id as input, the model could ask for anyone's data.
- **A test that passes isn't the same as a live check.** The tests were green, but real clients showed the KV list delay, a session cookie skipping Google, and a browser losing the OAuth state.
- **Check the data before calling something a leak.** Counting users in D1 showed that "ChatGPT sees A's note" was really "ChatGPT signed in as A".
- **Open registration needs a redirect allowlist,** or anyone can phish a token with a look-alike app.

## Reflection

- **What I learned:** how Google sign-in works with Better Auth and D1, and that the user and company must come from the verified token, never from the model.
- **What was hard and how I got past it:** live testing. ChatGPT first signed in as my other account because of an old session cookie, and Brave kept looping on sign-in. I used an incognito window, showed the signed-in name on the consent page, and fixed the sign-in callback.
- **What I will learn next on my own:** relational databases and normal forms with Neon Postgres (Step 05).

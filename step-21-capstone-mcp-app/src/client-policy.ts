// Which AI apps may connect, in one place.
//
// Registration (DCR) is open, because Claude and ChatGPT register before
// anyone signs in. Without a rule, anyone could register a client whose
// redirect URI points at their own site, send you a sign-in link, and receive
// your token when you click Allow. So tokens are only ever sent back to the
// AI apps we expect, or to this machine (localhost) for local testing with
// the MCP Inspector.
export const ALLOWED_CLIENT_HOSTS = new Set(["claude.ai", "chatgpt.com"]);

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function isAllowedRedirectUri(redirectUri: string): boolean {
  try {
    const url = new URL(redirectUri);
    if (url.username !== "" || url.password !== "" || url.hash !== "") return false;
    if (url.protocol === "https:" && ALLOWED_CLIENT_HOSTS.has(url.hostname)) return true;
    return (url.protocol === "http:" || url.protocol === "https:") && LOOPBACK_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

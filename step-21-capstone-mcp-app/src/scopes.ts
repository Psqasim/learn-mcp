// The two OAuth scopes of this server. A scope says what the connected app may
// do at all; the person's role, read from D1 on every request, still decides
// what that person may do.
export const READ_SCOPE = "stockroom:read";
export const WRITE_SCOPE = "stockroom:write";

// Whether Better Auth should send this sign-in to the company picker
// (/select-company). Pure, with no imports, so auth.ts can use it and the
// rules can be tested on their own:
// - The session's active company must be one the user still belongs to;
//   otherwise ask. (With no company at all there is nothing to pick, so
//   consent fails with a clear message instead.)
// - On a new sign-in, ask whenever there is more than one company.
// - On the way back from the picker (isContinuation), accept the choice. The
//   picker offers only the user's own companies, and Better Auth's set-active
//   endpoint checks membership too, so a valid choice never loops back.
export function needsCompanyPick(
  companyIds: string[],
  activeCompanyId: string | null | undefined,
  isContinuation: boolean,
): boolean {
  if (companyIds.length === 0) return false;
  const activeIsMine = typeof activeCompanyId === "string" && companyIds.includes(activeCompanyId);
  if (!activeIsMine) return true;
  if (isContinuation) return false;
  return companyIds.length > 1;
}

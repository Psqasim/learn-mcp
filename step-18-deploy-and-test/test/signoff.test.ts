// The release sign-off must stop a release nobody tested by hand (step 18).
import { describe, expect, it } from "vitest";
import { checkSignoff } from "../lib/signoff.mjs";

describe("release sign-off", () => {
  it("passes only for the version being released", () => {
    expect(checkSignoff("0.18.1", "0.18.1").ok).toBe(true);
    expect(checkSignoff("0.18.1", " 0.18.1\n").ok).toBe(true);
  });

  it("stops a release with no sign-off, and says what to set", () => {
    const result = checkSignoff("0.18.1", undefined);
    expect(result.ok).toBe(false);
    expect(result.message).toContain("RELEASE_SIGNOFF_VERSION=0.18.1");
    expect(checkSignoff("0.18.1", "").ok).toBe(false);
  });

  it("stops a release signed off for another version", () => {
    const result = checkSignoff("0.18.2", "0.18.1");
    expect(result.ok).toBe(false);
    expect(result.message).toContain("0.18.1");
  });
});

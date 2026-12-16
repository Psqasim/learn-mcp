// npm run signoff
// The production job stops here unless a person has recorded, for THIS version,
// that the manual pass on staging was done (RELEASE.md). The record is the
// variable RELEASE_SIGNOFF_VERSION of the GitHub environment "production".
import { readdirSync, readFileSync } from "node:fs";

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const signed = (process.env.RELEASE_SIGNOFF_VERSION ?? "").trim();
if (signed !== version) {
  console.error(`No sign-off for version ${version}: RELEASE_SIGNOFF_VERSION is "${signed || "not set"}".`);
  console.error("Run the manual pass on staging (RELEASE.md), then set the variable to this version.");
  process.exit(1);
}
console.log(`Sign-off recorded for version ${version}.`);

// Neon migrations are run by hand (the owner's connection string stays off CI),
// so the release also stops until a person records that the newest one ran.
const newest = readdirSync(new URL("../db/migrations/", import.meta.url))
  .filter((name) => name.endsWith(".sql"))
  .sort()
  .at(-1);
const migrated = (process.env.RELEASE_NEON_MIGRATION ?? "").trim();
if (migrated !== newest) {
  console.error(`The newest Neon migration is ${newest}, but RELEASE_NEON_MIGRATION is "${migrated || "not set"}".`);
  console.error("Run npm run migrate against production (RELEASE.md), then set the variable to that file name.");
  process.exit(1);
}
console.log(`Neon migrations recorded up to ${newest}.`);

// npm run signoff
// The production job stops here unless a person has recorded, for THIS version,
// that the manual pass on staging was done (RELEASE.md). The record is the
// variable RELEASE_SIGNOFF_VERSION of the GitHub environment "production".
import { readFileSync } from "node:fs";

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const signed = (process.env.RELEASE_SIGNOFF_VERSION ?? "").trim();
if (signed !== version) {
  console.error(`No sign-off for version ${version}: RELEASE_SIGNOFF_VERSION is "${signed || "not set"}".`);
  console.error("Run the manual pass on staging (RELEASE.md), then set the variable to this version.");
  process.exit(1);
}
console.log(`Sign-off recorded for version ${version}.`);

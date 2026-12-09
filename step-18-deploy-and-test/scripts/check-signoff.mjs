// Run by the production job before it deploys anything (step 18).
import { readFile } from "node:fs/promises";
import { checkSignoff } from "../lib/signoff.mjs";

const { version } = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const result = checkSignoff(version, process.env.RELEASE_SIGNOFF_VERSION);
console.log(result.ok ? `ok   ${result.message}` : `FAIL ${result.message}`);
process.exit(result.ok ? 0 : 1);

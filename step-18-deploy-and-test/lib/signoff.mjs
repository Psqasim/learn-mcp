// The release sign-off (step 18). Automated evals need an Anthropic key, which
// not every team has, so the production job does not trust "the staging job was
// green". It needs a person to have recorded, for THIS version, that the manual
// pass in TEST-PLAN.md was done on staging. The record is a variable of the
// GitHub Environment "production", set by the reviewer before approving.
export function checkSignoff(version, signedOffVersion) {
  if (!signedOffVersion) {
    return { ok: false, message: `No sign-off recorded. After the manual pass on staging, set RELEASE_SIGNOFF_VERSION=${version} in the production environment's variables, then approve.` };
  }
  if (signedOffVersion.trim() !== version) {
    return { ok: false, message: `The sign-off is for ${signedOffVersion}, but this release is ${version}. Run the manual pass for this version and update RELEASE_SIGNOFF_VERSION.` };
  }
  return { ok: true, message: `Release ${version} is signed off.` };
}

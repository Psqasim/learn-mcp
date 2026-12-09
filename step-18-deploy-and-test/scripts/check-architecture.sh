#!/usr/bin/env bash
# Fails a change that crosses one of the boundaries in ARCHITECTURE.md.
#
# What it CANNOT catch: it is a text search, not a type checker. It misses a
# boundary crossed through an alias or a re-export (const d = env.DB), a name
# built from strings (env["HYPER" + "DRIVE"]), a dynamic import with a computed
# path, SQL that is split across lines, and anything inside a file a rule
# allows. It does not check what the code does at run time: the tests do that.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 2

for folder in src widgets test; do
  [ -d "$folder" ] || { echo "ARCHITECTURE CHECK: folder '$folder' is missing"; exit 2; }
done

failed=0

# rule <id> <what it says> <folder> <regex> <allowed files regex> [allowed line regex]
rule() {
  local id="$1" text="$2" folder="$3" pattern="$4" allowed="$5" fine="${6:-^$}" hits status
  hits=$(grep -rnE --include='*.ts' --include='*.tsx' --exclude='widgets.generated.ts' -- "$pattern" "$folder")
  status=$?
  # grep: 0 found, 1 not found, anything else is a failed search.
  if [ "$status" -gt 1 ]; then
    echo "ARCHITECTURE CHECK: the search for $id failed"
    exit 2
  fi
  # Comment lines are not code.
  hits=$(printf '%s\n' "$hits" | grep -vE '^[^:]+:[0-9]+:[[:space:]]*(//|\*|/\*)' | grep -vE "^($allowed):" | grep -vE -- "$fine" | grep -v '^$')
  if [ -n "$hits" ]; then
    echo "FAIL $id: $text"
    printf '%s\n' "$hits" | sed 's/^/  /'
    failed=1
  fi
}

rule R1 "only src/db.ts imports the database driver (types are allowed)" src \
  "(^|[;[:space:]])import[[:space:]]+(\{[^}]*\}|[A-Za-z_*][^'\"{]*)[[:space:]]+from[[:space:]]+['\"]pg['\"]|(require|import)\([[:space:]]*['\"]pg['\"]|^[[:space:]]*import[[:space:]]+['\"]pg['\"]" \
  'src/db\.ts'
rule R2 "only src/db.ts opens a transaction or sets the tenant" src \
  "set_config|query\([[:space:]]*['\"\`](BEGIN|COMMIT|ROLLBACK)" 'src/db\.ts'
rule R3 "only src/db.ts connects: everyone else uses forTenant" src \
  "withDb[[:space:]]*[<(]|env\.HYPERDRIVE" 'src/db\.ts'
rule R4 "only src/settings.ts touches the KV cache" src \
  "env\.SETTINGS" 'src/settings\.ts'
rule R5 "a Durable Object is named only by tenantObjectName" src \
  "USER_STATE\.(idFromName|getByName|idFromString|newUniqueId|get)\(" 'src/none' \
  "USER_STATE\.(idFromName|getByName)\(tenantObjectName\("
rule R6 "sign-in secrets are read only by src/auth.ts" src \
  "env\.(BETTER_AUTH_SECRET|GOOGLE_CLIENT_ID|GOOGLE_CLIENT_SECRET)" 'src/auth\.ts'
rule R7 "the confirmation key is read only by src/confirm.ts" src \
  "env\.REQUEST_STATE_KEY" 'src/confirm\.ts'
rule R8 "no input schema takes a company or user id (queue envelopes excepted)" src \
  "(orgId|userId|org_id|user_id|organizationId)['\"]?[[:space:]]*:[[:space:]]*z\." \
  'src/imports\.ts|src/event-delivery\.ts|src/report-workflow\.ts'
rule R9 "widgets never import the server or the database driver" widgets \
  "from[[:space:]]+['\"](pg|cloudflare:[a-z]+)['\"]|from[[:space:]]+['\"](\.\./)+src/" 'widgets/none'

if [ "$failed" -ne 0 ]; then
  echo "Architecture check failed."
  exit 1
fi
echo "Architecture check passed: 9 rules."

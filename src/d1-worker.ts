// Reviewed production D1 recipe. No caller-supplied shell, paths or binding identity.
export const D1_PLACEHOLDER = "REPLACE_AFTER_WRANGLER_D1_CREATE";
export const D1_CONFIG = "wrangler.production.jsonc";
export const D1_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class D1RecipeError extends Error {
  constructor(readonly code: string, message: string, readonly requiredPermissions: string[] = []) { super(message); }
}

export function d1DatabaseName(repository: string): string {
  // No lossy normalization/truncation: different repositories must never alias.
  const match = /^Trigenys\/([a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?)$/.exec(repository);
  if (!match) throw new D1RecipeError("D1_DATABASE_NAME_INVALID", "D1 requires a canonical lowercase Trigenys repository slug of at most 60 characters.");
  return match[1] + "-db";
}

export function validateD1Gate(runtime: string, gate: unknown): void {
  if (gate === undefined) return;
  if (runtime !== "typescript-wrangler") {
    throw new D1RecipeError("D1_RUNTIME_FORBIDDEN", "Managed D1 requires typescript-wrangler.");
  }
  if (!gate || typeof gate !== "object" || Array.isArray(gate) || Object.keys(gate).join(",") !== "recipe") {
    throw new D1RecipeError("D1_GATE_INVALID", "Managed D1 accepts only the recipe field.");
  }
  if ((gate as { recipe?: unknown }).recipe !== "migrations") {
    throw new D1RecipeError("D1_RECIPE_FORBIDDEN", "Managed D1 must use the reviewed migrations recipe.");
  }
}

// Serialized into the build command. Parse JSONC using the installed TypeScript
// compiler (already required by the reviewed check recipe); emit JSON in a
// sibling temporary file so main and migrations paths retain their semantics.
const PREPARE_CONFIG = [
  'const fs=require("node:fs"),ts=require("typescript");',
  'const [source,target,name,id,worker,account]=process.argv.slice(1);',
  'const parsed=ts.parseConfigFileTextToJson(source,fs.readFileSync(source,"utf8"));',
  'const c=parsed.config;',
  'const reject=()=>{console.error("AppFactory D1: production config must declare the expected Worker, one DB binding, deterministic database_name, migration directory and managed database_id.");process.exit(1);};',
  'if(parsed.error||!c||typeof c!=="object"||Array.isArray(c)||c.name!==worker||(c.account_id!==undefined&&c.account_id!==account)||!Array.isArray(c.d1_databases)||c.d1_databases.length!==1)reject();',
  'const d=c.d1_databases[0];',
  'if(!d||d.binding!=="DB"||d.database_name!==name||d.migrations_dir!=="migrations"||(d.database_id!=="REPLACE_AFTER_WRANGLER_D1_CREATE"&&d.database_id!==id)||d.preview_database_id!==undefined)reject();',
  'if(!fs.existsSync("migrations")||!fs.statSync("migrations").isDirectory()||!fs.readdirSync("migrations",{withFileTypes:true}).some(x=>x.isFile()&&x.name.endsWith(".sql")))reject();',
  'd.database_id=id;',
  'fs.writeFileSync(target,JSON.stringify(c));'
].join("");

export function d1DeployCommand(base: string, wrangler: string, identity: {
  databaseName: string; databaseId: string; workerName: string; accountId: string;
}): string {
  const { databaseName, databaseId, workerName, accountId } = identity;
  if (!/^[a-z0-9][a-z0-9-]{0,59}-db$/.test(databaseName) ||
      !D1_UUID.test(databaseId) || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(workerName) ||
      !/^[a-z0-9]{32}$/i.test(accountId)) {
    throw new D1RecipeError("D1_IDENTITY_INVALID", "Managed D1 provider identity is invalid.");
  }
  if (!["./node_modules/.bin/wrangler", "npm exec --no -- wrangler"].includes(wrangler) ||
      base !== wrangler + " deploy --config " + D1_CONFIG + " --keep-vars") {
    throw new D1RecipeError("D1_DEPLOY_RECIPE_FORBIDDEN", "Managed D1 requires the reviewed production Wrangler config recipe.");
  }
  const temp = '"$APPFACTORY_D1_CONFIG"';
  return "( " + [
    'APPFACTORY_D1_CONFIG="$(mktemp .appfactory-d1.XXXXXX.jsonc)"',
    'trap \'rm -f "$APPFACTORY_D1_CONFIG"\' EXIT',
    "node -e '" + PREPARE_CONFIG + "' " + D1_CONFIG + " " + temp + " " + databaseName + " " + databaseId + " " + workerName + " " + accountId,
    "CI=true " + wrangler + " d1 migrations apply " + databaseName + " --remote --config " + temp,
    base.replace(D1_CONFIG, temp)
  ].join(" && ") + " )";
}

// The Workers Builds settings API documents a 256-character command limit.
// Bind the short trigger command to the exact non-secret deployment recipe.
// A missing, stale or altered build variable must never reach Wrangler.
export async function d1TriggerCommand(recipe: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(recipe));
  const digest = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
  return `test "$(printf %s "$APPFACTORY_DEPLOY_COMMAND" | sha256sum | cut -d ' ' -f1)" = '${digest}' && bash -lc "$APPFACTORY_DEPLOY_COMMAND"`;
}

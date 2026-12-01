import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const root = new URL('../', import.meta.url);
const runtime = '0523510a8e42290df3bae5749d034b1637569af5';
const broker = 'https://appfactory-project-token-broker.lawrynnjennifer.workers.dev/v1/github/user-token';
const blueprintPaths = fs
  .readdirSync(new URL('blueprints/', root), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => `blueprints/${entry.name}/.github/workflows/project-automation.yml`)
  .filter((path) => fs.existsSync(new URL(path, root)))
  .sort();
const platformPath = '.github/workflows/project-automation.yml';

test('Project Automation contract covers every blueprint that ships the workflow', () => {
  assert.ok(blueprintPaths.length >= 5, `expected at least 5 blueprints, found ${blueprintPaths.length}`);
});

for (const path of blueprintPaths) {
  test(`${path} uses the zero-PAT Project broker contract`, () => {
    const workflow = fs.readFileSync(new URL(path, root), 'utf8');

    assert.doesNotMatch(workflow, /PROJECT_TOKEN|secrets\.PROJECT_TOKEN|project_token:/);
    assert.doesNotMatch(workflow, /client_secret|TOKEN_ENCRYPTION_KEY|GITHUB_CLIENT_SECRET/i);
    assert.match(workflow, /id-token: write/);
    assert.match(
      workflow,
      new RegExp(`reusable-project-automation\\.yml@${runtime}`)
    );
    assert.match(workflow, /authentication: broker-user/);
    assert.ok(workflow.includes(`broker_url: ${broker}`));
    assert.ok(workflow.includes(`appfactory_ref: ${runtime}`));
    assert.match(workflow, /config_path: \.github\/project-config\.json/);
    assert.match(workflow, /issue_number: \$\{\{ inputs\.issue_number \}\}/);
  });
}

test('AppFactory and all generated product blueprints share one Project automation workflow', () => {
  const workflows = [platformPath, ...blueprintPaths].map((path) =>
    fs.readFileSync(new URL(path, root), 'utf8')
  );
  for (const workflow of workflows.slice(1)) {
    assert.equal(workflow, workflows[0], 'Project Automation workflows drifted: align the runtime pin everywhere');
  }
});


test('generic TypeScript API release is manual-only until the product opts in', () => {
  const workflow = fs.readFileSync(
    new URL('blueprints/typescript-api/.github/workflows/release.yml', root),
    'utf8'
  );

  assert.match(workflow, /workflow_dispatch:/);
  assert.doesNotMatch(workflow, /\n\s*push:/);
});

// TSES bootstrap metadata: not a security/compliance verification.
const securityProfiles = {
  "typescript-api": [
    "BASE",
    "WEB_API",
    "INFRA_SUPPLY_CHAIN"
  ],
  "entitlements": [
    "BASE",
    "WEB_API",
    "DATA_MULTITENANT",
    "TRUSTED_SERVICES",
    "INFRA_SUPPLY_CHAIN"
  ],
  "react-vite": [
    "BASE",
    "WEB_API",
    "INFRA_SUPPLY_CHAIN"
  ],
  "tauri-react": [
    "BASE",
    "DESKTOP_OFFLINE",
    "INFRA_SUPPLY_CHAIN"
  ],
  "android-compose": [
    "BASE",
    "MOBILE",
    "INFRA_SUPPLY_CHAIN"
  ]
};
for (const [preset, profiles] of Object.entries(securityProfiles)) {
  test(`${preset} seeds an unevaluated TSES profile`, () => {
    const policy = JSON.parse(fs.readFileSync(new URL(`blueprints/${preset}/.appfactory/security-profile.json`, root), 'utf8'));
    assert.equal(policy.schemaVersion, 1);
    assert.equal(policy.standard.id, 'TSES');
    assert.equal(policy.standard.version, '1.0');
    assert.match(policy.standard.revision, /^[0-9a-f]{40}$/);
    assert.equal(policy.standard.url, `https://github.com/Trigenys/trigenys-engineering-os/blob/${policy.standard.revision}/docs/quality/SECURE_ENGINEERING_STANDARD.md`);
    assert.equal(policy.preset, preset);
    assert.deepEqual(policy.profiles, profiles);
    assert.equal(policy.profileReviewRequired, true);
    assert.equal(policy.verificationStatus, 'NOT_EVALUATED');
    assert.equal(policy.enforcement, 'REVIEW_REQUIRED');
    assert.deepEqual(policy.evidence, []);
  });
}

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const root = new URL('../', import.meta.url);
const runtime = '7c8675e1f01e8db6fc20c3461f660a13e334672c';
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
    assert.ok(workflow.includes("runs_on: ${{ vars.PROJECT_RUNS_ON || '\"ubuntu-latest\"' }}"), 'Runner choice must reach the immutable workflow');
    assert.match(workflow, /config_path: \.github\/project-config\.json/);
    assert.match(workflow, /issue_number: \$\{\{ inputs\.issue_number \}\}/);
  });
}

test('Generated products share a read-only default and the platform opts in explicitly', () => {
  const workflows = blueprintPaths.map((path) => fs.readFileSync(new URL(path, root), 'utf8'));
  for (const workflow of workflows) {
    assert.equal(workflow, workflows[0], 'Generated Project Automation workflows drifted');
    assert.doesNotMatch(workflow, /reconcile-merged-issue:|issues: write/);
  }
  const platform = fs.readFileSync(new URL(platformPath, root), 'utf8');
  assert.ok(platform.includes(`reusable-project-automation.yml@${runtime}`));
  assert.ok(platform.includes(`broker_url: ${broker}`));
  assert.match(platform, /reconcile-merged-issue:/);
  assert.match(platform, /sync-merged-issue:/);
  const policy = JSON.parse(fs.readFileSync(new URL('.github/issue-reconciliation-policy.json', root), 'utf8'));
  assert.equal(policy.repository, 'Trigenys/appfactory');
  assert.equal(policy.mergeDrivenImplementation, true);
  assert.ok(policy.reviewerIds.length > 0);
});


test('generic TypeScript API release is manual-only until the product opts in', () => {
  const workflow = fs.readFileSync(
    new URL('blueprints/typescript-api/.github/workflows/release.yml', root),
    'utf8'
  );

  assert.match(workflow, /workflow_dispatch:/);
  assert.doesNotMatch(workflow, /\n\s*push:/);
});

test('Worker blueprints keep public fetch so Worker-to-Worker calls on workers.dev do not hit Cloudflare 1042', () => {
  const configs = fs
    .readdirSync(new URL('blueprints/', root), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `blueprints/${entry.name}/wrangler.jsonc`)
    .filter((path) => fs.existsSync(new URL(path, root)));
  assert.ok(configs.length > 0);
  for (const path of configs) {
    const text = fs.readFileSync(new URL(path, root), 'utf8');
    assert.match(text, /"compatibility_flags"\s*:\s*\[[^\]]*"global_fetch_strictly_public"/, path);
  }
});

import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { classifyChanges } from "../scripts/ci-impact.mjs";
// FinOps contracts run within the existing core CI gate, no extra runner.
import "./finops-usage.test.mjs";
import "./finops-compare.test.mjs";
import "./finops-ledger.test.mjs";
import "./finops-budget.test.mjs";

const config = JSON.parse(fs.readFileSync(".appfactory/ci-impact.json", "utf8"));

test("frontend-only blueprint changes run only the webapp gate", () => {
  const result = classifyChanges(["blueprints/react-vite/src/App.tsx"], config);
  assert.deepEqual(result.gates, {
    core: false,
    android: false,
    desktop: false,
    webapp: true,
    service: false
  });
});


test("generic service blueprint changes run only the service gate", () => {
  const result = classifyChanges(["blueprints/typescript-api/src/server.ts"], config);
  assert.deepEqual(result.gates, {
    core: false,
    android: false,
    desktop: false,
    webapp: false,
    service: true
  });
});

test("platform provisioner changes run core plus their platform gate", () => {
  const result = classifyChanges(["src/mobile-provisioning.ts"], config);
  assert.equal(result.gates.core, true);
  assert.equal(result.gates.android, true);
  assert.equal(result.gates.desktop, false);
  assert.equal(result.gates.webapp, false);
  assert.equal(result.gates.service, false);
});

test("global CI surfaces invalidate every gate", () => {
  const result = classifyChanges([".github/workflows/ci.yml"], config);
  assert.equal(result.forcedAll, true);
  assert.deepEqual(result.gates, {
    core: true,
    android: true,
    desktop: true,
    webapp: true,
    service: true
  });
});

test("documentation and provisioning requests do not trigger product CI", () => {
  const result = classifyChanges([
    "README.md",
    "docs/architecture.md",
    ".appfactory/requests/example.json"
  ], config);
  assert.deepEqual(result.gates, {
    core: false,
    android: false,
    desktop: false,
    webapp: false,
    service: false
  });
  assert.equal(result.ignored.length, 3);
});

test("unknown files fail safe into core instead of silently skipping CI", () => {
  const result = classifyChanges(["future/new-surface.config"], config);
  assert.equal(result.gates.core, true);
  assert.deepEqual(result.fallback, ["future/new-surface.config"]);
});

test("UI Registry changes run core and webapp, not unrelated platform gates", () => {
  const result = classifyChanges(["ui-registry/components/UiButton.tsx"], config);
  assert.equal(result.gates.core, true);
  assert.equal(result.gates.webapp, true);
  assert.equal(result.gates.android, false);
  assert.equal(result.gates.desktop, false);
  assert.equal(result.gates.service, false);
});

test("product README tooling changes run only the separate documentation gate", () => {
  const result = classifyChanges([
    "scripts/product-readme-contract.mjs",
    "test/product-readme-contract.test.mjs",
    ".github/workflows/reusable-readme-quality.yml"
  ], config);
  assert.equal(result.forcedAll, false);
  assert.equal(result.ignored.length, 3);
  assert.ok(Object.values(result.gates).every((value) => value === false));
});

test("presentation contract belongs to independent README quality CI, not full platform CI", () => {
  const result = classifyChanges(["scripts/product-readme-presentation.mjs", "test/product-readme-presentation.test.mjs"], config);
  assert.ok(Object.values(result.gates).every(value => value === false));
  assert.equal(result.ignored.length, 2);
});

test("AppFactory self-readme changes only trigger README quality workflow", () => {
  const result = classifyChanges(["README.md", ".appfactory/readme-contract.json"], config);
  assert.equal(result.forcedAll, false);
  assert.equal(result.ignored.length, 2);
  assert.ok(Object.values(result.gates).every((enabled) => enabled === false));
});

test("every Project Automation workflow change runs the core contract gate", () => {
  const workflows = [
    ".github/workflows/project-automation.yml",
    ...fs
      .readdirSync("blueprints", { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `blueprints/${entry.name}/.github/workflows/project-automation.yml`)
      .filter((file) => fs.existsSync(file))
  ];
  assert.ok(workflows.length > 1);
  for (const file of workflows) {
    const result = classifyChanges([file], config);
    assert.equal(result.gates.core, true, `${file} must trigger the core gate that validates the pinned runtime`);
    assert.deepEqual(result.fallback, [], `${file} must be routed explicitly, not by fallback`);
  }
});

test("real README migration surfaces retain independent documentation ownership", () => {
  const cases = [
    ["README.md", ".appfactory/readme-contract.json", "docs/product-readme-contract.md"],
    ["docs/product-readme-contract.md", "docs/engineering-lessons.md"],
    ["README.md", ".appfactory/readme-contract.json", "scripts/product-readme-contract.mjs", "test/product-readme-workflow.test.mjs"]
  ];
  for (const files of cases) {
    const result = classifyChanges(files, config);
    assert.deepEqual(result.ignored, files);
    assert.deepEqual(result.fallback, []);
    assert.ok(Object.values(result.gates).every(enabled => enabled === false));
  }
});

test("README migration never exempts a global policy or dependency change", () => {
  for (const surface of config.forceAll.files) {
    const result = classifyChanges(["README.md", ".appfactory/readme-contract.json", surface], config);
    assert.equal(result.forcedAll, true, surface);
    assert.ok(Object.values(result.gates).every(Boolean), surface);
  }
});

test("mixed documentation and runtime changes preserve the runtime's gates", () => {
  for (const runtime of ["src/index.ts", "blueprints/android-compose/build.gradle.kts",
    "blueprints/tauri-react/src-tauri/Cargo.toml", "blueprints/react-vite/src/App.tsx",
    "blueprints/typescript-api/src/server.ts", "future/new-surface.config"]) {
    assert.deepEqual(classifyChanges(["README.md", ".appfactory/readme-contract.json", runtime], config).gates,
      classifyChanges([runtime], config).gates, runtime);
  }
});


test("D1 Worker recipe and offline fixtures route to the core gate", () => {
  for (const file of ["src/d1-worker.ts", "src/brownfield-worker.ts", "src/service-cloudflare.ts", "test/d1-worker-build.test.mjs"]) {
    const result = classifyChanges([file], config);
    assert.equal(result.gates.core, true, file);
    assert.deepEqual(result.fallback, [], file);
  }
});

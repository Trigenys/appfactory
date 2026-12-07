import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

// Production uses TypeScript bundler resolution; Node's native TS loader needs an extension.
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "./blueprint-materializer" && context.parentURL?.endsWith("/repository-provisioning.ts")) {
      return nextResolve(specifier + ".ts", context);
    }
    return nextResolve(specifier, context);
  }
});
const { provisionNeutralRepository } = await import("../src/repository-provisioning.ts");
hooks.deregister();
const { validateCreateProject } = await import("../src/validation.ts");

const input = validateCreateProject({
  name: "Statecraft", slug: "statecraft", projectType: "repository",
  description: "Political simulation", private: true
});
const env = { GITHUB_OWNER: "Trigenys" };
const repository = {
  id: 123, name: "statecraft", full_name: "Trigenys/statecraft",
  html_url: "https://github.com/Trigenys/statecraft", default_branch: "main", private: true
};
const marker = {
  schemaVersion: 1, projectType: "repository", preset: "repository-only",
  blueprintVersion: 1, repositoryId: repository.id, repository: repository.full_name
};
const b64 = value => Buffer.from(value, "utf8").toString("base64");
const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const sources = [
  "blueprints/repository-only/README.md",
  "blueprints/repository-only/docs/README.md",
  "blueprints/repository-only/.appfactory/repository.json",
  "blueprints/repository-only/.github/project-config.json",
  "blueprints/tauri-react/.github/workflows/project-automation.yml",
  "blueprints/repository-only/AGENTS.md"
];

function mock(t, { existing = false, existingMarker = marker, privateRepo = true,
  changed = false, dirty = false, collision = false } = {}) {
  const calls = [];
  let headReads = 0;
  const target = "/repos/Trigenys/statecraft";
  const source = "/repos/Trigenys/appfactory";
  const response = (data, status = 200) => new Response(JSON.stringify(data), {status});
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async (url, init = {}) => {
    const path = String(url).replace("https://api.github.com", "");
    const method = init.method || "GET";
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({path, method, body});
    if (method === "GET" && path === target) return existing
      ? response({...repository, private: privateRepo}) : response({}, 404);
    if (method === "POST" && path === "/orgs/Trigenys/repos") return collision
      ? response({}, 422) : response(repository, 201);
    if (path === target + "/git/ref/heads/main") {
      headReads++;
      return response({object:{sha: changed && headReads > 1 ? "new-head" : "initial-head"}});
    }
    if (path.startsWith(target + "/contents/.appfactory/repository.json?ref=")) {
      return existingMarker === null ? response({},404) :
        response({encoding:"base64",content:b64(JSON.stringify(existingMarker))});
    }
    if (path === target + "/git/commits/initial-head") return response({parents: [],tree:{sha:"initial-tree"}});
    if (path === target + "/git/trees/initial-tree?recursive=1") return response({truncated:false,tree:[
      {path:"README.md",type:"blob"}, ...(dirty ? [{path:"other.txt",type:"blob"}] : [])
    ]});
    if (path === source + "/git/trees/main?recursive=1") return response({truncated:false,tree:sources.map((p,i)=>({
      path:p,mode:"100644",type:"blob",sha:"blob"+i
    }))});
    if (path.startsWith(source + "/git/blobs/blob")) {
      const i = Number(path.split("blob").at(-1));
      return response({encoding:"base64",content:b64(read(sources[i]))});
    }
    if (method === "POST" && path === target + "/git/trees") return response({sha:"tree"});
    if (method === "POST" && path === target + "/git/commits") return response({sha:"commit"});
    if (method === "PATCH" && path === target + "/git/refs/heads/main") return response({});
    throw new Error("Unexpected request: " + method + " " + path);
  };
  return calls;
}

test("validation defaults to private and rejects invalid repository requests", () => {
  const base = {name:"Test",slug:"test",projectType:"repository",description:"Research"};
  assert.equal(validateCreateProject(base).private,true);
  for (const change of [{private:false},{private:"true"},{slug:".github"},{slug:"Not Canonical"},
      {slug:undefined},{description:""},{preset:"tauri-react"},{platform:"windows"},{engine:"openpage"}]) {
    assert.throws(()=>validateCreateProject({...base,...change}));
  }
  assert.equal(validateCreateProject({name:"Example",projectType:"desktop",platform:"windows",preset:"tauri-react"}).projectType,"desktop");
});

test("creates private neutral repo using canonical workflow and identity marker", async t => {
  const calls = mock(t);
  const result = await provisionNeutralRepository("test",env,input);
  assert.equal(result.commitSha,"commit");
  assert.equal(result.replay,false);
  assert.equal(calls.find(c=>c.method==="POST" && c.path==="/orgs/Trigenys/repos").body.private,true);
  const entries = Object.fromEntries(calls.find(c=>c.method==="POST" && c.path.endsWith("/git/trees")).body.tree.map(e=>[e.path,e.content]));
  assert.deepEqual(Object.keys(entries).sort(),[
    ".appfactory/repository.json",".github/project-config.json",".github/workflows/project-automation.yml",
    "AGENTS.md","README.md","docs/README.md"
  ]);
  assert.equal(entries["AGENTS.md"],read(sources[5]));
  assert.deepEqual(JSON.parse(entries[".appfactory/repository.json"]),marker);
  assert.equal(entries[".github/workflows/project-automation.yml"],read(sources[4]));
  assert.equal(JSON.parse(entries[".github/project-config.json"]).project.title,"Statecraft Development");
  assert.match(entries["README.md"],/# Statecraft/);
  assert.equal(calls.at(-1).body.force,false);
  assert.deepEqual(calls.find(c=>c.method==="POST"&&c.path.endsWith("/git/commits")).body.parents,["initial-head"]);
});

test("completed replay is read only", async t => {
  const calls=mock(t,{existing:true});
  assert.equal((await provisionNeutralRepository("test",env,input)).replay,true);
  assert.ok(calls.every(c=>c.method==="GET"));
});

for (const [label, opts] of [
  ["missing marker",{existing:true,existingMarker:null}],
  ["foreign identity",{existing:true,existingMarker:{...marker,repositoryId:124}}],
  ["future version",{existing:true,existingMarker:{...marker,blueprintVersion:2}}],
  ["public repository",{existing:true,privateRepo:false}]
]) {
  test("fails closed: "+label, async t => {
    const calls=mock(t,opts);
    await assert.rejects(provisionNeutralRepository("test",env,input));
    assert.ok(calls.every(c=>c.method==="GET"));
  });
}

test("concurrent creation conflict is not adopted", async t => {
  const calls=mock(t,{collision:true});
  await assert.rejects(provisionNeutralRepository("test",env,input),/422/);
  assert.equal(calls.length,2);
});
test("dirty initial tree is preserved", async t => {
  const calls=mock(t,{dirty:true});
  await assert.rejects(provisionNeutralRepository("test",env,input),/untouched/);
  assert.ok(!calls.some(c=>c.method==="PATCH"||c.path.endsWith("/git/trees")&&c.method==="POST"));
});
test("concurrent head change blocks commit and ref update", async t => {
  const calls=mock(t,{changed:true});
  await assert.rejects(provisionNeutralRepository("test",env,input),/changed during bootstrap/);
  assert.ok(!calls.some(c=>c.method==="PATCH"||c.path.endsWith("/git/commits")&&c.method==="POST"));
});


test("all six project blueprints carry one consistent pinned APL entry", () => {
  const heading = "## Project and release lifecycle (TEOS APL)";
  const reference = "https://github.com/Trigenys/trigenys-engineering-os/blob/56d6ec647c0c2cdd061483d0aad0b5a9f6d1214d/skills/project-management/references/adaptive-project-lifecycle.md";
  const canonical = read("blueprints/repository-only/AGENTS.md").split(heading)[1];
  assert.ok(canonical.includes(reference));
  for (const preset of ["react-vite", "tauri-react", "android-compose", "typescript-api", "entitlements", "repository-only"]) {
    const content = read("blueprints/" + preset + "/AGENTS.md");
    const parts = content.split(heading);
    assert.equal(parts.length, 2, preset);
    assert.equal(parts[1], canonical, preset);
  }
});

import {
  BlueprintGitHubError,
  githubRequest,
  materializeBlueprint as materializeSharedBlueprint
} from "./blueprint-materializer";
import type { CreateProjectRequest, Env, GitHubRepository } from "./types";

const VERSION = 1;
const MARKER = ".appfactory/repository.json";
const PRESET = "repository-only";
const PROJECT_WORKFLOW = ".github/workflows/project-automation.yml";
const WORKFLOW_SOURCE = "blueprints/tauri-react/" + PROJECT_WORKFLOW;

type PrivateRepository = GitHubRepository & { id: number; private: boolean };

function assertIdentity(repository: PrivateRepository, owner: string, slug: string): void {
  if (
    repository.full_name.toLowerCase() !== (owner + "/" + slug).toLowerCase() ||
    !Number.isSafeInteger(repository.id) || repository.id <= 0 ||
    repository.private !== true || !repository.default_branch
  ) {
    throw new Error("Repository identity or private visibility does not match the bootstrap request.");
  }
}

function markdownText(value: string): string {
  return value.replace(/[\r\n\t]+/g, " ").replace(/[\\`*_{}\[\]<>#!|]/g, "\\$&");
}

export async function provisionNeutralRepository(
  token: string,
  env: Env,
  input: CreateProjectRequest & { slug: string }
): Promise<{ repository: GitHubRepository; commitSha: string; replay: boolean }> {
  if (input.projectType !== "repository" || input.private !== true ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(input.slug) || !input.description?.trim()) {
    throw new Error("Invalid private repository bootstrap request.");
  }
  const owner = env.GITHUB_OWNER || "Trigenys";
  const path = "/repos/" + encodeURIComponent(owner) + "/" + encodeURIComponent(input.slug);
  let repository: PrivateRepository | null;
  try {
    repository = await githubRequest<PrivateRepository>(token, path);
  } catch (error) {
    if (!(error instanceof BlueprintGitHubError) || error.status !== 404) throw error;
    repository = null;
  }

  if (repository) {
    assertIdentity(repository, owner, input.slug);
    const head = await githubRequest<{ object: { sha: string } }>(
      token, path + "/git/ref/heads/" + encodeURIComponent(repository.default_branch)
    );
    let file: { content: string; encoding: string };
    try {
      file = await githubRequest(token, path + "/contents/" + MARKER + "?ref=" + encodeURIComponent(head.object.sha));
    } catch (error) {
      if (!(error instanceof BlueprintGitHubError) || error.status !== 404) throw error;
      throw new Error("Repository already exists without the neutral AppFactory ownership marker; refusing adoption.");
    }
    if (file.encoding !== "base64") throw new Error("Unsupported ownership marker encoding.");
    const marker = JSON.parse(new TextDecoder().decode(
      Uint8Array.from(atob(file.content.replace(/\s+/g, "")), character => character.charCodeAt(0))
    ));
    if (marker?.schemaVersion !== 1 || marker.projectType !== "repository" ||
        marker.preset !== PRESET || marker.blueprintVersion !== VERSION ||
        marker.repositoryId !== repository.id ||
        marker.repository !== repository.full_name) {
      throw new Error("Repository ownership or blueprint version mismatch; refusing adoption or downgrade.");
    }
    return { repository, commitSha: head.object.sha, replay: true };
  }

  // A concurrent create conflict or an uncertain create outcome is not permission
  // to adopt an existing repository. Fail closed; successful replays use the marker.
  repository = await githubRequest<PrivateRepository>(
    token, "/orgs/" + encodeURIComponent(owner) + "/repos", {
      method: "POST",
      body: JSON.stringify({
        name: input.slug, description: input.description, private: true,
        auto_init: true, has_issues: true, has_projects: true, has_wiki: false
      })
    }
  );
  assertIdentity(repository, owner, input.slug);
  const head = await githubRequest<{ object: { sha: string } }>(
    token, path + "/git/ref/heads/" + encodeURIComponent(repository.default_branch)
  );
  const initial = await githubRequest<{ parents: unknown[]; tree: { sha: string } }>(
    token, path + "/git/commits/" + head.object.sha
  );
  const initialTree = await githubRequest<{ truncated: boolean; tree: { path: string; type: string }[] }>(
    token, path + "/git/trees/" + initial.tree.sha + "?recursive=1"
  );
  if (initial.parents.length !== 0 || initialTree.truncated ||
      initialTree.tree.length !== 1 || initialTree.tree[0].path !== "README.md" ||
      initialTree.tree[0].type !== "blob") {
    throw new Error("New repository is not an untouched README-only bootstrap; refusing to replace its tree.");
  }
  const identity = repository;
  const commitSha = await materializeSharedBlueprint({
    token, kind: "repository", preset: PRESET,
    source: { owner, repo: "appfactory", ref: "main" },
    targetOwner: owner, repository: identity, expectedHead: head.object.sha,
    extraFiles: async ({ tree }) => {
      const entry = tree.find(item => item.type === "blob" && item.path === WORKFLOW_SOURCE);
      if (!entry) throw new Error("Canonical Project Automation workflow is missing.");
      return [{ entry, targetPath: PROJECT_WORKFLOW }];
    },
    render(content, file) {
      if (file.targetPath === MARKER) {
        return JSON.stringify({
          schemaVersion: 1, projectType: "repository", preset: PRESET,
          blueprintVersion: VERSION, repositoryId: identity.id, repository: identity.full_name
        }, null, 2) + "\n";
      }
      if (file.targetPath === ".github/project-config.json") {
        const config = JSON.parse(content);
        config.project.owner = owner;
        config.project.title = input.name + " Development";
        return JSON.stringify(config, null, 2) + "\n";
      }
      if (file.targetPath === "README.md") {
        return content.replace("__PROJECT_NAME__", () => markdownText(input.name))
          .replace("__PROJECT_DESCRIPTION__", () => markdownText(input.description!));
      }
      return content;
    }
  });
  return { repository: identity, commitSha, replay: false };
}

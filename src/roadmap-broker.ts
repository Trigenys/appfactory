/// <reference types="@cloudflare/workers-types" />
import { WorkerEntrypoint } from "cloudflare:workers";
import { createGitHubAppJwt } from "./github";
import { ROADMAP_SOURCES, readRoadmap, roadmapAppCredentials, probeReconciliationPilot } from "./roadmap-reader";
import type { Env } from "./types";

/** Named private service binding only; no HTTP routes or token export. */
export class RoadmapBroker extends WorkerEntrypoint<Env> {
  async probeReconciliationPilot() {
    return probeReconciliationPilot(() => createGitHubAppJwt(this.env), fetch);
  }
  async readReconciliationPilot() {
    return probeReconciliationPilot(() => createGitHubAppJwt(this.env), fetch, Date.now(), true);
  }
  listRoadmapProjects(): string[] {
    return Object.keys(ROADMAP_SOURCES);
  }
  async readRoadmap(projectId: string) {
    return readRoadmap(projectId, () => createGitHubAppJwt(roadmapAppCredentials(projectId, this.env)), fetch, event => {
      // IDs come from the fixed registry; no raw GitHub responses or credentials.
      if (Object.hasOwn(ROADMAP_SOURCES, projectId)) console.warn("roadmap_upstream_failure", JSON.stringify({projectId,...event}));
    });
  }
}

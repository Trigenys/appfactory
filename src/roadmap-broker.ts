/// <reference types="@cloudflare/workers-types" />
import { WorkerEntrypoint } from "cloudflare:workers";
import { createGitHubAppJwt } from "./github";
import { ROADMAP_SOURCES, readRoadmap } from "./roadmap-reader";
import type { Env } from "./types";

/** Named private service binding only; no HTTP routes or token export. */
export class RoadmapBroker extends WorkerEntrypoint<Env> {
  listRoadmapProjects(): string[] {
    return Object.keys(ROADMAP_SOURCES);
  }
  async readRoadmap(projectId: string) {
    return readRoadmap(projectId, () => createGitHubAppJwt(this.env));
  }
}

/** Exact operator-approved Studio candidate, 2026-12-17 (renewed from 2026-12-08).
 * Evidence: Studio qualification run 50013515136 attempt 3 (revision cb9251c, Studio #203); explicit operator authorization
 * received for one isolated version only. Not a permission grant.
 * No mutable inputs, no reusable general-purpose deploy capability. */
export const STUDIO_APPROVED_FIRST_VERSION=Object.freeze({
  "schemaVersion": 1,
  "contract": "studio-first-version-upload:v1",
  "repository": "Trigenys/trigenys-studio",
  "environment": "staging",
  "worker": "trigenys-studio-staging-api",
  "workerId": "12cc1954c77c42a6abba85783de7922a",
  "revision": "cb9251c6221d9aa482429bda5684ffb6a46822b4",
  "archiveSha256": "7a19c58765c873a027027546a670e29db7de4c4df2a025289f4576ae42e33090",
  "configSha256": "60f83e1aa6c444a7ca68d18bc3cdb40af5a279fbe6ff427a94b04e3e54d4135c",
  "operation": "create-isolated-version",
  "activateTraffic": false,
  "publicIngress": false
} as const);

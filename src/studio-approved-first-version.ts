/** Exact operator-approved Studio candidate, 2026-12-08.
 * Evidence: Studio #66 comment 7509666823; explicit operator authorization
 * received for one isolated version only. Not a permission grant.
 * No mutable inputs, no reusable general-purpose deploy capability. */
export const STUDIO_APPROVED_FIRST_VERSION=Object.freeze({
  "schemaVersion": 1,
  "contract": "studio-first-version-upload:v1",
  "repository": "Trigenys/trigenys-studio",
  "environment": "staging",
  "worker": "trigenys-studio-staging-api",
  "workerId": "12cc1954c77c42a6abba85783de7922a",
  "revision": "6f740f124fe965953d29f15029b2356b04b812d9",
  "archiveSha256": "e084ae44ad3d54edd29f343a1cee0316a2096483c1d08ae81d68a6eba5664391",
  "configSha256": "60f83e1aa6c444a7ca68d18bc3cdb40af5a279fbe6ff427a94b04e3e54d4135c",
  "operation": "create-isolated-version",
  "activateTraffic": false,
  "publicIngress": false
} as const);

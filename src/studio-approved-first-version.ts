/** Exact operator-approved Studio candidate, 2026-12-17 (renewed from 2026-12-08).
 * Evidence: Studio qualification run 51983671627 attempt 3 (revision 7745c82, Studio #206); explicit operator authorization
 * received for one isolated version only. Not a permission grant.
 * No mutable inputs, no reusable general-purpose deploy capability. */
export const STUDIO_APPROVED_FIRST_VERSION=Object.freeze({
  "schemaVersion": 1,
  "contract": "studio-first-version-upload:v1",
  "repository": "Trigenys/trigenys-studio",
  "environment": "staging",
  "worker": "trigenys-studio-staging-api",
  "workerId": "12cc1954c77c42a6abba85783de7922a",
  "revision": "7745c82a6dd51c7b12ca6f3ce09355bca633f837",
  "archiveSha256": "e398d30e443b318430c99d58aaa762162944fb21e12a362b5ed7984ecf599b1e",
  "configSha256": "60f83e1aa6c444a7ca68d18bc3cdb40af5a279fbe6ff427a94b04e3e54d4135c",
  "operation": "create-isolated-version",
  "activateTraffic": false,
  "publicIngress": false
} as const);

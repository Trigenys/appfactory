/**
 * Reviewed declaration of who may receive which secret. A caller only ever names a secret or a host
 * declared here; it never supplies a target Worker, bucket, unit or recipient.
 * Ships empty: adding an entry is a reviewed change, see docs/host-secrets.md.
 */
export interface HostDefinition {
  id: string;
  /** Ed25519 public key of the host, raw 32 bytes in base64. Printed by `host-secrets enroll`. */
  signingKey: string;
  /** age recipient of the host. Printed by `host-secrets enroll`. */
  recipient: string;
}

export interface WorkerTarget {
  worker: string;
  /**
   * Two names: a verifier that accepts either value, used alternately for overlapping rotation.
   * One name: the Worker that presents the current value.
   */
  bindings: [string] | [string, string];
}

export type SecretSource =
  | { kind: "random" }
  | { kind: "r2-temporary"; bucket: string; prefix: string; ttlSeconds: number;
      permission: "object-read-write" | "object-read-only" };

export interface SecretDefinition {
  /** Also the systemd credential name on the host. */
  id: string;
  source: SecretSource;
  /** Hosts allowed to pull the value. Empty for a secret consumed by Workers only. */
  hosts: string[];
  /** systemd unit restarted after the credential changes. Required when `hosts` is not empty. */
  service?: string;
  workers: WorkerTarget[];
  /** Refuse to issue with fewer live recipients, for values that must survive the loss of a host. */
  minimumHosts?: number;
}

export interface HostSecretsCatalog { hosts: HostDefinition[]; secrets: SecretDefinition[] }

export const HOST_SECRETS_CATALOG: HostSecretsCatalog = { hosts: [], secrets: [] };

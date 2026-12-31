/**
 * Real host agent, real systemd and age, real broker (served on loopback with SQLite as D1).
 * Destructive for the machine it runs on: only for a disposable CI runner, as root.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import { promisify } from "node:util";
import { broker, database, workers } from "./harness.mjs";

assert.equal(process.env.CI, "true", "disposable CI runner only");
assert.equal(process.getuid?.(), 0, "run as root");

const exec = promisify(execFile);
const sh = async (command, ...args) =>
  (await exec(command, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })).stdout.trim();
const fails = async (command, ...args) => assert.rejects(exec(command, args), `${command} ${args.join(" ")} should have failed`);
const print = (value) => createHash("sha256").update(value).digest("hex").slice(0, 16);
const step = (text) => process.stdout.write("ok - " + text + "\n");
const URL_BASE = "http://127.0.0.1:8787";
const CREDSTORE = "/etc/credstore.encrypted";

const db = database(), cloud = workers(), catalog = { hosts: [], secrets: [] };
const env = { HOST_SECRETS_ENABLED: "true", COMMAND_CENTER_DB: db.d1 };
const deps = { ...cloud, authenticateOperator: async () => ({ actor: "ci" }), fetch: async () => { throw Error("unused"); } };
const handle = (request) => broker.handleHostSecrets(request, env, catalog, deps);
const operate = async (operation, extra) => (await handle(new Request(URL_BASE + "/infrastructure/host-secrets/operate",
  { method: "POST", body: JSON.stringify({ operation, ...extra }) }))).json();

const server = http.createServer(async (incoming, outgoing) => {
  const chunks = [];
  for await (const chunk of incoming) chunks.push(chunk);
  const response = await handle(new Request(URL_BASE + incoming.url,
    { method: incoming.method, headers: incoming.headers, body: Buffer.concat(chunks) }));
  outgoing.writeHead(response.status, Object.fromEntries(response.headers));
  outgoing.end(await response.text());
});
await new Promise((done) => server.listen(8787, "127.0.0.1", done));

try {
  await sh("sh", "infrastructure/host-secrets/install.sh", "ci-host", URL_BASE);
  const host = JSON.parse(await sh("appfactory-host-secrets", "enroll", "ci-host", URL_BASE));
  assert.deepEqual(JSON.parse(await sh("appfactory-host-secrets", "enroll", "ci-host", URL_BASE)), host);
  step("enrolment is idempotent and prints a public identity only");

  catalog.hosts.push(host);
  catalog.secrets.push(
    { id: "notify-token", source: { kind: "random" }, hosts: ["ci-host"], service: "e2e-consumer.service",
      workers: [{ worker: "verifier", bindings: ["TOKEN_A", "TOKEN_B"] }] },
    { id: "restic-password", source: { kind: "random" }, hosts: ["ci-host"], service: "e2e-backup.service", workers: [] });

  fs.writeFileSync("/etc/systemd/system/e2e-consumer.service", `[Service]
DynamicUser=yes
RuntimeDirectory=e2e-consumer
RuntimeDirectoryMode=0755
LoadCredentialEncrypted=notify-token:${CREDSTORE}/notify-token
ExecStart=/bin/sh -c 'sha256sum "$CREDENTIALS_DIRECTORY/notify-token" | cut -c1-16 > /run/e2e-consumer/print; exec sleep infinity'
`);
  fs.writeFileSync("/etc/systemd/system/e2e-backup.service", "[Service]\nType=oneshot\nExecStart=/bin/true\n");
  fs.writeFileSync("/etc/appfactory-host-secrets/hooks/restic-password", `#!/bin/sh
set -eu
{ if [ -n "$OLD_CREDENTIAL_FILE" ]; then sha256sum < "$OLD_CREDENTIAL_FILE" | cut -c1-16; else echo none; fi
  sha256sum < "$NEW_CREDENTIAL_FILE" | cut -c1-16; } > /var/lib/appfactory-host-secrets/hook-seen
`, { mode: 0o700 });
  // The scenario starts the unit faster than the default start limit allows; the timer never does.
  fs.mkdirSync("/etc/systemd/system/appfactory-host-secrets.service.d", { recursive: true });
  fs.writeFileSync("/etc/systemd/system/appfactory-host-secrets.service.d/e2e.conf", "[Unit]\nStartLimitIntervalSec=0\n");
  await sh("systemctl", "daemon-reload");
  await sh("systemd-analyze", "verify", "--recursive-errors=no",
    "/etc/systemd/system/appfactory-host-secrets.service", "/etc/systemd/system/appfactory-host-secrets.timer");

  const sync = () => sh("systemctl", "start", "appfactory-host-secrets.service");
  const consumerSees = async (expected) => {
    for (let attempt = 0; attempt < 50; attempt++) {
      if (fs.existsSync("/run/e2e-consumer/print") && fs.readFileSync("/run/e2e-consumer/print", "utf8").trim() === expected) return;
      await new Promise((done) => setTimeout(done, 100));
    }
    assert.fail("the consumer never saw the expected value");
  };

  assert.equal((await operate("reconcile")).results.every((r) => r.result === "ISSUED"), true);
  const first = cloud.secrets.get("verifier/TOKEN_A");
  await sync();
  await sh("systemctl", "start", "e2e-consumer.service");
  await consumerSees(print(first));
  assert.equal(fs.statSync(CREDSTORE + "/notify-token").mode & 0o777, 0o600);
  step("the authorised service receives the value through LoadCredentialEncrypted");

  const before = fs.statSync(CREDSTORE + "/notify-token").mtimeMs;
  await sync();
  assert.equal(fs.statSync(CREDSTORE + "/notify-token").mtimeMs, before);
  step("a converged sync writes nothing");

  await operate("rotate", { secret: "notify-token" });
  const second = cloud.secrets.get("verifier/TOKEN_B");
  assert.equal(cloud.secrets.get("verifier/TOKEN_A"), first);
  await sync();
  await consumerSees(print(second));
  assert.equal(cloud.secrets.has("verifier/TOKEN_A"), false);
  step("rotation overlaps, restarts the service, then retires the previous value");

  const password = () => sh("systemd-creds", "decrypt", "--name=restic-password", CREDSTORE + "/restic-password", "-");
  const oldPassword = await password();
  await operate("rotate", { secret: "restic-password" });
  await sync();
  assert.equal(fs.readFileSync("/var/lib/appfactory-host-secrets/hook-seen", "utf8").trim(),
    print(oldPassword) + "\n" + print(await password()));
  step("the hook receives the old and new values before the swap");

  await sh("appfactory-host-secrets", "fetch", "restic-password", "1");
  assert.equal(await sh("systemd-creds", "decrypt", "--name=restic-password-v1", CREDSTORE + "/restic-password-v1", "-"), oldPassword);
  step("an earlier version can be recovered by an authorised host");

  await sh("useradd", "--system", "e2e-runner");
  const asRunner = (...args) => ["runuser", "-u", "e2e-runner", "--", ...args];
  await fails(...asRunner("cat", CREDSTORE + "/notify-token"));
  await fails(...asRunner("cat", CREDSTORE + "/appfactory-host-signing-key"));
  await fails(...asRunner("systemd-creds", "decrypt", "--name=notify-token", CREDSTORE + "/notify-token", "-"));
  await fails(...asRunner("cat", "/run/credentials/e2e-consumer.service/notify-token"));
  await fails(...asRunner("appfactory-host-secrets", "sync"));
  const unsigned = await fetch(URL_BASE + "/infrastructure/host-secrets/pull",
    { method: "POST", body: JSON.stringify({ host: "ci-host", ts: Date.now() }) });
  assert.equal(unsigned.status, 401);
  step("an unprivileged runner account can neither read nor request the secrets");

  env.HOST_SECRETS_ENABLED = "false";
  await fails("systemctl", "start", "appfactory-host-secrets.service");
  assert.ok(fs.existsSync(CREDSTORE + "/notify-token"));
  env.HOST_SECRETS_ENABLED = "true";
  step("an unavailable broker leaves the installed values untouched");

  await operate("revoke-secret", { secret: "notify-token" });
  await sync();
  assert.equal(fs.existsSync(CREDSTORE + "/notify-token"), false);
  await fails("systemctl", "is-active", "--quiet", "e2e-consumer.service");
  step("revocation removes the credential and the service stops using it");

  const everything = [
    await sh("journalctl", "--no-pager", "-o", "cat"),
    fs.readFileSync("/var/lib/appfactory-host-secrets/state.json", "utf8"),
    db.dump(),
    ...["restic-password", "restic-password-v1"].map((name) => fs.readFileSync(`${CREDSTORE}/${name}`, "latin1"))
  ].join("\n");
  assert.ok(everything.includes("installed notify-token version 1"), "the journal was not captured");
  for (const value of cloud.everWritten.concat(oldPassword, await password())) {
    assert.ok(!everything.includes(value), "a secret value reached a journal, a state file or the store in clear");
  }
  step("no value in the journal, the agent state, the database or the store");
} catch (error) {
  process.stdout.write(await sh("journalctl", "--no-pager", "-u", "appfactory-host-secrets.service", "-n", "40"));
  throw error;
} finally {
  server.close();
}

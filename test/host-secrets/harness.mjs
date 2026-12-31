/** Loads the real broker and backs it with in-memory SQLite (as D1) and in-memory Worker secrets. */
import fs from "node:fs";
import { generateKeyPairSync, sign } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import ts from "typescript";
import { Decrypter, generateX25519Identity, identityToRecipient } from "age-encryption";

const source = (file) => fs.readFileSync(new URL("../../" + file, import.meta.url), "utf8");
const compile = (file) => ts.transpileModule(source(file),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const dataUrl = (code) => "data:text/javascript;base64," + Buffer.from(code).toString("base64");

const contracts = dataUrl(compile("src/interservice-contracts.ts"));
const authUrl = dataUrl(compile("src/auth.ts").replace('from "./interservice-contracts"', `from "${contracts}"`));
export const auth = await import(authUrl);
export const broker = await import(dataUrl(compile("src/host-secrets.ts")
  .replace('from "./auth"', `from "${authUrl}"`)
  .replace('from "age-encryption"', `from "${import.meta.resolve("age-encryption")}"`)));
export const { HOST_SECRETS_CATALOG } = await import(dataUrl(compile("src/host-secrets-catalog.ts")));

export function database() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(source("migrations/host-secrets/0001_host_secrets.sql"));
  const statement = (sql, args) => ({
    bind: (...values) => statement(sql, values),
    run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...args).changes) } }),
    first: async () => sqlite.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: sqlite.prepare(sql).all(...args) })
  });
  return {
    d1: { prepare: (sql) => statement(sql, []) },
    dump: () => JSON.stringify(sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()
      .map(({ name }) => sqlite.prepare(`SELECT * FROM ${name}`).all()))
  };
}

export function workers() {
  const secrets = new Map(), everWritten = [];
  return {
    secrets, everWritten,
    listSecretNames: async (_env, worker) => new Set([...secrets.keys()]
      .filter((key) => key.startsWith(worker + "/")).map((key) => key.slice(worker.length + 1))),
    putSecret: async (_env, worker, name, value) => { everWritten.push(value); secrets.set(worker + "/" + name, value); },
    deleteSecret: async (_env, worker, name) => { secrets.delete(worker + "/" + name); }
  };
}

export async function host(id) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const identity = await generateX25519Identity(); // the age packaged by Ubuntu 24.04 reads X25519 only
  return {
    definition: { id, signingKey: publicKey.export({ type: "spki", format: "der" }).subarray(-32).toString("base64"),
      recipient: await identityToRecipient(identity) },
    identity, privateKey,
    open: async (sealed) => {
      const decrypter = new Decrypter();
      decrypter.addIdentity(identity);
      return decrypter.decrypt(Buffer.from(sealed, "base64"), "text");
    }
  };
}

export function signedRequest(signer, action, body, { origin = "https://api.test", signedPath } = {}) {
  const path = "/infrastructure/host-secrets/" + action;
  const raw = JSON.stringify(body);
  const message = ["appfactory-host-secrets-v1", "POST", new URL(origin).host, signedPath ?? path, raw].join("\n");
  return new Request(origin + path, { method: "POST", body: raw,
    headers: { "x-host-signature": sign(null, Buffer.from(message), signer.privateKey).toString("base64") } });
}

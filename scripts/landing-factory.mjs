#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { auditLanding, enhanceLanding } from "./landing-enhancement.mjs";

const [mode,configPath,editsPath,...extra] = process.argv.slice(2);
try {
  if (extra.length || !configPath || !["audit","enhance","redesign","convert"].includes(mode) ||
      (mode === "audit" ? Boolean(editsPath) : !editsPath)) {
    throw new Error("Usage: node scripts/landing-factory.mjs audit <openpage.json> | enhance|redesign|convert <openpage.json> <edits.json>");
  }
  const read = path => JSON.parse(readFileSync(path,"utf8"));
  const config = read(configPath);
  const result = mode === "audit" ? auditLanding(config) : enhanceLanding(config,read(editsPath),mode);
  process.stdout.write(JSON.stringify(result,null,2)+"\n");
} catch (error) {
  process.stderr.write("Landing Factory: "+error.message+"\n");
  process.exitCode = 1;
}

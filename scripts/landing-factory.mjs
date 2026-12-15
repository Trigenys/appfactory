#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { auditLanding, enhanceLanding, proposeLanding } from "./landing-enhancement.mjs";
import { auditNativeLanding, enhanceNativeLanding, proposeNativeLanding } from "./native-landing-enhancement.mjs";

const [mode,configPath,arg,proposalMode,...extra] = process.argv.slice(2);
try {
  const proposal = mode==="propose";
  if (extra.length || !configPath || !["audit","enhance","redesign","convert","propose"].includes(mode) ||
      (mode==="audit" ? Boolean(arg) : !arg) ||
      (!proposal && proposalMode) || (proposal && proposalMode && !["enhance","redesign","convert"].includes(proposalMode))) {
    throw new Error("Usage: node scripts/landing-factory.mjs audit <openpage.json> | enhance|redesign|convert <openpage.json> <edits.json> | propose <openpage.json> <brief.txt> [enhance|redesign|convert]");
  }
  const read = path => JSON.parse(readFileSync(path,"utf8"));
  const config = read(configPath);
  const native = config?.schemaVersion === 2;
  const result = proposal
    ? await (native ? proposeNativeLanding : proposeLanding)(config,readFileSync(arg,"utf8"),proposalMode??"enhance",
        {endpoint:process.env.APPFACTORY_LANDING_PROPOSAL_URL || process.env.OPENPAGE_ENHANCE_URL,
          token:process.env.APPFACTORY_LANDING_PROPOSAL_URL ? process.env.APPFACTORY_OIDC_TOKEN : process.env.OPENPAGE_API_TOKEN})
    : mode === "audit" ? (native ? auditNativeLanding : auditLanding)(config)
    : (native ? enhanceNativeLanding : enhanceLanding)(config,read(arg),mode);
  process.stdout.write(JSON.stringify(result,null,2)+"\n");
} catch (error) {
  process.stderr.write("Landing Factory: "+error.message+"\n");
  process.exitCode = 1;
}

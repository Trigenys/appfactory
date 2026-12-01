#!/usr/bin/env node
import {readFileSync,statSync,lstatSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {trustedRelease} from './trusted-release.mjs';
const files=['register','findings','source','container','dast','sbom'];
function read(p,limit){
  const st=lstatSync(p);if(!st.isFile()||st.size<=0||st.size>limit)throw Error('INVALID_INPUT_FILE');
  return readFileSync(p);
}
try{
 const [policyPath,policyDigest,manifestPath,signaturePath,bundleDir,revision,archiveDigest]=process.argv.slice(2);
 if(process.argv.length!==9)throw Error('INVALID_ARGUMENTS');
 const result=trustedRelease({policyBytes:read(policyPath,65536),expectedPolicySha256:policyDigest,
   manifestBytes:read(manifestPath,65536),signature:read(signaturePath,64),
   artifacts:Object.fromEntries(files.map(n=>[n,read(join(resolve(bundleDir),n+'.json'),16*1024*1024)])),
   candidateRevision:revision,candidateArchiveSha256:archiveDigest});
 console.log(JSON.stringify(result,null,2));if(!result.eligible)process.exitCode=2;
}catch{console.error('Trusted security release evidence rejected. Check trusted policy, signature, scope, freshness and artifact binding.');process.exitCode=1}

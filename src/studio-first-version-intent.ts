// Fixed, internal contract. Equality to a manifest is NOT proof of who approved it.
// A trusted caller must load a separately reviewed approval, never accept an
// HTTP caller's asserted approval. No endpoint or deployment is enabled here.
const WORKER_ID="12cc1954c77c42a6abba85783de7922a";
const REPOSITORY="Trigenys/trigenys-studio";
const WORKER="trigenys-studio-staging-api";
type Bound={workerId:string;revision:string;archiveSha256:string;configSha256:string};
const fail=():never=>{throw Error("STUDIO_FIRST_VERSION_APPROVAL_UNQUALIFIED");};
export function qualifyStudioFirstVersionApproval(value:unknown,expected:Readonly<Bound>){
  if(expected.workerId!==WORKER_ID||! /^[a-f0-9]{40}$/.test(expected.revision)||
     ! /^[a-f0-9]{64}$/.test(expected.archiveSha256)||! /^[a-f0-9]{64}$/.test(expected.configSha256))return fail();
  const required={schemaVersion:1,contract:"studio-first-version-upload:v1",repository:REPOSITORY,
    environment:"staging",worker:WORKER,workerId:WORKER_ID,revision:expected.revision,
    archiveSha256:expected.archiveSha256,configSha256:expected.configSha256,
    operation:"create-isolated-version",activateTraffic:false,publicIngress:false};
  if(!value||typeof value!=="object"||Array.isArray(value)||
    Object.keys(value).length!==Object.keys(required).length||
    !Object.entries(required).every(([k,v])=>Object.hasOwn(value,k)&&(value as Record<string,unknown>)[k]===v))return fail();
  return Object.freeze({...required});
}

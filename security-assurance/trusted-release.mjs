import { createHash, createPublicKey, verify } from 'node:crypto';
import { evaluateRelease, expectedRequirements } from './assurance.mjs';

const digest=b=>createHash('sha256').update(b).digest('hex');
const sha40=s=>typeof s==='string'&&/^[a-f0-9]{40}$/.test(s);
const sha256=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const text=x=>typeof x==='string'&&x.trim().length>0&&x.length<=4096;
const check=(ok,code)=>{if(!ok)throw Error(code)};
const integer=(n,min=0)=>Number.isSafeInteger(n)&&n>=min;
const instant=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s;
const parse=(b,limit=16*1024*1024)=>{check(Buffer.isBuffer(b)&&b.length>0&&b.length<=limit,'INVALID_INPUT_SIZE');const o=JSON.parse(b.toString('utf8'));check(object(o),'INVALID_JSON_OBJECT');return o};
const sameKeys=(o,keys)=>object(o)&&Object.keys(o).sort().join('|')===[...keys].sort().join('|');
const names=['register','findings','source','container','dast','sbom'];
const toolKeys=['gitleaks','osv','semgrep','trivy','zap'];
const fixedScopes={
 source:'HEAD reachable history and tracked Node lockfiles; not a full product assessment',
 container:'Local image archive; OS/library known vulnerabilities; no execution, secret or configuration scan',
 dast:'Passive checks on explicitly requested local HTTP paths only'
};
function fresh(time,now,days){
  return instant(time)&&Date.parse(time)<=Date.parse(now)&&Date.parse(now)-Date.parse(time)<=days*86400000;
}
function validatePolicy(policy){
  check(policy.schemaVersion===1&&text(policy.product)&&text(policy.scope)&&policy.standard==='OWASP ASVS'&&policy.version==='5.0.0','INVALID_POLICY');
  check([1,2,3].includes(policy.minimumLevel)&&Array.isArray(policy.additionalRequirements),'INVALID_POLICY_LEVEL');
  expectedRequirements(policy.minimumLevel,policy.additionalRequirements);
  check(integer(policy.maxEvidenceAgeDays,1)&&policy.maxEvidenceAgeDays<=30,'INVALID_POLICY_AGE');
  check(sameKeys(policy.toolVersions,toolKeys)&&toolKeys.every(k=>text(policy.toolVersions[k])),'INVALID_TOOL_POLICY');
  check(text(policy.reviewerPublicKey)&&text(policy.reviewerId),'INVALID_REVIEWER');
  check(policy.requiredProfile==='WEB_CONTAINER_FULL_V1','UNSUPPORTED_PROFILE');
  // Profile intentionally has no optional scanner bypass.
  return policy;
}
function clean(x,coverageKey){
  return object(x)&&x.status==='CLEAN'&&x.findings===0&&(!coverageKey||integer(x[coverageKey],1));
}
/**
 * Trust roots and candidate must come from outside the candidate-controlled tree.
 * Signature authenticates a human-reviewed evidence manifest, not scanner execution.
 * This intentionally refuses scanner findings, even low risk, until reviewed
 * per-finding reconciliation exists. No deployment side effects.
 */
export function trustedRelease({policyBytes,expectedPolicySha256,manifestBytes,signature,artifacts,
  candidateRevision,candidateArchiveSha256,now=new Date().toISOString()}){
  check(sha256(expectedPolicySha256)&&Buffer.isBuffer(policyBytes)&&digest(policyBytes)===expectedPolicySha256,'UNTRUSTED_POLICY');
  check(sha40(candidateRevision)&&sha256(candidateArchiveSha256)&&instant(now),'INVALID_CANDIDATE');
  const policy=validatePolicy(parse(policyBytes,64*1024));
  const manifest=parse(manifestBytes,64*1024);
  const key=createPublicKey(policy.reviewerPublicKey);
  check(key.asymmetricKeyType==='ed25519'&&Buffer.isBuffer(signature)&&signature.length===64&&verify(null,manifestBytes,key,signature),'INVALID_REVIEW_SIGNATURE');
  check(manifest.schemaVersion===1&&manifest.product===policy.product&&manifest.scope===policy.scope&&manifest.reviewerId===policy.reviewerId&&manifest.policySha256===expectedPolicySha256,'REVIEW_SCOPE_MISMATCH');
  check(manifest.revision===candidateRevision&&manifest.archiveSha256===candidateArchiveSha256,'CANDIDATE_MISMATCH');
  check(fresh(manifest.reviewedAt,now,policy.maxEvidenceAgeDays),'STALE_REVIEW');
  check(manifest.reviewKind==='MANUAL_VERIFIED_EVIDENCE'&&text(manifest.reviewReference),'REVIEW_REQUIRED');
  check(sameKeys(manifest.artifactDigests,names)&&sameKeys(artifacts,names),'MISSING_OR_EXTRA_ARTIFACT');
  const a={};
  for(const name of names){
    check(Buffer.isBuffer(artifacts[name])&&sha256(manifest.artifactDigests[name])&&digest(artifacts[name])===manifest.artifactDigests[name],'ARTIFACT_DIGEST_MISMATCH');
    a[name]=parse(artifacts[name]);
  }
  const blockers=[];
  check(a.register.assessmentScope===policy.scope&&a.register.targetLevel>=policy.minimumLevel,'REGISTER_SCOPE_OR_LEVEL_MISMATCH');
  const requiredIds=new Set(expectedRequirements(policy.minimumLevel,policy.additionalRequirements).map(x=>x.id));
  const actualIds=new Set((a.register.requirements??[]).map(x=>x.id));
  check([...requiredIds].every(x=>actualIds.has(x)),'MISSING_POLICY_REQUIREMENT');
  const asvs=evaluateRelease(a.register,a.findings,candidateRevision,{minimumLevel:policy.minimumLevel,asOf:now.slice(0,10)});
  if(!asvs.eligible)blockers.push('ASVS_NOT_ELIGIBLE');
  const reviewDate=manifest.reviewedAt.slice(0,10);
  const dateFresh=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&value<=reviewDate&&Date.parse(now.slice(0,10))-Date.parse(value)<=policy.maxEvidenceAgeDays*86400000;
  if(!dateFresh(a.findings.reviewedOn)||a.register.requirements.some(r=>['PASS','NOT_APPLICABLE'].includes(r.status)&&!dateFresh(r.reviewedOn)))blockers.push('STALE_ASVS_REVIEW');
  const s=a.source,c=a.container,d=a.dast,b=a.sbom;
  check(s.schemaVersion===1&&s.revision===candidateRevision&&s.scope===fixedScopes.source,'SOURCE_SCOPE_MISMATCH');
  check(c.schemaVersion===1&&c.archiveSha256===candidateArchiveSha256&&c.scope===fixedScopes.container,'CONTAINER_SCOPE_MISMATCH');
  check(d.schemaVersion===1&&d.scope===fixedScopes.dast&&manifest.dastArchiveSha256===candidateArchiveSha256,'DAST_SCOPE_MISMATCH');
  // Signed reviewer must verify runtime fixture/build binding and timestamp externally.
  check(fresh(s.generatedAt,manifest.reviewedAt,policy.maxEvidenceAgeDays)&&fresh(s.generatedAt,now,policy.maxEvidenceAgeDays)&&
    fresh(c.generatedAt,manifest.reviewedAt,policy.maxEvidenceAgeDays)&&fresh(c.generatedAt,now,policy.maxEvidenceAgeDays)&&
    fresh(manifest.dastObservedAt,manifest.reviewedAt,policy.maxEvidenceAgeDays)&&fresh(manifest.dastObservedAt,now,policy.maxEvidenceAgeDays),'STALE_SCANNER_EVIDENCE');
  check(['gitleaks','osv','semgrep'].every(k=>s.tools?.[k]?.version===policy.toolVersions[k])&&
    c.tool?.version===policy.toolVersions.trivy&&manifest.zapVersion===policy.toolVersions.zap,'SCANNER_VERSION_MISMATCH');
  if(!clean(s.secrets))blockers.push('SECRET_SCAN_NOT_CLEAN');
  if(!clean(s.dependencies,'packages')||!integer(s.dependencies.lockfiles,1)||s.dependencies.unsupportedKnownFiles!==0)blockers.push('SCA_NOT_CLEAN');
  if(!clean(s.sast,'files'))blockers.push('SAST_NOT_CLEAN');
  if(!clean(c,'packages')||!/^sha256:[a-f0-9]{64}$/.test(c.imageId??'')||
     !sameKeys(c.severity,['CRITICAL','HIGH','MEDIUM','LOW','UNKNOWN'])||Object.values(c.severity).some(x=>x!==0))blockers.push('CONTAINER_NOT_CLEAN');
  if(!clean(d,'requests')||!integer(d.scannerCount,1)||!sameKeys(d.risk,['High','Medium','Low','Informational'])||Object.values(d.risk).some(x=>x!==0))blockers.push('DAST_NOT_CLEAN');
  if(s.sbom?.status!=='GENERATED'||s.sbom.sha256!==manifest.artifactDigests.sbom||s.sbom.specVersion!=='1.5'||
    b.bomFormat!=='CycloneDX'||b.specVersion!=='1.5'||b.metadata?.component?.version!==candidateRevision||
    !Array.isArray(b.components)||!integer(s.sbom.components,1)||b.components.length!==s.sbom.components||
    !b.components.every(x=>text(x?.name)&&text(x.version)&&text(x['bom-ref']))||
    new Set(b.components.map(x=>x['bom-ref'])).size!==b.components.length)blockers.push('SBOM_NOT_BOUND');
  check(manifest.runtimeBindingReviewed===true&&manifest.scannerCoverageReviewed===true&&manifest.sbomSchemaReviewed===true&&manifest.advisoryFreshnessReviewed===true,'REVIEW_ATTESTATIONS_REQUIRED');
  return {schemaVersion:1,product:policy.product,revision:candidateRevision,archiveSha256:candidateArchiveSha256,
    policySha256:expectedPolicySha256,reviewerId:policy.reviewerId,reviewedAt:manifest.reviewedAt,
    counts:asvs.counts,blockers,eligible:blockers.length===0,certification:false,
    assurance:'SIGNED_MANUAL_REVIEW_NOT_AUTOMATIC_PROVENANCE'};
}

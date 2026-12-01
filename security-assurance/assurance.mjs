import { readFileSync } from 'node:fs';

const catalog = JSON.parse(readFileSync(new URL('./asvs-5.0.0-catalog.json', import.meta.url), 'utf8'));
const states = new Set(['NOT_ASSESSED','PASS','FAIL','NOT_APPLICABLE','BLOCKED']);
const sha = s => typeof s === 'string' && /^[a-f0-9]{40}$/.test(s);
const nonempty = s => typeof s === 'string' && s.trim().length > 0 && s.length <= 4096;
const date = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0,10) === s;
const obj = o => o !== null && typeof o === 'object' && !Array.isArray(o);
const requireThat = (condition, message) => { if (!condition) throw new Error(message); };
const catalogById = new Map(catalog.requirements.map(r => [r.id,r]));
export function expectedRequirements(level, selectedL3 = []) {
  requireThat([1,2,3].includes(level), 'targetLevel must be 1, 2 or 3');
  requireThat(Array.isArray(selectedL3) && new Set(selectedL3).size === selectedL3.length, 'invalid selectedL3');
  for (const id of selectedL3) requireThat(catalogById.get(id)?.level === 3 && level < 3, 'invalid additional L3 ID');
  return catalog.requirements.filter(r => r.level <= level || selectedL3.includes(r.id));
}
export function initialize({ level=2, scope, selectedL3=[], initializedOn } = {}) {
  requireThat(nonempty(scope), 'assessment scope required');
  requireThat(date(initializedOn), 'valid initialization date required');
  return {
    schemaVersion:1, standard:catalog.standard, version:catalog.version, targetLevel:level,
    source:catalog.source, sourceGitBlob:catalog.sourceGitBlob, initializedOn,
    assessmentScope:scope, selectedL3,
    requirements:expectedRequirements(level,selectedL3).map(r=>({
      ...r,status:'NOT_ASSESSED',applicability:'PENDING',evidence:[],owner:null,reason:null
    }))
  };
}
function validEvidence(e) {
  return obj(e) && sha(e.commit) && nonempty(e.environment) && date(e.date)
    && nonempty(e.check) && nonempty(e.reference) && nonempty(e.reviewer);
}
export function assess(register, { revision } = {}) {
  requireThat(obj(register) && register.schemaVersion===1, 'unsupported register schema');
  requireThat(register.standard===catalog.standard && register.version===catalog.version
    && register.source===catalog.source && register.sourceGitBlob===catalog.sourceGitBlob,
    'standard source mismatch');
  requireThat(nonempty(register.assessmentScope) && date(register.initializedOn), 'scope/date missing');
  requireThat(revision===undefined || sha(revision), 'expected revision must be a full commit SHA');
  const expected=expectedRequirements(register.targetLevel,register.selectedL3??[]);
  const expectedMap=new Map(expected.map(r=>[r.id,r]));
  requireThat(Array.isArray(register.requirements) && register.requirements.length===expected.length,'incomplete or extra requirements');
  const seen=new Set(), counts=Object.fromEntries([...states].map(s=>[s,0])), blocking=[];
  for(const row of register.requirements) {
    requireThat(obj(row) && expectedMap.has(row.id) && !seen.has(row.id),'unknown or duplicate requirement');
    seen.add(row.id);
    const ref=expectedMap.get(row.id);
    requireThat(row.level===ref.level && row.chapter===ref.chapter && states.has(row.status),'invalid requirement metadata or state');
    requireThat(['PENDING','APPLICABLE','NOT_APPLICABLE'].includes(row.applicability) && Array.isArray(row.evidence),'invalid applicability/evidence');
    requireThat(row.evidence.every(validEvidence),'malformed evidence record');
    const reviewed=row.status==='PASS'||row.status==='NOT_APPLICABLE';
    if(reviewed) {
      requireThat(nonempty(row.owner) && nonempty(row.reviewer) && date(row.reviewedOn) && sha(row.reviewedRevision),'review metadata missing');
      requireThat(row.status==='PASS'?row.applicability==='APPLICABLE'&&row.evidence.length>0:row.applicability==='NOT_APPLICABLE'&&nonempty(row.reason),'PASS needs evidence; N/A needs justification');
      if(revision && row.reviewedRevision!==revision) blocking.push({id:row.id,reason:'STALE_REVIEW'});
    } else {
      requireThat(row.applicability!=='NOT_APPLICABLE','N/A requires reviewed status');
      if(row.status==='FAIL'||row.status==='BLOCKED') requireThat(nonempty(row.owner)&&nonempty(row.reason),'failure/blocker needs owner and reason');
      blocking.push({id:row.id,reason:row.status});
    }
    counts[row.status]++;
  }
  return {standard:catalog.standard,version:catalog.version,targetLevel:register.targetLevel,total:expected.length,counts,blocking,allRowsReviewed:blocking.length===0&&counts.PASS>0,revision:revision??null};
}
export function evaluateRelease(register, findings, revision, { asOf = new Date().toISOString().slice(0,10), minimumLevel = register?.targetLevel } = {}) {
  requireThat(date(asOf), 'valid assessment date required');
  requireThat([1,2,3].includes(minimumLevel) && register?.targetLevel >= minimumLevel, 'target level below required policy');
  requireThat(sha(revision),'release gate requires immutable candidate commit SHA');
  const result=assess(register,{revision});
  requireThat(obj(findings) && findings.schemaVersion===1 && findings.revision===revision &&
    findings.status==='REVIEWED' && nonempty(findings.scope) && findings.scope===register.assessmentScope &&
    nonempty(findings.reviewer) && date(findings.reviewedOn) && nonempty(findings.evidenceReference) &&
    Array.isArray(findings.findings),'reviewed findings inventory for the same candidate/scope required');
  requireThat(findings.reviewedOn<=asOf, 'findings review cannot be in the future');
  for (const row of register.requirements) {
    if(row.reviewedOn) requireThat(date(row.reviewedOn)&&row.reviewedOn<=asOf, 'future or invalid requirement review');
    for (const e of row.evidence) requireThat(e.date<=asOf, 'future evidence date');
  }
  const seen=new Set(), blockedFindings=[];
  for(const f of findings.findings) {
    requireThat(obj(f)&&nonempty(f.id)&&!seen.has(f.id)&&['CRITICAL','HIGH','MEDIUM','LOW','INFO'].includes(f.severity)&&['OPEN','RESOLVED','ACCEPTED'].includes(f.status),'invalid or duplicate finding');
    seen.add(f.id);
    if(f.status==='RESOLVED') requireThat(nonempty(f.retestReference),'resolved finding needs retest evidence');
    if(f.status==='ACCEPTED') requireThat(nonempty(f.owner)&&nonempty(f.reason)&&date(f.expiresOn),'accepted finding needs owner, reason and expiry');
    if(['CRITICAL','HIGH'].includes(f.severity)&&f.status!=='RESOLVED') blockedFindings.push(f.id);
    if(f.status==='ACCEPTED'&&f.expiresOn<asOf) blockedFindings.push(f.id);
  }
  // A gate verifies evidence metadata and coverage, not the truth of the evidence.
  return {...result,blockedFindings,eligible:result.allRowsReviewed&&blockedFindings.length===0,certification:false};
}

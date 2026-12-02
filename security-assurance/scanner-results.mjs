// Raw scanner output is untrusted. Only fixed statuses and numeric counts leave the scan.
const result = (status, findings=0, packages=0) => ({status,findings,packages});
export function secretResult(exit, data) {
  if (![0,42].includes(exit) || !Array.isArray(data) ||
      !data.every(x=>x && typeof x.RuleID==='string' && x.RuleID.length>0)) return result('ERROR');
  if ((exit===0)!==(data.length===0)) return result('ERROR');
  return result(data.length?'FINDINGS':'CLEAN',data.length);
}
export function dependencyResult(exit, data) {
  if(exit===128) return result('NO_COVERAGE');
  if(![0,1].includes(exit) || !Array.isArray(data?.results) || !data.results.length) return result('ERROR');
  let packages=0, findings=0;
  for(const src of data.results) {
    if(!Array.isArray(src?.packages)) return result('ERROR');
    for(const row of src.packages) {
      if(typeof row?.package?.name!=='string'||!row.package.name||typeof row.package.version!=='string'||!row.package.version||
        (row.vulnerabilities!==undefined&&!Array.isArray(row.vulnerabilities))) return result('ERROR');
      const vulns=row.vulnerabilities??[];
      if(!vulns.every(v=>typeof v?.id==='string'&&v.id.length>0)) return result('ERROR');
      packages++;findings+=vulns.length;
    }
  }
  if(!packages) return result('NO_COVERAGE');
  if((exit===0)!==(findings===0)) return result('ERROR');
  return result(findings?'FINDINGS':'CLEAN',findings,packages);
}
export function summarizeDependencies(rows) {
  if(!rows.length) return {...result('NO_COVERAGE'),lockfiles:0};
  const state=rows.some(r=>r.status==='ERROR')?'ERROR':rows.some(r=>r.status==='NO_COVERAGE')?'NO_COVERAGE':rows.some(r=>r.status==='FINDINGS')?'FINDINGS':'CLEAN';
  return {...result(state,rows.reduce((a,r)=>a+r.findings,0),rows.reduce((a,r)=>a+r.packages,0)),lockfiles:rows.length};
}
export function sourceGate(report) {
  return report?.secrets?.status==='CLEAN'&&report?.dependencies?.status==='CLEAN';
}

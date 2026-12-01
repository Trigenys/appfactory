// Only aggregate information; scanner raw data may contain private paths or URLs.
export function trivyResult(exit,data) {
  const failure={status:'ERROR',packages:0,findings:0};
  if(![0,42].includes(exit)||data?.ArtifactType!=='container_image'||
     !/^sha256:[a-f0-9]{64}$/.test(data?.Metadata?.ImageID??'')||
     !Array.isArray(data.Results))return failure;
  let packages=0, findings=0;
  const severity={CRITICAL:0,HIGH:0,MEDIUM:0,LOW:0,UNKNOWN:0};
  for(const row of data.Results){
    if(!row||typeof row.Target!=='string'||!['os-pkgs','lang-pkgs'].includes(row.Class))return failure;
    if(row.Packages!==undefined&&!Array.isArray(row.Packages))return failure;
    if(row.Vulnerabilities!==undefined&&!Array.isArray(row.Vulnerabilities))return failure;
    for(const p of row.Packages??[]){
      if(typeof p?.Name!=='string'||!p.Name||typeof p.Version!=='string'||!p.Version)return failure;
      packages++;
    }
    for(const v of row.Vulnerabilities??[]){
      if(typeof v?.VulnerabilityID!=='string'||!v.VulnerabilityID||!Object.hasOwn(severity,v.Severity))return failure;
      findings++;severity[v.Severity]++;
    }
  }
  if((exit===0)!==(findings===0))return failure;
  if(!packages)return {status:'NO_COVERAGE',packages,findings};
  return {status:findings?'FINDINGS':'CLEAN',packages,findings,severity,imageId:data.Metadata.ImageID};
}
export function passiveResult({alerts,expectedRequests,observedRequests,pending,scannerCount,baseUrl}={}){
  const failure={status:'ERROR',findings:0,requests:0};
  if(!Array.isArray(alerts)||!Number.isInteger(expectedRequests)||expectedRequests<=0||
    !Number.isInteger(observedRequests)||!Number.isInteger(pending)||pending!==0||
    !Number.isInteger(scannerCount)||scannerCount<=0||typeof baseUrl!=='string')return failure;
  if(observedRequests!==expectedRequests)return {status:'NO_COVERAGE',findings:0,requests:observedRequests};
  const risk={High:0,Medium:0,Low:0,Informational:0};
  for(const a of alerts){
    if(typeof a?.pluginId!=='string'||!a.pluginId||!Object.hasOwn(risk,a.risk)||typeof a.url!=='string')return failure;
    try{if(new URL(a.url).origin!==new URL(baseUrl).origin)return failure}catch{return failure}
    risk[a.risk]++;
  }
  return {status:alerts.length?'FINDINGS':'CLEAN',findings:alerts.length,requests:observedRequests,risk,scannerCount};
}

/** ZAP history includes temporary/internal records in addition to proxied messages.
 * Count only TYPE_PROXIED=1, while verifying any TYPE_TEMPORARY=0 entries
 * correspond to an approved request. Never count history rows as network traffic.
 */
export function proxyCoverage(history,baseUrl,paths){
  const fail={valid:false,observed:0,temporary:0};
  if(!Array.isArray(history)||!Array.isArray(paths)||!paths.length||history.length>100)return fail;
  const expected=new Set(paths),proxied=new Set(),ids=new Set();let temporary=0;
  for(const row of history){
    if(!row||!['0','1'].includes(String(row.type))||!/^\d+$/.test(String(row.id))||ids.has(String(row.id))||
      typeof row.requestHeader!=='string'||typeof row.responseHeader!=='string')return fail;
    ids.add(String(row.id));
    const line=row.requestHeader.split(/\r?\n/)[0];
    const match=/^GET (\S+) HTTP\/1\.[01]$/.exec(line);
    if(!match)return fail;
    let p;
    try{const u=new URL(match[1],baseUrl);if(u.origin!==new URL(baseUrl).origin||u.search||u.hash)return fail;p=u.pathname}catch{return fail}
    if(!expected.has(p)||!/^HTTP\/1\.[01] 2\d\d(?: |\r?\n)/.test(row.responseHeader))return fail;
    if(String(row.type)==='0'){temporary++;continue}
    if(proxied.has(p))return fail;
    proxied.add(p);
  }
  return {valid:proxied.size===expected.size,observed:proxied.size,temporary};
}

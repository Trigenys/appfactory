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

/** ZAP TYPE_TEMPORARY rows are internal and may lack a response.
 * They are not evidence of a completed HTTP request. Validate the exact
 * successful TYPE_PROXIED rows, and reject unknown history types.
 */
export function proxyCoverage(history,baseUrl,paths){
  let temporary=0;
  const proxied=new Set(),ids=new Set();
  const fail=reason=>({valid:false,observed:proxied.size,temporary,reason});
  if(!Array.isArray(history)||!Array.isArray(paths)||!paths.length||history.length>100)return fail('INVALID_HISTORY');
  const expected=new Set(paths);
  for(const row of history){
    if(!row||!['0','1'].includes(String(row.type)))return fail('UNEXPECTED_HISTORY_TYPE');
    if(!/^\d+$/.test(String(row.id))||ids.has(String(row.id)))return fail('INVALID_HISTORY_ID');
    ids.add(String(row.id));
    if(String(row.type)==='0'){temporary++;continue}
    if(typeof row.requestHeader!=='string'||typeof row.responseHeader!=='string')return fail('MISSING_PROXY_HEADERS');
    const line=row.requestHeader.split(/\r?\n/)[0].trim();
    const match=/^GET\s+(\S+)\s+HTTP\/1\.[01]$/.exec(line);
    if(!match)return fail('INVALID_PROXY_REQUEST_LINE');
    let p;
    try{
      const u=new URL(match[1],baseUrl);
      if(u.origin!==new URL(baseUrl).origin||u.search||u.hash)return fail('UNEXPECTED_PROXY_ORIGIN');
      p=u.pathname;
    }catch{return fail('INVALID_PROXY_URL')}
    if(!expected.has(p))return fail('UNEXPECTED_PROXY_PATH');
    if(!/^HTTP\/1\.[01]\s+2\d\d(?:\s|$)/.test(row.responseHeader.trim()))return fail('UNSUCCESSFUL_PROXY_RESPONSE');
    if(proxied.has(p))return fail('DUPLICATE_PROXY_PATH');
    proxied.add(p);
  }
  return {valid:proxied.size===expected.size,observed:proxied.size,temporary,reason:proxied.size===expected.size?'COMPLETE':'MISSING_PROXY_PATH'};
}

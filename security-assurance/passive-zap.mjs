import {spawn,spawnSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {mkdtempSync,rmSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:net';
import {request} from 'node:http';
import {setTimeout as sleep} from 'node:timers/promises';
import {passiveResult} from './runtime-results.mjs';
const freePort=()=>new Promise((resolve,reject)=>{const s=createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p))})});
function verifyNetwork(){
  const r=spawnSync('ip',['-j','link','show'],{encoding:'utf8',timeout:5000});
  if(r.status!==0)throw Error('network namespace required');
  const links=JSON.parse(r.stdout);
  if(links.length!==1||links[0].ifname!=='lo')throw Error('loopback-only isolated namespace required');
}
export async function passiveScan({launcher,targetPort,paths=['/'],confirmed=false}){
  if(!confirmed||!Number.isInteger(targetPort)||targetPort<1024||targetPort>65535||
    !Array.isArray(paths)||!paths.length||paths.length>20||new Set(paths).size!==paths.length||
    !paths.every(p=>typeof p==='string'&&/^\/(?!\/)[a-zA-Z0-9_./-]*$/.test(p)&&!p.includes('..')))throw Error('approved local paths only');
  verifyNetwork();
  const baseUrl='http://127.0.0.1:'+targetPort;
  const port=await freePort(),key=randomBytes(32).toString('hex'),dir=mkdtempSync(join(tmpdir(),'appfactory-zap-'));
  const env={PATH:process.env.PATH,HOME:dir,LANG:'C.UTF-8',JAVA_HOME:process.env.JAVA_HOME??''};
  const proc=spawn('bash',[realpathSync(launcher),'-daemon','-host','127.0.0.1','-port',String(port),'-dir',dir,
    '-config','api.key='+key,'-config','autoupdate.checkOnStart=false','-config','autoupdate.downloadNewRelease=false',
    '-config','autoupdate.installAddonUpdates=false'],{env,stdio:'ignore',detached:true});
  let exited=false;proc.on('exit',()=>{exited=true});proc.on('error',()=>{exited=true});
  async function api(path,params={}){
    const u=new URL('http://127.0.0.1:'+port+'/JSON/'+path+'/');
    for(const [k,v] of Object.entries(params))u.searchParams.set(k,String(v));
    const res=await fetch(u,{headers:{'X-ZAP-API-Key':key},signal:AbortSignal.timeout(15000),redirect:'error'});
    if(!res.ok)throw Error('ZAP API rejected request');
    const obj=await res.json();if(obj.code)throw Error('ZAP API error');return obj;
  }
  try{
    let ready=false;
    for(let i=0;i<90&&!exited;i++){try{const v=await api('core/view/version');if(typeof v.version==='string'){ready=true;break}}catch{}await sleep(1000)}
    if(!ready)throw Error('daemon unavailable');
    const scannerList=await api('pscan/view/scanners');
    const enabled=scannerList.scanners.filter(s=>s.enabled===true||s.enabled==='true').length;
    // Use actual proxy traffic, not the manual-request API initiator.
    for(const path of paths){
      const target=new URL(baseUrl+path);
      await new Promise((resolve,reject)=>{
        const req=request({hostname:'127.0.0.1',port,method:'GET',path:target.href,
          headers:{Host:target.host,Connection:'close'},agent:false,timeout:15000},res=>{
          if(res.statusCode<200||res.statusCode>=300){res.destroy();reject(Error('fixture response not successful'));return}
          let bytes=0;res.on('data',b=>{bytes+=b.length;if(bytes>1048576)req.destroy(Error('fixture response too large'))});
          res.once('end',resolve);res.once('error',reject);
        });
        req.once('timeout',()=>req.destroy(Error('proxy timeout')));req.once('error',reject);req.end();
      });
    }
    let stable=0,pending=-1,observed=-1;
    for(let i=0;i<90;i++){
      pending=Number((await api('pscan/view/recordsToScan')).recordsToScan);
      observed=Number((await api('core/view/numberOfMessages',{baseurl:baseUrl})).numberOfMessages);
      stable=pending===0&&observed===paths.length?stable+1:0;
      if(stable>=3)break;
      await sleep(1000);
    }
    if(stable<3)throw Error('passive coverage incomplete (expected='+paths.length+', observed='+observed+', pending='+pending+', enabled='+enabled+')');
    const history=(await api('core/view/messages',{baseurl:baseUrl,start:0,count:100})).messages;
    if(!Array.isArray(history)||history.length!==paths.length)throw Error('history coverage incomplete');
    const expectedLines=new Set(paths.flatMap(p=>['GET '+baseUrl+p+' HTTP/1.1','GET '+p+' HTTP/1.1']));
    if(!history.every(m=>typeof m.requestHeader==='string'&&expectedLines.has(m.requestHeader.split(/\r?\n/)[0])))throw Error('unexpected history request');
    const observedPaths=history.map(m=>{const path=m.requestHeader.split(' ')[1];return path.startsWith('http://')?new URL(path).pathname:path});
    if(new Set(observedPaths).size!==paths.length||paths.some(p=>!observedPaths.includes(p)))throw Error('missing exact history path');
    const count=Number((await api('alert/view/numberOfAlerts',{baseurl:baseUrl})).numberOfAlerts);
    if(!Number.isInteger(count)||count<0||count>1000)throw Error('alert count invalid');
    const alerts=(await api('alert/view/alerts',{baseurl:baseUrl,start:0,count:1000})).alerts;
    if(!Array.isArray(alerts)||alerts.length!==count)throw Error('alert coverage incomplete');
    return {...passiveResult({alerts,expectedRequests:paths.length,observedRequests:observed,pending,scannerCount:enabled,baseUrl}),
      schemaVersion:1,scope:'Passive checks on explicitly requested local HTTP paths only',releaseEligible:false};
  }finally{
    try{await api('core/action/shutdown')}catch{}
    for(let i=0;i<10&&!exited;i++)await sleep(300);
    if(!exited&&proc.pid){try{process.kill(-proc.pid,'SIGKILL')}catch{}}
    rmSync(dir,{recursive:true,force:true});
  }
}

import {createServer} from 'node:http';
import {passiveScan} from '../security-assurance/passive-zap.mjs';
import assert from 'node:assert/strict';
import {join} from 'node:path';
const [bin]=process.argv.slice(2);
let served=0;
const server=createServer((req,res)=>{served++;res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});res.end('<html><body>Synthetic passive security fixture</body></html>')});
await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
try{
  const r=await passiveScan({launcher:join(bin,'zap','zap.sh'),targetPort:server.address().port,paths:['/'],confirmed:true});
  assert.equal(r.status,'FINDINGS');assert.ok(r.findings>0);assert.equal(r.requests,1);assert.equal(served,1);assert.equal(r.releaseEligible,false);
  console.log('ZAP passive canary: observed fixture request, drained queue, detected missing security headers; no external network.');
}finally{await new Promise(resolve=>server.close(resolve))}

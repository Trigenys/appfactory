import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import worker from '../src/index.ts';

const keys = await webcrypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
const privateKey = Buffer.from(await webcrypto.subtle.exportKey('pkcs8', keys.privateKey)).toString('base64');
const iso = days => new Date(Date.now() + days * 86400000).toISOString();
function fixture({endsAt=iso(400), status='active', enabled='true', type='organization'}={}) {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../migrations/0001_init.sql',import.meta.url),'utf8'));
  db.prepare('INSERT INTO subscriptions VALUES (?,?,?,?,?,?,?,?,?,?)').run('sub-1',type,'org','science','school',status,null,endsAt,iso(-1),iso(-1));
  db.prepare('INSERT INTO plan_entitlements VALUES (?,?,?,?,?,?)').run('science','school','lab',null,null,iso(-1));
  function prepare(sql, args=[]) {
    return {bind(...v){return prepare(sql,v)}, async first(){return db.prepare(sql).get(...args)??null},async all(){return {success:true,results:db.prepare(sql).all(...args)}},async run(){return {success:true,meta:{changes:Number(db.prepare(sql).run(...args).changes)}}},sql,args};
  }
  const env={DB:{prepare,async batch(statements){db.exec('BEGIN');try{const result=statements.map(s=>({success:true,meta:{changes:Number(db.prepare(s.sql).run(...s.args).changes)}}));db.exec('COMMIT');return result}catch(e){db.exec('ROLLBACK');throw e}}},ADMIN_API_KEY:'test-admin',SERVICE_API_KEY:'test-service',LICENSE_PRIVATE_KEY_PKCS8_B64:privateKey,EXTENDED_OFFLINE_GRANTS_ENABLED:enabled,ENVIRONMENT:'production'};
  const call=(admin=true,token=admin?'test-admin':'test-service',overrides={})=>worker.fetch(new Request('https://example.invalid/v1/'+(admin?'admin/':'')+'offline-grants/issue',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({subjectType:type,subjectId:'org',productKey:'science',deviceId:'pc-1',ttlSeconds:365*86400,approvalReference:'approval-1',...overrides})}),env);
  return {db,env,call};
}
async function verify(response) {
  assert.equal(response.status,201);
  const body=await response.json();
  const [payload,signature]=body.grant.split('.');
  const bytes=Buffer.from(payload,'base64url');
  assert.equal(await webcrypto.subtle.verify('Ed25519',keys.publicKey,Buffer.from(signature,'base64url'),bytes),true);
  assert.equal(body.algorithm,'Ed25519');
  return JSON.parse(bytes);
}
test('legacy callers retain 7-day cap and exact v1 signature format',async()=>{const f=fixture();const p=await verify(await f.call(false));assert.equal(p.v,1);assert.equal(p.exp-p.iat,604800);assert.equal(p.device,'pc-1')});
test('extended organization grant is signed, device-labelled and audited',async()=>{const f=fixture();const p=await verify(await f.call());assert.equal(p.exp-p.iat,365*86400);const a=f.db.prepare("SELECT payload_json FROM audit_events WHERE event_type='offline_grant.extended_issued'").get();assert.equal(JSON.parse(a.payload_json).jti,p.jti);assert.equal(f.db.prepare('SELECT count(*) AS n FROM device_activations').get().n,1)});
test('subscription expiry is an absolute cap',async()=>{const endsAt=iso(90);const f=fixture({endsAt});const p=await verify(await f.call());assert.equal(p.exp,Math.floor(Date.parse(endsAt)/1000))});
test('ordinary service key cannot issue extended grants',async()=>{const f=fixture();assert.equal((await f.call(true,'test-service')).status,401);assert.equal(f.db.prepare('SELECT count(*) AS n FROM audit_events').get().n,0)});
test('extended issuance is off unless enabled',async()=>{const f=fixture({enabled:'false'});assert.equal((await f.call()).status,403)});
test('shared admin and service credential cannot enable extended issuance',async()=>{const f=fixture();f.env.SERVICE_API_KEY=f.env.ADMIN_API_KEY;assert.equal((await f.call()).status,403)});
test('requires active organization and finite subscription end',async()=>{for(const options of [{type:'user'},{status:'trialing'},{endsAt:null},{status:'canceled'},{endsAt:'invalid'}]){const f=fixture(options);assert.equal((await f.call()).status,403)}});
test('rejects excessive and invalid requested TTL or missing approval',async()=>{const f=fixture();for(const overrides of [{ttlSeconds:367*86400},{ttlSeconds:0},{ttlSeconds:1.5},{ttlSeconds:'365'},{approvalReference:''}])assert.equal((await f.call(true,'test-admin',overrides)).status,400)});
test('does not return a grant when audit transaction fails',async()=>{const f=fixture();f.db.exec("CREATE TRIGGER fail_audit BEFORE INSERT ON audit_events BEGIN SELECT RAISE(ABORT,'test'); END");assert.notEqual((await f.call()).status,201);assert.equal(f.db.prepare('SELECT count(*) AS n FROM device_activations').get().n,0)});
test('revoked subscription between read and commit prevents issuance',async()=>{const f=fixture();const batch=f.env.DB.batch;f.env.DB.batch=async s=>{f.db.exec("UPDATE subscriptions SET status='canceled'");return batch(s)};assert.equal((await f.call()).status,409);assert.equal(f.db.prepare('SELECT count(*) AS n FROM audit_events').get().n,0)});

test('catalog changes between read and commit prevent issuance',async()=>{const f=fixture();const batch=f.env.DB.batch;f.env.DB.batch=async s=>{f.db.exec("UPDATE plan_entitlements SET limit_value='changed'");return batch(s)};assert.equal((await f.call()).status,409);assert.equal(f.db.prepare('SELECT count(*) AS n FROM audit_events').get().n,0)});
test('empty catalog cannot produce an extended grant',async()=>{const f=fixture();f.db.exec('DELETE FROM plan_entitlements');assert.equal((await f.call()).status,403)});

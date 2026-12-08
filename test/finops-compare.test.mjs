import test from 'node:test';
import assert from 'node:assert/strict';
import {compareBillingWindows} from '../scripts/finops/compare.mjs';
const header='date,product,sku,quantity,unit_type,gross_amount,discount_amount,net_amount,organization,repository,workflow_path\n';
const row=(date,sku,q,g,d,n,workflow='project-automation.yml',repo='secret',unit='minutes')=>[date,'actions',sku,q,unit,g,d,n,'example',repo,'.github/workflows/'+workflow].join(',')+'\n';
function fixture(){
  const beforeCsv=header+row('2026-12-01','linux',30,'0.18','0.18',0)+row('2026-12-01','storage',100,'1','1',0,'project-automation.yml','secret','gigabyte-hours')+row('2026-12-01','linux',100,'0.6','0.6',0,'project-automation.yml','other');
  const afterCsv=header+row('2026-12-02','linux',14,'0.084','0.04','0.044')+row('2026-12-02','linux',2,'0.012','0','0.012','bootstrap-proof.yml');
  const manifest={version:1,equivalentWorkload:true,scope:{repository:'example/secret',workflows:['.github/workflows/project-automation.yml','.github/workflows/bootstrap-proof.yml']},before:{start:'2026-12-01',end:'2026-12-01',complete:true,events:{edited:{total:10,completed:10}}},after:{start:'2026-12-02',end:'2026-12-02',complete:true,events:{edited:{total:10,completed:10}}}};
  return {beforeCsv,afterCsv,manifest};
}
test('normalized compute includes observation overhead, excludes other repo/storage, keeps net separate',()=>{
  const r=compareBillingWindows(fixture());
  assert.equal(r.totals.quantity.before,'30');assert.equal(r.totals.quantity.after,'16');
  assert.equal(r.totals.gross.before,'0.18');assert.equal(r.totals.gross.after,'0.096');
  assert.equal(r.totals.net.after,'0.056');
  assert.equal(r.totals.minutes_reduction_percent,'46.6667');
  assert.equal(r.totals.gross_reduction_percent,'46.6667');
  assert.doesNotMatch(JSON.stringify(r),/example\/secret|project-automation\.yml|bootstrap-proof\.yml/);
});
test('equivalent event mix can have different volumes',()=>{
  const f=fixture();f.manifest.after.events.edited={total:20,completed:20};
  assert.equal(compareBillingWindows(f).totals.minutes_reduction_percent,'73.3333');
});
test('reject incomparable windows and regressed completion',()=>{
  for(const mutate of [
    f=>f.manifest.equivalentWorkload=false,
    f=>f.manifest.after.complete=false,
    f=>f.manifest.after.start='2026-12-01',
    f=>f.manifest.after.end='2026-12-03',
    f=>f.manifest.after.events.edited.completed=9,
    f=>f.manifest.after.events.opened={total:1,completed:1},
    f=>{f.manifest.before.events.closed={total:10,completed:10};f.manifest.after.events.closed={total:2,completed:2};},
    f=>f.manifest.scope.workflows=['.github/workflows/absent.yml'],
    f=>f.afterCsv=f.afterCsv.replace('0.044','0.045'),
    f=>f.afterCsv=f.afterCsv.replaceAll('2026-12-02','2026-12-03'),
    f=>f.manifest.after.events.edited.total=0
  ]){const f=fixture();mutate(f);assert.throws(()=>compareBillingWindows(f));}
});
test('new SKU remains visible and is not treated as identical mix',()=>{
  const f=fixture();f.afterCsv=f.afterCsv.replace('linux,14','windows,14');
  const r=compareBillingWindows(f);
  assert.equal(r.sku_set_matched,false);
  assert.equal(r.by_sku.find(x=>x.sku==='windows').gross_reduction_percent,null);
});

test('80 percent target is exact, not rounded, and gross is separate',()=>{
  const f=fixture();
  f.afterCsv=header+row('2026-12-02','linux',6,'0.04',0,'0.04');
  let r=compareBillingWindows(f);
  assert.equal(r.target_evidence.minutes,'MET');
  assert.equal(r.target_evidence.gross,'NOT_MET');
  assert.equal(r.target_evidence.production_verified,false);
  f.afterCsv=header+row('2026-12-02','linux','6.000001','0.036000006',0,'0.036000006');
  r=compareBillingWindows(f);
  assert.equal(r.totals.minutes_reduction_percent,'80.0000');
  assert.equal(r.target_evidence.minutes,'NOT_MET');
  assert.equal(r.target_evidence.gross,'NOT_MET');
});
test('target verdict uses normalized event volumes',()=>{
  const f=fixture();
  f.manifest.after.events.edited={total:20,completed:20};
  f.afterCsv=header+row('2026-12-02','linux',12,'0.072',0,'0.072');
  const r=compareBillingWindows(f);
  assert.equal(r.target_evidence.minutes,'MET');
  assert.equal(r.target_evidence.gross,'MET');
});
test('zero verified completions cannot establish a saving target',()=>{
  const f=fixture();
  f.manifest.before.events.edited.completed=0;
  f.manifest.after.events.edited.completed=0;
  const r=compareBillingWindows(f);
  assert.equal(r.target_evidence.minutes,'INCONCLUSIVE');
  assert.ok(r.target_evidence.limitations.includes('NO_VERIFIED_COMPLETIONS_IN_CATEGORY'));
});
test('changed SKU sets or proportions make target evidence inconclusive',()=>{
  const f=fixture();
  f.afterCsv=header+row('2026-12-02','windows',6,'0.036',0,'0.036');
  let r=compareBillingWindows(f);
  assert.equal(r.target_evidence.minutes,'INCONCLUSIVE');
  assert.ok(r.target_evidence.limitations.includes('SKU_SET_DIFFERS'));
  f.beforeCsv=header+row('2026-12-01','linux',15,'0.09',0,'0.09')+row('2026-12-01','windows',15,'0.09',0,'0.09');
  f.afterCsv=header+row('2026-12-02','linux',1,'0.006',0,'0.006')+row('2026-12-02','windows',5,'0.03',0,'0.03');
  r=compareBillingWindows(f);
  assert.equal(r.target_evidence.minutes,'INCONCLUSIVE');
  assert.equal(r.target_evidence.sku_quantity_mix_matched,false);
  f.afterCsv=header+row('2026-12-02','linux',3,'0.018',0,'0.018')+row('2026-12-02','windows',3,'0.018',0,'0.018');
  r=compareBillingWindows(f);
  assert.equal(r.target_evidence.minutes,'MET');
  assert.equal(r.target_evidence.sku_quantity_mix_matched,true);
});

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

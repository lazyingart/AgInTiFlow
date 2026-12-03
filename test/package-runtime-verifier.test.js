import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const fixture=fileURLToPath(new URL("./fixtures/package-runtime-verifier.js",import.meta.url));
function run(scenario){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"aginti-verifier-contract-"));
  try{
    const result=spawnSync(process.execPath,["--experimental-test-module-mocks",fixture,scenario,root],{
      env:{PATH:process.env.PATH,HOME:root,LANG:"C.UTF-8"},encoding:"utf8",timeout:10000,maxBuffer:1024*1024});
    assert.ifError(result.error);assert.equal(result.signal,null);
    const receipt=JSON.parse(fs.readFileSync(path.join(root,"fixture-result.json"),"utf8"));
    assert.equal(receipt.temporaryRemoved,true);assert.equal(receipt.realNpmCalls,0);assert.equal(receipt.modelCalls,0);
    if(scenario==="missing-required")assert.deepEqual(receipt.batches,[]);
    for (const batch of receipt.batches) {
      assert.equal(batch.concurrency,2);
      assert.equal(batch.timeout,600000);
    }
    return {...result,receipt};
  }finally{fs.rmSync(root,{recursive:true,force:true});assert.equal(fs.existsSync(root),false);}
}

for(const scenario of ["normal","slow"])test(`complete consumer cohort succeeds on ${scenario} host without dropping cases`,()=>{
  const result=run(scenario);assert.equal(result.status,0,result.stderr);
  const summary=JSON.parse(result.stdout);
  assert.equal(summary.consumerTests,3989);assert.equal(summary.passedTests,3989);
  assert.equal(summary.cancelledTests,0);assert.equal(summary.skippedTests,0);
  const batches=result.receipt.batches;
  assert.deepEqual(batches.map(b=>b.files.length),[77,77]);
  assert.deepEqual(summary.consumerBatches.map(b=>b.tests),[2015,1974]);
  const files=batches.flatMap(b=>b.files);
  assert.equal(new Set(files).size,154);
  assert.ok(files.includes("test/integration-analysis-scheduling.test.js"));
  assert.ok(files.includes("test/integration-idempotency-admission.test.js"));
  const sorted=files.toSorted();
  for (const [index,batch] of batches.entries())
    assert.deepEqual(batch.files,sorted.filter((_,i)=>i%2===index));
});
test("outer watchdog failure preserves child progress and stderr and still fails",()=>{
  for (const scenario of ["timeout","late-timeout"]) {
    const result=run(scenario);assert.notEqual(result.status,0);assert.match(result.stderr,/fixture-progress-before-timeout/);assert.match(result.stderr,/fixture-stderr-before-timeout/);assert.match(result.stderr,/ETIMEDOUT/);
    assert.equal(result.receipt.batches.length,scenario==="timeout"?1:2);
  }
});
test("nonzero consumer exit preserves both diagnostics and cannot become success",()=>{
  const result=run("failed");assert.notEqual(result.status,0);assert.match(result.stderr,/# fail 1/);assert.match(result.stderr,/fixture-nonzero-exit/);
});
for(const scenario of ["cancelled","skipped","todo","wrong-count","empty-shard","duplicate-summary","unmatched-pass"])test(`${scenario} cohort cannot qualify through a zero exit`,()=>{
  const result=run(scenario);assert.notEqual(result.status,0,"Every required case must finish and pass");
});
test("a missing required packaged test fails before the consumer can silently omit it",()=>{
  const result=run("missing-required");assert.notEqual(result.status,0);assert.match(result.stderr,/project-instruction-boundary\.test\.js/);
});

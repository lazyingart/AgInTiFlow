import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mock } from "node:test";

// Import-only test boundary: no real npm, network, model or consumer process.
const scenario=process.argv[2], outer=process.argv[3];
assert.ok(["normal","slow","timeout","late-timeout","failed","cancelled","skipped","todo","wrong-count","empty-shard","duplicate-summary","unmatched-pass","missing-required"].includes(scenario));
const root=fileURLToPath(new URL("../../",import.meta.url));
const manifest=JSON.parse(fs.readFileSync(path.join(root,"package.json"),"utf8"));
process.env.npm_execpath="/offline/fixture-npm-cli.js";
process.env.OPENAI_API_KEY="synthetic-host-credential-must-not-propagate";
let temporary;
const batches = [];
const response=stdout=>({status:0,signal:null,stdout,stderr:""});
const boundary=mock.module("node:child_process",{namedExports:{spawnSync(command,args,options){
  assert.equal(command,process.execPath);assert.equal(options.maxBuffer,16*1024*1024);
  assert.equal(options.env.OPENAI_API_KEY,undefined);assert.equal(options.env.NPM_CONFIG_REGISTRY,"https://registry.npmjs.org");
  if(args[0]===process.env.npm_execpath&&args[1]==="pack"){
    temporary=args[args.indexOf("--pack-destination")+1];
    assert.equal(options.env.HOME,temporary);assert.equal(fs.statSync(options.env.NPM_CONFIG_USERCONFIG).mode&0o7777,0o600);
    return response(JSON.stringify([{filename:"fixture.tgz",files:[{path:"package.json",size:100}]}]));
  }
  if(args[0]===process.env.npm_execpath&&args[1]==="install"){
    for(const flag of ["--global","--ignore-scripts","--prefer-online","--no-audit","--no-fund"])assert.ok(args.includes(flag));
    const installed=path.join(args[args.indexOf("--prefix")+1],"lib/node_modules",manifest.name);
    fs.mkdirSync(installed,{recursive:true});fs.writeFileSync(path.join(installed,"package.json"),JSON.stringify({name:manifest.name,version:manifest.version,bin:{aginti:"bin/fixture.js","aginti-cli":"bin/fixture.js"}}));
    for(const name of manifest.files.filter(name=>name.startsWith("test/")&&/\.m?js$/.test(name))){
      if(scenario==="missing-required"&&name==="test/project-instruction-boundary.test.js")continue;
      const file=path.join(installed,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,"// Offline presence fixture.\n");
    }
    return response("fixture install\n");
  }
  if(args.at(-1)==="--version")return response(manifest.version+"\n");
  assert.ok(args.includes("--test"));assert.ok(args.includes("--test-concurrency=2"));
  const files = args.filter(arg => arg.startsWith("test/"));
  assert.ok(files.length > 0);
  const first = batches.length === 0;
  batches.push({ timeout: options.timeout, concurrency: 2, files });
  // At five seconds per file, the real 154-file shape cannot finish as one
  // job inside the ten-minute watchdog. The simulated clock never sleeps.
  if (scenario === "timeout" || (scenario === "late-timeout" && !first) ||
      (scenario === "slow" && files.length * 5100 > options.timeout)) {
    return {status:null,signal:"SIGTERM",error:Object.assign(new Error("fixture consumer ETIMEDOUT"),{code:"ETIMEDOUT"}),
      stdout:"fixture-progress-before-timeout\n",stderr:"fixture-stderr-before-timeout\n"};
  }
  const total = first ? 2015 : scenario === "empty-shard" ? 0 : scenario === "wrong-count" ? 1973 : 1974;
  const incomplete = !first && ["failed","cancelled","skipped","todo","unmatched-pass"].includes(scenario);
  let counts = `# tests ${total}\n# pass ${total - Number(incomplete)}\n`;
  for (const field of ["fail","cancelled","skipped","todo"]) {
    counts += `# ${field} ${Number(!first && scenario === (field === "fail" ? "failed" : field))}\n`;
  }
  if (!first && scenario === "duplicate-summary") counts += `# pass ${total}\n`;
  return {...response(counts),status:!first && scenario==="failed"?19:0,stderr:!first && scenario==="failed"?"fixture-nonzero-exit\n":""};
}}});
try{await import(new URL("../../scripts/verify-package-runtime.js",import.meta.url));}
catch(error){console.error(error.stack);process.exitCode=1;}
finally{
  boundary.restore();
  fs.writeFileSync(path.join(outer,"fixture-result.json"),JSON.stringify({scenario,batches,temporaryRemoved:!fs.existsSync(temporary),realNpmCalls:0,modelCalls:0}));
}

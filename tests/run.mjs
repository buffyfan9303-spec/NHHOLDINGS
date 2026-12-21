// Runs test files by group. New files are picked up by name and content, so package.json needs no edit:
//   unit   tests/*.test.ts and *.integration.ts (node:test; integration tests skip without their database)
//   one    other tests/*.cjs and *.ts scripts that do not open a browser
//   client scripts that use Playwright
// Usage: node tests/run.mjs [unit|one|client|all] [shard/total]
import {spawnSync} from 'node:child_process';
import {readdirSync,readFileSync} from 'node:fs';
import {createRequire} from 'node:module';

// These need a real Supabase project and operator credentials; run them by hand.
const manual=new Set(['cloud-integration.cjs','dashboard-layout.cjs','studio-integration.cjs']);
const [group='all',shard='1/1']=process.argv.slice(2),[part,total]=shard.split('/').map(Number);
if(!['unit','one','client','all'].includes(group)||!(part>=1&&part<=total))throw new Error('usage: node tests/run.mjs [unit|one|client|all] [shard/total]');

const files=readdirSync('tests').filter(name=>/\.(cjs|ts)$/.test(name)&&!/-fixture\./.test(name)&&!manual.has(name)).sort();
const isUnit=name=>/\.(test|integration)\.ts$/.test(name);
const isClient=name=>!isUnit(name)&&readFileSync('tests/'+name,'utf8').includes('@playwright/test');
const groups={unit:files.filter(isUnit),one:files.filter(name=>!isUnit(name)&&!isClient(name)),client:files.filter(isClient)};
const tsx=createRequire(import.meta.url).resolve('tsx/cli');
const run=args=>spawnSync(process.execPath,args,{stdio:'inherit'}).status===0;

const failed=[];
for(const name of group==='all'?['unit','one','client']:[group]){
  const selected=groups[name].filter((_,index)=>index%total===part-1).map(file=>'tests/'+file);
  if(!selected.length)continue;
  if(name==='unit'){if(!run([tsx,'--test',...selected]))failed.push('unit');}
  else for(const file of selected){console.log('\n# '+file);if(!run(file.endsWith('.ts')?[tsx,file]:[file]))failed.push(file);}
}
if(failed.length){console.error('\nFailed: '+failed.join(', '));process.exit(1);}

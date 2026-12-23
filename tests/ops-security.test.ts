import assert from 'node:assert/strict';
import test from 'node:test';
import {promises as dns} from 'node:dns';
import {failure,MarketError,safeError} from '../src/lib/security';
import {pool} from '../src/server/postgres.cjs';
import {publicURL} from '../src/server/dashboard.cjs';

test('failure() logs a redacted cause and a request reference without changing the response body',async t=>{
  const lines:string[]=[];
  t.mock.method(console,'error',(...args:unknown[])=>{lines.push(args.join(' '));});
  const error=Object.assign(new Error('duplicate key in "nh_documents": "비밀 메일 제목" user@example.com postgres://u:pw@db.invalid/x Bearer abc.def token=sk-live-1234 call 01012345678'),{code:'23505'});
  const response=failure(error);
  assert.equal(response.status,500);
  assert.deepEqual(await response.json(),{error:'처리 중 문제가 발생했습니다. 잠시 후 다시 시도해주세요.'});
  const ref=response.headers.get('x-error-ref');
  assert.match(ref??'',/^[0-9a-f]{8}$/);
  const log=lines.join('\n');
  for(const expected of [ref!,'23505','duplicate key','nh_documents'])assert.ok(log.includes(expected),expected);
  for(const secret of ['비밀 메일 제목','user@example.com','pw@db','abc.def','sk-live-1234','01012345678'])assert.ok(!log.includes(secret),secret);
});

test('safeError keeps only safe names, codes and short messages; known errors are not logged',t=>{
  assert.deepEqual(safeError('plain string'),{name:'Error',message:'plain string'});
  assert.equal(safeError(null).message,'');
  const long=safeError(Object.assign(new TypeError('x '.repeat(500)),{code:'bad code with spaces'}));
  assert.equal(long.name,'TypeError');assert.equal(long.code,undefined);assert.ok(long.message.length<=160);
  assert.ok(!safeError(new SyntaxError('Unexpected token \'H\', "Hello secret body" is not valid JSON')).message.includes('Hello'));
  assert.ok(!safeError(new Error('key eyJhbGciOiJIUzI1NiJ9abcdefghijklmnop rejected')).message.includes('eyJ'));
  const spy=t.mock.method(console,'error',()=>{});
  assert.equal(failure(new MarketError('확인해주세요.')).status,400);
  assert.equal(spy.mock.callCount(),0);
});

test('a dropped idle database connection is logged and does not crash the process',t=>{
 const g=globalThis as typeof globalThis&{nhPool?:{emit(name:string,error:Error):boolean}},previous=g.nhPool,url=process.env.DATABASE_URL;
 const lines:string[]=[];t.mock.method(console,'error',(...args:unknown[])=>{lines.push(args.join(' '));});
 try{
  g.nhPool=undefined;process.env.DATABASE_URL='postgres://user:hidden-word@db.invalid/x';
  pool();
  assert.doesNotThrow(()=>g.nhPool!.emit('error',Object.assign(new Error('terminating connection'),{code:'57P01'})));
  assert.match(lines.join(),/57P01/);assert.doesNotMatch(lines.join(),/hidden-word/);
 }finally{g.nhPool=previous;if(url===undefined)delete process.env.DATABASE_URL;else process.env.DATABASE_URL=url;}
});

test('publicURL refuses every non-public address a name can resolve to',async()=>{
 const previous=dns.lookup;
 try{
  for(const [address,open] of [['203.0.113.9',true],['100.63.0.1',true],['2606:4700::1',true],['100.64.0.1',false],['100.127.9.9',false],['198.18.0.1',false],['198.19.0.1',false],['224.0.0.1',false],['255.255.255.255',false],['10.1.2.3',false],['febf::1',false],['ff02::1',false],['::1',false]] as const){
   dns.lookup=(async()=>[{address,family:address.includes(':')?6:4}]) as unknown as typeof dns.lookup;
   const result=publicURL('https://site.example.invalid/').then(()=>true,()=>false);
   assert.equal(await result,open,address);
  }
 }finally{dns.lookup=previous;}
});

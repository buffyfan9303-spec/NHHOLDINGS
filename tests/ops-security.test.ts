import assert from 'node:assert/strict';
import test from 'node:test';
import {failure,MarketError,safeError} from '../src/lib/security';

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

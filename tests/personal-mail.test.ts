import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {editPersonalMail, gmailRaw, listPersonalMail, mailDraft, runPersonalMail} from '../src/lib/personal-mail';
import {personalAgenda} from '../src/lib/personal-agenda';

test('personal Gmail scheduling isolates principal, claims once, and demands review after uncertain transmission',async t=>{
  const owner='99ba882a-9152-4d90-84cf-65035dfd7b29';
  const guest='62320139-42e9-437f-b65a-ac0ffadf16f4';
  const db=new PGlite(), global=globalThis as typeof globalThis & {nhPool?:unknown};
  const prior=global.nhPool, priorURL=process.env.DATABASE_URL;
  process.env.DATABASE_URL='postgres://synthetic.invalid/workspace';
  global.nhPool={query:async (sql:string,args:unknown[]=[])=>{
    const result=await db.query(sql,args);
    return {...result,rowCount:result.rows.length||result.affectedRows};
  }};
  t.after(async()=>{
    global.nhPool=prior;
    if(priorURL===undefined)delete process.env.DATABASE_URL;else process.env.DATABASE_URL=priorURL;
    await db.close();
  });
  await db.exec("CREATE TABLE nh_documents(workspace text,kind text,id text,data jsonb,updated timestamptz DEFAULT now(),PRIMARY KEY(workspace,kind,id))");
  const ownerEmail='owner@example.invalid',guestEmail='guest@example.invalid';
  const base={to:'reader@example.invalid',subject:'한국어 일정 안내'.repeat(9),body:'첫째 줄\n둘째 줄'};
  assert.throws(()=>mailDraft({...base,to:'reader@example.invalid\r\nBcc: outsider@example.invalid'}));
  assert.throws(()=>mailDraft({...base,subject:'hello\nCC: unauthorized'}));
  const raw=Buffer.from(gmailRaw(base),'base64url').toString('utf8');
  assert(raw.startsWith('To: '+base.to+'\r\nSubject: =?UTF-8?B?'));
  assert(raw.includes('\r\n '));
  assert.equal(Buffer.from(raw.split('\r\n\r\n')[1],'base64').toString('utf8'),base.body);

  const draft=await editPersonalMail(owner,{action:'draft',...base},ownerEmail);
  const other=await editPersonalMail(guest,{action:'draft',...base,subject:'다른 계정 메일'},guestEmail);
  assert.deepEqual((await listPersonalMail(owner)).map(d=>d.id),[draft.id]);
  assert.equal((await listPersonalMail(owner))[0].subject,base.subject);
  assert.deepEqual((await listPersonalMail(guest)).map(d=>d.id),[other.id]);
  await assert.rejects(()=>editPersonalMail(guest,{action:'draft',id:draft.id,version:1,...base},guestEmail),{status:404});
  await assert.rejects(()=>editPersonalMail(owner,{action:'schedule',id:draft.id,version:1,approved:false,at:new Date(Date.now()+60_000).toISOString()},ownerEmail),{status:400});
  await assert.rejects(()=>editPersonalMail(owner,{action:'draft',id:draft.id,version:9,...base},ownerEmail),{status:409});
  const project={id:'3b1d4e5f-6a7b-4c8d-9e0f-1a2b3c4d5e01',name:'메일 프로젝트',rules:'',version:1};
  const guestProject={id:'3b1d4e5f-6a7b-4c8d-9e0f-1a2b3c4d5e02',name:'손님 프로젝트',rules:'',version:1};
  for(const [who,row] of [[owner,project],[guest,guestProject]] as const){
    await db.query("INSERT INTO nh_documents(workspace,kind,id,data) VALUES('live','personal-workbench',$1,$2)",[who,JSON.stringify({ownerId:who,projects:[row],decisions:[]})]);
  }
  assert.equal(draft.projectId,undefined);
  const linked=await editPersonalMail(owner,{action:'draft',...base,projectId:project.id},ownerEmail);
  assert.equal(linked.projectId,project.id);
  assert.equal((await editPersonalMail(owner,{action:'draft',id:linked.id,version:1,...base,subject:'유지'},ownerEmail)).projectId,project.id);
  assert.equal((await editPersonalMail(owner,{action:'draft',id:linked.id,version:2,...base,projectId:null},ownerEmail)).projectId,undefined);
  await assert.rejects(()=>editPersonalMail(owner,{action:'draft',...base,projectId:guestProject.id},ownerEmail),{status:404});
  await assert.rejects(()=>editPersonalMail(owner,{action:'draft',...base,projectId:5},ownerEmail),{status:400});
  assert.equal((await listPersonalMail(owner)).find(row=>row.id===linked.id)?.projectId,undefined);
  await editPersonalMail(owner,{action:'draft',id:linked.id,version:3,...base,projectId:project.id},ownerEmail);
  assert.equal((await listPersonalMail(owner)).find(row=>row.id===linked.id)?.projectId,project.id);

  async function scheduled(actor:string,title:string,delta=-1000) {
    const id=randomUUID(),stamp=new Date().toISOString();
    const scheduledAt=new Date(Date.now()+delta).toISOString();
    const record={...base,subject:title,id,ownerId:actor,ownerEmail:actor===owner?ownerEmail:guestEmail,status:'scheduled',version:1,scheduledAt,createdAt:stamp,updatedAt:stamp,connectionId:'fixture-connection'};
    await db.query("INSERT INTO nh_documents(workspace,kind,id,data) VALUES('live','personal-mail-item',$1,$2)",[actor+':'+id,JSON.stringify(record)]);
    return id;
  }
  const ok=await scheduled(owner,'예약 성공 테스트');
  const lost=await scheduled(owner,'응답 유실 테스트');
  const denied=await scheduled(guest,'승인 철회 테스트');
  await scheduled(guest,'지인의 미래 일정',60_000);
  assert.deepEqual(await personalAgenda(owner),[]);
  assert.equal((await personalAgenda(guest))[0].title,'지인의 미래 일정');

  let sent=0, calls=0;
  const runner={
    canRun:async (actor:string,email:string)=>actor===owner&&email===ownerEmail,
    token:async (actor:string,id:string)=>{
      assert.equal(actor,owner);assert.equal(id,'fixture-connection');return 'synthetic-token';
    },
    request:(async (url:string,options:RequestInit)=>{
      calls++;assert.equal(url,'https://gmail.googleapis.com/gmail/v1/users/me/messages/send');
      assert.equal(options.redirect,'error');
      const text=Buffer.from(JSON.parse(String(options.body)).raw,'base64url').toString();
      const match=text.match(/Subject: =\?UTF-8\?B\?([^?]+)/);
      assert(match);
      const subject=Buffer.from(match[1],'base64').toString();
      if(subject==='응답 유실 테스트')throw Error('synthetic lost response');
      sent++;return Response.json({id:'synthetic-provider-id'});
    }) as typeof fetch,
  };
  const result=await Promise.all([runPersonalMail(runner),runPersonalMail(runner)]);
  assert.equal(result.reduce((n,row)=>n+row.checked,0),3);
  assert.equal(sent,1);
  assert.equal(calls,2);
  assert.equal(result.reduce((n,row)=>n+row.failed,0),2,'보내지 못한 건수를 그대로 돌려준다');
  assert.deepEqual(await runPersonalMail(runner),{checked:0,sent:0,review:0,failed:0,late:0,pending:0});
  const my=(await listPersonalMail(owner)), their=(await listPersonalMail(guest));
  assert.equal(my.find(d=>d.id===ok)?.status,'sent');
  assert.equal(my.find(d=>d.id===lost)?.status,'review');
  assert.equal(their.find(d=>d.id===denied)?.status,'review');
  assert.equal(my.find(d=>d.id===lost)?.retryable,false);
  assert.equal(their.find(d=>d.id===denied)?.retryable,true);
  assert.equal(await editPersonalMail(owner,{action:'schedule',id:lost,version:3,approved:true,at:new Date(Date.now()+60_000).toISOString()},ownerEmail).catch(error=>error.message),'현재 상태에서 예약할 수 없습니다.');
  assert.equal(JSON.stringify(my).includes('synthetic-provider-id'),false);

  // 결과를 모르는 메일은 사용자가 확인한 뒤 정리한다. 두 번 눌러도 초안은 하나이고, 원본은 다시 보낼 수 없다.
  const version=async (id:string)=>(await listPersonalMail(owner)).find(row=>row.id===id)!.version;
  await assert.rejects(()=>editPersonalMail(guest,{action:'mark-sent',id:denied,version:3},guestEmail),{status:409});
  await assert.rejects(()=>editPersonalMail(guest,{action:'copy-draft',id:lost,version:3},guestEmail),{status:404});
  const before=calls,copies=await Promise.allSettled([1,2].map(()=>editPersonalMail(owner,{action:'copy-draft',id:lost,version:3},ownerEmail)));
  assert.equal(copies.filter(row=>row.status==='fulfilled').length,1);
  const after=await listPersonalMail(owner),source=after.find(row=>row.id===lost)!,copy=after.find(row=>row.id===source.copiedTo)!;
  assert.equal(after.filter(row=>row.subject==='응답 유실 테스트').length,2);
  assert.deepEqual([source.status,copy.status,copy.body,copy.scheduledAt],['cancelled','draft',base.body,null]);
  for(const action of ['draft','schedule','copy-draft','mark-sent']){
    await assert.rejects(()=>editPersonalMail(owner,{action,...base,id:lost,version:source.version,approved:true,at:new Date(Date.now()+60_000).toISOString()},ownerEmail),{status:409},action);
  }
  const lostAgain=await scheduled(owner,'응답 유실 테스트');
  await runPersonalMail(runner);
  assert.equal((await editPersonalMail(owner,{action:'mark-sent',id:lostAgain,version:await version(lostAgain)},ownerEmail)).status,'sent');
  assert.equal(calls,before+1,'정리 동작은 메일을 보내지 않는다');

  // 분명한 거절만 다시 승인할 수 있다. 5xx는 결과를 알 수 없다.
  for(const [status,retryable] of [[400,true],[401,true],[403,true],[429,true],[404,false],[500,false],[503,false]] as const){
    const id=await scheduled(owner,'거절 '+status);
    const run=await runPersonalMail({...runner,request:(async()=>Response.json({},{status})) as typeof fetch});
    assert.deepEqual([run.failed,run.review],[1,1]);
    const item=(await listPersonalMail(owner)).find(row=>row.id===id)!;
    assert.deepEqual([item.status,item.retryable],['review',retryable],String(status));
    assert.ok(item.reason);
  }

  // 두 시간 넘게 늦은 예약은 보내지 않고 다시 승인받는다.
  const stale=await scheduled(owner,'늦은 예약',-3*3_600_000);
  const lateCalls=calls,late=await runPersonalMail(runner);
  assert.deepEqual([late.late,late.checked,calls],[1,0,lateCalls]);
  const held=(await listPersonalMail(owner)).find(row=>row.id===stale)!;
  assert.deepEqual([held.status,held.retryable],['review',true]);
  assert.match(held.reason!,/2시간/);

  // 한 번에 네 통을 넘겨 처리하고, 시간이 모자라면 사용자마다 한 통씩 먼저 보낸다.
  const order:string[]=[],both={...runner,canRun:async()=>true,token:async (actor:string)=>actor,
    request:(async (_url:string,options:RequestInit)=>{order.push(new Headers(options.headers).get('Authorization')!.slice(7));return Response.json({id:'ok'});}) as typeof fetch};
  for(let i=0;i<14;i++)await scheduled(owner,'많은 예약 '+i,-60_000+i);
  await scheduled(guest,'손님 예약',-1000);
  assert.deepEqual(await runPersonalMail({...both,budgetMs:0}),{checked:0,sent:0,review:0,failed:0,late:0,pending:15});
  const full=await runPersonalMail(both);
  assert.deepEqual([full.sent,full.pending],[15,0]);
  assert.equal(order.indexOf(guest),1,'예약이 많은 사용자 뒤에서 기다리지 않는다');
});

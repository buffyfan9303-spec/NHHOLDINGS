'use strict';
// 할 일·일정·메모 삭제 되돌리기: 지운 자리에 잠깐 남는 '되돌리기', 실패·시간 지남·화면 가림·계정 전환.
const assert=require('node:assert/strict');
const {open,engines,item,day,id,other,visibility}=require('./personal-page-fixture.cjs');
const rows=()=>[item(1,'task','견적서 보내기',{detail:'한결상사',dueOn:day(1)}),item(2,'task','세금계산서 확인',{dueOn:day(2)}),item(3,'schedule','주간 회의',{dueOn:day(1),dueTime:'10:00'}),item(4,'note','납품 메모')];
const undo=page=>page.locator('[data-personal-undo]');
const writes=s=>s.posts.filter(post=>post.path==='/api/personal').map(post=>post.input);
function server(items=rows()){
  const state={items,on:{}};
  state.on['POST /api/personal']=(input,json)=>{
    if(input.action==='remove'){state.items=state.items.filter(row=>row.id!==input.id);return json({id:input.id});}
    if(input.action==='restore'){
      if(state.failing)return json({error:'잠시 후 다시 시도해 주세요.'},500);
      const {action,...saved}=input,back={...saved,version:saved.version+1};state.items=[back,...state.items];return json({item:back});
    }
    return json({error:'unexpected'},400);
  };
  return state;
}
engines(async(browser,engine)=>{
  for(const width of [320,390,1280]){
    const s=server(),{context,page,errors}=await open(browser,s,{hash:'#tasks',width});
    page.on('dialog',dialog=>dialog.accept());
    const list=page.locator('#personal-list'),remove=title=>list.locator('.personal-row',{hasText:title}).locator('[data-personal-action=remove]').click();
    for(const [hash,title,count] of [['#tasks','견적서 보내기',1],['#schedule','주간 회의',0],['#notes','납품 메모',0]]){
      await page.evaluate(value=>{location.hash=value;},hash);
      if(hash==='#schedule')await page.locator('[data-schedule-mode=all]').click();
      const before=await list.locator('.personal-row strong').allInnerTexts();
      await remove(title);
      await undo(page).waitFor();
      const label=engine+' '+width+' '+hash;
      assert.match(await list.locator('[data-removed]').innerText(),new RegExp('‘'+title+'’ 삭제함'),label);
      assert.match(await page.locator('#personal-list-title').innerText(),new RegExp(' '+count+'건$'),label+' 지운 것은 세지 않는다');
      assert.equal(await page.evaluate(()=>document.activeElement.hasAttribute('data-personal-undo')),true,label+' 초점');
      const box=await undo(page).boundingBox();assert.ok(box.height>43.9&&box.width>43.9,label);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth),0,label+' 가로 넘침');
      await undo(page).click();
      await list.locator('[data-removed]').waitFor({state:'detached'});
      assert.deepEqual(await list.locator('.personal-row strong').allInnerTexts(),before,label+' 같은 자리로 돌아온다');
    }
    assert.deepEqual(writes(s).map(input=>input.action),['remove','restore','remove','restore','remove','restore']);
    assert.deepEqual([writes(s)[1].id,writes(s)[1].detail,writes(s)[1].dueOn],[id(1),'한결상사',day(1)]);

    // 실패하면 이유를 보이고 다시 누를 수 있다. 다음 삭제는 앞의 되돌리기를 대신한다.
    await page.evaluate(()=>{location.hash='#tasks';});
    await remove('견적서 보내기');s.failing=true;await undo(page).click();
    await list.getByText('되돌리지 못했습니다. 잠시 후 다시 시도해 주세요.').waitFor();
    s.failing=false;await undo(page).click();
    await list.locator('strong',{hasText:'견적서 보내기'}).waitFor();
    await remove('견적서 보내기');await undo(page).waitFor();await remove('세금계산서 확인');
    await list.getByText('‘세금계산서 확인’ 삭제함').waitFor();
    assert.equal(await undo(page).count(),1);
    // 화면을 가리면 지운 내용도 바로 버린다.
    await visibility(page,'hidden');
    assert.equal(await undo(page).count(),0,'가림');
    await visibility(page,'visible');
    await page.waitForFunction(()=>!!window.NuriPersonalAccount);
    assert.equal(await undo(page).count(),0);
    assert.match(await list.innerText(),/저장한 항목이 없습니다/);
    assert.deepEqual(errors,[]);
    await context.close();
  }
  // 10초가 지나면 스스로 사라지고 다른 줄의 초점은 그대로다.
  {
    const s=server(),{context,page}=await open(browser,s,{hash:'#tasks'});
    page.on('dialog',dialog=>dialog.accept());
    await page.locator('[data-personal-action=remove][data-item="'+id(1)+'"]').click();
    await undo(page).waitFor();
    await page.locator('[data-personal-action=edit][data-item="'+id(2)+'"]').focus();
    await undo(page).waitFor({state:'detached',timeout:13000});
    assert.equal(await page.evaluate(()=>document.activeElement.dataset.item),id(2));
    assert.equal(writes(s).length,1);
    await context.close();
  }
  // 계정이 바뀌면 앞 계정에서 지운 제목이 남지 않는다.
  {
    const s=server(),{context,page}=await open(browser,s,{hash:'#tasks'});
    page.on('dialog',dialog=>dialog.accept());
    await page.locator('[data-personal-action=remove][data-item="'+id(1)+'"]').click();
    await undo(page).waitFor();
    await visibility(page,'hidden');s.account=other;s.items=[];await visibility(page,'visible');
    await page.waitForFunction(value=>window.NuriPersonalAccount===value,other);
    await page.waitForTimeout(300);
    assert.equal((await page.locator('body').innerHTML()).includes('견적서'),false);
    assert.equal(await undo(page).count(),0);
    await context.close();
  }
  console.log('Delete undo verified:',engine);
}).catch(error=>{console.error(error);process.exitCode=1;});

// 만들기 결과 내려받기: 실제 /personal 보안 정책(CSP)을 붙인 화면에서 HTML 원문과 포스터 PNG가 온전히 저장되는지 본다. API는 가짜 응답이다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type {Browser} from '@playwright/test';
import {draftContent, validateContent} from '../src/lib/personal-create';
import {renderCreation, type CreateKind} from '../src/lib/personal-create-templates';
import fixture from './personal-page-fixture.cjs';

const {open,engines,visibility,id,other} = fixture as any;
const policy = /'Content-Security-Policy': "([^"]+)"/.exec(fs.readFileSync('src/app/personal/route.ts','utf8'))![1];
const make = (kind:CreateKind,brief:string) => renderCreation(kind,validateContent(kind,draftContent(kind,brief)).content);
const poster = make('poster','12월 20일 성수동 플리마켓 홍보 포스터'), shop = make('shop','제주 감귤 수제 잼');
const row = (n:number,kind:CreateKind,title:string,link:string|null) => ({id:id(n),kind,kindLabel:kind==='poster'?'포스터':'쇼핑몰',title,brief:title,source:'draft',status:'ready',checks:[],rounds:1,error:'',
  link,expiresAt:link?new Date(Date.now()+864e5).toISOString():null,imagePrompt:'',videoPrompt:'',createdAt:'2026-12-22T00:00:00Z',updatedAt:'2026-12-22T00:00:00Z',version:1,revisable:false,parentId:null,instruction:'',changes:[]});
const files:Record<string,string> = {[id(1)]:poster,[id(2)]:shop};
const creations = [row(1,'poster','성수동 / 플리마켓: "겨울"',null),row(2,'shop','감귤 잼 공방','/try/'+'a'.repeat(32))];

engines(async (browser:Browser,engine:string) => {
  for (const width of [320,390,1280]) {
    let release:(()=>void)|null = null, hold = false, fail = false;
    const state:any = {on:{'GET /api/personal/create':async (_input:unknown,json:(value:unknown,status?:number)=>void,_route:unknown,url:URL) => {
      const wanted = url.searchParams.get('export');
      if (wanted===null) return json({kinds:{},providers:[],creations:state.account===other?[]:creations,jev:{configured:false,version:0}});
      if (hold) await new Promise<void>(resolve=>{release = resolve;});
      if (fail) return json({error:'만든 결과를 찾을 수 없습니다.'},404);
      return json({id:wanted,title:creations.find(item=>item.id===wanted)!.title,kind:'x',html:files[wanted]});
    }}};
    const {page,context,errors} = await open(browser,state,{hash:'#create',width});
    await page.route((url:URL)=>url.pathname==='/personal',(route:any)=>route.fulfill({contentType:'text/html; charset=utf-8',headers:{'Content-Security-Policy':policy},body:fs.readFileSync('src/server/personal.html','utf8')}));
    await page.reload();
    const card = (n:number) => page.locator('[data-create-id="'+id(n)+'"]');
    const button = (n:number,name:string) => card(n).getByRole('button',{name,exact:true});
    await button(1,'PNG 저장').waitFor();
    // 목록 카드의 링크·파일 관리는 접혀 있다. 포스터 그림 저장은 밖에 있다.
    assert.equal(await button(2,'HTML 저장').isVisible(),false);
    for (const n of [1,2]) await card(n).getByText('링크·파일 관리').click();
    assert.equal(await button(2,'PNG 저장').count(),0,'그림은 포스터만');
    for (const node of await card(1).locator('.create-actions .btn').all()) {const box = await node.boundingBox();assert.ok(box.height>43.9&&box.width>43.9);}
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth),0,engine+' '+width);
    const save = async (n:number,name:string) => {
      const [download] = await Promise.all([page.waitForEvent('download'),button(n,name).click()]);
      return {name:download.suggestedFilename().normalize('NFC'),bytes:fs.readFileSync(await download.path())};
    };
    const html = await save(2,'HTML 저장');
    assert.equal(html.name,'감귤 잼 공방.html');
    assert.equal(html.bytes.toString('utf8'),shop,'저장된 원문 그대로');
    const png = await save(1,'PNG 저장');
    assert.equal(png.name,'성수동 플리마켓 겨울.png','파일 이름에 쓸 수 없는 글자는 뺀다');
    assert.equal(png.bytes.subarray(1,4).toString(),'PNG');
    assert.deepEqual([png.bytes.readUInt32BE(16),png.bytes.readUInt32BE(20)],[1080,1350]);
    if (process.env.CREATE_SHOTS) fs.writeFileSync(process.env.CREATE_SHOTS+'/poster-'+engine+'-'+width+'.png',png.bytes);
    // 빈 그림이 아니라 색이 여러 가지인 포스터여야 한다.
    const colors = await page.evaluate(async (data:string) => {
      const image = new Image();image.src = data;await image.decode();
      const canvas = document.createElement('canvas');canvas.width = 108;canvas.height = 135;
      const pen = canvas.getContext('2d')!;pen.drawImage(image,0,0,108,135);
      const pixels = pen.getImageData(0,0,108,135).data,seen = new Set<string>();
      for (let i=0;i<pixels.length;i+=4) seen.add([pixels[i]>>4,pixels[i+1]>>4,pixels[i+2]>>4,pixels[i+3]>>4].join());
      return seen.size;
    },'data:image/png;base64,'+png.bytes.toString('base64'));
    assert.ok(colors>5,'포스터 내용이 보인다: '+colors);
    // 실패하면 이유를 보여 주고 다시 누를 수 있다.
    fail = true;await button(2,'HTML 저장').click();
    await page.getByText('만든 결과를 찾을 수 없습니다.').waitFor();fail = false;
    await save(2,'HTML 저장');
    // 받는 사이 계정이 바뀌면 앞 계정의 파일을 저장하지 않는다.
    let late = 0;page.on('download',()=>{late++;});
    hold = true;await button(2,'HTML 저장').click();
    while (!release) await page.waitForTimeout(20);
    await visibility(page,'hidden');state.account = other;await visibility(page,'visible');
    // 이 보안 정책에서는 waitForFunction(eval)이 막히므로 직접 확인한다.
    const current = () => page.evaluate(()=>(window as any).NuriPersonalAccount).catch(()=>null);
    for (let i=0;i<100&&await current()!==other;i++) await page.waitForTimeout(50);
    assert.equal(await current(),other);
    (release as ()=>void)();await page.waitForTimeout(400);
    assert.equal(late,0,'다른 계정에서 저장되지 않는다');
    // 화면이 새로 열리며 끊긴 읽기를 WebKit은 '접근 제어' 오류로 알린다. 그 밖의 오류는 없어야 한다.
    assert.deepEqual(errors.filter((text:string)=>!/due to access control checks/.test(text)),[]);
    await context.close();
  }
  console.log('Create downloads verified:',engine);
}).catch((error:unknown)=>{console.error(error);process.exitCode = 1;});

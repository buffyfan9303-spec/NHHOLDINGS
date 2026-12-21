'use strict';
// 실제 personal.html과 public/one 정적 파일을 그대로 띄우는 공용 가짜 서버. API는 모두 이 파일 안의 응답이며 외부 호출·저장이 없다.
// 이 파일은 테스트가 아니다. personal-drafts-client.cjs, personal-fixes-client.cjs가 불러 쓴다.
const {chromium,webkit}=require('@playwright/test');
const fs=require('node:fs'),path=require('node:path');
const source='https://personal-fixture.test';
const owner='5d8af025-86e5-4ef0-8fc5-075f6a370001',other='5d8af025-86e5-4ef0-8fc5-075f6a370002';
const types={'.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2','.json':'application/json','.webmanifest':'application/manifest+json'};
const day=offset=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul'}).format(Date.now()+offset*86400_000);
const id=n=>'1a8af025-86e5-4ef0-8fc5-'+String(n).padStart(12,'0');
const item=(n,kind,title,extra={})=>({id:id(n),kind,title,detail:'',dueOn:null,dueTime:null,done:false,projectId:null,createdAt:'2026-12-01T00:00:00Z',updatedAt:'2026-12-01T00:00:00Z',version:1,...extra});
const project={id:id(900),name:'봄 시즌 제안',rules:'확인된 견적만 인용한다.',version:3,updatedAt:'2026-12-01T00:00:00Z',presets:{},sources:[]};
const mail={id:'abcdefabcdef01',title:'견적 요청',from:'거래처 <buyer@partner.example.invalid>',address:'buyer@partner.example.invalid',snippet:'견적을 부탁드립니다.'};

// state: {account, session(200|401), items, connected, posts, on}. on['POST /api/personal'](input,json,route)로 응답을 바꾼다.
async function install(page,state){
  Object.assign(state,{account:owner,session:200,items:[],agenda:[],connected:['calendar','gmail'],posts:[],on:{},delay:{},history:[],decisions:[],...state});
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),view=url.searchParams.get('view');
    if(url.origin!==source)return route.abort();
    if(url.pathname==='/personal')return route.fulfill({contentType:'text/html; charset=utf-8',body:fs.readFileSync('src/server/personal.html','utf8')});
    if(/^\/(one|brand)\//.test(url.pathname)){
      const file=path.join('public',decodeURIComponent(url.pathname));
      if(!fs.existsSync(file))return route.fulfill({status:404,body:''});
      return route.fulfill({contentType:types[path.extname(file)]||'application/octet-stream',body:fs.readFileSync(file)});
    }
    if(!url.pathname.startsWith('/api/'))return route.fulfill({contentType:'text/html',body:'<title>login</title>'});
    const json=(value,status=200)=>route.fulfill({status,json:value}).catch(()=>{});
    const wait=state.delay[url.pathname]??state.delay.all;
    if(wait)await new Promise(resolve=>setTimeout(resolve,wait));
    if(state.session!==200)return json({error:'로그인이 필요합니다.'},state.session);
    const method=req.method(),input=method==='POST'?req.postDataJSON():null;
    if(input)state.posts.push({path:url.pathname,input});
    const custom=state.on[method+' '+url.pathname];
    if(custom){const done=await custom(input,json,route,url);if(done!==false)return;}
    if(url.pathname==='/api/personal'){
      if(input)return json({error:'저장하지 못했습니다.'},500);
      if(url.searchParams.has('week'))return json({agenda:[]});
      return json({account:{id:state.account,email:'fixture@example.invalid',owner:false},items:state.items,agenda:state.agenda,projects:[{id:project.id,name:project.name}]});
    }
    if(url.pathname==='/api/personal/connectors'){
      if(view==='calendar-status')return json({connected:state.connected.includes('calendar')});
      if(view==='calendar-approvals')return json({approvals:state.approvals??[]});
      if(view)return json({error:'not mocked'},404);
      if(input)return input.action==='read'&&input.provider==='gmail'?json({data:state.mails??[mail]}):json({error:'처리하지 못했습니다.'},500);
      return json({projects:[{id:project.id,name:project.name}],callback:source+'/callback',tasks:state.items.filter(row=>row.kind==='task').map(({id,title})=>({id,title})),
        services:['calendar','gmail','analytics','kakao','notion','github'].map(name=>({id:name,label:name,connected:state.connected.includes(name),config:state.connected.includes(name)?'fixture':undefined,...state.services?.[name]}))});
    }
    if(url.pathname==='/api/personal/workbench'){
      if(input)return json({error:'저장하지 못했습니다.'},500);
      if(view==='channels')return json({social:[],mail:{configured:true,connected:false,paused:false},drive:null});
      if(view==='activity')return json({activity:[]});
      if(view==='resume')return json(state.resume??{pending:0,reviews:0,latest:[],firstRun:false});
      if(view==='search')return json({results:[]});
      return json({projects:[project],decisions:state.decisions,connections:[]});
    }
    if(url.pathname==='/api/personal/project-planning'){
      const start=url.searchParams.get('week'),at=offset=>new Date(Date.parse(start+'T00:00:00Z')+offset*86400_000).toISOString().slice(0,10);
      return json({window:{start,end:at(6),nextStart:at(7),nextEnd:at(13)},completed:[],unfinished:[],approvals:[],rules:[],performance:null,schedules:[],drafts:[],deliveries:[],channels:{mail:{connected:false,paused:false},social:[]}});
    }
    if(url.pathname==='/api/personal/ai/profile')return json(url.searchParams.has('today')?{today:{kst:day(0),items:[]}}:{instructions:'',version:0});
    if(url.pathname==='/api/personal/ai/providers')return json({providers:[{id:'openai',configured:true,model:'gpt-mock'},{id:'anthropic',configured:true,model:'claude-mock'},{id:'gemini',configured:false,model:null}]});
    if(url.pathname==='/api/personal/ai/chat')return json({messages:state.history});
    if(url.pathname==='/api/personal/ai/cards')return json({cards:[],nextPage:null});
    if(url.pathname==='/api/personal/sites')return json({sites:[],guide:{note:'',version:0},canShare:true});
    if(url.pathname==='/api/personal/revenue')return json({entries:[]});
    if(url.pathname==='/api/personal/create')return json({kinds:{},providers:[],creations:[],jev:{configured:false,version:0}});
    if(url.pathname==='/api/personal/mail')return json(state.mailbox??{configured:false,connection:{connected:false},items:[]});
    if(url.pathname==='/api/personal/social')return json({providers:[],accounts:[],posts:[]});
    if(url.pathname==='/api/personal/mail-inbox')return json({accounts:[],messages:[],rules:[],nextCursor:null,errors:[],calendarConnected:false,calendars:[],timezones:['Asia/Seoul'],configured:true});
    if(url.pathname==='/api/personal/files')return json({configured:true,connected:true,clientId:'x',redirectUri:source,maxBytes:1e8,connectionId:'c',nextPage:null,files:[]});
    if(url.pathname==='/api/personal/calendar-subscription')return json({active:false});
    return json({error:'not mocked'},404);
  });
}
async function open(browser,state,{hash='#home',query='',width=390,height=844,theme='light',reduced,init}={}){
  const context=await browser.newContext({viewport:{width,height},colorScheme:theme,reducedMotion:reduced?'reduce':'no-preference',locale:'ko-KR',timezoneId:'Asia/Seoul'});
  const page=await context.newPage(),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(value=>{try{localStorage.setItem('nuri-one-theme',value);}catch{}},theme);
  if(init)await page.addInitScript(init);
  await install(page,state);
  await page.goto(source+'/personal'+query+hash);
  await ready(page);
  return {context,page,errors};
}
const ready=page=>page.waitForFunction(()=>document.getElementById('personal-main')?.getAttribute('aria-busy')==='false'&&!!window.NuriPersonalAccount);
const visibility=(page,value)=>page.evaluate(state=>{
  Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>state});
  Object.defineProperty(document,'hidden',{configurable:true,get:()=>state==='hidden'});
  document.dispatchEvent(new Event('visibilitychange'));
},value);
async function engines(run){
  const only=process.env.NURI_ENGINE;
  for(const [name,type] of [['Chromium',chromium],['WebKit',webkit]]){
    if(only&&only!==name)continue;
    if(name==='WebKit'&&!fs.existsSync(type.executablePath())){console.log('WebKit not installed: skipped');continue;}
    const browser=await type.launch({headless:true,...(name==='Chromium'&&!fs.existsSync(type.executablePath())?{channel:'chrome'}:{})});
    try{await run(browser,name);}finally{await browser.close();}
  }
}
module.exports={open,ready,visibility,engines,item,day,id,project,mail,owner,other,source};

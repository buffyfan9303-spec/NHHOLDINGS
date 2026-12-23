// 실제 빌드(next start)를 띄우고 주요 화면을 Chromium·WebKit으로 열어 CSP 위반이 0건인지, 정책이 실제로 막는지 확인한다.
// 임시 폴더에 복사해 빌드하므로 .env 파일과 기존 .next를 건드리지 않는다. 인증 서버·결제·주소 검색은 가짜이고 외부 호출은 없다.
import assert from 'node:assert/strict';
import {spawn,spawnSync,type ChildProcess} from 'node:child_process';
import {createServer} from 'node:http';
import {cpSync,existsSync,mkdtempSync,readFileSync,realpathSync,rmSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {AddressInfo} from 'node:net';
import {PGlite} from '@electric-sql/pglite';
import {chromium,webkit,type Page} from '@playwright/test';
import {NextRequest} from 'next/server';
import {catalog} from '../src/lib/commerce';
import {createDatabase} from '../src/lib/db';

const owner={id:'00000000-0000-4000-8000-000000000001',email:'owner@example.invalid',email_confirmed_at:'2026-01-01T00:00:00Z',identities:[{provider:'email'}]};
const listen=(server:ReturnType<typeof createServer>)=>new Promise<number>(done=>server.listen(0,'127.0.0.1',()=>done((server.address() as AddressInfo).port)));

async function main(){
  const root=mkdtempSync(join(realpathSync(tmpdir()),'nuri-csp-'));
  let server:ChildProcess|undefined,log='';
  const db=new PGlite(),nativeFetch=globalThis.fetch;
  const auth=createServer((req,res)=>{
    const user=req.url==='/auth/v1/user'&&req.headers.authorization==='Bearer owner-token';
    res.writeHead(user?200:req.url==='/auth/v1/settings'?200:401,{'Content-Type':'application/json'}).end(JSON.stringify(user?owner:{}));
  });
  try{
    for(const name of ['src','public','db','next.config.ts','tsconfig.json','package.json','vercel.json'])cpSync(name,join(root,name),{recursive:true});
    symlinkSync(realpathSync('node_modules'),join(root,'node_modules'));
    const probe=createServer(),port=await listen(probe);await new Promise(done=>probe.close(done));
    const origin='http://127.0.0.1:'+port,supabase='http://127.0.0.1:'+await listen(auth);
    const settings={MARKET_MODE:'preview',MARKET_ORIGIN:origin,SUPABASE_URL:supabase,SUPABASE_PUBLISHABLE_KEY:'test-only',SESSION_SECRET:'test-only-csp-check-secret-32-characters',
      OPERATOR_EMAIL:owner.email,OPERATOR_USER_ID:owner.id,NEXT_PUBLIC_ONE_PASSKEYS_ENABLED:'true',NEXT_TELEMETRY_DISABLED:'1'};
    // Only what a build needs: no variable of the calling shell can point the server at a real service.
    const env={PATH:process.env.PATH,HOME:process.env.HOME,TMPDIR:process.env.TMPDIR,...settings} as unknown as NodeJS.ProcessEnv,next=join(root,'node_modules/next/dist/bin/next');
    const built=spawnSync(process.execPath,[next,'build','--webpack'],{cwd:root,env,encoding:'utf8'});
    assert.equal(built.status,0,built.stdout+built.stderr);
    const prerendered=Object.keys(JSON.parse(readFileSync(join(root,'.next/prerender-manifest.json'),'utf8')).routes);
    for(const path of ['/','/login','/login/passkey','/nurimarket/login','/reset-password'])assert.ok(prerendered.includes(path),path+' stays prerendered');
    server=spawn(process.execPath,[next,'start','--hostname','127.0.0.1','--port',String(port)],{cwd:root,env,stdio:['ignore','pipe','pipe']});
    for(const stream of [server.stdout!,server.stderr!])stream.on('data',chunk=>{log+=chunk;});
    for(let i=0;;i++){if(await nativeFetch(origin+'/robots.txt').then(r=>r.ok,()=>false))break;assert.ok(i<100,'server did not start\n'+log);await new Promise(done=>setTimeout(done,200));}

    // A production build is always in live mode, which hides the sample products. The store screens get them from the browser side instead.
    const store=await createDatabase(join(root,'store')),showcase={...await catalog(store),mode:'test' as const,publicReviews:[]};await store.close();
    const sample=showcase.products.flatMap(product=>product.dropAt?[]:product.variants).find(variant=>variant.stock>0)!;

    // ---- headers ----
    const policy=async(path:string,cookie='')=>{const {headers}=await nativeFetch(origin+path,{redirect:'manual',headers:{cookie}});return [headers.get('content-security-policy'),headers.get('content-security-policy-report-only')];};
    const baseline="object-src 'none'; base-uri 'none'; frame-ancestors 'none'";
    for(const path of ['/login','/login/passkey','/nurimarket/login','/reset-password','/access-pending']){
      const [enforced,report]=await policy(path);
      assert.ok(enforced?.startsWith("default-src 'self'; ")&&enforced.endsWith("form-action 'self'; "+baseline)&&!enforced.includes('http'),path+' '+enforced);assert.equal(report,null,path);
    }
    for(const path of ['/','/search','/checkout','/payment/success','/nurimarket/admin','/no-such-page']){
      const [enforced,report]=await policy(path);assert.equal(enforced,baseline,path);assert.match(report??'',/form-action 'self' https:\/\/\*\.tosspayments\.com/,path);
    }
    for(const path of ['/api/catalog','/one/offline.html','/one/operator-sw.js'])assert.deepEqual(await policy(path),[baseline,null],path);
    // Routes with their own policy get exactly that one: nothing is added, repeated or loosened.
    assert.deepEqual(await policy('/try/unknown'),[null,null]);
    assert.deepEqual(await policy('/api/one/connect/authorize'),["default-src 'none'; style-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",null]);
    for(const path of ['/dashboard','/personal']){
      const [enforced,report]=await policy(path,'nh_access=owner-token');
      assert.match(enforced??'',/^default-src 'self'; script-src 'self'; /,path);assert.equal(enforced!.split('object-src').length,2,path);assert.equal(report,null,path);
    }

    // ---- the workspace APIs need PostgreSQL: run the real handlers here on an embedded database ----
    await db.exec(readFileSync('db/dashboard.sql','utf8').split('ALTER TABLE')[0]);
    const query=async(sql:string,args:unknown[]=[])=>{const result=await db.query(sql,args as never[]);return {...result,rowCount:result.affectedRows??result.rows.length};};
    (globalThis as {nhPool?:unknown}).nhPool={query,connect:async()=>({query,release(){}})};
    Object.assign(process.env,settings,{DATABASE_URL:'postgres://test-only'});
    globalThis.fetch=(input,init)=>String(input).startsWith(supabase+'/')?nativeFetch(input,init):Promise.reject(new Error('No external calls'));
    const operations={checkedAt:'2026-12-22T01:00:00Z',database:{connected:true,tables:3,rlsProtected:3,restricted:true},storage:{private:true,limit:3145728},auth:{googleSignIn:true,smtpApplied:false},smtp:null,sources:[],
      market:{mode:'preview',products:1,readiness:[]},integrations:[],cron:null,cronHealth:{status:'healthy',schedule:'*/5 * * * *',intervalMinutes:5,finishedAt:'2026-12-22T01:00:00Z',lastSuccessAt:'2026-12-22T01:00:00Z',partial:['mailRules','personalMail']}};
    const passwordChanges:unknown[]=[];
    const workspace=async(page:Page)=>page.route(url=>url.origin===origin&&/^\/api\/(dashboard|personal|access|operations|auth$)/.test(url.pathname),async route=>{
      const request=route.request(),{pathname}=new URL(request.url());
      if(pathname==='/api/operations')return route.fulfill({json:operations});
      if(pathname==='/api/auth'){passwordChanges.push(request.postDataJSON());return route.fulfill({json:{ok:true}});}
      const dashboard=/^\/api\/dashboard\/(.+)/.exec(pathname);
      const module=await import(dashboard?'../src/app/api/dashboard/[...route]/route':'../src/app'+pathname+'/route').catch(()=>null);
      const handler=module?.[request.method()];
      if(!handler)return route.fulfill({status:404,json:{error:'none'}});
      const response:Response=await handler(new NextRequest(request.url(),{method:request.method(),headers:{...await request.allHeaders(),cookie:'nh_access=owner-token'},...(request.postData()?{body:request.postData()}:{})}),{params:Promise.resolve({route:dashboard?.[1].split('/')})});
      return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:Buffer.from(await response.arrayBuffer())});
    });

    for(const [engine,type,options] of [['Chromium',chromium,existsSync(chromium.executablePath())?{}:{channel:'chrome'}],['WebKit',webkit,{}]] as const){
      const browser=await type.launch({headless:true,...options});
      try{
        const context=await browser.newContext({serviceWorkers:'block'}),violations:string[]=[],opened:string[]=[];
        await context.exposeFunction('reportViolation',(text:string)=>{violations.push(text);});
        await context.addInitScript(()=>document.addEventListener('securitypolicyviolation',event=>{void (window as unknown as {reportViolation(text:string):void}).reportViolation([event.disposition,location.pathname,event.effectiveDirective,event.blockedURI].join(' '));}));
        const watch=(page:Page)=>{page.on('console',message=>{const text=message.text();if(/content.security.policy/i.test(text)&&!/report-uri|report-to/i.test(text))violations.push(text);});page.on('pageerror',error=>{
          // WebKit reports a Next.js prefetch that the next navigation cancelled as an access control error. A real CSP block still arrives as a securitypolicyviolation event.
          if(!/[?&]_rsc=\S* due to access control checks\.$/.test(error.message))violations.push('pageerror '+page.url()+' '+error.message);});};
        const page=await context.newPage();watch(page);
        await page.route(url=>url.origin!==origin&&url.protocol.startsWith('http'),route=>{
          const {hostname}=new URL(route.request().url());
          if(hostname==='t1.daumcdn.net')return route.fulfill({contentType:'text/javascript',body:"window.daum={Postcode:function(o){this.open=()=>o.oncomplete({zonecode:'04524',roadAddress:'가짜 주소',jibunAddress:''});}}"});
          if(hostname==='js.tosspayments.com')return route.fulfill({contentType:'text/javascript',body:"window.TossPayments=Object.assign(()=>({widgets:()=>({setAmount:async()=>{},renderAgreement:async()=>{},renderPaymentMethods:({selector})=>new Promise(done=>{const f=document.createElement('iframe');f.src='https://payment-widget.tosspayments.com/x';f.onload=done;document.querySelector(selector).append(f);})})}),{ANONYMOUS:'a'})"});
          if(hostname==='payment-widget.tosspayments.com')return route.fulfill({contentType:'text/html',body:'<p>widget</p>'});
          return route.abort();
        });
        await page.route(origin+'/api/catalog',route=>route.fulfill({json:showcase}));
        await page.route(origin+'/api/orders',route=>route.fulfill({json:{order:{id:'o1',number:'NM-1',total:1000,items:[]},accessToken:'t',mode:'test',pgClientKey:'test-only'}}));
        const clean=async(name:string)=>{/* a prefetch of a non-page link can stay open for ever */await page.waitForLoadState('networkidle',{timeout:3000}).catch(()=>{});opened.push(name);assert.deepEqual(violations,[],engine+' '+name);};
        const visit=async(path:string,ready:string)=>{await page.goto(origin+path);await page.locator(ready).first().waitFor();await clean(path);};

        // ---- store, moving between screens without a reload ----
        await visit('/','.header');
        for(const path of ['/search','/wishlist','/cart','/my','/policy/terms','/payment/fail?message=x','/no-such-page'])await visit(path,'h1');
        await visit('/search','main a[href^="/product/"]:visible');
        await page.locator('main a[href^="/product/"]:visible').first().click();
        await page.locator('.pdp-image').waitFor();await clean('product');
        await page.evaluate(id=>localStorage.setItem('nuri-market-checkout',JSON.stringify([{variantId:id,quantity:1}])),sample.id);
        await visit('/checkout','.checkout-form');
        await page.getByRole('button',{name:'주소 찾기'}).first().click();
        await page.waitForFunction(()=>[...document.querySelectorAll('input')].some(input=>input.value==='가짜 주소'));await clean('address search');
        for(const [label,value] of [['받는 분','가나다'],['휴대폰','01000000000'],['이메일','a@example.invalid']])await page.getByLabel(label,{exact:true}).fill(value);
        for(const box of await page.locator('.checkout-form input[type=checkbox][required]').all())await box.check();
        await page.locator('.checkout-form button[type=submit]').click();
        await page.locator('.toss-payment button:enabled').waitFor();await clean('payment widget');

        // ---- sign-in screens ----
        for(const path of ['/login','/login?for=market-admin&error=google_failed','/nurimarket/login','/login/passkey'])await visit(path,'.nh-login-card');
        await visit('/reset-password','p[role=alert]');
        await visit('/login','.nh-login-card');
        const google=page.waitForRequest(request=>request.isNavigationRequest()&&request.url().startsWith(supabase+'/auth/v1/authorize'));
        await page.locator('.nh-google-button').first().click();assert.match((await google).url(),/provider=google/);
        await visit('/login','.nh-login-card');
        await page.locator('#login-email').fill('nobody@example.invalid');await page.locator('#login-password').fill('wrong-password-1');await page.locator('.nh-login-submit').click();
        await page.locator('.nh-login-message.is-error').waitFor();await clean('login submit');
        // The policy really blocks: a foreign script, a base tag and a form that posts elsewhere.
        await page.evaluate(()=>{
          const script=document.createElement('script');script.src='https://evil.invalid/x.js';document.head.append(script);
          const base=document.createElement('base');base.href='https://evil.invalid/';document.head.append(base);
          const form=document.createElement('form');form.action='https://evil.invalid/';form.method='post';document.body.append(form);form.submit();
        });
        await page.waitForTimeout(300);
        assert.equal(new URL(page.url()).pathname,'/login');
        for(const directive of ['script-src','base-uri','form-action'])assert.ok(violations.some(text=>text.startsWith('enforce /login '+directive)),engine+' blocks '+directive+': '+violations.join('\n'));
        violations.length=0;

        // ---- signed-in screens ----
        await context.addCookies([{name:'nh_access',value:'owner-token',url:origin,httpOnly:true,sameSite:'Lax'}]);
        await visit('/nurimarket/admin','.admin-shell');
        await workspace(page);
        await visit('/personal','main h1');
        await visit('/dashboard','#app:not(.hidden)');
        for(const name of ['studio','content','websites','finance','tasks','approval','connections']){await page.evaluate(id=>{location.hash=id;},name);await clean('dashboard '+name);}
        const card=page.locator('.setup-health article').last();await card.waitFor();
        assert.match(await card.innerText(),/최근 실행 일부 실패[\s\S]*일부 실패: 메일 자동 일정, 예약 메일/);
        if(process.env.CSP_SHOTS)await page.screenshot({path:join(process.env.CSP_SHOTS,engine+'-cron.png')});
        await page.locator('[data-action="setup-tab"][data-id="integrations"]').click();
        await page.locator('details:has(#password-form) > summary').click();
        assert.equal(await page.locator('#password-form [name=currentPassword]').getAttribute('autocomplete'),'current-password');
        for(const [width,scheme] of [[1440,'dark'],[390,'light']] as const){
          await page.setViewportSize({width,height:900});await page.emulateMedia({colorScheme:scheme});await page.locator('#password-form').scrollIntoViewIfNeeded();
          assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no sideways scroll at '+width);
          if(process.env.CSP_SHOTS)await page.screenshot({path:join(process.env.CSP_SHOTS,engine+'-password-'+width+'.png')});
        }
        await page.locator('#password-form [name=currentPassword]').fill('the old one');await page.locator('#password-form [name=password]').fill('brand-new-password');
        passwordChanges.length=0;await page.locator('#password-form button').click();await page.waitForFunction(()=>!(document.querySelector('#password-form [name=password]') as HTMLInputElement).value);
        assert.deepEqual(passwordChanges,[{currentPassword:'the old one',password:'brand-new-password'}]);await clean('password form');
        await context.close();

        // ---- the installed worker shows the offline page under its own policy ----
        if(engine==='Chromium'){
          const offline=await browser.newContext(),tab=await offline.newPage();watch(tab);
          await tab.goto(origin+'/one/offline.html');
          await tab.evaluate(async()=>{await navigator.serviceWorker.register('/one/operator-sw.js',{scope:'/dashboard'});const started=Date.now();while(!(await navigator.serviceWorker.getRegistration('/dashboard'))?.active){if(Date.now()-started>10_000)throw new Error('worker');await new Promise(done=>setTimeout(done,50));}});
          await offline.setOffline(true);await tab.goto(origin+'/dashboard');
          assert.match(await tab.locator('h1').innerText(),/네트워크 연결/);assert.equal(await tab.evaluate(()=>getComputedStyle(document.querySelector('main')!).borderRadius),'14px');
          assert.deepEqual(violations,[]);await offline.close();opened.push('offline');
        }
        console.log(engine+' csp: '+opened.length+' screens and steps, 0 violations; foreign script, base and form blocked');
      }finally{await browser.close();}
    }
  }finally{
    globalThis.fetch=nativeFetch;
    if(server&&server.exitCode===null){const closed=new Promise(done=>server!.once('exit',done));server.kill();await closed;}
    auth.close();auth.closeAllConnections();await db.close();rmSync(root,{recursive:true,force:true});
  }
}
main().then(()=>process.exit(0),error=>{console.error(error);process.exit(1);});

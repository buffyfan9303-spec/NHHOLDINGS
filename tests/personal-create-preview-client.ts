// 시범 링크 5종을 실제 응답 헤더(CSP sandbox)와 함께 Chromium·WebKit 320/1440 라이트·다크에서 연다.
// 확인: 가로 넘침 없음, 스크립트 오류 없음, 외부 요청 0건, 저장소·쿠키·네트워크 차단, 종류별 핵심 동작, 모션 감소.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {chromium, webkit, type Browser, type Page} from '@playwright/test';
import {draftContent, previewPolicy, validateContent} from '../src/lib/personal-create';
import {renderCreation, type CreateKind} from '../src/lib/personal-create-templates';

const origin = 'https://create-preview.test';
const shots = process.env.CREATE_SHOTS || '';
const briefs:Record<CreateKind,string> = {
  shop:'제주 감귤로 만든 수제 잼 쇼핑몰. 선물세트와 정기배송을 함께 팔고 싶어요. 아주 긴 상품 이름과 설명도 깨지지 않아야 합니다.',
  landing:'1인 세무사 사무실 소개 페이지. 프리랜서와 소상공인 대상, 첫 상담 무료.',
  app:'동네 헬스장 회원이 수업을 보고 예약 메모를 남기는 앱',
  poster:'12월 20일 성수동 플리마켓 홍보 포스터, 따뜻하고 경쾌하게',
  motion:'새로 연 베이커리 인스타 릴스 15초, 아침 빵 굽는 분위기',
};
const html = Object.fromEntries((Object.keys(briefs) as CreateKind[]).map(k=>{
  const {content,problems} = validateContent(k,draftContent(k,briefs[k]));
  assert.deepEqual(problems,[]);
  return [k,renderCreation(k,content)];
})) as Record<CreateKind,string>;

async function open(page:Page, k:CreateKind) {
  const outside:string[] = [];
  await page.route('**/*', route => {
    const url = route.request().url();
    if (url === origin+'/try/'+k) return route.fulfill({contentType:'text/html; charset=utf-8',body:html[k],
      headers:{'Content-Security-Policy':previewPolicy,'X-Robots-Tag':'noindex, nofollow','Referrer-Policy':'no-referrer','Cache-Control':'private, no-store'}});
    outside.push(url);
    return route.abort();
  });
  await page.goto(origin+'/try/'+k);
  await page.evaluate(()=>document.fonts.ready);
  return outside;
}

async function isolation(page:Page) {
  return page.evaluate(async()=>{
    const probe=(f:()=>unknown)=>{try{f();return 'open';}catch{return 'blocked';}};
    let network='open';
    try{await fetch('/api/personal/create',{cache:'no-store'});}catch{network='blocked';}
    return {storage:probe(()=>localStorage.length),session:probe(()=>sessionStorage.length),cookie:probe(()=>document.cookie),network,origin:self.origin};
  });
}

async function scenario(browser:Browser, name:string, width:number, scheme:'light'|'dark', reduced:boolean) {
  const context = await browser.newContext({viewport:{width,height:900},colorScheme:scheme,reducedMotion:reduced?'reduce':'no-preference',locale:'ko-KR',acceptDownloads:true});
  // tsx(esbuild)가 page.evaluate 함수에 넣는 이름 보조 함수를 페이지에도 둔다(검사용, 결과 HTML은 그대로).
  await context.addInitScript('globalThis.__name=(f)=>f');
  const report:string[] = [];
  try {
    for (const k of Object.keys(briefs) as CreateKind[]) {
      const page = await context.newPage();
      const errors:string[] = [];
      page.on('pageerror',error=>errors.push(error.message));
      const outside = await open(page,k);
      const iso = await isolation(page);
      assert.equal(iso.storage,'blocked',k+' localStorage');
      assert.equal(iso.session,'blocked',k+' sessionStorage');
      assert.equal(iso.cookie,'blocked',k+' cookie');
      assert.equal(iso.network,'blocked',k+' network');
      assert.equal(iso.origin,'null','opaque origin');
      const overflow = await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
      assert.ok(overflow<=0,`${name} ${width} ${k} overflow ${overflow}`);
      if (k==='shop') {
        await page.locator('[data-add]').first().click();
        assert.equal(await page.locator('[data-nuri=cart-count]').textContent(),'1');
        const chips = page.locator('[data-filter]');
        if (await chips.count()>1) {
          await chips.nth(1).click();
          assert.equal(await chips.nth(1).getAttribute('aria-pressed'),'true');
          // 속성이 아니라 실제로 보이는 카드 수를 센다(display:flex가 hidden을 이기던 결함).
          const wanted = await chips.nth(1).getAttribute('data-filter');
          const cards = await page.locator('.card').evaluateAll(nodes=>nodes.map(n=>({category:(n as HTMLElement).dataset.category,shown:(n as HTMLElement).getClientRects().length>0})));
          assert.ok(cards.some(c=>c.category!==wanted),'filter must have something to hide');
          assert.deepEqual(cards.map(c=>c.shown),cards.map(c=>c.category===wanted),`${name} ${width} shop filter visible cards`);
          if (shots && !reduced) await page.screenshot({path:`${shots}/create-shop-filter-${name.toLowerCase()}-${width}-${scheme}.png`,fullPage:true});
          await chips.nth(0).click();
          assert.equal(await page.locator('.card:visible').count(),cards.length);
        }
        await page.locator('[data-nuri=cart-open]').click();
        assert.equal(await page.locator('dialog[data-nuri=cart]').evaluate(d=>(d as HTMLDialogElement).open),true);
        await page.locator('[data-inc]').first().click();
        assert.equal(await page.locator('[data-nuri=cart-count]').textContent(),'2');
        assert.match(await page.locator('[data-total]').textContent()??'',/원$/);
        if (shots && !reduced) await page.screenshot({path:`${shots}/create-shop-cart-${name.toLowerCase()}-${width}-${scheme}.png`});
        await page.locator('[data-order]').click();
        await page.locator('.done[role=status]').waitFor();
        assert.equal(await page.locator('input[type=password],[autocomplete^=cc-]').count(),0);
        await page.locator('[data-close]').click();
        // 상품 자세히 보기: 그림·설명이 채워지고, 여기서 담아도 장바구니에 들어간다.
        await page.locator('[data-view]').nth(1).click();
        const view = page.locator('dialog[data-nuri=product]');
        assert.equal(await view.locator('h2').textContent(),await page.locator('.card h3').nth(1).textContent());
        assert.equal(await view.locator('svg').count(),1);
        await view.locator('[data-view-add]').click();
        await view.locator('[data-view-close]').click();
        assert.equal(await page.locator('[data-nuri=cart-count]').textContent(),'1','a finished trial order empties the cart first');
        await page.locator('[data-sort]').selectOption('low');
        const prices = await page.locator('.card').evaluateAll(nodes=>nodes.map(n=>Number((n as HTMLElement).dataset.price)));
        assert.deepEqual(prices,[...prices].sort((a,b)=>a-b));
      }
      if (k==='landing') {
        assert.ok(await page.locator('[data-nuri=hero]').isVisible());
        assert.ok(await page.locator('[data-nuri=cta]').first().isVisible());
        await page.mouse.wheel(0,3000);
        await page.waitForTimeout(reduced?50:500);
        assert.equal(await page.locator('form').count(),0,'landing collects no personal data');
      }
      if (k==='app') {
        const tabs = page.getByRole('tab');
        await tabs.first().focus();
        await page.keyboard.press('ArrowRight');
        assert.equal(await tabs.nth(1).getAttribute('aria-selected'),'true');
        await page.keyboard.press('Home');
        assert.equal(await tabs.first().getAttribute('aria-selected'),'true');
        await page.locator('#q').fill('없는검색어zz');
        assert.ok(await page.locator('[role=tabpanel]:not([hidden]) .empty').isVisible());
        await page.locator('#q').fill('');
        const mark = page.locator('#t0 .mark').first();
        await mark.click();
        assert.equal(await mark.getAttribute('aria-pressed'),'true');
        assert.equal(await page.locator('[data-tally] b').textContent(),'1개');
        await page.locator('[data-open-form]').click();
        const form = page.locator('[data-nuri=app-form]');
        await form.getByRole('button').click();
        assert.match(await form.locator('.status').textContent()??'',/입력해 주세요/);
        await form.locator('input,select').first().fill('토요일 요가 메모');
        await form.getByRole('button').click();
        assert.match(await form.locator('.status').textContent()??'',/추가했습니다/);
        assert.equal(await page.locator('[data-add-sheet]').evaluate((d:HTMLDialogElement)=>d.open),false,'the form closes after adding');
        assert.equal(await page.locator('#t0 li.new strong').textContent(),'토요일 요가 메모');
      }
      if (k==='poster') {
        assert.ok(await page.locator('[data-nuri=poster] svg, svg[data-nuri=poster]').first().isVisible());
        assert.ok((await page.locator('[data-nuri=image-prompt]').textContent())!.length>20);
        const [download] = await Promise.all([page.waitForEvent('download',{timeout:5000}).catch(()=>null),page.locator('[data-download]').click()]);
        report.push(`poster download ${download?download.suggestedFilename():'no download event'}`);
      }
      if (k==='motion') {
        const play = page.locator('[data-play]');
        const where = page.locator('[data-where]');
        await play.click();
        if (reduced) {
          assert.equal(await play.getAttribute('aria-pressed'),'false','reduced motion steps instead of playing');
          assert.match(await where.textContent()??'',/^2 \//);
          assert.deepEqual(await page.evaluate(()=>document.getAnimations().filter(a=>a.playState==='running'&&Number(a.effect?.getComputedTiming().duration)>1).map(a=>(a.constructor.name)+':'+((a as CSSAnimation).animationName??(a as CSSTransition).transitionProperty??'')+':'+String(a.effect?.getComputedTiming().duration))),[]);
        } else {
          assert.equal(await play.getAttribute('aria-pressed'),'true');
          await page.waitForTimeout(300);
          await play.click();
          assert.equal(await play.getAttribute('aria-pressed'),'false');
          await page.locator('[data-next]').click();
          assert.match(await where.textContent()??'',/^2 \//);
          await page.locator('[data-restart]').click();
          assert.match(await where.textContent()??'',/^1 \//);
        }
        assert.ok((await page.locator('[data-nuri=video-prompt]').textContent())!.length>20);
        // 영상 파일: 브라우저가 녹화를 지원하면 실제로 재생되는 파일이 나와야 한다. 지원하지 않으면 버튼이 없다.
        if (!reduced && width===1440 && await page.locator('[data-save]').isVisible()) {
          const [file] = await Promise.all([page.waitForEvent('download',{timeout:30000}),page.locator('[data-save]').click()]);
          assert.match(file.suggestedFilename(),/^motion\.(mp4|webm)$/);
          const bytes = fs.readFileSync(await file.path());
          assert.ok(bytes.length>20_000,'video has frames: '+bytes.length);
          assert.match(await page.locator('[data-said]').textContent()??'',/영상을 저장했습니다/);
          report.push(`${file.suggestedFilename()} ${bytes.length}B`);
        }
      }
      if (shots && !reduced) {
        await page.evaluate(()=>Promise.all(document.getAnimations().filter(a=>a.effect?.getTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{}))));
        await page.evaluate(()=>scrollTo(0,0));
        await page.screenshot({path:`${shots}/create-${k}-${name.toLowerCase()}-${width}-${scheme}.png`});
      }
      assert.deepEqual(errors,[],`${name} ${width} ${k} script errors`);
      assert.deepEqual(outside,[],`${name} ${width} ${k} made outside requests`);
      await page.close();
    }
  } finally { await context.close(); }
  return report;
}

(async()=>{
  for (const [name,type] of [['Chromium',chromium],['WebKit',webkit]] as const) {
    if (name==='WebKit'&&!fs.existsSync(type.executablePath())) { console.log('WebKit not installed: skipped'); continue; }
    const browser = await type.launch({headless:true,...(name==='Chromium'&&!fs.existsSync(type.executablePath())?{channel:'chrome'}:{})});
    try {
      for (const [width,scheme,reduced] of [[320,'dark',false],[1440,'light',false],[390,'light',true]] as const) {
        const notes = await scenario(browser,name,width,scheme,reduced);
        console.log(name,width,scheme,reduced?'reduced-motion':'motion','5 trial pages passed',notes.join('; '));
      }
    } finally { await browser.close(); }
  }
})().catch(error=>{console.error(error);process.exitCode=1;});

import assert from 'node:assert/strict';
import test from 'node:test';
import {checkHtml, draftContent, validateContent} from '../src/lib/personal-create';
import {renderCreation, type AppContent, type CreateContent, type CreateKind, type LandingContent, type ShopContent} from '../src/lib/personal-create-templates';

// 자체 검사는 실제 입력 칸·태그 속성·스크립트만 본다. 안내 문장에 나온 낱말로 정상 결과를 막지 않는다.
const failed = (k:CreateKind,html:string) => checkHtml(k,html).filter(c=>!c.ok).map(c=>c.id);
const page = (k:CreateKind,content:CreateContent) => renderCreation(k,content);

test('ordinary sentences about cards, passwords and code do not fail the checks', () => {
  const words = '카드 번호는 받지 않습니다. 비밀번호 type="password" cc-number 없이 fetch( localStorage document.cookie src="https://example.com" url(//x)';
  const shop = draftContent('shop','감귤 잼') as ShopContent;
  shop.faq = [{q:'카드 번호를 입력하나요?',a:words}];shop.products[0].description = words.slice(0,110);shop.returnNote = words;
  assert.deepEqual(validateContent('shop',shop).problems,[]);
  assert.deepEqual(failed('shop',page('shop',shop)),[]);
  const landing = {...draftContent('landing','보안 강의') as LandingContent,subhead:words};
  assert.deepEqual(failed('landing',page('landing',landing)),[]);
  const app = draftContent('app','보안 메모') as AppContent;app.tabs[0].items[0].detail = words;
  app.form.fields.push({label:'회원 카드 번호',type:'text',options:[]});
  assert.deepEqual(validateContent('app',app).problems,[]);
  assert.deepEqual(failed('app',page('app',app)),[]);
});

test('real card and password fields, outside files and network code are still blocked', () => {
  const html = page('landing',draftContent('landing','세무 상담'));
  const add = (markup:string) => html.replace('</main>',() => markup+'</main>');
  for (const field of ['<input type="password">',"<input type='password'>",'<input type=password>','<input autocomplete="cc-number">','<input autocomplete="section-a cc-csc">',
    '<input name="cardNumber">','<input id="card-number">','<input placeholder="카드 번호 16자리">','<label>카드번호<input name="a"></label>','<label for="z">비밀번호</label><input id="z">',
    '<input aria-label="CVC">','<textarea placeholder="계좌번호"></textarea>'])
    assert.deepEqual(failed('landing',add(field)),['payment'],field);
  for (const tag of ['<img src="https://example.com/a.png">','<img src=//example.com/a.png>','<link rel="stylesheet" href="https://example.com/a.css">','<p style="background:url(https://example.com/a.png)">a</p>','<style>@import "https://example.com/a.css";</style>'])
    assert.deepEqual(failed('landing',add(tag)),['offline'],tag);
  assert.deepEqual(failed('landing',add('<script src="/a.js"></script>')).includes('offline'),true);
  for (const code of ['fetch("/a")','localStorage.x=1','document.cookie','new WebSocket("wss://x")','navigator.sendBeacon("/a")'])
    assert.deepEqual(failed('landing',add('<script>'+code+'</script>')),['sandbox'],code);
  assert.deepEqual(failed('landing',add('<button onclick="fetch(1)">a</button>')),['sandbox']);
});

test('app forms that ask for card numbers or passwords are rejected before rendering', () => {
  for (const label of ['카드 번호','카드번호','비밀번호','CVC','계좌 번호','주민등록번호']) {
    const app = draftContent('app','예약 앱') as AppContent;app.form.fields[1] = {label,type:'text',options:[]};
    assert.match(validateContent('app',app).problems.join(),/결제·비밀번호/,label);
    assert.deepEqual(failed('app',page('app',app)),['payment'],label);
  }
});

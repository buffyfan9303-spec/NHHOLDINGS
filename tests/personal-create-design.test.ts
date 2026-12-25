import assert from 'node:assert/strict';
import test from 'node:test';
import {checkHtml, createMessages, draftContent, nextDesign, validateContent} from '../src/lib/personal-create';
import {guessArt, artNames, isArt} from '../src/lib/personal-create-art';
import {holdUnasked} from '../src/lib/personal-create-guard';
import {lintCopy, missingFacts} from '../src/lib/personal-create-lint';
import {contrast, coverSvg, layouts, renderCreation, type LandingContent, type PosterContent, type ShopContent} from '../src/lib/personal-create-templates';

const kinds = ['shop','landing','app','poster','motion'] as const;
const made = (k:typeof kinds[number],brief='제주 감귤 잼') => validateContent(k,draftContent(k,brief)).content;

test('every layout of every kind renders, passes the self-checks and looks different', () => {
  for (const k of kinds) {
    const seen = new Set<string>();let content = made(k);
    for (let i=0;i<layouts[k].length;i++) {
      const html = renderCreation(k,content);
      assert.deepEqual(checkHtml(k,html).filter(c=>!c.ok),[],k+' '+content.design!.layout);
      seen.add(html);
      const next = validateContent(k,{...content,design:nextDesign(k,content.design!)});
      assert.deepEqual(next.problems,[]);
      content = next.content;
    }
    assert.equal(seen.size,layouts[k].length,k);
    assert.equal(content.design!.layout,layouts[k][0],'layouts come back around');
    const cover = coverSvg(k,content);
    assert.match(cover,/^<svg [^>]*xmlns=/);
    assert.doesNotMatch(cover,/<script|foreignObject|href=|undefined|NaN/);
  }
});

test('wrong look values fall back quietly, and results made before the redesign still render', () => {
  const shop = draftContent('shop','잼') as ShopContent;
  const odd = validateContent('shop',{...shop,design:{layout:'spiral',tone:3,face:null},products:shop.products.map(p=>({...p,art:'dragon'}))});
  assert.deepEqual(odd.problems,[]);
  assert.deepEqual(odd.content.design,{layout:'market',tone:'light',face:'gothic',shape:'soft'});
  const old = {...shop,palette:{accent:'#2f6f5e'},products:shop.products.map(({art:_,...p})=>p)};
  assert.match(renderCreation('shop',old as ShopContent),/data-nuri="products"/);
});

test('text stays readable for difficult colours in light and dark', () => {
  for (const accent of ['#ffee00','#101010','#7fdbff','#ff0000','#808080']) for (const tone of ['light','dark'] as const) {
    const shop = validateContent('shop',{...made('shop'),palette:{accent,sub:accent,paper:'#fff8ee'},design:{layout:'market',tone,face:'gothic',shape:'soft'}}).content;
    const css = renderCreation('shop',shop);
    for (const block of css.match(/--accent:[^}]*/g)!) {
      const value = (name:string) => block.match(new RegExp('--'+name+':(#[0-9a-f]{6})'))![1];
      for (const [front,back,min] of [['fg','bg',7],['muted','bg',4.5],['muted','soft',4.5],['accent-text','bg',4.5],['accent-ink','accent',4.5],['edge','card',3]] as const)
        assert.ok(contrast(value(front),value(back))>=min-.05,`${accent} ${tone} ${front}/${back} ${contrast(value(front),value(back))}`);
    }
  }
});

test('facts from the request must show up, in any common way of writing them', () => {
  const poster = {...made('poster'),headline:'성수 마당 장터',details:[{label:'일시',value:'12월 20일 13:00~18:00'},{label:'참가비',value:'5,000원'}]} as PosterContent;
  assert.deepEqual(missingFacts('12월 20일 오후 1시~6시 플리마켓, 참가비 5천원',poster),[]);
  assert.deepEqual(missingFacts('‘달빛마켓’ 12월 21일 오후 2시, 참가비 만원 아니고 7천원, 정원 8명',poster),['달빛마켓','7천원','12월 21일','2시','8명']);
});

test('claims the request never made and stock phrases are flagged, but only when new', () => {
  const landing = {...made('landing'),subhead:'30년 전통, 고객 1,200명이 선택한 특별한 경험'} as LandingContent;
  assert.deepEqual(lintCopy('세무 상담 소개',landing).map(f=>f.id),['claims','cliche']);
  assert.deepEqual(lintCopy('30년 전통 세무소. 고객 1,200명이 선택한 특별한 경험',landing),[]);
  assert.deepEqual(lintCopy('세무 상담 소개',landing,landing),[],'a revision is not blamed for what was already there');
  for (const k of kinds) assert.deepEqual(lintCopy('제주 감귤 잼',made(k)),[],'the no-AI draft is clean: '+k);
});

test('the fact table is protected like prices and dates', () => {
  const before = {...made('poster'),details:[{label:'장소',value:'성수동 공원 옆'}]} as PosterContent;
  const after = {...before,details:[{label:'장소',value:'연남동 골목'}],headline:'새 제목'};
  const {content,held} = holdUnasked('poster',before,after,'제목을 바꿔 줘');
  assert.deepEqual((content as PosterContent).details,before.details);
  assert.equal((content as PosterContent).headline,'새 제목');
  assert.deepEqual(held.map(h=>h.path),['details']);
  assert.deepEqual(holdUnasked('poster',before,after,'장소를 연남동 골목으로').held,[]);
});

test('landing choices never ask for personal details', () => {
  const choice = (label:string) => validateContent('landing',{...made('landing'),choices:[{label,type:'date',options:[]}]}).problems;
  assert.deepEqual(choice('희망 날짜'),[]);
  for (const label of ['전화번호','성함','이메일']) assert.equal(choice(label).length,1,label);
});

test('art is guessed from real words, not from pieces of other words', () => {
  assert.equal(guessArt('주 3회 수업'),'');
  assert.equal(guessArt('부산 여행'),'plane');
  assert.equal(guessArt('제주 감귤 잼'),'jar');
  assert.equal(guessArt('초등 코딩 겨울방학 특강'),'robot');
  assert.ok(artNames.every(isArt));
  for (const k of kinds) assert.match(createMessages(k,'잼')[0].content,/jar\(/);
});

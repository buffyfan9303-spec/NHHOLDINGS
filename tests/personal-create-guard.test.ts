import assert from 'node:assert/strict';
import test from 'node:test';
import {applyHeld, holdUnasked, mentions} from '../src/lib/personal-create-guard';
import {draftContent, validateContent} from '../src/lib/personal-create';
import type {AppContent, LandingContent, MotionContent, PosterContent, ShopContent} from '../src/lib/personal-create-templates';

// 고쳐 만들기 보호: 지시에 없는 약속 값(가격·배송·교환·날짜·연락처·상호)은 보류하고, 지시한 변경은 그대로 적용한다.
const shop = () => validateContent('shop',draftContent('shop','제주 감귤 잼')).content as ShopContent;
const paths = (held:{path:string}[]) => held.map(h=>h.path).sort();

test('mentions reads the instruction, not substrings or "keep it" clauses', () => {
  for (const [text,topic,want] of [
    ['초록색으로','price',false],['첫 상품 가격을 9천 원으로','price',true],['9000원으로 해 주세요','price',true],['전부 만원으로','price',true],
    ['공원 분위기로','price',false],['회원 안내를 부드럽게','price',false],['값진 선물 느낌','price',false],['고급스럽게','price',false],
    ['가격은 그대로 두고 색만 초록으로','price',false],['가격이랑 배송비는 건드리지 말고 색만','price',false],['가격은 낮추고 색은 그대로','price',true],
    ['가격 말고 배송비만 2천 원으로','price',false],['가격 말고 배송비만 2천 원으로','shippingFee',true],['배송비 3천 원으로','price',false],
    ['5만 원 이상 무료배송으로','price',false],['5만 원 이상 무료배송으로','shippingFee',true],['배송 안내를 짧게','shipping',true],['배송 안내를 짧게','shippingFee',false],
    ['반품 문구를 쉽게','returns',true],['상품 이름을 짧게','brand',false],['가게 이름을 달빛잼으로','brand',true],['브랜드 색을 진하게','brand',false],['상호작용을 부드럽게','brand',false],
    ['12월 24일로 바꿔','date',true],['하단 문구에 장소를 성수동으로','date',true],['더 경쾌하게','date',false],['상품 하나 빼 주세요','remove',true],['상품은 빼지 말고 색만','remove',false],
  ] as const) assert.equal(mentions(text,topic),want,text+' / '+topic);
});

test('shop: unasked price, shipping and return edits are held while asked ones apply', () => {
  const before = shop(),after = structuredClone(before);
  after.palette.accent='#2f9e44';after.products[0].price=99000;after.freeShippingOver=0;after.shippingFee=0;
  after.shippingNote='당일 출고합니다.';after.returnNote='교환과 반품이 안 됩니다.';after.brand='다른 상호';after.products[1].description='더 자세한 설명입니다.';
  const {content,held} = holdUnasked('shop',before,after,'색을 초록으로, 두 번째 상품 설명을 자세히');
  const out = content as ShopContent;
  assert.deepEqual(paths(held),['brand','freeShippingOver','products[0].price','returnNote','shippingFee','shippingNote']);
  assert.deepEqual({...out,palette:0,products:0},{...before,palette:0,products:0});
  assert.equal(out.palette.accent,'#2f9e44');
  assert.equal(out.products[0].price,12000);
  assert.equal(out.products[1].description,'더 자세한 설명입니다.');
  const asked = holdUnasked('shop',before,after,'가격이랑 배송비, 배송 안내, 반품 안내 바꾸고 가게 이름도 새로 지어 줘');
  assert.deepEqual(asked.held,[]);
  assert.deepEqual(asked.content,after);
  // 상품 하나를 콕 집은 가격 지시는 그 상품에만 적용한다.
  const two = structuredClone(before);two.products[0].price=9000;two.products[3].price=30000;
  assert.deepEqual(paths(holdUnasked('shop',before,two,'첫 상품 가격을 9천 원으로').held),['products[3].price']);
  assert.deepEqual(paths(holdUnasked('shop',before,two,'선물 가격을 3만 원으로').held),['products[0].price']);
  assert.deepEqual(holdUnasked('shop',before,two,'모든 상품 가격을 조금 낮춰 줘').held,[]);
});

test('shop: product lists are compared by name and silent removals are held', () => {
  const before = shop(),names = before.products.map(p=>p.name);
  const mixed = structuredClone(before);
  mixed.products = [mixed.products[2],mixed.products[0],...mixed.products.slice(3)];   // 순서 바꿈 + 1번 빠짐
  mixed.products.push({name:'새 감귤차',category:'세트',price:17000,description:'새 상품입니다.',badge:''});
  const {content,held} = holdUnasked('shop',before,mixed,'감귤차를 추가하고 소포장을 맨 앞으로');
  const out = (content as ShopContent).products;
  assert.deepEqual(held,[{path:'products['+out.findIndex(p=>p.name===names[1])+']',remove:true}]);
  assert.equal(out.length,7);
  assert.equal(out.at(-1)!.price,17000,'new products are not held');
  assert.deepEqual(holdUnasked('shop',before,mixed,'프리미엄은 빼 줘').held,[]);
  // 빼기를 적용하면 뒤 번호의 보류 위치가 함께 당겨진다.
  const both = [...held,{path:'products[4].price',value:1000}];
  const applied = applyHeld(content,both,[held[0].path])!;
  assert.deepEqual((applied.content as ShopContent).products.map(p=>p.name),out.filter(p=>p.name!==names[1]).map(p=>p.name));
  assert.deepEqual(applied.rest,[{path:'products[3].price',value:1000}]);
  assert.equal((applied.content as ShopContent).products[3].name,out[4].name);
  const all = applyHeld(content,both,both.map(h=>h.path))!;
  assert.equal((all.content as ShopContent).products[3].price,1000);
  assert.deepEqual(all.rest,[]);
});

test('lowering a price or shortening text is not permission to drop products', () => {
  const before = shop(),after = structuredClone(before);
  after.products=after.products.slice(0,-1);
  for (const text of ['가격을 조금 내려 주세요','가격 좀 내려줘','프리미엄 가격을 만 원으로 내려 줘','상품 설명을 두 줄로 줄여 주세요','배송비를 내려 주세요','소개 문구 줄여 줘','배지를 빼 주세요'])
    assert.deepEqual(holdUnasked('shop',before,after,text).held.filter(h=>h.remove).length,1,text);
  for (const text of ['두 번째 상품을 내려 주세요','상품을 4개로 줄여 줘','가격을 낮추고 마지막 상품은 빼 줘','설명이 긴 상품을 빼 줘','할인 상품을 내려 줘','가격이 제일 비싼 거 빼 줘','프리미엄은 빼 줘','가격 내려 주고 상품 수도 줄여 줘'])
    assert.deepEqual(holdUnasked('shop',before,after,text).held.filter(h=>h.remove),[],text);
});

test('dates, contact notes and names in the other kinds are held too', () => {
  const poster = {...draftContent('poster','플리마켓') as PosterContent,headline:'12월 20일 플리마켓',footer:'12월 20일 토요일 성수동'};
  const moved = {...poster,headline:'겨울 플리마켓',footer:'12월 27일 토요일 성수동',palette:{...poster.palette,accent:'#112233'}};
  assert.deepEqual(paths(holdUnasked('poster',poster,moved,'더 따뜻하게').held),['footer','headline']);
  assert.deepEqual(holdUnasked('poster',poster,moved,'날짜를 12월 27일로 바꿔').held,[]);
  const landing = draftContent('landing','세무 상담') as LandingContent;
  const shifted = {...landing,contactNote:'카카오톡으로 문의해 주세요.',brand:'다른 이름',subhead:'더 부드러운 소개입니다.'};
  assert.deepEqual(paths(holdUnasked('landing',landing,shifted,'소개를 부드럽게').held),['brand','contactNote']);
  const app = draftContent('app','헬스장') as AppContent;
  assert.deepEqual(paths(holdUnasked('app',app,{...app,name:'다른 앱'},'탭 이름을 짧게').held),['name']);
  const motion = draftContent('motion','빵집') as MotionContent;motion.scenes[1].text='3월 2일 오전 8시에 엽니다';
  const cut = structuredClone(motion);cut.scenes[1].text='곧 문을 엽니다';cut.scenes[0].headline='아침을 여는 빵';
  assert.deepEqual(paths(holdUnasked('motion',motion,cut,'첫 장면을 산뜻하게').held),['scenes[1].text']);
});

test('faq answers about shipping or returns are held, other answers are not', () => {
  const before = shop();before.faq=[{q:'배송은 얼마나 걸리나요?',a:'이틀 걸립니다.'},{q:'선물 포장 되나요?',a:'됩니다.'}];
  const after = structuredClone(before);after.faq[0].a='당일 도착합니다.';after.faq[1].a='네, 무료로 해 드립니다.';
  const {content,held} = holdUnasked('shop',before,after,'말투를 친근하게');
  assert.deepEqual(paths(held),['faq[0]']);
  assert.equal((content as ShopContent).faq[0].a,'이틀 걸립니다.');
  assert.equal((content as ShopContent).faq[1].a,'네, 무료로 해 드립니다.');
});

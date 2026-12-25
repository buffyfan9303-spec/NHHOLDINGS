import assert from 'node:assert/strict';
import test from 'node:test';
import {createMessages, draftContent, refineMessages, reviseMessages, validateContent} from '../src/lib/personal-create';
import {posterSvg, renderMotion, renderShop, type MotionContent, type PosterContent, type ShopContent} from '../src/lib/personal-create-templates';

const kinds = ['shop','landing','app','poster','motion'] as const;
const textOf = (svg:string) => [...svg.matchAll(/<text [^>]*>([^<]*)<\/text>/g)].map(m=>m[1]).join(' ');

test('poster text is never cut: long titles step down in size and stay inside the frame', () => {
  const poster = draftContent('poster','플리마켓') as PosterContent;
  for (const headline of ['우리 동네 겨울 플리마켓 함께 만드는 따뜻한 토요일 오후의 장터','플리마켓','가나다라 마바사아자차카 타파하가나 다라마바사 아자차카타파','띄어쓰기없이아주길게이어지는행사이름을그대로적은포스터제목입니다하하']) {
    const subline = '아이와 함께 걷고 고르고 나누는 하루, 동네 가게와 손으로 만든 물건을 천천히 만나 보세요 여러분 모두 환영';
    const footer = '12월 20일 토요일 오후 2시~6시 성수동 공원 옆 큰 마당 앞';
    const content = {...poster,headline,subline,footer};
    assert.deepEqual(validateContent('poster',content).problems,[],headline);
    const svg = posterSvg(content),shown = textOf(svg).replace(/\s/g,'');
    for (const text of [headline,subline,footer]) assert.ok(shown.includes(text.replace(/\s/g,'')),'missing part of: '+text);
    const rows = [...svg.matchAll(/<text x="(\d+)" y="([\d.]+)" font-size="([\d.]+)"[^>]*>([^<]*)</g)].map(m=>({x:+m[1],y:+m[2],size:+m[3],text:m[4]}));
    for (const row of rows) assert.ok(row.x+[...row.text].reduce((n,ch)=>n+(ch===' '?.3:/[\uac00-\ud7a3]/.test(ch)?.95:.62),0)*row.size<=1080,'too wide: '+row.text+' '+row.size);
    for (let i=1;i<rows.length;i++) assert.ok(rows[i].y-rows[i].size*.8>=rows[i-1].y,'lines overlap at '+rows[i].text);
    assert.ok(rows[0].y-rows[0].size*.8>=445,'title stays below the motif');
  }
});

test('motion length is capped at 40 seconds, but an older longer result can still be revised', () => {
  const motion = draftContent('motion','빵집') as MotionContent;
  const long = {...motion,scenes:Array.from({length:8},()=>({headline:'장면',text:'문구',seconds:8}))};
  assert.match(validateContent('motion',long).problems.join(),/40초/);
  assert.deepEqual(validateContent('motion',{...long,scenes:long.scenes.slice(0,5)}).problems,[]);
  assert.deepEqual(validateContent('motion',long,long).problems,[]);
  assert.ok(renderMotion(motion).length>0);
});

test('product thumbnails use a letter from the product name, not a size or number', () => {
  const shop = draftContent('shop','잼') as ShopContent;
  const names = {'감귤 오리지널 잼 200g':'잼','한라봉 마멀레이드 (대용량) 1.5kg':'대','선물 세트':'세','잼200g':'잼','감귤칩 3 개입':'감','30g':'g','Orange Jam 2':'J'};
  shop.products = Object.keys(names).map(name=>({...shop.products[0],name,art:'' as const}));
  const letters = [...renderShop(shop).matchAll(/<text x="34"[^>]*>([^<]*)<\/text>/g)].map(m=>m[1]);
  assert.deepEqual(letters,Object.values(names));
});

test('a new shop has no filter that shows nothing, and an existing shop keeps its categories', () => {
  const shop = draftContent('shop','잼') as ShopContent,used = shop.categories;
  const withEmpty = {...shop,categories:[...used,'빈 분류']};
  const made = validateContent('shop',withEmpty);
  assert.deepEqual(made.problems,[]);
  assert.deepEqual((made.content as ShopContent).categories,used);
  assert.match(made.fixes.join(),/빈 분류/);
  assert.deepEqual((validateContent('shop',withEmpty,shop).content as ShopContent).categories,withEmpty.categories);
});

test('prompts keep given facts, avoid discontinued tools and ask for minimal edits', () => {
  for (const k of kinds) {
    const [system,user] = createMessages(k,'달빛잼, 12월 20일');
    assert.match(system.content,/한 글자도 바꾸지 말고/);
    assert.doesNotMatch(system.content,/Sora|Veo|Midjourney|Runway/);
    assert.match(user.content,/달빛잼, 12월 20일/);
    const revise = reviseMessages(k,'처음',draftContent(k,'처음 요청'),'초록색으로')[0].content;
    assert.match(revise,/꼭 필요한 최소 개수/);
    assert.match(revise,/지시가 직접 말한 경우에만/);
    assert.match(refineMessages(k,'잼 가게')[0].content,/거의 그대로 두고 added/);
  }
});

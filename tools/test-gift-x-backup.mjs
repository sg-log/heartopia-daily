import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";

import {
  discoverOfficialXGiftPosts,
  extractFullOfficialPost,
  extractStatusIdsFromHtml,
  extractTweetTextFromOembedHtml,
  isOfficialXAuthorUrl,
  runGiftXBackup,
  shouldRunXBackup,
  normalizeOfficialGiftText, fetchOfficialPost, fetchPreviewFullText,
  extractListingCandidates, reconcileGiftListings, notifyGiftReviews, captureGiftReviewScreenshot
} from "./gift-x-backup.mjs";

const invitation = JSON.parse(fs.readFileSync(new URL('./gift-invitation-fixture.json', import.meta.url), 'utf8'));
const winter = JSON.parse(fs.readFileSync(new URL('./gift-winter-fixture.json', import.meta.url), 'utf8'));
const newyear = JSON.parse(fs.readFileSync(new URL('./gift-newyear-fixture.json', import.meta.url), 'utf8'));

test('Japanese New Year bracketed headings reach discovery and the existing parser with all five rewards',async()=>{
  const post=await fetchOfficialPost(async url=>new URL(url).hostname==='publish.twitter.com'
    ? Response.json({author_url:'https://x.com/Heartopia_JP',html:'<p>'+newyear.japanese.text.replaceAll('\n','<br>')+'</p>'})
    : new Response('Loading'), 'Heartopia_JP','2138651552168419675');
  assert.ok(post);assert.equal(post.incomplete,false);assert.equal(post.sourceUrl,newyear.japanese.sourceUrl);
  const parsed=parseInvitation(post.text);
  assert.equal(parsed.ok,true);assert.equal(parsed.code,newyear.code);
  assert.equal(parsed.reward,newyear.reward);assert.equal(parsed.expiresAt,newyear.expiresAt);
  assert.equal(normalizeOfficialGiftText(post.text),post.text);
  for(const raw of [newyear.japanese.text.replace('ny2027happy','ny2027happy or OTHER27'),
    newyear.japanese.text.replace('修理箱 ×3','修理箱 ×?'),
    newyear.japanese.text.replace('【有効期限】','【配信時間】'),
    newyear.japanese.text.replace('2027年1月31日 11:00（UTC+9）まで','明日'),
    newyear.japanese.text+'\nGift Code: OTHER27']){
    const invalid=parseInvitation(normalizeOfficialGiftText(raw));
    assert.ok(!invalid.ok||!invalid.expiresAt,'ambiguous or incomplete Japanese posts cannot auto-register');
  }
});

test('listing reconciliation accepts a complete official Redeem by post with the exact candidate code',async()=>{
  const r=await reconcileGiftListings({fetchImpl:async url=>{
    const u=new URL(url);
    if(u.hostname==='heartopiaguide.com')return new Response('<code>ny2027happy</code><a href="'+newyear.english.sourceUrl+'">official</a>Expired Codes (0)');
    if(u.hostname==='publish.twitter.com')return Response.json({author_url:'https://x.com/MyHeartopia',html:'<p>'+newyear.english.text.replaceAll('\n','<br>')+'</p>'});
    return new Response('');
  }});
  assert.equal(r.posts.length,1);assert.equal(r.reviews.length,0);
  assert.equal(parseInvitation(r.posts[0].text).expiresAt,newyear.expiresAt);
});
const winterPrefix = '❄️ 冬のサプライズプレゼント！ ❄️\n\n寒い日が続いていますね。\n開拓者の皆様、暖かくしてお過ごしくださいね～！🧣\nそんな冬の日々に、少しでも温もりをお届けできるよう、皆様にサプライズプレゼントをご用意しました！🏡💛\n\n🎁 ギフトコード：HAPPYHOUR\n\n✨ 【ギフト内容】\n💎 月の水晶 ×50\n🪙…';
test('matching public copies extend the official prefix and reach the existing gift parser', async()=>{
  const args={handle:'Heartopia_JP',statusId:'2134212145986297919',oembedText:winterPrefix};
  const text=extractFullOfficialPost(winter.html,args);
  const fetchImpl=async (input,init)=>{
    assert.equal(init.redirect,'error');
    assert.equal(init.headers.Authorization,undefined);
    const host=new URL(input).hostname;
    return Response.json(host==='api.fxtwitter.com'
      ? {code:200,tweet:{id:args.statusId,url:winter.sourceUrl,author:{screen_name:args.handle},text}}
      : {tweetID:args.statusId,tweetURL:winter.sourceUrl,user_screen_name:args.handle,text});
  };
  const full=await fetchPreviewFullText(fetchImpl,args);
  assert.equal(full,text);
  const parsed=parseInvitation(normalizeOfficialGiftText(full));
  assert.equal(parsed.code,'HAPPYHOUR');assert.equal(parsed.expiresAt,'2027-02-01T00:59');
  assert.ok(parsed.reward.includes('コイン×50000'));
});
test('preview copies cannot supply another author, post, changed body, truncation or only one successful source',async()=>{
  const args={handle:'Heartopia_JP',statusId:'2134212145986297919',oembedText:winterPrefix};
  const text=extractFullOfficialPost(winter.html,args);
  const base={tweetID:args.statusId,tweetURL:winter.sourceUrl,user_screen_name:args.handle,text};
  for(const change of [
    {tweetID:'2134212145986297920'}, {tweetURL:'https://example.com/Heartopia_JP/status/'+args.statusId},
    {user_screen_name:'fakeheartopia'}, {text:text.replace('×50,000','×60,000')},
    {text:'Another post '+text}, {text:text+'…'}, {text:''}, {error:'down'},
  ]){
    const result=await fetchPreviewFullText(async input=>new URL(input).hostname==='api.fxtwitter.com'
      ? Response.json({code:200,tweet:{id:args.statusId,url:winter.sourceUrl,author:{screen_name:args.handle},text}})
      : Response.json({...base,...change,...(change.error?{text:null}:{})}),args);
    assert.equal(result,null);
  }
  assert.equal(await fetchPreviewFullText(async()=>new Response('',{status:503}),args),null);
  assert.equal(await fetchPreviewFullText(async()=>{throw Error('timeout');},args),null);
});
test('a loading shell falls back to rendered official HTML and parses all winter rewards and expiry', async () => {
  const diagnostics=[];
  let renders=0;
  const post=await fetchOfficialPost(async url => String(url).includes('publish.twitter.com')
    ? Response.json({author_url:'https://x.com/Heartopia_JP',html:'<p>'+winterPrefix.replaceAll('\n','<br>')+'</p>'})
    : new Response('<html><title>X</title>Loading...</html>'), 'Heartopia_JP','2134212145986297919',true,diagnostics,
    async options => { renders++;return extractFullOfficialPost(winter.html,options); });
  assert.equal(renders,1);
  assert.equal(post.incomplete,false);
  const parsed=parseInvitation(post.text);
  assert.equal(parsed.ok,true);
  assert.equal(parsed.code,'HAPPYHOUR');
  assert.equal(parsed.reward,'月の水晶×50\nコイン×50000\nマーメイドの香水×3\nマーメイドの魚寄せ装置×3\n便利な修理箱×5\n良質肥料×10');
  assert.equal(parsed.expiresAt,'2027-02-01T00:59');
  assert.equal(diagnostics.find(x=>x.source==='preview-full-text').ok,true);
});
test('unavailable rendering keeps an incomplete gift unresolved', async () => {
  for(const renderer of [async()=>null,async()=>{throw Error('Login required');}]){
    const post=await fetchOfficialPost(async url=>String(url).includes('publish.twitter.com')
      ? Response.json({author_url:'https://x.com/Heartopia_JP',html:'<p>'+winterPrefix.replaceAll('\n','<br>')+'</p>'})
      : new Response('Loading'), 'Heartopia_JP','2134212145986297919',true,[],renderer);
    assert.equal(post.incomplete,true);
    assert.equal(parseInvitation(post.text).ok,false);
  }
});
test('winter reward adaptation rejects ambiguous quantities or an incomplete list',()=>{
  const text=extractFullOfficialPost(winter.html,{handle:'Heartopia_JP',statusId:'2134212145986297919',oembedText:winterPrefix});
  for(const invalid of [text.replace('50,000','50,00'),text.replace('🧜‍♀️ マーメイドの香水 ×3','報酬未定'),text.replace('【有効期限】','【配信日時】')])
    assert.equal(normalizeOfficialGiftText(invalid),invalid);
  assert.equal(normalizeOfficialGiftText(normalizeOfficialGiftText(text)),normalizeOfficialGiftText(text));
});
test('author-only real-time discovery finds an invitation missed by keyword search when the profile is blocked', async () => {
  const id = '2128051545954832609';
  const result = await discoverOfficialXGiftPosts({handles:['Heartopia_JP'], maxPostsPerHandle:1, fetchImpl: async url => {
    const target = new URL(url);
    if (target.pathname === '/realtime/search' && target.searchParams.get('p') === 'id:Heartopia_JP')
      return new Response(`<a href="https://x.com/Heartopia_JP/status/${id}">invitation</a><a href="https://x.com/fakeheartopia/status/2228051545954832609">fake</a>`);
    if (target.hostname === 'publish.twitter.com') return Response.json({author_url:'https://x.com/Heartopia_JP',html:'<p>'+invitation.text.replaceAll('\n','<br>')+'</p>'});
    return new Response('',{status:403});
  }});
  assert.equal(result.posts.length,1);
  assert.equal(result.posts[0].statusId,id);
  assert.equal(parseInvitation(result.posts[0].text).code,'BESTWISH26');
  assert.equal(result.diagnostics.find(row=>row.source==='yahoo-realtime-author').ok,true);
  assert.equal(result.coverage.state,'degraded');
});
function parseInvitation(text) {
  const context = vm.createContext({ Utilities: {
    formatDate: date => new Date(date.getTime() + 9 * 3600000).toISOString().slice(0,16)
  }});
  for (const file of ['gift-code-config.gs', 'gift-code-parser.gs'])
    vm.runInContext(fs.readFileSync(new URL('../apps-script/' + file, import.meta.url), 'utf8'), context);
  return context.parseDiscordGiftAnnouncement_(text);
}

test('official invitation headings reach the existing parser with the gift deadline, not the broadcast time', async () => {
  const id = '2128051545954832609';
  const raw = invitation.text;
  const result = await discoverOfficialXGiftPosts({ handles:['Heartopia_JP'], maxPostsPerHandle:1, fetchImpl: async url => {
    const target = new URL(url);
    if (target.pathname === '/Heartopia_JP') return new Response(`<a href="/Heartopia_JP/status/${id}">latest</a>`);
    if (target.hostname === 'publish.twitter.com') return Response.json({author_url:'https://x.com/Heartopia_JP',
      html:'<p>'+raw.slice(0,raw.indexOf('新しいトレンド')).replaceAll('\n','<br>')+'…</p>'});
    if (target.href === invitation.sourceUrl) return new Response(`<link rel="canonical" href="${invitation.sourceUrl}"><article><a href="/Heartopia_JP">author</a><a href="/Heartopia_JP/status/${id}">date</a><div data-testid="tweetText">${raw.replaceAll('\n','<br>')}</div></article>`);
    throw Error('Unexpected request');
  }});
  assert.equal(result.posts.length, 1);
  const parsed = parseInvitation(result.posts[0].text);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.code, 'BESTWISH26');
  assert.equal(parsed.reward, '月の水晶×100');
  assert.equal(parsed.expiresAt, '2027-01-04T06:59');
  assert.ok(result.posts[0].text.includes('2026年12月5日（土）20:30'));
  assert.equal(result.incompletePosts.length, 0);
  assert.equal(normalizeOfficialGiftText(result.posts[0].text), result.posts[0].text);
});

test('invitation adaptation requires explicit code, every reward and a separate gift expiry', () => {
  for (const raw of [
    invitation.text.replace('BESTWISH26', 'BESTWISH26 or OTHER26'),
    invitation.text.replace('💎 月の水晶 ×100', '💎 月の水晶 ×100\nほかにも報酬があります'),
    invitation.text.replace('💎 月の水晶 ×100', '💎 月の水晶 ×?'),
    invitation.text.replace('⏰ 【ギフトコード有効期限】', '⏰ 【配信日時】'),
    invitation.text.replace('2027年1月4日 06:59（UTC+9）まで', '未定'),
    invitation.text.replace('🎁 【招待状のプレゼント（ギフトコード）】', 'ギフトコードの配布をお楽しみに')
  ]) assert.equal(normalizeOfficialGiftText(raw), raw);
  const invalidDate = parseInvitation(normalizeOfficialGiftText(invitation.text.replace('1月4日','2月30日')));
  assert.equal(invalidDate.expiresAt, '');
  const conflict = parseInvitation(normalizeOfficialGiftText(invitation.text + '\nGift Code: OTHER26'));
  assert.equal(conflict.ok, false);
  const ordinary = 'Gift Code: ordinary26\nRewards: Moon Crystal ×10\nRedemption Deadline: 2027/01/04 06:59';
  assert.equal(normalizeOfficialGiftText(ordinary), ordinary);
});

test('an invitation still requires verified official authorship and a complete body', async () => {
  for (const [author, text] of [
    ['https://x.com/fakeheartopia', invitation.text],
    ['https://x.com/Heartopia_JP', invitation.text.slice(0,invitation.text.indexOf('⏰')) + '…']
  ]) {
    const post = await fetchOfficialPost(async url => new URL(url).hostname === 'publish.twitter.com'
      ? Response.json({author_url:author,html:'<p>'+text.replaceAll('\n','<br>')+'</p>'})
      : new Response('Log in'), 'Heartopia_JP', '2128051545954832609', true);
    assert.equal(post, null);
  }
});

const fullPostId = '2199234567890123456';
const fullPostPrefix = 'Gift Code: season123\nRewards:\n願い星 ×3\nRedemption Deadline:';
const fullPostText = fullPostPrefix + ' 2099/12/01 00:59';
function officialArticle(text = fullPostText, author = 'myheartopia', nested = '') {
  return `<article><a href="/${author}">author</a><a href="/myheartopia/status/${fullPostId}">date</a><div data-testid="tweetText">${text.replaceAll('\n','<br>')}</div>${nested}</article>`;
}
function officialPage(article = officialArticle(), canonical = `https://x.com/myheartopia/status/${fullPostId}`) {
  return `<html><head><link rel="canonical" href="${canonical}"></head><body>${article}</body></html>`;
}
function fullExtract(html, overrides = {}) {
  return extractFullOfficialPost(html, {handle:'myheartopia', statusId:fullPostId, oembedText:fullPostPrefix+'…', ...overrides});
}

test('an official post truncated before its gift labels is expanded and verified before import', async () => {
  const texts=JSON.parse(fs.readFileSync(new URL('../actual-post-fixtures.json',import.meta.url),'utf8'));
  const statusId='2125786636747444525';
  const full=texts[1];
  const prefix=full.slice(0,full.indexOf('🎁 ギフトコード'));
  const result=await discoverOfficialXGiftPosts({handles:['Heartopia_JP'],maxPostsPerHandle:1,fetchImpl:async url=>{
    const target=new URL(url);
    if(target.pathname==='/Heartopia_JP')return new Response('<a href="/Heartopia_JP/status/'+statusId+'">post</a>');
    if(target.hostname==='publish.twitter.com')return Response.json({author_url:'https://x.com/Heartopia_JP',
      html:'<p>'+prefix.replaceAll('\n','<br>')+'…</p>'});
    if(target.pathname==='/Heartopia_JP/status/'+statusId)return new Response(
      '<html><head><link rel="canonical" href="https://x.com/Heartopia_JP/status/'+statusId+'"></head><body><article>'+
      '<a href="/Heartopia_JP">author</a><a href="/Heartopia_JP/status/'+statusId+'">date</a>'+
      '<div data-testid="tweetText">'+full.replaceAll('\n','<br>')+'</div></article></body></html>');
    throw Error('Unexpected request');
  }});
  assert.equal(result.posts.length,1);
  assert.equal(result.posts[0].statusId,statusId);
  assert.ok(result.posts[0].text.includes('GRATEFUL11'));
  assert.ok(result.posts[0].text.includes('2026年12月24日 12:00'));
  assert.equal(result.incompletePosts.length,0);
});

test('full official body extends verified oEmbed; identical responsive articles agree', () => {
  assert.equal(fullExtract(officialPage(officialArticle()+officialArticle())), fullPostText);
  assert.equal(fullExtract(officialPage(officialArticle().replace('data-testid="tweetText"','dir="auto" class="text-primary whitespace-pre-wrap"'))), fullPostText);
});

test('full-body verification rejects wrong canonical, author, prefix, duplicate or missing bodies', () => {
  for (const html of [
    officialPage(undefined, 'https://example.com/myheartopia/status/'+fullPostId),
    officialPage(undefined, 'https://x.com/myheartopia/status/1199234567890123456'),
    officialPage(officialArticle(fullPostText,'fakeheartopia')),
    officialPage(officialArticle('different announcement and reward')),
    officialPage(officialArticle()+officialArticle(fullPostText+' extra')),
    officialPage(officialArticle().replace('</article>','<div data-testid="tweetText">quote</div></article>')),
    officialPage(officialArticle().replace('data-testid="tweetText"','data-testid="other"')),
    officialPage().replace('</head>','<link rel="canonical" href="https://x.com/myheartopia/status/'+fullPostId+'"></head>')
  ]) assert.equal(fullExtract(html), null);
});

test('quotes and replies cannot supply the target article body', () => {
  const quote = '<article><a href="/fakeheartopia">quote</a><div data-testid="tweetText">Gift Code: quote123</div></article>';
  assert.equal(fullExtract(officialPage(officialArticle(fullPostText,'myheartopia',quote))), fullPostText);
  assert.equal(fullExtract(officialPage(officialArticle().replace('/status/'+fullPostId,'/status/1199234567890123456'))), null);
});

test('truncated bodies and show-more controls stay unresolved', () => {
  assert.equal(fullExtract(officialPage(officialArticle(fullPostText+'…'))), null);
  assert.equal(fullExtract(officialPage(officialArticle().replace('</div>','<button>Show more</button></div>'))), null);
  assert.equal(fullExtract(officialPage(), {oembedText:'Gift…'}), null);
});

test('official profile automatically discovers newest post and expands only verified full text', async () => {
  const urls=[];
  const result=await discoverOfficialXGiftPosts({handles:['myheartopia'],fetchImpl:async (url,options={})=>{
    assert.equal(options.method || 'GET','GET');
    const target=String(url); urls.push(target);
    if(target==='https://x.com/myheartopia') return new Response(`<a href="/myheartopia/status/${fullPostId}">latest</a>`);
    if(target.includes('publish.twitter.com')) return new Response(JSON.stringify({author_url:'https://x.com/myheartopia', html:`<p>${(fullPostPrefix+'…').replaceAll('\n','<br>')}</p>`}));
    if(target===`https://x.com/myheartopia/status/${fullPostId}`) return new Response(officialPage());
    throw Error('unexpected fallback');
  }});
  assert.equal(result.coverage.state,'healthy');
  assert.equal(result.posts[0].text,fullPostText);
  assert.equal(result.incompletePosts.length,0);
  assert.equal(urls.length,3);
});

test('search-only discovery and empty login pages are degraded; partial text cannot publish', async () => {
  const result=await discoverOfficialXGiftPosts({handles:['myheartopia'],fetchImpl:async url=>{
    const target=String(url);
    if(target.includes('publish.twitter.com')) return new Response(JSON.stringify({author_url:'https://x.com/myheartopia',html:`<p>${fullPostPrefix}…</p>`}));
    if(target.includes('bing.com')) return new Response(`<a href="https://x.com/myheartopia/status/${fullPostId}">old result</a>`);
    return new Response('<html>Log in</html>');
  }});
  assert.equal(result.coverage.state,'degraded');
  assert.equal(result.coverage.handles[0].timelineAvailable,false);
  assert.equal(result.posts.length,0);
  assert.equal(result.incompletePosts.length,1);
});

test('a failed official author verification degrades an otherwise available profile', async () => {
  const result=await discoverOfficialXGiftPosts({handles:['myheartopia'],fetchImpl:async url=>
    new Response(String(url).includes('publish.twitter.com') ? JSON.stringify({author_url:'https://x.com/fakeheartopia',html:'<p>Gift Code: fake123</p>'}) : `<a href="/myheartopia/status/${fullPostId}">latest</a>`)
  });
  assert.equal(result.coverage.state,'degraded');
  assert.equal(result.coverage.handles[0].verificationFailures,1);
  assert.equal(result.posts.length,0);
});

test('blocked Japanese profile discovers a fresh official gift through documented real-time author search', async () => {
  const requests=[];
  const result=await discoverOfficialXGiftPosts({handles:['Heartopia_JP'],maxPostsPerHandle:1,fetchImpl:async (url,options={})=>{
    assert.equal(options.method || 'GET','GET');
    const target=new URL(url);requests.push(target.href);
    if(target.href==='https://x.com/Heartopia_JP')return new Response('blocked',{status:403});
    if(target.hostname==='search.yahoo.co.jp' && target.pathname==='/realtime/search'){
      assert.equal(target.searchParams.get('p'),'id:Heartopia_JP ギフトコード');
      return new Response(`<a href="https://x.com/Heartopia_JP/status/${fullPostId}">official</a><a href="https://x.com/fakeheartopia/status/2299234567890123456">foreign</a>`);
    }
    if(target.hostname==='publish.twitter.com'){
      assert.equal(new URL(target.searchParams.get('url')).pathname,`/Heartopia_JP/status/${fullPostId}`);
      return new Response(JSON.stringify({author_url:'https://x.com/Heartopia_JP',html:'<p>ギフトコード：fresh2026<br>ギフトコード内容：<br>願い星 ×3<br>有効期限：2099年12月01日 00:59</p>'}));
    }
    throw Error('Unexpected fallback');
  }});
  assert.equal(result.posts.length,1);
  assert.equal(result.posts[0].statusId,fullPostId);
  assert.equal(result.diagnostics.find(item=>item.source==='yahoo-realtime').ok,true);
  assert.equal(result.coverage.handles[0].timelineAvailable,false);
  assert.equal(result.coverage.state,'degraded');
  assert.equal(requests.length,7);
  for (const source of ['syndication', 'bing', 'yahoo-web'])
    assert.ok(result.diagnostics.some(item => item.source === source));
});

test('empty real-time results retain the original fallbacks without trusting a foreign account', async () => {
  const result=await discoverOfficialXGiftPosts({handles:['Heartopia_JP'],fetchImpl:async url=>{
    const target=new URL(url);
    if(target.hostname==='publish.twitter.com')return new Response(JSON.stringify({author_url:'https://x.com/Heartopia_JP',html:'<p>Not a gift</p>'}));
    if(target.pathname==='/realtime/search')return new Response(`<a href="https://x.com/fakeheartopia/status/${fullPostId}">foreign</a>`);
    return new Response('',{status:403});
  }});
  assert.equal(result.posts.length,0);
  assert.equal(result.diagnostics.find(item=>item.source==='yahoo-realtime').ok,false);
  for(const source of ['syndication','bing','yahoo-web'])assert.ok(result.diagnostics.some(item=>item.source===source));
});

test('an available official Japanese profile needs no extra real-time search', async () => {
  const result=await discoverOfficialXGiftPosts({handles:['Heartopia_JP'],maxPostsPerHandle:1,fetchImpl:async url=>{
    const target=new URL(url);
    if(target.href==='https://x.com/Heartopia_JP')return new Response(`<a href="/Heartopia_JP/status/${fullPostId}">post</a>`);
    if(target.hostname==='publish.twitter.com')return new Response(JSON.stringify({author_url:'https://x.com/Heartopia_JP',html:'<p>Gift Code: fresh2026<br>Rewards: 願い星 ×3<br>Redemption Deadline: 2099/12/01 00:59</p>'}));
    throw Error('Unexpected extra search');
  }});
  assert.equal(result.coverage.state,'healthy');
  assert.equal(result.posts.length,1);
  assert.equal(result.diagnostics.some(item=>item.source==='yahoo-realtime'),false);
});

test("extracts official status ids from syndication-style escaped HTML", () => {
  const html = [
    'https:\\/\\/twitter.com\\/myheartopia\\/status\\/2099234567890123456',
    '<a href="/myheartopia/status/2098234567890123456">post</a>'
  ].join("\n");
  assert.deepEqual(
    extractStatusIdsFromHtml(html, "myheartopia"),
    ["2099234567890123456", "2098234567890123456"]
  );
});

test('uses public Yahoo search when syndication is rate-limited and Bing has no status links', async () => {
  const id='2099234567890123456';
  const result=await discoverOfficialXGiftPosts({handles:['myheartopia'],fetchImpl:async url=>{
    const value=String(url);
    if(value.includes('syndication.twitter.com'))return new Response('',{status:429});
    if(value.includes('bing.com'))return new Response('<html></html>');
    if(value.includes('search.yahoo.co.jp'))return new Response(`<a href="https://x.com/myheartopia/status/${id}">official</a>`);
    if(value.includes('publish.twitter.com/oembed'))return new Response(JSON.stringify({author_url:'https://x.com/myheartopia',html:'<p>Wishing star ×3<br>Gift Code: backup123</p>'}),{headers:{'content-type':'application/json'}});
    throw Error('unexpected request');
  }});
  assert.equal(result.posts.length,1);
  assert.equal(result.posts[0].statusId,id);
  assert.ok(result.diagnostics.some(item=>item.source==='yahoo-web'&&item.ids.includes(id)));
});

test('does not ingest an oEmbed announcement truncated before its deadline', async () => {
  const result=await discoverOfficialXGiftPosts({handles:['myheartopia'],fetchImpl:async url=>{
    if(String(url).includes('timeline-profile'))return new Response('<a href="https://x.com/myheartopia/status/2099234567890123456">post</a>');
    return new Response(JSON.stringify({author_url:'https://x.com/myheartopia',html:'<p>Wishing star ×3<br>Gift Code: partial123<br>Redemption Deadline:…</p>'}),{headers:{'content-type':'application/json'}});
  }});
  assert.equal(result.posts.length,0);
});

test('discovers Japanese official gift announcements when only Japanese search finds them', async () => {
  const id = '2106957555713085600';
  const result = await discoverOfficialXGiftPosts({ handles: ['Heartopia_JP'], fetchImpl: async url => {
    const target = new URL(url);
    if (target.hostname === 'syndication.twitter.com') return new Response('', { status: 429 });
    if (target.hostname === 'www.bing.com') return new Response('<html></html>');
    if (target.hostname === 'search.yahoo.co.jp') {
      return new Response(target.searchParams.get('p').includes('ギフトコード')
        ? `<a href="https://x.com/Heartopia_JP/status/${id}">公式</a>` : '<html></html>');
    }
    if (target.hostname === 'publish.twitter.com') return new Response(JSON.stringify({
      author_url: 'https://x.com/Heartopia_JP',
      html: '<p>願い星 ×3<br>ギフトコード：r2q7a4m9k3n6<br>交換期限：2099年12月4日 0:59</p>'
    }), { headers: { 'content-type': 'application/json' } });
    throw Error('unexpected request');
  }});
  assert.equal(result.posts.length, 1);
  assert.equal(result.posts[0].statusId, id);
  assert.match(result.posts[0].text, /ギフトコード：r2q7a4m9k3n6/);
});

test("extracts tweet text from official oEmbed HTML", () => {
  const html = '<blockquote><p lang="en">Freebies are ready!<br>Gift Code: abc12345<br>Wishing star ×3 <a href="https://t.co/a">pic</a></p></blockquote>';
  assert.equal(
    extractTweetTextFromOembedHtml(html),
    "Freebies are ready!\nGift Code: abc12345\nWishing star ×3 "
      .trim()
  );
});

test("accepts only the exact official X author URL", () => {
  assert.equal(isOfficialXAuthorUrl("https://twitter.com/MyHeartopia", "myheartopia"), true);
  assert.equal(isOfficialXAuthorUrl("https://x.com/Heartopia_JP/", "Heartopia_JP"), true);
  assert.equal(isOfficialXAuthorUrl("https://x.com/fakeheartopia", "myheartopia"), false);
});

test("poll interval checks X about once per fifteen minutes while test mode always checks", () => {
  assert.equal(shouldRunXBackup("test", new Date("2026-09-21T04:11:00Z")), true);
  assert.equal(shouldRunXBackup("poll", new Date("2026-09-21T04:02:00Z")), true);
  assert.equal(shouldRunXBackup("poll", new Date("2026-09-21T04:07:00Z")), false);
});

test("discovers a gift post through syndication then verifies it with official oEmbed", async () => {
  const statusId = "2099234567890123456";
  const fetchImpl = async url => {
    const target = String(url);
    if (target.includes("timeline-profile/screen-name/myheartopia")) {
      return new Response(
        '<a href="https://twitter.com/myheartopia/status/' + statusId + '">latest</a>',
        { status: 200, headers: { "content-type": "text/html" } }
      );
    }
    if (target.includes("publish.twitter.com/oembed")) {
      return new Response(JSON.stringify({
        author_url: "https://twitter.com/MyHeartopia",
        html: '<blockquote><p lang="en">Freebies are ready:<br>Wishing star ×3<br>Dye ×2<br>Gift Code: xgift123<br>Redemption Deadline: 2099/10/01 00:59</p></blockquote>'
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    throw new Error("unexpected fetch " + target);
  };

  const result = await discoverOfficialXGiftPosts({
    fetchImpl,
    handles: ["myheartopia"],
    maxPostsPerHandle: 3
  });

  assert.equal(result.posts.length, 1);
  assert.equal(result.posts[0].statusId, statusId);
  assert.equal(result.posts[0].sourceUrl, "https://x.com/myheartopia/status/" + statusId);
  assert.match(result.posts[0].text, /Gift Code: xgift123/);
});

test("poll mode forwards verified official X candidates to Apps Script", async () => {
  const statusId = "2099234567890123456";
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "heartopia-gift-x-"));
  fs.writeFileSync(
    path.join(tempDir, "index.html"),
    '<script>const WEATHER_API_URL = "https://script.google.com/macros/s/ABC123/exec";</script>',
    "utf8"
  );

  let ingest = null;
  const fetchImpl = async (url, options = {}) => {
    const target = String(url);
    if (target.includes("timeline-profile/screen-name/myheartopia")) {
      return new Response(
        '<a href="https://x.com/myheartopia/status/' + statusId + '">latest</a>',
        { status: 200 }
      );
    }
    if (target.includes("publish.twitter.com/oembed")) {
      return new Response(JSON.stringify({
        author_url: "https://x.com/myheartopia",
        html: '<blockquote><p>Rewards: Dye ×2<br>Gift Code: xgift456<br>Redemption Deadline: 2099/10/01 00:59</p></blockquote>'
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (target === "https://script.google.com/macros/s/ABC123/exec") {
      ingest = JSON.parse(options.body);
      return new Response(JSON.stringify({ ok: true, counts: { created: 1 } }), { status: 200 });
    }
    throw new Error("unexpected fetch " + target);
  };

  const result = await runGiftXBackup({
    fetchImpl,
    postKey: "fake-post-key",
    mode: "poll",
    force: true,
    handles: ["myheartopia"],
    repoRoot: tempDir
  });

  assert.equal(result.ok, true);
  assert.equal(ingest.action, "ingestOfficialXGiftBatch");
  assert.equal(ingest.posts.length, 1);
  assert.equal(ingest.posts[0].statusId, statusId);
});

test('public list reconciliation excludes expired sections and deduplicates independent sources', async () => {
  const guide = '<code>missing123</code><a href="https://x.com/Heartopia_JP/status/2106957555713085600">official</a><h2>Expired Codes (1)</h2><code>expired123</code>';
  const dex = '<button data-code="missing123"></button><!-- Expired Codes Section --><button data-code="expired123"></button>';
  assert.equal(extractListingCandidates(guide, 'https://heartopiaguide.com/codes/').length, 1);
  const result = await reconcileGiftListings({ fetchImpl: async url => {
    if (String(url).includes('heartopiaguide.com')) return new Response(guide);
    if (String(url).includes('heartodex.com')) return new Response(dex);
    return new Response(JSON.stringify({ author_url: 'https://x.com/Heartopia_JP',
      html: '<p>願い星 ×3<br>ギフトコード：missing123<br>受け取ろう…</p>' }));
  }});
  assert.equal(result.activeCandidates, 1);
  assert.equal(result.posts.length, 0);
  assert.equal(result.reviews.length, 1);
  assert.equal(result.reviews[0].listingUrls.length, 2);
  assert.equal(result.reviews[0].expiresAt, undefined);
});

test('a listing link to a different official code cannot approve the listed candidate', async () => {
  const result = await reconcileGiftListings({ fetchImpl: async url => {
    if (String(url).includes('heartopiaguide.com')) return new Response('<code>missing123</code><a href="https://x.com/Heartopia_JP/status/2106957555713085600">official</a>Expired Codes (0)');
    if (String(url).includes('heartodex.com')) return new Response('');
    return new Response(JSON.stringify({ author_url: 'https://x.com/Heartopia_JP',
      html: '<p>願い星 ×3<br>ギフトコード：another123<br>交換期限：2099/12/04 00:59</p>' }));
  }});
  assert.equal(result.posts.length, 0);
  assert.equal(result.reviews[0].code, 'missing123');
});

test('a verified Japanese post takes priority over an English listing link for review evidence', async () => {
  const jp = { sourceUrl: 'https://x.com/Heartopia_JP/status/2106957555713085600',
    text: '願い星 ×3\nギフトコード：missing123\n受け取ろう…', incomplete: true };
  const result = await reconcileGiftListings({ officialPosts: [jp], fetchImpl: async url => {
    if (String(url).includes('heartopiaguide.com')) return new Response('<code>missing123</code><a href="https://x.com/MyHeartopia/status/2106957555415032211">official</a>Expired Codes (0)');
    if (String(url).includes('heartodex.com')) return new Response('');
    return new Response(JSON.stringify({ author_url: 'https://x.com/MyHeartopia', html: '<p>Wishing star ×3<br>Gift Code: missing123<br>Receive now…</p>' }));
  }});
  assert.equal(result.posts.length, 0);
  assert.equal(result.reviews[0].sourceUrl, jp.sourceUrl);
  assert.equal(result.reviews[0].excerpt, jp.text);
});

test('full official text found through a public listing can use the existing import path', async () => {
  const result = await reconcileGiftListings({ fetchImpl: async url => {
    if (String(url).includes('heartopiaguide.com')) return new Response('<code>missing123</code><a href="https://x.com/Heartopia_JP/status/2106957555713085600">official</a>Expired Codes (0)');
    if (String(url).includes('heartodex.com')) return new Response('');
    return new Response(JSON.stringify({ author_url: 'https://x.com/Heartopia_JP',
      html: '<p>願い星 ×3<br>ギフトコード：missing123<br>交換期限：2099/12/04 00:59</p>' }));
  }});
  assert.equal(result.posts.length, 1);
  assert.equal(result.reviews.length, 0);
});

test('private review delivery acknowledges only a successful webhook response', async () => {
  const reviews = [{ id: 'review-1', code: 'missing123', reason: '期限未確認', listingUrls: ['https://heartopiaguide.com/codes/'] }];
  const acknowledged = [];
  let payload;
  const opts = { webhookUrl: 'https://discord.com/api/webhooks/123456789012345678/test-token', reviews,
    acknowledge: async id => acknowledged.push(id) };
  await assert.rejects(notifyGiftReviews({ ...opts, fetchImpl: async () => new Response('', { status: 500 }) }));
  assert.deepEqual(acknowledged, []);
  const result = await notifyGiftReviews({ ...opts, fetchImpl: async (_url, request={}) => {
    if(request.method!=='POST')return Response.json({guild_id:'622667034391609384',channel_id:'1549361251401072640'});
    payload = JSON.parse(request.body); return new Response(null, { status: 204 });
  }});
  assert.equal(result.notified, 1);
  assert.deepEqual(acknowledged, ['review-1']);
  assert.deepEqual(payload.allowed_mentions.parse, []);
  assert.equal(payload.flags, 4);
  assert.match(payload.content, /https:\/\/sg-log\.github\.io\/heartopia-daily\/\?admin=1&giftReview=review-1#pendingGiftReviews/);
  assert.ok(!payload.content.includes('heartopiaguide.com'));
});

test('listing expiry is kept only as a draft hint, never as an auto-approved date', () => {
  const result = extractListingCandidates('<code>review123</code><span>Expires: <!-- -->2026-12-03 10:59 (UTC-5)</span>Expired Codes (0)', 'https://heartopiaguide.com/codes/');
  assert.equal(result[0].deadlineHint, '2026-12-03 10:59 (UTC-5)');
  assert.equal(result[0].expiresAt, undefined);
});

test('production poll ignores old search results and registered codes with missing expiry', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gift-review-history-'));
  const api = 'https://script.google.com/macros/s/ABC123/exec';
  fs.writeFileSync(path.join(dir, 'index.html'), `const WEATHER_API_URL = "${api}";`);
  let batch;
  try {
    await runGiftXBackup({ repoRoot: dir, mode: 'poll', force: true, reconcile: true, postKey: 'test', handles: ['Heartopia_JP'],
      fetchImpl: async (url, options = {}) => {
        const target = String(url);
        if (target.includes('timeline-profile')) return new Response('<a href="https://x.com/Heartopia_JP/status/2010562382662341001">old</a>');
        if (target.includes('publish.twitter.com')) return new Response(JSON.stringify({ author_url: 'https://x.com/Heartopia_JP',
          html: '<p>願い星 ×3<br>ギフトコード：older123<br>続き…</p>' }));
        if (target === api + '?action=getGiftCodes') return new Response(JSON.stringify({ ok: true, codes: [{ code: 'known123', expiresAt: '' }] }));
        if (target.includes('heartopiaguide.com')) return new Response('<code>known123</code><code>missing123</code>Expired Codes (0)');
        if (target.includes('heartodex.com')) return new Response('');
        if (target === api && options.method === 'POST') { batch = JSON.parse(options.body); return new Response(JSON.stringify({ ok: true, reviews: [] })); }
        throw Error('unexpected request');
      } });
    assert.deepEqual(batch.reviewCandidates.map(item => item.code), ['missing123']);
    assert.ok(batch.posts.every(post => /\/Heartopia_JP\//i.test(post.sourceUrl) && /…$/.test(post.text)));
  } finally {
    assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('several new candidates produce one private digest instead of a burst', async () => {
  let requests = 0;
  const ack = [];
  const result = await notifyGiftReviews({ webhookUrl: 'https://discord.com/api/webhooks/123456789012345678/test-token',
    reviews: [1, 2, 3, 4].map(n => ({ id: String(n), code: 'newcode' + n, reason: '確認待ち', listingUrls: ['https://heartopiaguide.com/codes/'] })),
    fetchImpl: async (_url,options={}) => { if(options.method!=='POST')return Response.json({guild_id:'622667034391609384',channel_id:'1549361251401072640'}); requests++; return new Response(null, { status: 204 }); }, acknowledge: async id => ack.push(id) });
  assert.equal(requests, 1);
  assert.equal(result.messages, 1);
  assert.equal(result.notified, 3);
  assert.deepEqual(ack, ['1', '2', '3']);
});

test('screenshots reject a different author or code before launching a browser', async () => {
  const request = { code: 'review123', sourceUrl: 'https://x.com/Heartopia_JP/status/2106957555713085600' };
  await assert.rejects(captureGiftReviewScreenshot({ ...request, sourceUrl: 'https://example.com/' }), /Invalid/);
  await assert.rejects(captureGiftReviewScreenshot(request, { fetchImpl: async () => new Response(JSON.stringify({
    author_url: 'https://x.com/Heartopia_JP', html: '<p>ギフトコード：different123</p>'
  })) }), /mismatch/);
});


test('a stale real-time index cannot hide a newer official post found by another search', async () => {
  const texts=JSON.parse(fs.readFileSync(new URL('../actual-post-fixtures.json', import.meta.url),'utf8'));
  const ids=['2124714562960163281','2125786636747444525'];
  const result=await discoverOfficialXGiftPosts({handles:['Heartopia_JP'],fetchImpl:async url=>{
    const target=new URL(url);
    if(target.href==='https://x.com/Heartopia_JP')return new Response('',{status:403});
    if(target.pathname==='/realtime/search')return new Response('<a href="https://x.com/Heartopia_JP/status/'+ids[0]+'">older</a>');
    if(target.hostname==='www.bing.com')return new Response('<a href="https://x.com/Heartopia_JP/status/'+ids[1]+'">newer</a>');
    if(target.hostname==='publish.twitter.com'){
      const id=new URL(target.searchParams.get('url')).pathname.split('/').at(-1);
      const i=ids.indexOf(id);
      return Response.json({author_url:'https://x.com/Heartopia_JP',html:'<p>'+(i<0?'Not a gift':texts[i].replaceAll('\n','<br>'))+'</p>'});
    }
    return new Response('',{status:429});
  }});
  assert.deepEqual(result.posts.map(post=>post.statusId),[ids[1],ids[0]]);
  assert.equal(result.coverage.state,'degraded');
});

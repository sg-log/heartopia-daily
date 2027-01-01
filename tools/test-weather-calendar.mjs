import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import crypto from 'node:crypto';

const source = fs.readFileSync(new URL('../apps-script/weather-calendar.gs',import.meta.url),'utf8');
function setup(now = '2026-10-19T23:02:00Z') {
  const props = new Map(), requests = [];
  let code = 200, html = '', failWrite = '';
  class Clock extends Date { constructor(...args) { super(...(args.length ? args : [now])); } }
  const propertyApi = {getProperty:key=>props.get(key) ?? null, setProperty(key,value) { if (key === failWrite) throw Error('write failed'); props.set(key,String(value)); }, deleteProperty:key=>props.delete(key)};
  const c = vm.createContext({Date:Clock, console, JSON, PropertiesService:{getScriptProperties:()=>propertyApi},
    Utilities:{DigestAlgorithm:{SHA_256:'sha256'}, Charset:{UTF_8:'utf8'},
      computeDigest:(_algo,text)=>Array.from(crypto.createHash('sha256').update(text).digest()),
      newBlob:text=>({getBytes:()=>Array.from(Buffer.from(text))})},
    UrlFetchApp:{fetch(url,options) { requests.push({url,options}); return {getResponseCode:()=>code,getContentText:()=>html}; }},
    LockService:{getScriptLock:()=>({tryLock:()=>true,releaseLock(){}})},
    requireKey_(key,expected) { if (key !== expected) throw Error('unauthorized'); }, adminKey_:()=>'private-admin',
    withScriptLock_:fn=>fn(), json_:value=>value,
    weatherHistoryCalendar_:()=>({added:0}),
    weatherHistoryImportLegacy_:()=>({added:2}),
    ScriptApp:{getProjectTriggers:()=>[],newTrigger(){ throw Error('must not install in tests'); }}
  });
  vm.runInContext(source,c);
  return {c,props,requests, setResponse:(body,status=200)=>{html=body;code=status;}, failWrite:key=>{failWrite=key;}};
}
function fixture() {
  const types = {'1':{cat:'clear',names:{ja:'晴れ'}},'2':{cat:'rain',names:{ja:'雨'}},'3':{cat:'rainbow',names:{ja:'虹'},namesNight:{ja:'月虹'}}};
  return {types,calendar:Array.from({length:31},(_,i)=>({m:10,d:i+1,h:Array(24).fill(i===20?3:1)}))};
}
function htmlFor(data) {
  const flight = '8:'+JSON.stringify(['$','$L999',null,{data}])+'\n';
  const middle = Math.floor(flight.length/2);
  return '<script>globalThis.remoteRan = true</script>'+[flight.slice(0,middle),flight.slice(middle)].map(s=>'<script>self.__next_f.push('+JSON.stringify([1,s])+')</script>').join('');
}
function enable(s) {
  s.props.set('WEATHER_CALENDAR_CONFIG',JSON.stringify({enabled:true,permissionConfirmed:true,displayPolicy:'today-only',permissionReference:'test-only consent',calendarYear:2026,sourceUrl:'https://forecast.invalid/calendar'}));
}
function normalize(c,data=fixture(),date='2026-10-19') { return c.normalizeCalendar_(data,date,2026,'2026-10-19T00:00:00Z'); }

test('parses fragmented page data without executing scripts or relying on a build-specific component ID',()=>{
  const {c}=setup(); assert.equal(c.parseCalendarHtml_(htmlFor(fixture())).calendar.length,31); assert.equal(c.remoteRan,undefined);
  assert.throws(()=>c.parseCalendarHtml_('<script>self.__next_f.push((globalThis.remoteRan=true))</script>'),/missing/); assert.equal(c.remoteRan,undefined);
});
test('rejects ambiguous and oversized payloads',()=>{
  const {c}=setup(); assert.throws(()=>c.parseCalendarHtml_(htmlFor(fixture())+htmlFor(fixture())),/ambiguous/);
  assert.throws(()=>c.parseCalendarHtml_('x'.repeat(1500001)),/large/);
});
test('uses Japanese calendar date at midnight and preserves the independent 06:00 game reset',()=>{
  const {c}=setup(); const a=c.calendarJst_('2026-10-19T14:59:00Z'), b=c.calendarJst_('2026-10-19T15:00:00Z'), d=c.calendarJst_('2026-10-19T21:00:00Z');
  assert.equal(a.date,'2026-10-19'); assert.equal(b.date,'2026-10-20'); assert.equal(b.hour,0); assert.equal(d.hour,6);
});
test('keeps all 24 actual hourly values, night labels and eight dated days',()=>{
  const {c}=setup(); const s=normalize(c); assert.equal(s.days.length,8); assert.equal(s.days[2].hours.length,24); assert.equal(s.types['3'].nightLabel,'月虹');
});
test('fails closed for incomplete hours, missing dates, duplicate days and unknown types',()=>{
  const {c}=setup();
  let d=fixture(); d.calendar[18].h.pop(); assert.throws(()=>normalize(c,d),/Incomplete/);
  d=fixture(); d.calendar=d.calendar.filter(x=>x.d!==20); assert.throws(()=>normalize(c,d),/missing/);
  d=fixture(); d.calendar.push(d.calendar[0]); assert.throws(()=>normalize(c,d),/duplicate/);
  d=fixture(); d.types['1'].cat='alien'; assert.throws(()=>normalize(c,d),/Unknown/);
  d=fixture(); d.calendar[18].h[0]=999; assert.throws(()=>normalize(c,d),/Incomplete/);
});
test('does not invent data across an unconfirmed year boundary or an invalid date',()=>{
  const {c}=setup(); const d=fixture(); d.calendar=Array.from({length:31},(_,i)=>({m:12,d:i+1,h:Array(24).fill(1)}));
  assert.equal(normalize(c,d,'2026-12-30').days.length,2);
  assert.throws(()=>normalize(c,d,'2027-01-01'),/year/); assert.throws(()=>normalize(c,d,'2026-02-30'),/date/);
});
test('disabled or unconfirmed source makes no external requests and publishes nothing',()=>{
  const s=setup(); assert.equal(s.c.calendarRefresh_().status,'source-not-enabled'); assert.equal(s.c.calendarPublic_(),null); assert.equal(s.requests.length,0);
  s.props.set('WEATHER_CALENDAR_CONFIG',JSON.stringify({enabled:true})); s.c.runCalendarWeatherScheduler(); assert.equal(s.requests.length,0);
});
test('initialization needs admin authorization and restores the disabled mode if the first source fetch fails',()=>{
  const s=setup();
  s.c.weatherCalendarPrivateDefaults_=()=>({enabled:true,permissionConfirmed:true,displayPolicy:'today-only',permissionReference:'test-only consent',calendarYear:2026,sourceUrl:'https://forecast.invalid/calendar'});
  s.c.ScriptApp.getProjectTriggers=()=>[{getHandlerFunction:()=>'runWeatherScheduler'}];
  assert.throws(()=>s.c.weatherCalendarAdmin_({action:'initializeWeatherCalendar',adminKey:'wrong'}),/unauthorized/);
  s.setResponse('blocked',403);
  assert.throws(()=>s.c.weatherCalendarAdmin_({action:'initializeWeatherCalendar',adminKey:'private-admin'}),/HTTP/);
  assert.equal(s.c.calendarConfigured_(),null);assert.equal(s.c.calendarPublic_(),null);assert.equal(s.requests.length,1);
});
test('fetches once and automatically publishes a fully validated snapshot without approval or Discord',()=>{
  const s=setup(); enable(s); s.setResponse(htmlFor(fixture())); const r=s.c.calendarRefresh_();
  assert.equal(s.requests.length,1); assert.equal(r.status,'updated');
  assert.throws(()=>s.c.weatherCalendarAdmin_({action:'getWeatherCalendarStatus',adminKey:'wrong'}),/unauthorized/);
  assert.equal(s.c.calendarPublic_().hours.length,16); assert.equal(s.c.calendarPublic_().hash,undefined);
  assert.equal(s.c.calendarPublic_().sourceUrl,undefined);assert.ok(!JSON.stringify(s.c.calendarPublic_()).includes('forecast.invalid'));
  assert.equal(s.c.calendarRefresh_().status,'cached');
});
test('HTTP, parse and write failures preserve the last approved snapshot',()=>{
  const s=setup(); enable(s); s.setResponse(htmlFor(fixture())); const r=s.c.calendarRefresh_();
  const before=s.props.get('WEATHER_CALENDAR_APPROVED');
  s.setResponse('down',503); assert.throws(()=>s.c.calendarRefresh_(true),/HTTP/);
  assert.equal(s.props.get('WEATHER_CALENDAR_APPROVED'),before);
  s.setResponse('<html>login</html>'); assert.throws(()=>s.c.calendarRefresh_(true),/missing/);
  assert.equal(s.props.get('WEATHER_CALENDAR_APPROVED'),before);
  s.setResponse(htmlFor(fixture())); s.failWrite('WEATHER_CALENDAR_APPROVED'); assert.throws(()=>s.c.calendarRefresh_(true),/write failed/);
  assert.equal(s.props.get('WEATHER_CALENDAR_APPROVED'),before);
});
test('successful scheduler collection is silent and does not contact the gift or private webhook',()=>{
  const s=setup(); enable(s); s.setResponse(htmlFor(fixture()));
  s.props.set('DISCORD_WEBHOOK_URL','https://friend.invalid'); s.props.set('WEATHER_CALENDAR_PRIVATE_WEBHOOK_URL','https://private.invalid');
  s.c.runCalendarWeatherScheduler(); s.c.runCalendarWeatherScheduler();
  assert.deepEqual(s.requests.map(x=>x.url),['https://forecast.invalid/calendar']);
});
test('archive failure keeps the last display snapshot and is not reported as a successful refresh',()=>{
  const s=setup();enable(s);s.setResponse(htmlFor(fixture()));s.c.calendarRefresh_();
  const before=s.props.get('WEATHER_CALENDAR_APPROVED');
  s.c.weatherHistoryCalendar_=()=>{throw Error('history write failed');};
  assert.throws(()=>s.c.calendarRefresh_(true),/history write failed/);assert.equal(s.props.get('WEATHER_CALENDAR_APPROVED'),before);
});
test('scheduler caps failed retries and never fetches outside the selected windows',()=>{
  const s=setup('2026-10-19T23:12:00Z'); enable(s); s.setResponse('down',503);
  s.c.runCalendarWeatherScheduler(); assert.equal(s.requests.length,1); assert.ok(s.props.has('WEATHER_CALENDAR_LAST_ERROR'));
  s.c.runCalendarWeatherScheduler(); assert.equal(s.requests.length,1);
  const late=setup('2026-10-20T01:00:00Z'); enable(late); late.c.runCalendarWeatherScheduler(); assert.equal(late.requests.length,0);
});
test('cache exhaustion warning is sent once to the dedicated private webhook, never to friends',()=>{
  const s=setup(); enable(s); s.setResponse('down',200);
  s.props.set('DISCORD_WEBHOOK_URL','https://friend.invalid');s.props.set('WEATHER_CALENDAR_PRIVATE_WEBHOOK_URL','https://private.invalid');
  s.c.runCalendarWeatherScheduler();s.c.runCalendarWeatherScheduler();
  assert.deepEqual(s.requests.map(x=>x.url),['https://forecast.invalid/calendar','https://private.invalid']);
  assert.equal(JSON.parse(s.requests[1].options.payload).allowed_mentions.parse.length,0);
});
const uiContext=vm.createContext({console,Date});
vm.runInContext(fs.readFileSync(new URL('../assets/weather-calendar-today-ui.js',import.meta.url),'utf8'),uiContext);
function publicSnapshot(s,date='2026-10-19') {return {version:2,timeZone:'Asia/Tokyo',checkedAt:s.checkedAt,date,hours:s.days.find(d=>d.date===date).hours.map((id,hour)=>({hour,category:s.types[id].category,label:(hour<6||hour>=18?s.types[id].nightLabel:'')||s.types[id].label}))};}
test('public display switches at Japanese midnight and hour boundaries with no data extrapolation',()=>{
  const {c}=setup();const data=fixture();data.calendar[18].h[23]=3;data.calendar[19].h[0]=2;const s=normalize(c,data);
  const ui=uiContext.HeartopiaCalendar;
  assert.equal(ui.current(publicSnapshot(s),'2026-10-19T14:59:59Z').label,'月虹');
  assert.equal(ui.current(publicSnapshot(s,'2026-10-20'),'2026-10-19T15:00:00Z').label,'雨');
  assert.equal(ui.current(publicSnapshot(s),'2026-11-01T00:00:00Z'),null);
  assert.equal(ui.publicHtml(publicSnapshot(s),'2026-11-01T00:00:00Z'),'');
});
test('public rendering escapes source labels and explicitly distinguishes forecasts from observations',()=>{
  const {c}=setup();const s=normalize(c);s.types['1'].label='<img src=x onerror=alert(1)>';
  const html=uiContext.HeartopiaCalendar.publicHtml(publicSnapshot(s),'2026-10-19T03:00:00Z');
  assert.ok(html.includes('&lt;img'));assert.ok(!html.includes('<img'));assert.ok(html.includes('時間別予報'));assert.ok(!html.includes('forecast.invalid'));assert.ok(html.includes('Weather forecast by TH.GL'));
});
test('public API exposes only current-hour and later values today, with required credit and no source table',()=>{
  const s=setup('2026-10-19T14:02:00Z');enable(s);s.setResponse(htmlFor(fixture()));s.c.calendarRefresh_();
  const p=s.c.calendarPublic_();assert.equal(p.date,'2026-10-19');assert.equal(p.hours.length,1);assert.equal(p.hours[0].hour,23);
  assert.equal(p.days,undefined);assert.equal(p.types,undefined);assert.equal(p.calendarYear,undefined);assert.equal(p.sourceUrl,undefined);
  assert.equal(p.credit.url,'https://heartopia.th.gl/forecast');
  const ui=uiContext.HeartopiaCalendar.publicHtml(p,'2026-10-19T14:02:00Z');assert.ok(ui.includes('翌日以降の時間別予報'));
  const points=uiContext.HeartopiaCalendar.rollingSlots(p,'2026-10-19T14:02:00Z');
  assert.equal(points.length,5);assert.ok(points.filter(x=>x.date!=='2026-10-19').every(x=>x.sampleHour===null));
});

test('today-only fallback rolls five times and uses only the current or future hours on the same date',()=>{
  const ui=uiContext.HeartopiaCalendar;
  const s={version:2,timeZone:'Asia/Tokyo',date:'2026-10-22',checkedAt:'2026-10-22T00:00:00Z',hours:Array.from({length:8},(_,i)=>({hour:16+i,category:i<2?'clear':'meteor',label:i<2?'晴れ':'流星群'}))};
  const points=ui.rollingSlots(s,'2026-10-22T07:38:00Z');
  assert.deepEqual(Array.from(points,x=>x.hour),[12,18,0,6,12]);
  assert.deepEqual(Array.from(points,x=>x.icon),['☀️','🌠','—','—','—']);
  assert.equal(points[0].current,true);assert.equal(points[0].sampleHour,16);
  assert.equal(points[2].date,'2026-10-23');assert.equal(points[2].sampleHour,null);
  assert.deepEqual(Array.from(ui.rollingSlots({...s,hours:s.hours.map(x=>({...x,category:'clear',label:'晴れ'}))},'2026-10-22T07:38:00Z'),x=>x.hour),[12,18,0,6,12],'equal forecasts must not collapse the five times');
});

test('midnight moves to the left and 06:00 advances one slot',()=>{
  const ui=uiContext.HeartopiaCalendar;
  const s={version:2,timeZone:'Asia/Tokyo',date:'2026-10-23',checkedAt:'2026-10-22T10:00:00Z',hours:Array.from({length:24},(_,hour)=>({hour,category:'clear',label:'晴れ'}))};
  const before=ui.rollingSlots(s,'2026-10-22T17:00:00Z');
  assert.deepEqual(Array.from(before,x=>x.hour),[0,6,12,18,0]);
  assert.equal(before[0].date,'2026-10-23');assert.equal(before[0].current,true);assert.equal(before[0].icon,'🌙');assert.equal(before[1].icon,'☀️');
  assert.equal(before[4].sampleHour,null);
  const after=ui.rollingSlots(s,'2026-10-22T21:00:00Z');
  assert.equal(after[0].date,'2026-10-23');assert.equal(after[0].current,true);assert.equal(after[4].date,'2026-10-24');assert.equal(after[4].sampleHour,null);
});


// Mock forecast snapshots: these exercise the proposed display policy, not the
// accuracy of either provider versus an unobserved in-game weather event.
const precipitationNow='2026-12-26T07:30:00Z'; // 16:30 JST
function precipitationFixtures(primary='snow',comparison='rain'){
  const start=Date.parse('2026-12-26T12:00:00Z');
  const names={rain:'雨',snow:'雪',clear:'晴れ',meteor:'流星'};
  const five={version:2,timeZone:'Asia/Tokyo',checkedAt:'2026-12-26T01:00:00Z',slots:Array.from({length:5},(_,i)=>{
    const p=new Date(start+i*6*3600000);return {date:p.toISOString().slice(0,10),hour:p.getUTCHours(),category:primary,label:names[primary]};
  })};
  const hourly={version:2,timeZone:'Asia/Tokyo',date:'2026-12-26',checkedAt:'2026-12-26T06:00:00Z',hours:Array.from({length:8},(_,i)=>({hour:16+i,category:comparison,label:names[comparison]}))};
  return {five,hourly};
}
test('rain vs snow: correct today-only and preserve future slots and stored source data',()=>{
  const ui=uiContext.HeartopiaCalendar;
  for(const [a,b] of [['snow','rain'],['rain','snow']]){
    const {five,hourly}=precipitationFixtures(a,b),before=JSON.stringify({five,hourly});
    const rows=ui.rollingSlots(five,precipitationNow,hourly),corrected=b==='rain'?'雨':'雪',original=a==='rain'?'雨':'雪';
    assert.deepEqual(Array.from(rows,x=>x.label),[corrected,corrected,original,original,original]);
    assert.equal(rows[0].source,'thgl-today'); assert.equal(rows[2].source,undefined);
    assert.equal(JSON.stringify({five,hourly}),before);
    assert.ok(ui.publicHtml(five,precipitationNow,true,hourly).includes('TH.GLの当日時間別予報と照合 '+corrected));
  }
});
test('rain vs snow: fail safely for stale/future, wrong-date, partial, mixed, absent or invalid comparison',()=>{
  const ui=uiContext.HeartopiaCalendar,{five,hourly}=precipitationFixtures();
  const mixed={...hourly,hours:hourly.hours.map(h=>h.hour===17||h.hour===19?{...h,category:'snow',label:'雪'}:h)};
  const partial={...hourly,hours:hourly.hours.slice(1,-1)};
  for(const h of [null,{...hourly,date:'2026-12-25'},{...hourly,checkedAt:'2026-12-25T00:00:00Z'},{...hourly,checkedAt:'2026-12-26T08:00:00Z'},mixed,partial,{...hourly,timeZone:'UTC'}]){
    const rows=ui.rollingSlots(five,precipitationNow,h);assert.ok(rows.every(r=>r.label==='雪'&&r.source===undefined));
  }
});
test('rain vs snow: do not alter clear, meteor, or already matching precipitation',()=>{
  const ui=uiContext.HeartopiaCalendar;
  for(const [a,b,label] of [['clear','rain','晴れ'],['meteor','snow','流星'],['rain','rain','雨'],['snow','clear','雪']]){
    const {five,hourly}=precipitationFixtures(a,b);assert.ok(ui.rollingSlots(five,precipitationNow,hourly).every(r=>r.label===label&&r.source===undefined));
  }
});
test('rain vs snow: real UI state uses both public projections, without posting or changing either cache',async()=>{
  const {five,hourly}=precipitationFixtures();
  class MockDate extends Date{constructor(...args){super(...(args.length?args:[precipitationNow]));}}
  const cache=new Map(),calls=[];
  const ctx=vm.createContext({Date:MockDate,URL,localStorage:{getItem:k=>cache.get(k)||null,setItem:(k,v)=>cache.set(k,v),removeItem:k=>cache.delete(k)},document:{hidden:false,addEventListener(){}},setInterval:()=>0,fetch:async(url,opts)=>{calls.push({url:String(url),opts});return {ok:true,json:async()=>({ok:true,enabled:true,calendar:hourly,fiveSlots:five})};}});
  vm.runInContext(fs.readFileSync(new URL('../assets/weather-calendar-today-ui.js',import.meta.url),'utf8'),ctx);
  const ui=ctx.HeartopiaCalendar;let loaded;const done=new Promise(r=>{loaded=r;});let count=0;
  ui.start({apiUrl:'https://example.invalid/api',onChange(){if(++count===2)loaded();}});await done;
  const html=ui.slotsHtml(new MockDate());assert.ok(html.includes('TH.GLの当日時間別予報と照合 雨'));assert.ok(html.includes('weatherLineLabel">雨'));assert.ok(html.includes('weatherLineLabel">雪'));
  assert.equal(calls.length,1);assert.match(calls[0].url,/action=getWeatherCalendar&fiveSlots=rolling/);assert.equal(calls[0].opts.method,undefined);
  assert.deepEqual(JSON.parse(cache.get('heartopiaWeatherFive:v2')),five);assert.deepEqual(JSON.parse(cache.get('heartopiaWeatherToday:v2')),hourly);
});

function annualGlFixture(){
  const data=fixture();
  data.phases={};
  data.calendar=Array.from({length:366},(_,i)=>{
    const d=new Date(Date.UTC(2028,0,1+i));
    return {m:d.getUTCMonth()+1,d:d.getUTCDate(),h:Array(24).fill(1)};
  });
  data.calendar[0].h.fill(2,6,12);
  return data;
}
function enableGl(s){
  enable(s);
  const config=JSON.parse(s.props.get('WEATHER_CALENDAR_CONFIG'));
  config.sourceUrl='https://heartopia.th.gl/ja/forecast';
  s.props.set('WEATHER_CALENDAR_CONFIG',JSON.stringify(config));
}
test('TH.GL yearless 366-day live schema updates Jan 1 using old approved configuration, and public data stays today-only',()=>{
  const s=setup('2026-12-31T23:04:00Z');enableGl(s);s.setResponse(htmlFor(annualGlFixture()));
  s.props.set('WEATHER_CALENDAR_LAST_ERROR',JSON.stringify({status:'refresh-failed'}));
  s.props.set('WEATHER_CALENDAR_FAILURE_NOTIFIED','1');
  s.props.set('DISCORD_WEBHOOK_URL','https://friend.invalid');
  s.props.set('WEATHER_CALENDAR_PRIVATE_WEBHOOK_URL','https://private.invalid');
  s.c.runCalendarWeatherScheduler();
  const a=JSON.parse(s.props.get('WEATHER_CALENDAR_APPROVED'));
  assert.equal(a.calendarYear,2027);assert.equal(a.days[0].date,'2027-01-01');assert.equal(a.days.at(-1).date,'2027-01-08');
  assert.equal(s.c.calendarConfigured_().calendarYear,2026);
  assert.equal(s.props.has('WEATHER_CALENDAR_LAST_ERROR'),false);
  assert.equal(s.props.has('WEATHER_CALENDAR_FAILURE_NOTIFIED'),false);
  const p=s.c.calendarPublic_();
  assert.equal(p.date,'2027-01-01');assert.equal(p.hours[0].hour,8);assert.equal(p.hours[0].category,'rain');
  assert.equal(p.hours.length,16);assert.equal(p.days,undefined);assert.equal(p.types,undefined);assert.equal(p.sourceUrl,undefined);
  assert.equal(p.credit.url,'https://heartopia.th.gl/forecast');
  assert.equal(s.requests.length,1);assert.equal(s.requests[0].url,'https://heartopia.th.gl/ja/forecast');
});
test('TH.GL annual template crosses December/January and covers a leap day without changing configured year',()=>{
  for(const [time,date,last] of [
    ['2027-12-31T01:00:00Z','2027-12-31','2028-01-07'],
    ['2027-12-31T16:00:00Z','2027-12-31','2028-01-07'],
    ['2028-02-28T23:00:00Z','2028-02-29','2028-03-07']
  ]){
    const s=setup(time);enableGl(s);s.setResponse(htmlFor(annualGlFixture()));assert.equal(s.c.calendarRefresh_().status,'updated');
    const a=JSON.parse(s.props.get('WEATHER_CALENDAR_APPROVED'));assert.equal(a.days[0].date,date);assert.equal(a.days.at(-1).date,last);
    assert.equal(s.c.calendarPublic_().date,s.c.calendarJst_(time).date);
  }
});
test('TH.GL annual projection refuses incomplete, duplicate, unknown or explicitly dated data and non-TH.GL URLs',()=>{
  const s=setup('2026-12-31T23:04:00Z');enableGl(s);s.setResponse(htmlFor(annualGlFixture()));s.c.calendarRefresh_();
  const saved=s.props.get('WEATHER_CALENDAR_APPROVED');
  for(const edit of [
    d=>{d.calendar.pop();}, d=>{d.calendar[0]=d.calendar[1];}, d=>{d.calendar[0].h[0]=999;},
    d=>{d.year=2026;}, d=>{d.calendar[0].year=2026;}, d=>{delete d.phases;}
  ]){
    const data=annualGlFixture();edit(data);s.setResponse(htmlFor(data));
    assert.throws(()=>s.c.calendarRefresh_(true));assert.equal(s.props.get('WEATHER_CALENDAR_APPROVED'),saved);
  }
  const foreign=setup('2026-12-31T23:04:00Z');enable(foreign);foreign.setResponse(htmlFor(annualGlFixture()));
  assert.throws(()=>foreign.c.calendarRefresh_(),/year/);
});
test('TH.GL midnight cache with yesterday only must not block new year refresh',()=>{
  const s=setup('2026-12-31T15:04:00Z');enableGl(s);
  const old=JSON.parse(JSON.stringify(s.c.normalizeCalendar_(annualGlFixture(),'2026-12-31',2026,'2026-12-31T14:55:00Z')));
  s.props.set('WEATHER_CALENDAR_APPROVED',JSON.stringify(old));
  assert.equal(s.c.calendarPublic_(),null);
  s.setResponse(htmlFor(annualGlFixture()));assert.equal(s.c.calendarRefresh_().status,'updated');
  assert.equal(s.c.calendarPublic_().date,'2027-01-01');assert.equal(s.c.calendarPublic_().hours.length,24);
});

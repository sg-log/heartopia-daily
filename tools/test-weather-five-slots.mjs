import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const root=new URL('../',import.meta.url);
function fixture(){
  const p={y:2026,wd:{101:'Sunny',102:'Cloudy',107:'Meteor Shower',202:'Light Rain',301:'Rainbow'},wnt:{101:'Clear',102:'Cloudy',107:'Meteor Shower',202:'Light Rain',301:'Moon Rainbow'},cal:[]};
  for(let i=0;i<366;i++){const d=new Date(Date.UTC(2028,0,1+i));p.cal.push([d.getUTCMonth()+1,d.getUTCDate(),[1,1,1,1],Array(24).fill(101)]);}
  const a=p.cal.find(r=>r[0]===10&&r[1]===22);a[3].fill(107,18);a[3][7]=102;a[3][14]=102;
  const b=p.cal.find(r=>r[0]===10&&r[1]===23);b[2]=[1,2,3,1];b[3].fill(202,6,12);b[3].fill(301,12,18);
  return p;
}
const html=p=>'<script>globalThis.remoteRan=true</script><script type="application/json" id="cp">'+JSON.stringify(p)+'</script>';
function setup(){
  let time='2026-10-22T11:49:00Z',body=html(fixture()),status=200,failHistory=false;
  const props=new Map(),requests=[],history=[];
  class Clock extends Date{constructor(...args){super(...(args.length?args:[time]));}static now(){return Date.parse(time);}}
  const c=vm.createContext({Date:Clock,console,JSON,PropertiesService:{getScriptProperties:()=>({getProperty:k=>props.get(k)||null,setProperty:(k,v)=>props.set(k,String(v)),deleteProperty:k=>props.delete(k)})},
    Utilities:{newBlob:s=>({getBytes:()=>Buffer.from(s)})},UrlFetchApp:{fetch(url,options){requests.push({url,options});return {getResponseCode:()=>status,getContentText:()=>body};}},
    weatherHistoryAppend_:events=>{if(failHistory)throw Error('history unavailable');history.push(...events);return {added:events.length};},
    LockService:{getScriptLock:()=>({tryLock:()=>true,releaseLock(){}})},withScriptLock_:fn=>fn(),requireKey_:(a,b)=>{if(a!==b)throw Error('unauthorized');},adminKey_:()=>'secret',json_:v=>v});
  vm.runInContext(fs.readFileSync(new URL('apps-script/weather-calendar.gs',root),'utf8')+'\n'+fs.readFileSync(new URL('apps-script/weather-five-slots.gs',root),'utf8'),c);
  return {c,props,requests,history,now:v=>{time=v;},response:(p,code=200)=>{body=typeof p==='string'?p:html(p);status=code;},failHistory:()=>{failHistory=true;},enable:()=>props.set('WEATHER_FIVE_CONFIG',JSON.stringify({enabled:true,calendarYear:2026,sourceUrl:'https://source.invalid/calendar'}))};
}
const plain=v=>JSON.parse(JSON.stringify(v));
test('extracts game six-hour summaries, preserving meteor events and avoiding hourly cloud substitutions',()=>{
  const s=setup(),p=s.c.fiveParse_(html(fixture()),'2026-10-22',2026,'2026-10-22T11:00:00Z');
  assert.deepEqual(plain(s.c.fivePoints_(p,'2026-10-22T11:49:00Z')).map(x=>x.category),['clear','clear','meteor','clear','rain']);
  assert.equal(s.c.remoteRan,undefined);assert.equal(p.days.length,8);
});

test('yearless source requires its unique calendar year heading and preserves dated forecasts',()=>{
  const s=setup(),p=fixture();delete p.y;
  const heading='<b id="yr" aria-live="polite" data-astro-cid-example>2026</b>';
  const parse=page=>s.c.fiveParse_(page,'2026-10-22',2026,'2026-10-22T11:00:00Z');
  assert.deepEqual(plain(parse(heading+html(p))),plain(parse(html(fixture()))));
  for(const prefix of ['', '<p>2026</p>', '<b id="annual-year">2026</b>', '<b data-id="yr">2026</b>',
    '<b id="yr">2027</b>', '<b id="yr">2026 extra</b>', heading+heading]){
    assert.throws(()=>parse(prefix+html(p)),/year/);
  }
  for(const y of [2027,null,'2026']){
    assert.throws(()=>parse(heading+html({...p,y})),/year/,'a heading cannot override an explicit invalid year');
  }
  p.cal[0][3].pop();assert.throws(()=>parse(heading+html(p)),/Incomplete/);
});

test('yearless refresh recovers automatic updates while invalid headings preserve the saved cache',()=>{
  const s=setup();s.enable();
  const p=fixture();delete p.y;
  s.response('<b id="yr">2026</b>'+html(p));
  assert.equal(s.c.fiveRefresh_().status,'updated');
  const before=s.props.get('WEATHER_FIVE_CACHE');
  s.now('2026-10-22T13:00:00Z');s.response('<p>2026</p>'+html(p));
  assert.throws(()=>s.c.fiveRefresh_(),/year/);
  assert.equal(s.props.get('WEATHER_FIVE_CACHE'),before);
  s.response('<b id="yr">2026</b>'+html(p));
  assert.equal(s.c.fiveRefresh_().status,'updated');
  assert.notEqual(s.props.get('WEATHER_FIVE_CACHE'),before);
});
test('five complete facts stay available in the morning, late evening and after midnight until the 06:00 reset',()=>{
  const s=setup();s.enable();s.c.fiveRefresh_();
  for(const time of ['2026-10-22T00:01:00Z','2026-10-22T14:59:00Z','2026-10-22T15:01:00Z','2026-10-22T20:59:00Z']){
    s.now(time);const p=s.c.fivePublic_();assert.equal(p.gameDate,'2026-10-22');assert.equal(p.slots.length,5);assert.deepEqual(plain(p.slots).map(x=>x.hour),[6,12,18,0,6]);
  }
  s.now('2026-10-22T21:00:00Z');assert.equal(s.c.fivePublic_().gameDate,'2026-10-23');assert.equal(s.c.fivePublic_().slots[0].category,'rain');assert.equal(s.requests.length,1,'projecting a new game day uses the private cache');
});
test('public response exposes exactly five facts and credit, no annual table, private URLs, histories or raw IDs',()=>{
  const s=setup();s.enable();s.c.fiveRefresh_();const p=plain(s.c.fivePublic_());
  assert.deepEqual(Object.keys(p).sort(),['checkedAt','credit','gameDate','slots','timeZone','version']);assert.equal(p.slots.length,5);
  assert.ok(!JSON.stringify(p).includes('source.invalid'));assert.equal(p.days,undefined);assert.equal(p.types,undefined);
  assert.equal(s.history.length,8);assert.equal(s.history[0].kind,'five-slot-forecast');assert.equal(s.history[0].payload.recordType,'forecast');
});
test('public API opts into rolling slots while preserving the default and TH.GL projection',()=>{
  const s=setup();s.enable();s.c.fiveRefresh_();
  vm.runInContext(fs.readFileSync(new URL('apps-script/weather-api.gs',root),'utf8'),s.c);
  s.c.json_=v=>plain(v);
  const calendar={date:'2026-10-22',hours:[{hour:22,category:'clear'}]};
  s.c.calendarPublic_=()=>calendar;
  const get=fiveSlots=>s.c.doGet({parameter:{action:'getWeatherCalendar',fiveSlots}});
  const old=get();
  assert.equal(old.fiveSlots.version,1);
  assert.deepEqual(old.fiveSlots.slots.map(p=>p.hour),[6,12,18,0,6]);
  const late=get('rolling');
  assert.deepEqual(late.calendar,old.calendar);
  assert.deepEqual(Object.keys(late.fiveSlots).sort(),['checkedAt','credit','slots','timeZone','version']);
  assert.equal(late.fiveSlots.version,2);
  assert.deepEqual(late.fiveSlots.slots.map(p=>[p.date,p.hour,p.category]),[
    ['2026-10-22',18,'meteor'],['2026-10-23',0,'clear'],['2026-10-23',6,'rain'],
    ['2026-10-23',12,'rainbow'],['2026-10-23',18,'clear']
  ]);
  for(const [time,hours] of [
    ['2026-10-22T14:59:59Z',[18,0,6,12,18]],
    ['2026-10-22T15:00:00Z',[0,6,12,18,0]],
    ['2026-10-22T21:00:00Z',[6,12,18,0,6]],
    ['2026-10-23T03:00:00Z',[12,18,0,6,12]],
    ['2026-10-23T09:00:00Z',[18,0,6,12,18]]
  ]){
    s.now(time);
    assert.deepEqual(get('rolling').fiveSlots.slots.map(p=>p.hour),hours);
  }
  assert.equal(s.requests.length,1,'public reads only use the private cache');
});
test('rolling projection preserves known facts and dates missing positions across an unconfirmed year',()=>{
  const s=setup();s.enable();
  const cache=plain(s.c.fiveParse_(html(fixture()),'2026-12-31',2026,'2026-12-31T00:00:00Z'));
  cache.days[0].slots[3]='toString';
  cache.days.push({date:'2027-01-01',slots:['rain','rain','rain','rain']});
  s.props.set('WEATHER_FIVE_CACHE',JSON.stringify(cache));
  s.now('2026-12-31T07:00:00Z');
  const slots=plain(s.c.fivePublic_(true).slots);
  assert.deepEqual(slots,[
    {date:'2026-12-31',hour:12,category:'clear',label:'晴れ'},
    {date:'2026-12-31',hour:18},
    {date:'2027-01-01',hour:0},
    {date:'2027-01-01',hour:6},
    {date:'2027-01-01',hour:12}
  ]);
  assert.equal(s.requests.length,0);
});
test('rejects duplicate JSON, incomplete days, unknown IDs, partial events and unconfirmed years',()=>{
  const s=setup(),parse=p=>s.c.fiveParse_(typeof p==='string'?p:html(p),'2026-10-22',2026,'2026-10-22T00:00:00Z');
  assert.throws(()=>parse(html(fixture())+html(fixture())),/ambiguous/);
  let p=fixture();p.cal[0][3].pop();assert.throws(()=>parse(p),/Incomplete/);
  p=fixture();p.cal[0]=p.cal[1];assert.throws(()=>parse(p),/duplicate/);
  p=fixture();p.wd[999]='Unknown';p.wnt[999]='Unknown';p.cal[0][3][0]=999;assert.throws(()=>parse(p),/Incomplete/);
  p=fixture();p.cal.find(r=>r[0]===10&&r[1]===22)[3][19]=101;assert.throws(()=>parse(p),/Ambiguous/);
  p=fixture();p.y=2027;assert.throws(()=>parse(p),/year/);
  assert.throws(()=>s.c.fiveParse_(html(fixture()),'2027-01-01',2026,'2026-10-22T00:00:00Z'),/year/);
});
test('does not reuse annual data for January of an unverified year',()=>{
  const s=setup();s.enable();s.now('2026-12-31T00:00:00Z');assert.throws(()=>s.c.fiveRefresh_(),/cover/);assert.equal(s.c.fivePublic_(),null);
});
test('HTTP, parsing and private history failures preserve all previously saved weather',()=>{
  const s=setup();s.enable();s.c.fiveRefresh_();const before=s.props.get('WEATHER_FIVE_CACHE');s.now('2026-10-23T00:00:00Z');
  s.response('down',503);assert.throws(()=>s.c.fiveRefresh_(),/HTTP/);assert.equal(s.props.get('WEATHER_FIVE_CACHE'),before);
  s.response('<html>login</html>');assert.throws(()=>s.c.fiveRefresh_(),/missing/);assert.equal(s.props.get('WEATHER_FIVE_CACHE'),before);
  s.response(fixture());s.failHistory();assert.throws(()=>s.c.fiveRefresh_(),/history/);assert.equal(s.props.get('WEATHER_FIVE_CACHE'),before);assert.equal(s.c.fivePublic_().slots.length,5);
});
test('disabled source is silent and setup is authenticated with configuration rollback on failure',()=>{
  const s=setup();assert.equal(s.c.fivePublic_(),null);s.c.runFiveWeatherScheduler();assert.equal(s.requests.length,0);
  assert.throws(()=>s.c.fiveAdmin_({action:'initializeWeatherFiveSlots',adminKey:'bad'}),/unauthorized/);
  s.c.weatherFivePrivateDefaults_=()=>({enabled:true,calendarYear:2026,sourceUrl:'https://source.invalid/calendar'});s.response('no',403);
  assert.throws(()=>s.c.fiveAdmin_({action:'initializeWeatherFiveSlots',adminKey:'secret'}),/HTTP/);assert.equal(s.c.fiveConfigured_(),null);
});
test('cross-check compares independent six-hour facts, fails on disagreement and keeps a good cache',()=>{
  const s=setup();s.enable();s.c.fiveRefresh_();const before=s.props.get('WEATHER_FIVE_CACHE');s.now('2026-10-22T13:00:00Z');
  s.props.set('WEATHER_CALENDAR_APPROVED',JSON.stringify({checkedAt:'2026-10-22T10:00:00Z',types:{1:{category:'clear'},2:{category:'meteor'},3:{category:'rain'},4:{category:'cloud'}},days:[{date:'2026-10-22',hours:Array(18).fill(1).concat(Array(6).fill(2))},{date:'2026-10-23',hours:Array(6).fill(1).concat(Array(6).fill(3),Array(12).fill(1))}]}));
  assert.equal(s.c.fiveRefresh_().compared,5);assert.equal(JSON.parse(s.props.get('WEATHER_FIVE_COMPARISON')).status,'matched');
  const last=s.props.get('WEATHER_FIVE_CACHE');s.now('2026-10-22T14:10:00Z');const saved=JSON.parse(s.props.get('WEATHER_CALENDAR_APPROVED'));saved.days[0].hours.fill(3,18);s.props.set('WEATHER_CALENDAR_APPROVED',JSON.stringify(saved));
  assert.throws(()=>s.c.fiveRefresh_(),/differs/);assert.equal(s.props.get('WEATHER_FIVE_CACHE'),last);assert.equal(JSON.parse(s.props.get('WEATHER_FIVE_COMPARISON')).status,'mismatch');assert.ok(before);
});
test('scheduler fetches at 08 and 19 JST once each, with one bounded failure retry and no friend notification',()=>{
  const s=setup();s.enable();s.props.set('DISCORD_WEBHOOK_URL','https://friend.invalid');
  s.now('2026-10-21T21:00:00Z');s.c.runFiveWeatherScheduler();assert.equal(s.requests.length,0);
  s.now('2026-10-21T23:02:00Z');s.c.runFiveWeatherScheduler();s.c.runFiveWeatherScheduler();assert.equal(s.requests.length,1);
  s.now('2026-10-22T10:02:00Z');s.response('down',503);s.c.runFiveWeatherScheduler();s.c.runFiveWeatherScheduler();assert.equal(s.requests.length,2);
  s.now('2026-10-22T10:12:00Z');s.response(fixture());s.c.runFiveWeatherScheduler();s.c.runFiveWeatherScheduler();assert.equal(s.requests.length,3);
  assert.ok(s.requests.every(r=>r.url==='https://source.invalid/calendar'));
});

test('existing heartbeat refreshes the comparison source first and runs the five-slot source independently on failure',()=>{
  const calls=[],c=vm.createContext({fiveConfigured_:()=>true,runCalendarWeatherScheduler:()=>calls.push('comparison'),runFiveWeatherScheduler:()=>calls.push('five')});
  vm.runInContext(fs.readFileSync(new URL('apps-script/weather-scheduler.gs',root),'utf8'),c);
  c.runWeatherScheduler();assert.deepEqual(calls,['comparison','five']);
  calls.length=0;c.runCalendarWeatherScheduler=()=>{calls.push('failed comparison');throw Error('source unavailable');};
  assert.throws(()=>c.runWeatherScheduler(),/unavailable/);assert.deepEqual(calls,['failed comparison','five']);
});

function weatherCheck(evening,midnight,morning){
  const s=setup();s.enable();
  s.props.set('WEATHER_CALENDAR_PRIVATE_WEBHOOK_URL','https://private.invalid');
  s.props.set('DISCORD_WEBHOOK_URL','https://friend.invalid');
  s.calendar=(ev,night,am)=>s.props.set('WEATHER_CALENDAR_APPROVED',JSON.stringify({
    checkedAt:'2026-10-22T09:00:00Z',types:{1:{category:'clear'},2:{category:ev},3:{category:night},4:{category:am}},
    days:[{date:'2026-10-22',hours:Array(18).fill(1).concat(Array(6).fill(2))},
          {date:'2026-10-23',hours:Array(6).fill(3).concat(Array(6).fill(4),Array(12).fill(1))}]
  }));
  s.calendar(evening,midnight,morning);
  s.run=time=>{s.now('2026-10-22T'+time+':00Z');s.c.runFiveWeatherScheduler();};
  s.posts=()=>s.requests.filter(r=>r.options.method==='post').map(r=>{
    assert.equal(r.url,'https://private.invalid');return JSON.parse(r.options.payload);
  });
  return s;
}

test('Tidebell rain against snow and snow against rain update the cache without alerts',()=>{
  for(const [primary,other] of [['rain','snow'],['snow','rain']]){
    const s=weatherCheck('meteor','clear',other);
    if(primary==='snow'){
      const p=fixture();p.wd[211]=p.wnt[211]='Light Snow';
      p.cal.find(r=>r[0]===10&&r[1]===23)[3].fill(211,6,12);s.response(p);
    }
    s.run('10:02');
    const comparison=JSON.parse(s.props.get('WEATHER_FIVE_COMPARISON'));
    assert.equal(comparison.compared,5);assert.equal(comparison.status,'matched');
    assert.equal(s.c.fivePublic_().slots[4].category,primary);
    assert.equal(s.history[1].payload.slots[1],primary);
    assert.deepEqual(s.posts(),[]);
  }
});

test('private alert lists only real differences across midnight, with both labels and no duplicate on retry',()=>{
  const s=weatherCheck('clear','rainbow','snow');
  s.now('2026-10-22T07:00:00Z');s.props.delete('WEATHER_CALENDAR_APPROVED');s.c.fiveRefresh_();
  const last=s.props.get('WEATHER_FIVE_CACHE');
  s.calendar('clear','rainbow','snow');s.run('10:02');s.run('10:12');
  assert.equal(s.props.get('WEATHER_FIVE_CACHE'),last);
  assert.equal(s.posts().length,1);
  const [post]=s.posts();
  assert.deepEqual(post.allowed_mentions,{parse:[]});
  assert.match(post.content,/日本時間/);
  assert.match(post.content,/2026-10-22 18:00.*Tidebell「流星」.*TH.GL「晴れ」/);
  assert.match(post.content,/2026-10-23 00:00.*Tidebell「晴れ」.*TH.GL「虹」/);
  assert.doesNotMatch(post.content,/06:00|雪|undefined/);
});

test('a changed discrepancy gets its own alert and recovery clears the marker',()=>{
  const s=weatherCheck('clear','clear','snow');s.run('10:02');
  s.calendar('rainbow','clear','snow');s.run('10:12');
  assert.equal(s.posts().length,2);assert.match(s.posts()[1].content,/TH.GL「虹」/);
  s.now('2026-10-22T23:01:00Z');s.props.delete('WEATHER_CALENDAR_APPROVED');s.c.runFiveWeatherScheduler();
  assert.equal(s.props.has('WEATHER_FIVE_FAILURE_NOTIFIED'),false);
});

test('failed delivery retries and a later parse error never repeats stale forecast values',()=>{
  const s=weatherCheck('clear','clear','rain');
  const fetch=s.c.UrlFetchApp.fetch;let fail=true;
  s.c.UrlFetchApp.fetch=(url,opts)=>{
    const response=fetch(url,opts);
    if(opts.method==='post'&&fail){fail=false;return {getResponseCode:()=>429};}
    return response;
  };
  s.run('10:02');assert.equal(s.props.has('WEATHER_FIVE_FAILURE_NOTIFIED'),false);
  s.run('10:12');assert.equal(s.posts().length,2);assert.equal(s.posts()[0].content,s.posts()[1].content);
  s.response('no data');s.now('2026-10-22T23:01:00Z');s.c.runFiveWeatherScheduler();
  assert.equal(s.posts().length,3);assert.doesNotMatch(s.posts()[2].content,/Tidebell|TH.GL/);
});

const repeating=p=>'<p>The same calendar repeats every year.</p>'+html(p);

test('year-end 08 JST refresh and rolling display recover Jan 1 00/06/12 with explicit source recurrence',()=>{
  const s=setup();s.enable();s.now('2026-12-30T23:04:00Z');
  const p=fixture();p.cal.find(r=>r[0]===1&&r[1]===1)[2]=[1,2,3,1];
  p.cal.find(r=>r[0]===1&&r[1]===1)[3].fill(107,0,6);
  s.response(repeating(p));s.c.runFiveWeatherScheduler();
  assert.equal(s.props.has('WEATHER_FIVE_LAST_ERROR'),false);
  const cache=JSON.parse(s.props.get('WEATHER_FIVE_CACHE'));
  assert.equal(cache.calendarYear,2026);assert.equal(cache.recurrenceConfirmed,true);
  assert.equal(cache.days.length,8);assert.equal(cache.days.at(-1).date,'2027-01-07');
  s.now('2026-12-31T06:52:00Z');
  assert.deepEqual(plain(s.c.fivePublic_(true).slots).map(x=>[x.date,x.hour,x.category]),[
    ['2026-12-31',12,'clear'],['2026-12-31',18,'clear'],['2027-01-01',0,'meteor'],['2027-01-01',6,'rain'],['2027-01-01',12,'rainbow']
  ]);
  assert.equal(s.history.length,8);
});

test('after midnight before 06 JST accepts the next-year source only with explicit recurrence',()=>{
  const s=setup();s.enable();s.now('2026-12-31T18:00:00Z');
  const p={...fixture(),y:2027};
  s.response(p);assert.throws(()=>s.c.fiveRefresh_(),/year/);
  s.response(repeating(p));assert.equal(s.c.fiveRefresh_().status,'updated');
  assert.equal(s.c.fivePublic_().gameDate,'2026-12-31');
  assert.equal(s.c.fivePublic_(true).slots[0].date,'2027-01-01');
});

test('2027 and later years refresh without editing legacy configuration; stale year fails closed',()=>{
  const s=setup();s.enable();s.now('2026-12-31T23:04:00Z');
  s.response(repeating(fixture()));assert.throws(()=>s.c.fiveRefresh_(),/year/);
  s.response({...fixture(),y:2027});assert.equal(s.c.fiveRefresh_().status,'updated');
  assert.equal(s.c.fivePublic_().gameDate,'2027-01-01');
  assert.ok(plain(s.c.fivePublic_(true).slots).every(x=>x.category));
  assert.equal(JSON.parse(s.props.get('WEATHER_FIVE_CONFIG')).calendarYear,2026);
  s.now('2028-02-28T23:04:00Z');s.response({...fixture(),y:2028});
  assert.equal(s.c.fiveRefresh_().status,'updated');
  assert.equal(s.c.fivePublic_().gameDate,'2028-02-29');
  const before=s.props.get('WEATHER_FIVE_CACHE');
  s.now('2028-02-29T10:00:00Z');s.response(repeating({...fixture(),y:2027}));
  assert.throws(()=>s.c.fiveRefresh_(),/year/);assert.equal(s.props.get('WEATHER_FIVE_CACHE'),before);
});

test('inconsistent year or recurrence only in a script cannot authorize next-year data',()=>{
  const s=setup();s.enable();s.now('2026-12-30T23:04:00Z');
  s.response('<b id="yr">2027</b>'+repeating(fixture()));assert.throws(()=>s.c.fiveRefresh_(),/year/);
  s.response('<script>const x="same calendar repeats every year";</script>'+html(fixture()));
  assert.throws(()=>s.c.fiveRefresh_(),/cover/);
  assert.equal(s.props.has('WEATHER_FIVE_CACHE'),false);
});

test('fresh but truncated legacy cache cannot suppress a year-end recovery',()=>{
  const s=setup();s.enable();s.now('2026-12-30T23:04:00Z');
  const legacy=s.c.fiveParse_(html(fixture()),'2026-12-31',2026,'2026-12-30T23:00:00Z');
  s.props.set('WEATHER_FIVE_CACHE',JSON.stringify(legacy));s.response(repeating(fixture()));
  assert.equal(s.c.fiveRefresh_().status,'updated');
  assert.ok(plain(s.c.fivePublic_(true).slots).every(x=>x.category));
});

test('the static yearless Tidebell heading remains 2026 on Jan 1 but fresh annual facts are correctly dated 2027+',()=>{
  const s=setup();s.enable();
  const p=fixture();delete p.y;
  const page='<b id="yr">2026</b>'+repeating(p);
  for(const [time,gameYear,gameDate] of [
    ['2026-12-31T23:04:00Z',2027,'2027-01-01'],
    ['2027-12-31T23:04:00Z',2028,'2028-01-01'],
    ['2028-02-28T23:04:00Z',2028,'2028-02-29'],
    ['2030-12-31T23:04:00Z',2031,'2031-01-01']
  ]){
    s.now(time);s.response(page);s.c.runFiveWeatherScheduler();
    const a=JSON.parse(s.props.get('WEATHER_FIVE_CACHE'));
    assert.equal(a.calendarYear,gameYear);assert.equal(a.sourceYear,2026);
    assert.equal(s.c.fivePublic_().gameDate,gameDate);
    assert.ok(plain(s.c.fivePublic_(true).slots).every(x=>x.category));
    assert.equal(s.props.has('WEATHER_FIVE_LAST_ERROR'),false);
  }
});
test('static old heading without annual recurrence, missing/invalid heading, future heading, or explicit stale year fails closed',()=>{
  const s=setup();s.enable();s.now('2027-01-01T04:00:00Z');
  const p=fixture();delete p.y;
  const valid='<b id="yr">2026</b>'+repeating(p);s.response(valid);s.c.fiveRefresh_();
  const saved=s.props.get('WEATHER_FIVE_CACHE');s.now('2027-01-01T10:00:00Z');
  for(const invalid of [
    '<b id="yr">2026</b>'+html(p),
    repeating(p),
    '<b id="yr">2030</b>'+repeating(p),
    repeating({...p,y:2026}),
    '<b id="yr">2026</b>'+repeating({...p,cal:p.cal.slice(0,-1)})
  ]){
    s.response(invalid);assert.throws(()=>s.c.fiveRefresh_());assert.equal(s.props.get('WEATHER_FIVE_CACHE'),saved);
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {gameDate,sourceWeek,classifyDay,plan,execute,compareHistory,robotsAllowsCalendar,cli} from './weekly-tidebell-auto.mjs';

const empty=()=>Object.fromEntries(Array.from({length:7},(_,i)=>['week'+(i+1),[]]));
function fixture(){
  const p={wd:{101:'Sunny',202:'Rain',211:'Snow',107:'Meteor',119:'Aurora',301:'Rainbow',104:'Heat'},wnt:{101:'Clear',202:'Moon rain',211:'Snow',107:'Meteor',119:'Aurora',301:'Moon rainbow',104:'Heat'},cal:[]};
  for(let i=0;i<366;i++){const d=new Date(Date.UTC(2028,0,1+i));p.cal.push([d.getUTCMonth()+1,d.getUTCDate(),[1,1,1,1],Array(24).fill(101)]);}
  const day=(m,d)=>p.cal.find(r=>r[0]===m&&r[1]===d);
  const block=(r,i,id,base=1)=>{r[2][i]=base;r[3].fill(id,i*6,i*6+6);};
  block(day(12,27),1,202,2);block(day(12,27),2,301,3);
  block(day(12,31),0,211,2);block(day(12,31),1,211,2);block(day(12,31),3,107);
  block(day(1,1),0,107);block(day(1,1),1,211,2);block(day(1,1),2,301,3);
  block(day(1,2),3,119);
  return p;
}
const page=(p=fixture(),year=2026,repeat=true)=>'<p>'+(repeat?'The same calendar repeats every year.':'Calendar for this year.')+'</p><b id="yr">'+year+'</b><script id="cp" type="application/json">'+JSON.stringify(p)+'</script>';
const now='2026-12-26T00:00:00Z';
test('JST 06:00 reset handles year boundary exactly',()=>{
  assert.equal(gameDate('2026-12-31T20:59:59Z'),'2026-12-31');
  assert.equal(gameDate('2026-12-31T21:00:00Z'),'2027-01-01');
  assert.equal(gameDate('2026-12-25T21:00:00Z'),'2026-12-26');
});
test('week crosses into 2027 with explicit recurrence and never assumes unconfirmed new year',()=>{
  const w=sourceWeek(page(),'2026-12-26');
  assert.equal(w.days[4].date,'2026-12-31');
  assert.deepEqual(w.days[4].weather,['雨','流星群']);
  assert.equal(w.days[5].date,'2027-01-01');assert.ok(w.days[5].hold);
  assert.equal(w.days[6].date,'2027-01-02');assert.deepEqual(w.days[6].weather,['晴']);
  assert.throws(()=>sourceWeek(page(fixture(),2026,false),'2026-12-26'),/rollover/);
  const january=sourceWeek(page(),'2027-01-01');
  assert.equal(january.sourceYear,2026);
  assert.equal(january.days[6].date,'2027-01-08');
  assert.deepEqual(january.days[6].weather,['晴']);
  assert.throws(()=>sourceWeek(page(fixture(),2026,false),'2027-01-01'),/stale/);
  assert.equal(sourceWeek(page(fixture(),2027),'2027-01-01').sourceYear,2027);
});
test('yearless recurring calendar works in later years and across leap day',()=>{
  const w=sourceWeek(page(),'2032-02-27');
  assert.equal(w.sourceYear,2026);
  assert.deepEqual(w.days.map(x=>x.date),['2032-02-28','2032-02-29','2032-03-01','2032-03-02','2032-03-03','2032-03-04','2032-03-05']);
  assert.ok(w.days.every(x=>x.weather.join('')==='晴'));
  const nonLeap=sourceWeek(page(),'2027-02-27');
  assert.equal(nonLeap.days[1].date,'2027-03-01');
});
test('old dated editions, incomplete annual templates and future headings fail closed',()=>{
  const dated=fixture();dated.y=2026;
  assert.throws(()=>sourceWeek(page(dated,2026,true),'2027-01-01'),/stale/);
  const incomplete=fixture();incomplete.cal.pop();
  assert.throws(()=>sourceWeek(page(incomplete),'2027-01-01'),/schema/);
  const duplicate=fixture();duplicate.cal[0]=duplicate.cal[1];
  assert.throws(()=>sourceWeek(page(duplicate),'2027-01-01'),/duplicate/);
  assert.throws(()=>sourceWeek(page(fixture(),2028),'2027-01-01'),/stale/);
  assert.throws(()=>sourceWeek(page(fixture(),2026,false)+'<script>const x="same calendar repeats every year"</script>','2027-01-01'),/stale/);
});
test('weekly priority is validated: rainbow, rain/snow equivalence, dual meteor, aurora ignored',()=>{
  const p=fixture(),get=(m,d)=>p.cal.find(r=>r[0]===m&&r[1]===d);
  assert.deepEqual(classifyDay(get(12,27)),{weather:['虹']});
  assert.deepEqual(classifyDay(get(12,31)),{weather:['雨','流星群']});
  assert.deepEqual(classifyDay(get(1,2)),{weather:['晴']});
  const row=get(1,3);row[3].fill(211,6,12);
  assert.deepEqual(classifyDay(row),{weather:['雨']});
});
test('unknown combinations, partial special hours and heat hold instead of guessing',()=>{
  const p=fixture(),get=d=>p.cal.find(r=>r[0]===1&&r[1]===d);
  assert.match(classifyDay(get(1)).hold,/rainbow-meteor/);
  get(3)[3][7]=211;assert.match(classifyDay(get(3)).hold,/ambiguous/);
  get(4)[3].fill(104,6,12);assert.match(classifyDay(get(4)).hold,/seasonal/);
  get(5)[3].fill(107,0,6);get(5)[3].fill(211,12,18);assert.match(classifyDay(get(5)).hold,/meteor-before/);
});
test('reject malformed source, duplicate data, wrong year and fabricated recurrence inside scripts',()=>{
  const p=fixture();p.cal[0]=p.cal[1];
  assert.throws(()=>sourceWeek(page(p),'2026-12-26'),/duplicate/);
  assert.throws(()=>sourceWeek(page()+page(),'2026-12-26'),/ambiguous/);
  const explicit=fixture();explicit.y=2027;assert.throws(()=>sourceWeek(page(explicit),'2026-12-26'),/inconsistent/);
  assert.throws(()=>sourceWeek(page(fixture(),2026,false)+'<script>const x="same calendar repeats every year"</script>','2026-12-26'),/rollover/);
});
function setup({conflict=false,postCorrupt=false,source=page(),robots='User-agent: *\nAllow: /',robotsStatus=200,baseDate='2026-12-26',initialWeeks}={}){
  const current=initialWeeks||empty();if(!initialWeeks){current.week1=[conflict?'雨':'虹'];current.week5=['雨','流星群'];}
  const records=[{baseDate,weeks:current}];
  let posts=0;const requests=[];const postedUpdates=[];
  const fetchFn=async(url,opts={})=>{
    requests.push({url,method:opts.method||'GET'});
    if(url==='https://tidebell.com/robots.txt')return new Response(robots,{status:robotsStatus});
    if(url==='https://tidebell.com/calendar')return new Response(source);
    const action=new URL(url).searchParams.get('action');
    if(action==='getWeeklyForecasts')return Response.json({ok:true,forecasts:records});
    if(action==='approved')return Response.json({ok:true,reports:[]});
    if(opts.method==='POST'){
      posts++;const body=JSON.parse(opts.body);
      assert.equal(body.action,'saveWeeklyForecast');assert.equal(body.baseDate,baseDate);postedUpdates.push(body.updates);assert.equal(body.adminKey,'mock-secret');
      assert.deepEqual(body.expected,current);
      for(const row of body.updates){const i=(Date.parse(row.date)-Date.parse(body.baseDate))/86400000;current['week'+i]=Array.isArray(row.weather)?row.weather:[row.weather];}
      if(postCorrupt)current.week1=['雨'];
      return Response.json({ok:true,forecast:{weeks:current}});
    }
    throw Error('Unexpected request');
  };
  return {fetchFn,records,requests,postedUpdates,posts:()=>posts};
}
test('preview performs GET only, identifies missing and held days and historical matches',async()=>{
  const s=setup(),result=await execute({now,fetchFn:s.fetchFn});
  assert.equal(result.mode,'preview');assert.equal(result.plannedUpdates,4);
  assert.equal(result.held,1);assert.equal(result.history.compared,2);assert.equal(result.history.matched,2);
  assert.equal(s.posts(),0);assert.ok(s.requests.every(r=>r.method==='GET'));
});
test('conflict stops all automatic writes, even when missing days exist',async()=>{
  const s=setup({conflict:true});const r=await execute({now,fetchFn:s.fetchFn,apply:true,authorized:true,sourcePublicFactsReviewed:true,adminKey:'mock-secret'});
  assert.equal(r.status,'conflict-no-write');assert.equal(s.posts(),0);assert.equal(r.ok,false);
});
test('apply requires reviewed public-data scope and explicit write activation before any request',async()=>{
  for(const options of [{authorized:false,sourcePublicFactsReviewed:true},{authorized:true,sourcePublicFactsReviewed:false}]){
    const s=setup();await assert.rejects(execute({now,fetchFn:s.fetchFn,apply:true,adminKey:'mock-secret',...options}),/not explicitly enabled/);assert.equal(s.requests.length,0);
  }
});
test('auto fills only unregistered supported days via weekly bridge, preserves held/registered and verifies all seven',async()=>{
  const s=setup(),r=await execute({now,fetchFn:s.fetchFn,apply:true,authorized:true,sourcePublicFactsReviewed:true,adminKey:'mock-secret'});
  assert.equal(r.status,'saved-safe-days-held');assert.equal(r.verified,true);assert.equal(r.ok,false,'exception still announced through status');
  assert.equal(s.posts(),1);assert.equal(s.requests.filter(x=>new URL(x.url).searchParams.get('action')==='getWeeklyForecasts').length,4);
  assert.deepEqual(s.records[0].weeks.week1,['虹']);assert.deepEqual(s.records[0].weeks.week5,['雨','流星群']);assert.deepEqual(s.records[0].weeks.week6,[]);
  const again=await execute({now,fetchFn:s.fetchFn,apply:true,authorized:true,sourcePublicFactsReviewed:true,adminKey:'mock-secret'});
  assert.equal(again.status,'held-no-write');assert.equal(s.posts(),1);
});
test('Jan 1 automatic recovery fills only Jan 8 without overwriting Jan 2–7',async()=>{
  const current=empty();for(let i=1;i<=6;i++)current['week'+i]=['晴'];
  const s=setup({baseDate:'2027-01-01',initialWeeks:current});
  const result=await execute({now:'2027-01-01T03:00:00Z',fetchFn:s.fetchFn,apply:true,authorized:true,sourcePublicFactsReviewed:true,adminKey:'mock-secret'});
  assert.equal(result.status,'saved');assert.equal(result.verified,true);
  assert.deepEqual(s.postedUpdates,[[{date:'2027-01-08',weather:'晴'}]]);
  assert.deepEqual(s.records[0].weeks,Object.fromEntries(Array.from({length:7},(_,i)=>['week'+(i+1),['晴']])));
});
test('independent verification detects unexpected changes to previously registered days',async()=>{
  const s=setup({postCorrupt:true}),r=await execute({now,fetchFn:s.fetchFn,apply:true,authorized:true,sourcePublicFactsReviewed:true,adminKey:'mock-secret'});
  assert.equal(r.status,'verification-failed');assert.equal(r.verified,false);assert.equal(r.ok,false);
});

test('robots honors matching groups, longest rules and wildcards',()=>{
  assert.equal(robotsAllowsCalendar('User-agent: *\nDisallow: /'),false);
  assert.equal(robotsAllowsCalendar('User-agent: *\nDisallow: /\nAllow: /calendar$'),true);
  assert.equal(robotsAllowsCalendar('User-agent: *\nAllow: /\nUser-agent: HeartopiaDailyWeather\nDisallow: /cal*'),false);
  assert.equal(robotsAllowsCalendar('User-agent: OtherBot\nDisallow: /'),true);
  assert.throws(()=>robotsAllowsCalendar('<html>error</html>'),/Unrecognized/);
});
test('robots denial or unavailable policy prohibits even the calendar or HP request',async()=>{
  for(const opts of [{robots:'User-agent: *\nDisallow: /calendar'},{robotsStatus:403},{robotsStatus:429}]){
    const s=setup(opts);await assert.rejects(execute({now,fetchFn:s.fetchFn}),/robots policy/);
    assert.equal(s.requests.length,1);assert.equal(s.posts(),0);
  }
});
test('manual apply is rejected even on main before any network request',async()=>{
  const s=setup();await assert.rejects(cli({GITHUB_REPOSITORY:'sg-log/heartopia-daily',GITHUB_REF:'refs/heads/main',GITHUB_EVENT_NAME:'workflow_dispatch',WEEKLY_AUTO_WRITE:'enabled',WEEKLY_SOURCE_POLICY:'public-facts-reviewed',WEATHER_ADMIN_KEY:'mock-secret'},['--apply'],s.fetchFn),/not explicitly enabled/);assert.equal(s.requests.length,0);
});

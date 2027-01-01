/** Separate weekly-only automation. Default operation is a read-only preview. */
import {pathToFileURL} from 'node:url';
import {appendFile} from 'node:fs/promises';
import {validDate,readLive,runRequest} from './weekly-chat-bridge.mjs';

export const SOURCE='https://tidebell.com/calendar';
const DAY=86400000;
const SOURCE_ROBOTS='https://tidebell.com/robots.txt';
const AGENT='HeartopiaDailyWeather';
const AGENT_HEADER=AGENT+'/1.0 (+https://sg-log.github.io/heartopia-daily/)';
const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const plus=(date,n)=>{const d=new Date(validDate(date)+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10);};
export function gameDate(now=new Date()){
  const d=new Date(new Date(now).getTime()+3*3600000); // JST minus 06:00 rollover
  if(!Number.isFinite(d.getTime()))throw Error('Invalid clock');
  return validDate(d.toISOString().slice(0,10));
}
function parseCalendar(html,baseDate){
  validDate(baseDate);
  if(typeof html!=='string'||html.length>1500000)throw Error('Unexpected Tidebell page size');
  const re=/<script\b(?=[^>]*\bid=["']cp["'])(?=[^>]*\btype=["']application\/json["'])[^>]*>([\s\S]*?)<\/script>/gi;
  const match=re.exec(html);
  if(!match||re.exec(html))throw Error('Tidebell calendar JSON missing or ambiguous');
  const p=JSON.parse(match[1]);
  const headingRe=/<b\b(?=[^>]*\sid=["']yr["'])[^>]*>([\s\S]*?)<\/b\s*>/gi;
  const heading=headingRe.exec(html);
  if(heading&& (headingRe.exec(html)||!/^\s*20\d{2}\s*$/.test(heading[1])))throw Error('Ambiguous Tidebell year heading');
  const sourceYear=Object.hasOwn(p,'y')?p.y:Number(heading?.[1]?.trim());
  if(!Number.isInteger(sourceYear)||sourceYear<2026||sourceYear>2099||heading&&Number(heading[1].trim())!==sourceYear)throw Error('Unconfirmed or inconsistent Tidebell year');
  const year=Number(baseDate.slice(0,4)),next=Number(plus(baseDate,1).slice(0,4));
  // The publisher explicitly describes its current calendar as recurring. Do
  // not roll across years from a dated snapshot without that source statement.
  const visible=html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,' ').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi,' ').replace(/<[^>]+>/g,' ').replace(/\s+/g,' ');
  const repeats=/same\s+calendar\s+repeats\s+every\s+year/i.test(visible);
  // An old display heading is not a dated edition when the JSON is yearless
  // and the publisher explicitly confirms annual recurrence. The full 366-day
  // schema and unique valid days below must still pass before projection.
  const annualTemplate=!Object.hasOwn(p,'y')&&repeats&&sourceYear<year;
  if(sourceYear!==year&&sourceYear!==next&&!annualTemplate)throw Error('Source calendar year is stale or unrelated');
  if(Number(plus(baseDate,7).slice(0,4))!==year&&!repeats)throw Error('Year rollover is not explicitly supported by the source');
  if(!Array.isArray(p.cal)||p.cal.length!==366||!p.wd||typeof p.wd!=='object'||!p.wnt||typeof p.wnt!=='object')throw Error('Unconfirmed Tidebell calendar schema');
  const byDay=new Map(),known=new Set([1,2,3,4,101,102,104,105,106,201,202,203,204,211,212,213,301,302,303,304,305,399]);
  for(const row of p.cal){
    if(!Array.isArray(row)||row.length!==4||!Number.isInteger(row[0])||!Number.isInteger(row[1]))throw Error('Invalid Tidebell day');
    const md=String(row[0]).padStart(2,'0')+'-'+String(row[1]).padStart(2,'0');
    validDate('2028-'+md);
    if(byDay.has(md)||!Array.isArray(row[2])||row[2].length!==4||row[2].some(n=>![1,2,3,4].includes(n))||!Array.isArray(row[3])||row[3].length!==24||row[3].some(n=>!Number.isInteger(n)||!(known.has(n)||n>=107&&n<=121)||typeof p.wd[n]!=='string'||typeof p.wnt[n]!=='string'))throw Error('Incomplete, duplicate or unknown Tidebell weather data');
    byDay.set(md,row);
  }
  return {sourceYear,repeats,byDay};
}
function special(id){
  if(id===104)return 'heat';
  if(id===106)return 'petal';
  if(id>=107&&id<=118)return 'meteor';
  if(id>=119&&id<=121)return 'aurora';
  if(id>=211&&id<=213)return 'snow';
  return '';
}
/** Match the existing validated game UI rule, not real-world rain/snow or hourly forecasts. */
export function classifyDay(row){
  const slots=[];
  for(let i=0;i<4;i++){
    const events=row[3].slice(i*6,i*6+6).map(special),distinct=[...new Set(events.filter(Boolean))];
    if(distinct.length>1||distinct.length===1&&events.some(e=>e!==distinct[0]))return {weather:[],hold:'ambiguous-six-hour-event'};
    slots.push(distinct[0]||({1:'clear',2:'rain',3:'rainbow',4:'cloud'})[row[2][i]]);
  }
  const precip=slots.includes('rain')||slots.includes('snow'),rainbow=slots.includes('rainbow'),meteor=slots.includes('meteor');
  // Use only the combinations demonstrated by existing registered game UI data.
  // The source might add heat/petal or a rainbow+meteor day; do not invent a UI ordering.
  if(slots.includes('heat')||slots.includes('petal'))return {weather:[],hold:'unvalidated-seasonal-event'};
  if(rainbow&&meteor)return {weather:['虹','流星群'],hold:'unvalidated-rainbow-meteor-combination'};
  if(rainbow)return {weather:['虹']};
  if(meteor&&precip){
    // Verified dual-weather days were precipitation followed by a meteor shower.
    if(slots.findIndex(x=>x==='meteor')<slots.findIndex(x=>x==='rain'||x==='snow'))return {weather:['雨','流星群'],hold:'unvalidated-meteor-before-precipitation'};
    return {weather:['雨','流星群']};
  }
  if(meteor)return {weather:['流星群']};
  if(precip)return {weather:['雨']};
  return {weather:['晴']};
}
export function sourceWeek(html,baseDate){
  const parsed=parseCalendar(html,baseDate);
  return {sourceYear:parsed.sourceYear,repeats:parsed.repeats,days:Array.from({length:7},(_,i)=>{
    const date=plus(baseDate,i+1),row=parsed.byDay.get(date.slice(5));
    if(!row)throw Error('Missing Tidebell date');
    return {date,...classifyDay(row)};
  })};
}
/** Private analysis only: compare existing direct weekly rows; latest calendar may differ historically. */
export function compareHistory(html,baseDate,records){
  const parsed=parseCalendar(html,baseDate);
  const dates=new Map();
  for(const record of records){
    const date=validDate(record.baseDate);
    for(let i=1;i<=7;i++){
      const w=record.weeks['week'+i];if(Array.isArray(w)&&w.length)dates.set(plus(date,i),w);
    }
  }
  let matched=0,compared=0,held=0;
  for(const [date,w] of dates){
    if(Number(date.slice(0,4))!==parsed.sourceYear)continue;
    const row=parsed.byDay.get(date.slice(5));if(!row)continue;
    const x=classifyDay(row);
    if(x.hold){held++;continue;}
    compared++;if(eq(x.weather,w))matched++;
  }
  return {compared,matched,held};
}
export function plan(snapshot,candidates){
  if(snapshot.days.length!==7||candidates.length!==7)throw Error('Incomplete weekly date range');
  const days=snapshot.days.map((entry,i)=>{
    const c=candidates[i];
    if(entry.date!==c.date)throw Error('Weekly date alignment failed');
    const status=c.hold?'held':entry.weather.length===0?'add':eq(entry.weather,c.weather)?'matched':'conflict';
    return {date:entry.date,current:entry.weather,candidate:c.weather,status,...(c.hold?{reason:c.hold}:{})};
  });
  const conflict=days.some(d=>d.status==='conflict');
  const updates=conflict?[]:days.filter(d=>d.status==='add').map(d=>({date:d.date,weather:d.candidate.length===1?d.candidate[0]:d.candidate}));
  return {days,updates,conflict,held:days.filter(d=>d.status==='held').length};
}
/** Respect the source site's crawler policy, using only the public calendar path. */
export function robotsAllowsCalendar(text){
  if(typeof text!=='string'||text.length>512000||/^\s*</.test(text))throw Error('Unrecognized Tidebell robots policy');
  const groups=[];let group=null;
  for(const raw of text.replace(/^\uFEFF/,'').split(/\r?\n/)){
    const line=raw.split('#',1)[0].trim();
    if(!line)continue;
    const field=/^([a-z-]+)\s*:\s*(.*)$/i.exec(line);
    if(!field)continue;
    const key=field[1].toLowerCase(),value=field[2].trim();
    if(key==='user-agent'){
      if(!group||group.rules.length){group={agents:[],rules:[]};groups.push(group);}
      group.agents.push(value.toLowerCase());
    }else if(group&&(key==='allow'||key==='disallow')&&value){
      group.rules.push({allow:key==='allow',value});
    }
  }
  const scores=groups.map(g=>Math.max(-1,...g.agents.map(a=>a==='*'?0:a&&AGENT.toLowerCase().startsWith(a)?a.length:-1)));
  const best=Math.max(-1,...scores);if(best<0)return true;
  const target=new URL(SOURCE).pathname;
  let longest=-1,allowed=true;
  for(let i=0;i<groups.length;i++)if(scores[i]===best){
    for(const rule of groups[i].rules){
      const terminal=rule.value.endsWith('$'),pattern=terminal?rule.value.slice(0,-1):rule.value;
      const escaped=pattern.split('*').map(x=>x.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('.*');
      const re=new RegExp('^'+escaped+(terminal?'$':''));
      const length=pattern.replace(/\*/g,'').length;
      if(re.test(target)&&(length>longest||length===longest&&rule.allow)){longest=length;allowed=rule.allow;}
    }
  }
  return allowed;
}
async function getCalendar(fetchFn){
  const robots=await fetchFn(SOURCE_ROBOTS,{redirect:'error',signal:AbortSignal.timeout(15000),headers:{'Accept':'text/plain','User-Agent':AGENT_HEADER}});
  if(robots.ok){
    if(!robotsAllowsCalendar(await robots.text()))throw Error('Tidebell robots policy does not allow calendar retrieval');
  }else if(![404,410].includes(robots.status))throw Error('Tidebell robots policy unavailable: HTTP '+robots.status);
  const r=await fetchFn(SOURCE,{redirect:'error',signal:AbortSignal.timeout(45000),headers:{'Accept':'text/html','User-Agent':AGENT_HEADER}});
  if(!r.ok)throw Error('Tidebell returned HTTP '+r.status);
  return r.text();
}
export async function execute({now=new Date(),fetchFn=fetch,apply=false,authorized=false,adminKey='',sourcePublicFactsReviewed=false}={}){
  if(apply&&(!authorized||!sourcePublicFactsReviewed||!adminKey))throw Error('Automatic writing is not explicitly enabled');
  const baseDate=gameDate(now);
  let historyRows;
  const capture=async(url,options)=>{
    const response=await fetchFn(url,options);
    if(new URL(url).searchParams.get('action')==='getWeeklyForecasts'&&(!options?.method||options.method==='GET')&&response.ok){
      const copy=response.clone();const obj=await copy.json();if(obj.ok===true)historyRows=obj.forecasts;
    }
    return response;
  };
  const html=await getCalendar(fetchFn),source=sourceWeek(html,baseDate);
  const before=await readLive(baseDate,capture);
  const history=Array.isArray(historyRows)?compareHistory(html,baseDate,historyRows):null;
  const proposal=plan(before,source.days);
  const report={ok:true,mode:apply?'automatic':'preview',baseDate,sourcePolicy:'public-facts-reviewed',robotsChecked:true,sourceYear:source.sourceYear,recurrenceConfirmed:source.repeats,history,days:proposal.days,plannedUpdates:proposal.updates.length,conflict:proposal.conflict,held:proposal.held,status:'preview'};
  if(!apply)return report;
  if(proposal.conflict)return {...report,ok:false,status:'conflict-no-write'};
  if(proposal.updates.length===0)return {...report,ok:proposal.held===0,status:proposal.held?'held-no-write':'no-change',verified:proposal.held===0};
  // Reuse the exact weekly-only compare-and-save bridge; no new Apps Script actions.
  const saved=await runRequest({type:'save',baseDate,readAt:before.checkedAt,expected:before.expected,expectedVisible:before.visible,updates:proposal.updates},{fetchFn,adminKey});
  if(!saved.ok||!saved.verified)return {...report,ok:false,status:saved.code||saved.status||'save-failed',verified:false};
  // Independently re-read all displayed days, including untouched dates.
  const after=await readLive(baseDate,fetchFn);
  const changed=new Map(proposal.updates.map(x=>[x.date,Array.isArray(x.weather)?x.weather:[x.weather]]));
  const verified=after.days.every((x,i)=>x.date===before.days[i].date&&eq(x.weather,changed.get(x.date)||before.days[i].weather));
  return {...report,ok:verified&&proposal.held===0,status:verified?(proposal.held?'saved-safe-days-held':'saved'):'verification-failed',verified};
}
function markdown(result){
  const rows=result.days.map(d=>'| '+d.date+' | '+(d.current.join('・')||'未登録')+' | '+(d.candidate.join('・')||'判定保留')+' | '+d.status+(d.reason?' ('+d.reason+')':'')+' |').join('\n');
  return '## Weekly weather '+result.mode+' ('+result.baseDate+')\n\nSource year: '+result.sourceYear+', annual recurrence: '+result.recurrenceConfirmed+'\n\nHistorical match: '+(result.history?result.history.matched+'/'+result.history.compared+' (held '+result.history.held+')':'unavailable')+'\n\n| Date | HP | Tidebell candidate | Result |\n|---|---|---|---|\n'+rows+'\n\nStatus: '+result.status+'; planned additions: '+result.plannedUpdates+'; hold: '+result.held+'\n';
}
export async function cli(env=process.env,argv=process.argv.slice(2),fetchFn=fetch){
  const apply=argv.includes('--apply');
  if(argv.some(x=>!['--apply','--preview'].includes(x))||argv.length!==1)throw Error('Specify one operation');
  const authorized=env.GITHUB_REPOSITORY==='sg-log/heartopia-daily'&&env.GITHUB_REF==='refs/heads/main'&&env.GITHUB_EVENT_NAME==='schedule'&&env.WEEKLY_AUTO_WRITE==='enabled';
  const report=await execute({apply,authorized,sourcePublicFactsReviewed:env.WEEKLY_SOURCE_POLICY==='public-facts-reviewed',adminKey:apply?env.WEATHER_ADMIN_KEY:'',fetchFn});
  // Summary contains only seven derived weather facts; no raw calendar, keys or histories.
  console.log('WEEKLY_TIDEBELL_RESULT '+JSON.stringify(report));
  if(env.GITHUB_STEP_SUMMARY)await appendFile(env.GITHUB_STEP_SUMMARY,markdown(report));
  if(!report.ok)throw Error('Weekly automatic forecast needs review: '+report.status);
  return report;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{await cli();}catch(e){console.error('Weekly weather failed:',String(e.message||e).slice(0,200));process.exitCode=1;}
}

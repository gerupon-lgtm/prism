import {perfectScore} from '../core/evaluation.js';

export const PLAY_LOG_KEY='prism-notes.play-log.v1';
export const PLAY_LOG_VERSION=1;
// A theme is described only after this many recorded problems.
export const TENDENCY_MINIMUM=5;
export const DAY_BADGES=Object.freeze([3,10,30,100]);
export const PERFECT_BADGES=Object.freeze([10,50,100]);
export const DAILY_BADGES=Object.freeze([7,30,100]);
export const THEME_BADGES=Object.freeze([12,24,48]);

const count=value=>Number.isSafeInteger(value)&&value>=0;
const isDay=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value);
const isObject=value=>Boolean(value)&&typeof value==='object'&&!Array.isArray(value);
export function localDay(date=new Date()){
  return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
}
function validate(value){
  const valid=isObject(value)&&Array.isArray(value.days)&&value.days.every(isDay)&&isObject(value.problems)&&isObject(value.badges)&&Object.values(value.badges).every(isDay)&&
    Object.values(value.problems).every(item=>isObject(item)&&count(item.plays)&&item.plays>0&&count(item.clears)&&item.clears<=item.plays&&(item.perfectAt===null||count(item.perfectAt)&&item.perfectAt>0&&item.perfectAt<=item.plays));
  const daily=value.daily===undefined||isObject(value.daily)&&Object.entries(value.daily).every(([day,item])=>isDay(day)&&isObject(item)&&typeof item.problem==='string'&&count(item.tries)&&item.tries>0&&count(item.stars)&&item.stars<=3&&(item.perfectAt===undefined||count(item.perfectAt)&&item.perfectAt>0&&item.perfectAt<=item.tries));
  if(!valid||!daily)throw new Error('遊んだ記録を読めません。元の記録は保持しています。');
  return value;
}

// Play history is independent of circuits and best scores. A failure here must
// never affect either of them, and unreadable data is never overwritten.
export class PlayLog {
  constructor(storage){this.storage=storage;}
  read(){
    const text=this.storage.getItem(PLAY_LOG_KEY);
    if(text===null)return {days:[],problems:{},badges:{}};
    let envelope;try{envelope=JSON.parse(text);}catch{throw new Error('遊んだ記録を読めません。元の記録は保持しています。');}
    if(envelope?.version!==PLAY_LOG_VERSION)throw new Error('遊んだ記録の版に対応していません。元の記録は保持しています。');
    return validate(envelope.value);
  }
  // Read again for every write so that another tab's plays are kept.
  record(outcomes,{day=localDay(),catalog,scores=[]}){
    const value=this.read();
    if(!value.days.includes(day))value.days.push(day);
    for(const outcome of outcomes){
      const item=Object.hasOwn(value.problems,outcome.problem)?value.problems[outcome.problem]:{plays:0,clears:0,perfectAt:null};
      item.plays++;if(outcome.cleared)item.clears++;
      if(outcome.perfect&&item.perfectAt===null)item.perfectAt=item.plays;
      value.problems[outcome.problem]=item;
      if(outcome.daily){
        value.daily??={};
        const today=Object.hasOwn(value.daily,outcome.daily)&&value.daily[outcome.daily].problem===outcome.problem?value.daily[outcome.daily]:{problem:outcome.problem,tries:0,stars:0};
        today.tries++;if(outcome.perfect&&today.stars<2)today.perfectAt=today.tries;today.stars=Math.max(today.stars,dailyStars(outcome,today.tries));value.daily[outcome.daily]=today;
      }
    }
    const earned=badges(summarize(value,catalog,scores)).filter(badge=>badge.achieved&&!Object.hasOwn(value.badges,badge.id));
    for(const badge of earned)value.badges[badge.id]=day;
    this.storage.setItem(PLAY_LOG_KEY,JSON.stringify({version:PLAY_LOG_VERSION,value}));
    return earned;
  }
}

// One star for a clear, two for 100 points, three for 100 on the first ring.
export function dailyStars(outcome,tries){return outcome.perfect?tries===1?3:2:outcome.cleared?1:0;}
export const starText=stars=>'★'.repeat(stars)+'☆'.repeat(3-stars);

// catalog: [{id,name,stages:[{id,problems:[scoreId]}]}]. Existing best scores
// count as played/perfect problems, but have no number of attempts.
export function summarize(value,catalog,scores=[]){
  const best=new Map();for(const score of scores)best.set(score.challenge,best.get(score.challenge)||perfectScore(score.score));
  const themes=catalog.map(theme=>{
    const result={id:theme.id,name:theme.name,practice:theme.practice!==false,total:0,played:0,perfect:0,recorded:0,recordedPerfect:0,plays:0,tries:0,stages:[]};
    for(const stage of theme.stages){
      const item={id:stage.id,total:stage.problems.length,played:0,perfect:0};
      for(const problem of stage.problems){
        const log=Object.hasOwn(value.problems,problem)?value.problems[problem]:null;
        if(log||best.has(problem))item.played++;
        if(log?.perfectAt||best.get(problem))item.perfect++;
        if(log){result.recorded++;result.plays+=log.plays;if(log.perfectAt){result.recordedPerfect++;result.tries+=log.perfectAt;}}
      }
      result.total+=item.total;result.played+=item.played;result.perfect+=item.perfect;result.stages.push(item);
    }
    result.averageTries=result.recordedPerfect?result.tries/result.recordedPerfect:null;
    result.tendency=tendency(result);return result;
  });
  const daily=Object.values(value.daily??{});
  return {dailyClears:daily.filter(item=>item.stars>0).length,dailyStars:daily.reduce((sum,item)=>sum+item.stars,0),days:value.days.length,perfect:themes.reduce((sum,theme)=>sum+theme.perfect,0),themes,earned:value.badges};
}
function tendency(theme){
  if(!theme.played)return 'unplayed';
  if(theme.recorded<TENDENCY_MINIMUM)return 'collecting';
  const rate=theme.recordedPerfect/theme.recorded;
  if(rate>=.6&&theme.averageTries<=2)return 'strong';
  if(rate<.4||theme.averageTries>=4)return 'growing';
  return 'steady';
}
export function badges(summary){
  const make=(id,name,value,target)=>({id,name,unit:/^(days|daily)-/.test(id)?'日':'問',value:Math.min(value,target),target,achieved:value>=target||Object.hasOwn(summary.earned,id),day:summary.earned[id]??null});
  const practice=summary.themes.filter(theme=>theme.practice),total=practice.reduce((sum,theme)=>sum+theme.total,0);
  return [
    ...DAY_BADGES.map(target=>make(`days-${target}`,`${target}日あそんだ`,summary.days,target)),
    ...DAILY_BADGES.map(target=>make(`daily-${target}`,`今日の一問を${target}日クリア`,summary.dailyClears,target)),
    ...PERFECT_BADGES.map(target=>make(`perfect-${target}`,`${target}問で100点`,summary.perfect,target)),
    make('perfect-all',`実践${total}問すべて100点`,practice.reduce((sum,theme)=>sum+theme.perfect,0),total),
    ...practice.flatMap(theme=>THEME_BADGES.map(target=>make(`theme-${theme.id}-${target}`,`${theme.name}：${target}問で100点`,theme.perfect,target))),
  ];
}
// Prefer the stage with the fewest touched problems, then the fewest perfects.
export function nextStage(theme){
  return [...theme.stages].sort((a,b)=>a.played/a.total-b.played/b.total||a.perfect/a.total-b.perfect/b.total)[0]?.id??null;
}

// Uncleared problems come first, then clears below 100. Order is kept from the
// current place, so leaving and returning never sends the player back.
export function tourState(value,scores,tour,current=null){
  const best=new Map();for(const score of scores)best.set(score.challenge,best.get(score.challenge)||perfectScore(score.score));
  const log=item=>Object.hasOwn(value.problems,item.problem)?value.problems[item.problem]:null;
  const cleared=item=>best.has(item.problem)||(log(item)?.clears??0)>0,perfect=item=>Boolean(best.get(item.problem)||log(item)?.perfectAt);
  const at=tour.findIndex(item=>item.problem===current),ordered=[...tour.slice(at+1),...tour.slice(0,Math.max(0,at))];
  return {total:tour.length,cleared:tour.filter(cleared).length,perfect:tour.filter(perfect).length,index:at,next:ordered.find(item=>!cleared(item))??ordered.find(item=>!perfect(item))??null};
}

// The shared text never contains a route, a time or the day's perfect answer.
export const SHARE_URL='https://prism.sikumilab.com/';
export function shareText(day,theme,record){
  const [,month,date]=day.split('-').map(Number),perfectAt=record.perfectAt??(record.stars===3?1:null);
  const result=record.stars>=2?(perfectAt?`${perfectAt}回目で100点`:'100点'):`${record.tries}回挑戦してクリア`;
  return `PRISM NOTES 今日の一問（${month}/${date}）\nテーマ：${theme}\n${starText(record.stars)} ${result}\n${SHARE_URL}`;
}

// One recommendation at a time. The turn rotates what is offered first, so a
// player is neither pushed only at weak themes nor kept only in familiar ones.
export const SUGGESTION_KINDS=Object.freeze(['unplayed','favorite','growing']);
export function suggestNext(value,catalog,scores=[],{turn=0,exclude=null}={}){
  const summary=summarize(value,catalog,scores),all=summary.themes.filter(theme=>theme.practice&&theme.perfect<theme.total);
  // Prefer a different theme from the one just played while another remains.
  const themes=all.length>1?all.filter(theme=>theme.id!==exclude):all;
  if(!themes.length)return null;
  const least=(list,key)=>[...list].sort((a,b)=>key(a)-key(b))[0];
  const finders={
    unplayed:()=>themes.find(theme=>!theme.played)??least(themes.filter(theme=>theme.played<theme.total),theme=>theme.played),
    favorite:()=>least(themes.filter(theme=>theme.plays>=TENDENCY_MINIMUM),theme=>-theme.plays),
    growing:()=>least(themes.filter(theme=>theme.tendency==='growing'),theme=>theme.recordedPerfect/theme.recorded),
  };
  const start=((turn%SUGGESTION_KINDS.length)+SUGGESTION_KINDS.length)%SUGGESTION_KINDS.length;
  let kind=null,theme=null;
  for(let i=0;i<SUGGESTION_KINDS.length&&!theme;i++){kind=SUGGESTION_KINDS[(start+i)%SUGGESTION_KINDS.length];theme=finders[kind]()??null;}
  if(!theme){kind='continue';theme=least(themes,item=>item.perfect);}
  const perfect=new Set(scores.filter(score=>perfectScore(score.score)).map(score=>score.challenge)),scored=new Set(scores.map(score=>score.challenge));
  const log=problem=>Object.hasOwn(value.problems,problem)?value.problems[problem]:null;
  const touched=problem=>Boolean(log(problem))||scored.has(problem),done=problem=>Boolean(log(problem)?.perfectAt)||perfect.has(problem);
  const problems=[...theme.stages].sort((a,b)=>a.played/a.total-b.played/b.total).flatMap(stage=>catalog.find(item=>item.id===theme.id).stages.find(item=>item.id===stage.id).problems.map(problem=>({challengeId:stage.id,problem})));
  const fresh=problems.find(item=>!touched(item.problem)),retry=problems.find(item=>touched(item.problem)&&!done(item.problem));
  const pick=(kind==='growing'?retry??fresh:fresh??retry);
  return {kind,themeId:theme.id,themeName:theme.name,first:!theme.played,...pick};
}

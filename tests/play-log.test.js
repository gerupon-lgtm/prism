import test from 'node:test';
import assert from 'node:assert/strict';
import {PlayLog,PLAY_LOG_KEY,summarize,badges,localDay,nextStage} from '../src/app/play-log.js';
import {Session} from '../src/app/session.js';
import {LocalRecords} from '../src/core/storage.js';
import {challenges} from '../src/content/challenges.js';
import {challengeProblemIds,drawChallenge} from '../src/content/challenge-draw.js';
import {challengeScoreId} from '../src/core/challenge-identity.js';

const store=()=>{const values=new Map();return {values,getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value)};};
const perfect={numerator:'100',denominator:'1'},partial={numerator:'90',denominator:'1'};
const catalog=[{id:'intro',name:'お試し',practice:false,stages:[{id:'Q1',problems:['q1']}]},{id:'a',name:'テーマA',stages:[{id:'A1',problems:Array.from({length:24},(_,i)=>`a${i}`)},{id:'A2',problems:Array.from({length:24},(_,i)=>`b${i}`)}]}];
const play=(problem,cleared=true,isPerfect=cleared)=>({problem,cleared,perfect:isPerfect});

test('全42面の出題を288問とお試し6問に対応させ、抽選と同じ識別子を使う',()=>{
  const practice=challenges.filter(c=>c.set!=='intro'),ids=practice.flatMap(challengeProblemIds);
  assert.equal(ids.length,288);assert.equal(new Set(ids).size,288);
  for(const set of new Set(practice.map(c=>c.set)))assert.equal(practice.filter(c=>c.set===set).flatMap(challengeProblemIds).length,48);
  for(const challenge of challenges)for(const value of [0,.5,.99])assert(challengeProblemIds(challenge).includes(challengeScoreId(drawChallenge(challenge,{random:()=>value}))));
});
test('通算日数は同じ日を重ねず、休んでも減らない。100点までの回数は初回で固定する',()=>{
  const s=store(),log=new PlayLog(s);
  log.record([play('a0',false)],{day:'2026-01-01',catalog});log.record([play('a0',true,false)],{day:'2026-01-01',catalog});log.record([play('a0')],{day:'2026-02-10',catalog});log.record([play('a0')],{day:'2026-02-10',catalog});
  const value=log.read();assert.deepEqual(value.days,['2026-01-01','2026-02-10']);assert.deepEqual(value.problems.a0,{plays:4,clears:3,perfectAt:3});
  assert.deepEqual(log.record([play('a1')],{day:'2026-12-31',catalog}).map(b=>b.id),['days-3']);
  assert.deepEqual(log.record([play('a1')],{day:'2026-12-31',catalog}),[]);assert.equal(log.read().badges['days-3'],'2026-12-31');
});
test('以前の最高点も100点の数へ含めるが、回数の傾向には使わない',()=>{
  const s=store(),log=new PlayLog(s),scores=Array.from({length:11},(_,i)=>({challenge:`a${i}`,score:perfect})).concat({challenge:'b0',score:partial},{challenge:'old',score:perfect});
  const summary=summarize(log.read(),catalog,scores),theme=summary.themes[1];
  assert.equal(summary.perfect,11);assert.equal(theme.played,12);assert.equal(theme.recorded,0);assert.equal(theme.averageTries,null);assert.equal(theme.tendency,'collecting');
  const earned=log.record([play('a11')],{day:'2026-01-01',catalog,scores}).map(b=>b.id);assert(earned.includes('perfect-10'));assert(earned.includes('theme-a-12'));assert(!earned.includes('perfect-all'));
});
test('5問の記録がたまるまで傾向を決めず、得意・伸びしろ・まだを分ける',()=>{
  const tendency=(outcomes)=>{const log=new PlayLog(store());for(const outcome of outcomes)log.record([outcome],{day:'2026-01-01',catalog});return summarize(log.read(),catalog).themes[1].tendency;};
  assert.equal(tendency([play('q1')]),'unplayed');assert.equal(tendency([0,1,2,3].map(i=>play(`a${i}`))),'collecting');
  assert.equal(tendency([0,1,2,3,4].map(i=>play(`a${i}`))),'strong');assert.equal(tendency([0,1,2,3,4].map(i=>play(`a${i}`,false))),'growing');
  assert.equal(tendency([0,1,2].flatMap(i=>[play(`a${i}`,false),play(`a${i}`,false),play(`a${i}`)]).concat(play('a3',false),play('a4',false))),'steady');
  const log=new PlayLog(store());log.record([play('a0')],{day:'2026-01-01',catalog});assert.equal(nextStage(summarize(log.read(),catalog).themes[1]),'A2');
});
test('読めない記録・新しい版は上書きせず、獲得済みバッジは条件が変わっても残す',()=>{
  for(const text of ['{','{"version":2,"value":{}}','{"version":1,"value":{"days":[1],"problems":{},"badges":{}}}']){
    const s=store();s.values.set(PLAY_LOG_KEY,text);assert.throws(()=>new PlayLog(s).record([play('a0')],{catalog}),/元の記録/);assert.equal(s.values.get(PLAY_LOG_KEY),text);
  }
  const summary=summarize({days:[],problems:{},badges:{'days-3':'2026-01-01'}},catalog);assert.equal(badges(summary).find(b=>b.id==='days-3').achieved,true);
  assert.equal(localDay(new Date(2026,0,2,0,5)),'2026-01-02');
});
test('確定した実行だけを1回ずつ数え、途中停止・自由・案内は数えない',()=>{
  const session=new Session(new LocalRecords(store()));
  session.connectPath(['S','A','G']);session.start();session.stop();assert.equal(session.playOutcomes.length,0);
  session.start();session.advance('2.5');session.stop();assert.deepEqual(session.playOutcomes,[{problem:'Q1@1',cleared:true,perfect:true}]);
  session.clearConnections();session.connectPath(['S','A']);session.start();session.advance('9');session.stop();assert.equal(session.playOutcomes.length,2);assert.equal(session.playOutcomes[1].cleared,false);
  session.replace({sampleId:'compare'});session.start();session.advance('9');session.stop();assert.equal(session.playOutcomes.length,2);
  session.replace({challengeId:'Q1'});session.beginGuide();session.connectPath(['S','A','G']);session.start();session.advance('9');assert.equal(session.playOutcomes.length,2);
});
test('時間切れは100点までの挑戦回数へ含め、成績は作らない',()=>{
  const session=new Session(new LocalRecords(store()));session.replace({challengeId:'Q2'});
  session.challenge=structuredClone(session.challenge);session.challenge.maxDuration='1';session.connectPath(['S','C','G']);session.start();session.advance('5');
  assert.equal(session.result.timeLimitReached,true);assert.equal(session.playOutcomes.length,1);assert.equal(session.playOutcomes[0].cleared,false);assert.equal(session.records.scores().length,0);
});

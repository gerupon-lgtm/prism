import test from 'node:test';
import assert from 'node:assert/strict';
import {dailyProblem,dayNumber} from '../src/content/daily.js';
import {challenges} from '../src/content/challenges.js';
import {challengeProblemIds} from '../src/content/challenge-draw.js';
import {challengeScoreId} from '../src/core/challenge-identity.js';
import {Session} from '../src/app/session.js';
import {LocalRecords} from '../src/core/storage.js';
import {PlayLog,PLAY_LOG_KEY,summarize,badges,suggestNext,starText} from '../src/app/play-log.js';

const store=()=>{const values=new Map();return {values,getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value)};};
const dayOf=number=>new Date(number*86400000).toISOString().slice(0,10);
const set=id=>challenges.find(c=>c.id===id).set;
const themes=[...new Set(challenges.map(c=>c.set))].map(id=>({id,name:id,practice:id!=='intro',stages:challenges.filter(c=>c.set===id).map(c=>({id:c.id,problems:challengeProblemIds(c)}))}));

test('曜日ごとに六つのテーマを割り当て、日曜は一定間隔の課題だけにする',()=>{
  const monday=dayNumber('2027-01-04');
  assert.deepEqual([0,1,2,3,4,5].map(i=>set(dailyProblem(dayOf(monday+i)).challengeId)),['delivery','rhythm','sequence','return','mirror','gate']);
  for(let week=0;week<96;week++){const item=challenges.find(c=>c.id===dailyProblem(dayOf(monday+6+week*7)).challengeId);assert(['interval','return-pattern'].includes(item.type));}
});
test('同じ日は同じ問題で、各曜日は全問を出し切るまで重ねない',()=>{
  assert.deepEqual(dailyProblem('2027-01-05'),dailyProblem('2027-01-05'));
  for(let weekday=0;weekday<7;weekday++){const size=weekday===6?96:48,start=dayNumber('2027-01-04')+weekday;assert.equal(new Set(Array.from({length:size},(_,i)=>dailyProblem(dayOf(start+i*7)).problem)).size,size);}
  assert.throws(()=>dailyProblem('2027-1-5'));assert.throws(()=>dailyProblem('2027-13-40'));
});
test('今日の一問は指定した出題で始まり、再挑戦でも変わらず、別の面と案内では解除する',()=>{
  const session=new Session(new LocalRecords(store())),today=dailyProblem('2027-01-08');
  session.replace({challengeId:today.challengeId,drawId:today.drawId,daily:today.day});
  assert.equal(challengeScoreId(session.challenge),today.problem);assert.equal(session.daily,'2027-01-08');
  session.beginGuide();assert.equal(session.daily,null);session.endGuide();assert.equal(session.daily,'2027-01-08');assert.equal(challengeScoreId(session.challenge),today.problem);
  assert.throws(()=>session.replace({challengeId:today.challengeId,drawId:'missing'}));assert.equal(session.daily,'2027-01-08');
  session.replace({challengeId:'Q1'});assert.equal(session.daily,null);
  session.replace({challengeId:'Q1',daily:'2027-01-09'});session.connectPath(['S','A','G']);session.start();session.advance('9');session.stop();assert.equal(session.playOutcomes[0].daily,'2027-01-09');
  session.replace({sampleId:'compare'});assert.equal(session.daily,null);
});
test('星はクリア・100点・一回目の100点で分け、下がらず、翌日は別に数える',()=>{
  const log=new PlayLog(store()),play=(day,cleared,perfect)=>log.record([{problem:'x',cleared,perfect,daily:day}],{day,catalog:themes});
  play('2027-01-01',false,false);assert.equal(log.read().daily['2027-01-01'].stars,0);play('2027-01-01',true,false);assert.equal(log.read().daily['2027-01-01'].stars,1);play('2027-01-01',true,true);assert.equal(log.read().daily['2027-01-01'].stars,2);play('2027-01-01',true,false);
  assert.deepEqual(log.read().daily['2027-01-01'],{problem:'x',tries:4,stars:2,perfectAt:3});play('2027-01-20',true,true);assert.equal(log.read().daily['2027-01-20'].stars,3);
  const summary=summarize(log.read(),themes);assert.equal(summary.dailyClears,2);assert.equal(summary.dailyStars,5);assert.equal(badges(summary).find(b=>b.id==='daily-7').value,2);assert.equal(starText(2),'★★☆');
});
test('0.110.0の記録をそのまま読み、日替わりの欄が壊れている時は上書きしない',()=>{
  const s=store(),old={days:['2026-12-31'],problems:{'Q2@2':{plays:1,clears:1,perfectAt:null}},badges:{}};s.values.set(PLAY_LOG_KEY,JSON.stringify({version:1,value:old}));
  assert.deepEqual(new PlayLog(s).read(),old);new PlayLog(s).record([{problem:'x',cleared:true,perfect:true,daily:'2027-01-01'}],{day:'2027-01-01',catalog:themes});assert.equal(new PlayLog(s).read().problems['Q2@2'].plays,1);
  const broken=JSON.stringify({version:1,value:{...old,daily:{'2027-01-01':{problem:'x',tries:0,stars:9}}}});s.values.set(PLAY_LOG_KEY,broken);assert.throws(()=>new PlayLog(s).read());assert.equal(s.values.get(PLAY_LOG_KEY),broken);
});
test('おすすめは順番に変わり、直前と違うテーマの実在する未達成の問題を一つ示す',()=>{
  const value={days:[],badges:{},problems:{}},known=new Map(themes.flatMap(t=>t.stages.flatMap(s=>s.problems.map(p=>[p,s.id]))));
  let next=suggestNext(value,themes,[],{turn:0,exclude:'delivery'});assert.equal(next.kind,'unplayed');assert.notEqual(next.themeId,'delivery');assert.equal(known.get(next.problem),next.challengeId);
  const rhythm=themes.find(t=>t.id==='rhythm').stages[0].problems,gate=themes.find(t=>t.id==='gate').stages[0].problems;
  for(const p of rhythm.slice(0,6))value.problems[p]={plays:3,clears:3,perfectAt:1};for(const p of gate.slice(0,6))value.problems[p]={plays:1,clears:0,perfectAt:null};
  next=suggestNext(value,themes,[],{turn:1});assert.equal(next.kind,'favorite');assert.equal(next.themeId,'rhythm');assert(!value.problems[next.problem]);
  next=suggestNext(value,themes,[],{turn:2});assert.equal(next.kind,'growing');assert.equal(next.themeId,'gate');assert(value.problems[next.problem]);
  assert.notEqual(suggestNext(value,themes,[],{turn:2,exclude:'gate'}).themeId,'gate');
  for(const [p] of known)value.problems[p]={plays:1,clears:1,perfectAt:1};assert.equal(suggestNext(value,themes),null);
});

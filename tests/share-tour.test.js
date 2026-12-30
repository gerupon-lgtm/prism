import test from 'node:test';
import assert from 'node:assert/strict';
import {intervalTour} from '../src/content/daily.js';
import {challenges} from '../src/content/challenges.js';
import {PlayLog,PLAY_LOG_KEY,tourState,shareText} from '../src/app/play-log.js';
import {Session} from '../src/app/session.js';
import {LocalRecords} from '../src/core/storage.js';

const store=()=>{const values=new Map();return {values,getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value)};};
const tour=intervalTour(),empty=()=>({days:[],badges:{},problems:{}});
test('間隔めぐりは一定間隔の96問を重ねず、続けて同じ面を出さない',()=>{
  assert.equal(tour.length,96);assert.equal(new Set(tour.map(i=>i.problem)).size,96);
  assert(tour.every(i=>['interval','return-pattern'].includes(challenges.find(c=>c.id===i.challengeId).type)));
  assert(tour.every((item,i)=>!i||item.challengeId!==tour[i-1].challengeId));
});
test('未クリアを今の場所から順に選び、次に100点未満、全て100点なら終わる',()=>{
  const value=empty(),put=(i,perfect)=>value.problems[tour[i].problem]={plays:1,clears:1,perfectAt:perfect?1:null};
  assert.equal(tourState(value,[],tour).next,tour[0]);put(0,false);put(1,true);assert.equal(tourState(value,[],tour).next,tour[2]);
  assert.equal(tourState(value,[],tour,tour[50].problem).next,tour[51]);value.problems[tour[2].problem]={plays:3,clears:0,perfectAt:null};assert.equal(tourState(value,[],tour).next,tour[2]);
  const scores=[{challenge:tour[2].problem,score:{numerator:'100',denominator:'1'}}];assert.equal(tourState(value,scores,tour).next,tour[3]);
  for(let i=1;i<96;i++)put(i,true);assert.equal(tourState(value,[],tour,tour[40].problem).next,tour[0]);
  put(0,true);const done=tourState(value,[],tour,tour[95].problem);assert.equal(done.next,null);assert.equal(done.perfect,96);
  assert.equal(tourState(value,[],tour,tour[95].problem).cleared,96);
});
test('間隔めぐりの印は同じ巡回だけに付き、案内の後は元へ戻る',()=>{
  const s=new Session(new LocalRecords(store()));s.replace({...tour[5],tour:true});assert.equal(s.tour,true);assert.equal(s.challenge.draw.id,tour[5].drawId);
  s.beginGuide();assert.equal(s.tour,false);s.endGuide();assert.equal(s.tour,true);s.replace({challengeId:'Q1'});assert.equal(s.tour,false);
});
test('送る文は星と挑戦回数だけを示し、100点後の再挑戦で回数を変えない',()=>{
  const log=new PlayLog(store()),catalog=[],play=(cleared,perfect)=>log.record([{problem:'x',cleared,perfect,daily:'2027-01-08'}],{day:'2027-01-08',catalog});
  play(true,false);assert.equal(shareText('2027-01-08','鏡で光を導く',log.read().daily['2027-01-08']),'PRISM NOTES 今日の一問（1/8）\nテーマ：鏡で光を導く\n★☆☆ 1回挑戦してクリア\nhttps://prism.sikumilab.com/');
  play(false,false);play(true,true);play(true,true);const record=log.read().daily['2027-01-08'];assert.equal(record.tries,4);assert.equal(record.perfectAt,3);assert.match(shareText('2027-01-08','T',record),/★★☆ 3回目で100点/);
  assert.match(shareText('2027-01-08','T',{problem:'x',tries:5,stars:2}),/★★☆ 100点\n/);assert.match(shareText('2027-01-08','T',{problem:'x',tries:4,stars:3}),/★★★ 1回目で100点/);
});
test('0.111.0の日替わり記録を読み、不正な回数は上書きしない',()=>{
  const s=store(),value={...empty(),daily:{'2026-12-31':{problem:'x',tries:2,stars:2}}};s.values.set(PLAY_LOG_KEY,JSON.stringify({version:1,value}));assert.deepEqual(new PlayLog(s).read(),value);
  new PlayLog(s).record([{problem:'x',cleared:true,perfect:true,daily:'2026-12-31'}],{day:'2026-12-31',catalog:[]});assert.equal(new PlayLog(s).read().daily['2026-12-31'].perfectAt,undefined);
  value.daily['2026-12-31'].perfectAt=9;s.values.set(PLAY_LOG_KEY,JSON.stringify({version:1,value}));assert.throws(()=>new PlayLog(s).read());
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {Simulation} from '../src/core/simulation.js';
import {Session} from '../src/app/session.js';
import {LocalRecords} from '../src/core/storage.js';
import {challenges} from '../src/content/challenges.js';
import {drawChallenge} from '../src/content/challenge-draw.js';
import {scoredRoute,clearReason} from '../src/core/clear-insight.js';

const session=()=>{const values=new Map();return new Session(new LocalRecords({getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,v)}));};
function run(id,paths){const s=session();s.replace({challengeId:id});for(const path of paths)s.connectPath(path);s.start();s.advance('30');s.stop();return s;}
const reason=s=>clearReason(s.run,s.runContext.challenge,s.result,name=>name);

test('最短でないクリアは理由だけを示し、満点・失敗では示さない',()=>{
  const slow=run('Q2',[['S','C','G']]);assert.equal(slow.result.state,'achieved');assert.equal(reason(slow),'もっと早く届く道があります。');assert.deepEqual([...scoredRoute(slow.run,slow.challenge).edges].sort(),['CG','SC']);
  assert.equal(reason(run('Q2',[['S','A','C','G']])),'');assert.equal(reason(run('Q2',[['S','C']])),'');
  assert.match(reason(run('Q3',[['S','A','C','G']])),/本数/);
});
test('分岐の親をたどり、最後に鳴った鐘までの道だけを返す',()=>{
  const nodes=[{id:'S',kind:'source',x:0,y:0,process:'0.5'},{id:'A',kind:'prism',x:0,y:0,process:'0.5'},{id:'G1',kind:'goal',x:0,y:0,process:'0'},{id:'G2',kind:'goal',x:0,y:0,process:'0'}];
  const edges=[['SA','S','A','1'],['A1','A','G1','1'],['A2','A','G2','2']].map(([id,from,to,time])=>({id,from,to,time}));
  const simulation=new Simulation({mode:'spread',target:'all',nodes,edges});simulation.advanceUntil('9');
  const challenge={type:'delivery-all',goals:['G1','G2'],baseline:'3'};
  assert.deepEqual([...scoredRoute(simulation,challenge).edges].sort(),['A2','SA']);
  assert.equal(clearReason(simulation,challenge,{state:'achieved',score:{numerator:'90',denominator:'1'}},id=>id),'最後に鳴ったのはG2です。ここへ、もっと早く届けられます。');
});
test('開閉を待った時は待ちを理由にし、待たない時は出さない',()=>{
  const s=session();s.replace({challengeId:challenges[36].id});
  const candidates=s.challenge.candidates,first=candidates.find(e=>e.from==='S'),paths=candidates.filter(e=>e.from===first.to&&e.to===s.challenge.goals[0]);
  s.connectPath(['S',first.to,...(paths.length?[s.challenge.goals[0]]:[])]);
  const seen=new Set();for(let i=0;i<40;i++){s.start({phaseOffset:String(i/10)});s.advance('30');if(s.result.state==='achieved')seen.add(scoredRoute(s.run,s.challenge).gateWaits.length>0?/開くのを待ちました/.test(reason(s)):!/待ちました/.test(reason(s)));s.stop();}
  assert.deepEqual([...seen],[true]);
});
test('全42面の種類に理由があり、満点の秒数や候補を文へ含めない',()=>{
  for(const authored of challenges){
    const challenge=drawChallenge(authored,{random:()=>0}),goal=challenge.goal??challenge.goals[0];
    const fake={records:[],arrivals:()=>[{node:goal,particle:1,time:'9'}],circuit:{time:{ticks:v=>BigInt(Math.round(Number(v)*100)),format:String},nodes:new Map()}};
    const text=clearReason(fake,challenge,{state:'achieved',evaluatedTime:'9',score:{numerator:'80',denominator:'1'}});
    assert(text.length>0&&text.length<=60,challenge.id);assert(!text.includes(challenge.baseline+'秒'));
  }
});

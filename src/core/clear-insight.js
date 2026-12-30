import {perfectScore} from './evaluation.js';

// The arrival that decides the score. Interval challenges are scored by their
// first bell, every other multi-bell challenge by the last required one.
export function scoredArrivals(run,challenge){
  if(challenge.type==='return-pattern')return [run.arrivals(challenge.goal)[challenge.count-1]].filter(Boolean);
  if(!['delivery-all','bell-sequence'].includes(challenge.type))return run.arrivals(challenge.goal).slice(0,1);
  const firsts=challenge.goals.map(goal=>run.arrivals(goal)[0]).filter(Boolean),ticks=item=>run.circuit.time.ticks(item.time);
  const last=firsts.reduce((latest,item)=>ticks(item)>latest?ticks(item):latest,-1n);
  return firsts.filter(item=>ticks(item)===last);
}

// Only wires the player's own light actually travelled are returned. This never
// looks at candidates or at the perfect circuit.
export function scoredRoute(run,challenge){
  const arrivals=scoredArrivals(run,challenge),lineage=new Set(),parents=new Map();
  for(const row of run.records)if(row.particle!==null)parents.set(row.particle,row.parent);
  for(const arrival of arrivals)for(let id=arrival.particle;id!=null&&!lineage.has(id);id=parents.get(id))lineage.add(id);
  const edges=new Set(),waits=new Map();
  for(const row of run.records){
    if(!lineage.has(row.particle))continue;
    if(row.type==='travel')edges.add(row.edge);
    if(row.type==='process-start'&&run.circuit.nodes.get(row.node)?.gate){
      const wait=run.circuit.time.ticks(row.wait);
      if(wait>0n)waits.set(row.node,(waits.get(row.node)??0n)+wait);
    }
  }
  return {goals:arrivals.map(item=>item.node),edges,gateWaits:[...waits].map(([node,wait])=>({node,wait:run.circuit.time.format(wait)}))};
}

// Say why a cleared challenge stayed below 100 without giving away the answer:
// no perfect time, no better wire and no remaining difference.
export function clearReason(run,challenge,result,nameOf=id=>id){
  if(result?.state!=='achieved'||!result.score||perfectScore(result.score))return '';
  const route=scoredRoute(run,challenge);
  if(route.gateWaits.length)return `${route.gateWaits.map(item=>nameOf(item.node)).join('・')}が開くのを待ちました。鳴らすタイミングや道を変えると、もっと早くできます。`;
  const last=route.goals.map(nameOf).join('と');
  switch(challenge.type){
    case 'time-hops':{
      const ticks=value=>run.circuit.time.ticks(value);
      if(ticks(result.evaluatedTime)===ticks(challenge.baseline))return '早さは十分です。もっと少ない本数でも届きます。';
      return 'もっと早く届く道があります。';
    }
    case 'edge-fault':return '道が止まったときの回り道を、もっと早くできます。';
    case 'prism-fault':return 'プリズムが止まったときの回り道を、もっと早くできます。';
    case 'interval':return '間隔は合っています。1回目の鐘を、もっと早く鳴らせます。';
    case 'return-pattern':return `間隔は合っています。${challenge.count}回目の鐘までを、もっと早くできます。`;
    case 'bell-sequence':return `${challenge.intervals?'順番と間隔':'順番'}は合っています。最後の${last}までを、もっと早くできます。`;
    case 'delivery-all':if(challenge.goals.length>1)return `最後に鳴ったのは${last}です。ここへ、もっと早く届けられます。`;
  }
  return 'もっと早く届く道があります。';
}

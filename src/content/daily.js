import {challenges} from './challenges.js';
import {challengeProblemIds,drawIdOf} from './challenge-draw.js';

// Monday to Saturday follow the six practice sets. Sunday collects every
// problem whose rule is an even interval.
export const WEEKDAY_SETS=Object.freeze(['delivery','rhythm','sequence','return','mirror','gate']);
const DAY_MS=86400000;
export function dayNumber(day){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(day))throw new Error('日付が不正です。');
  const time=Date.parse(`${day}T00:00:00Z`);if(!Number.isFinite(time))throw new Error('日付が不正です。');
  return time/DAY_MS;
}
// 「間隔めぐり」 visits every even-interval problem. Each round offers all
// twelve stages once, so neighbouring problems never share a layout.
export function intervalTour(){
  const stages=challenges.filter(challenge=>['rhythm','return'].includes(challenge.set)).map(challenge=>({id:challenge.id,problems:challengeProblemIds(challenge)}));
  return Array.from({length:Math.max(...stages.map(stage=>stage.problems.length))},(_,round)=>stages.filter(stage=>stage.problems[round]).map(stage=>({challengeId:stage.id,problem:stage.problems[round],drawId:drawIdOf(stage.problems[round])}))).flat();
}
// The calendar day alone selects the problem: no communication, the same
// question on every device, and no repeat until a weekday's set is exhausted.
export function dailyProblem(day){
  const number=dayNumber(day),weekday=((number+3)%7+7)%7,week=Math.floor((number+3)/7);
  const interval=weekday===6,stages=challenges.filter(challenge=>interval?['rhythm','return'].includes(challenge.set):challenge.set===WEEKDAY_SETS[weekday]);
  const count=stages.length*8,index=((week%count)+count)%count,at=index%stages.length;
  const challenge=stages[at],problems=challengeProblemIds(challenge),problem=problems[(Math.floor(index/stages.length)+at*3)%problems.length];
  return {day,challengeId:challenge.id,problem,drawId:drawIdOf(problem),theme:interval?'一定間隔で鳴らす':challenge.setName};
}

import { randomVariants } from './random-variants.js';
import { returnVariants } from './return-variants.js';
import { mirrorVariants } from './mirror-variants.js';
import { gateVariants } from './gate-variants.js';
import { RANDOM_CHALLENGE_REVISION,challengeScoreId } from '../core/challenge-identity.js';

const bankFor=authored=>randomVariants[authored.id]??returnVariants[authored.id]??mirrorVariants[authored.id]??gateVariants[authored.id];
// Every problem that a stage can currently draw, as used by the score records.
export function challengeProblemIds(authored){
  if(Number(authored.id.slice(1))<=6)return [challengeScoreId(authored)];
  return bankFor(authored).map(item=>challengeScoreId({...authored,draw:{id:item.id}}));
}

export function drawIdOf(problem){return problem.split('/random-')[1]?.replace(/^\d+-/,'')??null;}

export function drawChallenge(authored,{previousId=null,random=Math.random,drawId=null}={}){
  if(Number(authored.id.slice(1))<=6)return structuredClone(authored);
  const bank=bankFor(authored);
  if(!bank?.length)throw new Error('この課題の検査済み出題がありません。');
  if(drawId!==null&&!bank.some(item=>item.id===drawId))throw new Error('指定された出題が見つかりません。');
  const previous=bank.find(item=>item.id===previousId);
  const choices=drawId!==null?bank.filter(item=>item.id===drawId):bank.length>1?bank.filter(item=>previous?.family===undefined?item.id!==previousId:item.family!==previous.family):bank;
  if(!choices.length)throw new Error('異なる満点配線の出題がありません。');
  const value=random();
  if(!Number.isFinite(value)||value<0||value>=1)throw new Error('出題の抽選に失敗しました。');
  const selected=choices[Math.floor(value*choices.length)];
  if(selected.baseVersion!==authored.version||selected.times.length!==authored.candidates.length)throw new Error('出題と課題の版が一致しません。');
  const challenge=structuredClone(authored);
  challenge.candidates=challenge.candidates.map((edge,i)=>({...edge,time:selected.times[i]}));
  challenge.baseline=selected.baseline;challenge.maxDuration=selected.maxDuration;
  challenge.draw={id:selected.id,revision:RANDOM_CHALLENGE_REVISION,number:bank.indexOf(selected)+1};
  return challenge;
}

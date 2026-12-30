import { Session } from '../app/session.js';
import {StoryProgress,StoryTransition,STORY_BEFORE_STAGE,MAX_STORY_TRANSITION_MS} from '../app/story-progress.js';
import {createStoryReader} from './story-reader.js';
import { LocalRecords } from '../core/storage.js';
import { TimeScale } from '../core/time.js';
import { displayScore,perfectScore,compareScores } from '../core/evaluation.js';
import { matchesChallengeScore,challengeScoreId } from '../core/challenge-identity.js';
import { challenges,challengeLabel,challengeNumber } from '../content/challenges.js';
import {arrivalFrequencies} from '../content/bell-pitches.js';
import { samples } from '../content/samples.js';
import { Board } from './board.js';
import { Chime } from './audio.js';
import { playbackDiagnosticText,loadAudioLatency,saveAudioLatency,latencyFromMilliseconds,DEFAULT_AUDIO_LATENCY_SECONDS } from './playback-diagnostics.js';
import { Offline } from './offline.js';
import { updateSafety } from '../app/update-safety.js';
import { LoadMeter } from './load-meter.js';
import { OrientationLayout } from './orientation.js';
import { EndWait } from './end-wait.js';
import { TimeoutMotion } from './timeout-motion.js';
import { ResultTimingPreference,RESULT_TIMING_STORAGE_KEY,validResultWaitMs } from './result-timing.js';
import { partName,objectName } from './labels.js';
import { PerfectCelebration } from './celebration.js';
import { OutcomeSound } from './outcome-sound.js';
import { DesktopLayout } from './desktop-layout.js';
import { TutorialGuide } from './tutorial-guide.js';
import { MotionPreference,MOTION_OPTIONS,MOTION_STORAGE_KEY } from './motion.js';
import { PARTS,PLAY_GUIDE,helpArt } from './help.js';
import { tutorialContent } from './tutorial-content.js';
import { TouchConfirm } from './touch-confirm.js';
import { WireLimitNotice } from './wire-limit-notice.js';
import { clearReason } from '../core/clear-insight.js';
import { PlayLog,TENDENCY_MINIMUM,summarize,badges,nextStage,suggestNext,starText,localDay,tourState,shareText } from '../app/play-log.js';
import { challengeProblemIds,drawIdOf } from '../content/challenge-draw.js';
import { dailyProblem,dayNumber,intervalTour } from '../content/daily.js';

const $ = id => document.getElementById(id);
function setText(id,value){const node=$(id);if(node.textContent!==value)node.textContent=value;}
function element(tag,text='',attributes={}) {
  const item=document.createElement(tag);item.textContent=text;
  for(const [name,value] of Object.entries(attributes))item.setAttribute(name,value);
  return item;
}
function button(text,action,attributes={}) {
  const item=element('button',text,{type:'button',title:text,'aria-label':text,...attributes});item.addEventListener('click',()=>attempt(action));return item;
}
const load=new LoadMeter();
const endWait=new EndWait();
const timeoutMotion=new TimeoutMotion();
const LAUNCH_DELAY_MS=250;
const storage={getItem:key=>load.measure('records',()=>window.localStorage.getItem(key)),setItem:(key,value)=>load.measure('records',()=>window.localStorage.setItem(key,value))};
const resultTiming=new ResultTimingPreference(storage),runTimings=new WeakMap();
// A setting saved while paused applies to the next experiment, never to the
// presentation deadline or continuation of the existing one.
function timingFor(run=session.run){
  if(!run)return resultTiming.values;
  if(!runTimings.has(run))runTimings.set(run,resultTiming.values);
  return runTimings.get(run);
}
const audioComparison=new URL(location.href).searchParams.get('audioLatency');
const session=new Session(new LocalRecords(storage)),chime=new Chime({latencyHint:['interactive','playback'].includes(audioComparison)?audioComparison:loadAudioLatency(storage)});
const playLog=new PlayLog(storage);
let playLogError='',newBadges=new WeakMap(),playCatalog=null;
const storyProgress=new StoryProgress(challenges.map(challenge=>challenge.id));
const storyTransition=new StoryTransition();
let story=null,pendingStory=null;
const dialog=$('dialog'),body=$('dialog-body'),actions=$('dialog-actions');
const motion=new MotionPreference(storage,document.documentElement,matchMedia('(prefers-reduced-motion:reduce)'));
motion.changed=()=>{refreshMotionSettings();story?.syncSettings();};
let conditionCuePending=false,conditionCueFrame=null;
function cancelConditionCue(){
  if(conditionCueFrame!==null)cancelAnimationFrame(conditionCueFrame);
  conditionCueFrame=null;conditionCuePending=false;$('challenge-info').classList.remove('condition-start-cue');
}
function requestConditionCue(){
  cancelConditionCue();conditionCuePending=session.mode==='challenge'&&!session.guide;scheduleConditionCue();
}
function scheduleConditionCue(){
  if(!conditionCuePending||conditionCueFrame!==null)return;
  conditionCueFrame=requestAnimationFrame(()=>{
    conditionCueFrame=null;
    if(session.mode!=='challenge'||session.guide){cancelConditionCue();return;}
    const card=$('challenge-info');
    // An introductory dialog may cover a newly entered stage. Wait until its
    // conditions are actually visible, without replaying on ordinary renders.
    if(document.hidden||updating||dialog.open||story?.active||!$('title-screen').hidden||session.view.recordsOpen||!card.getClientRects().length)return;
    conditionCuePending=false;card.classList.remove('condition-start-cue');void card.offsetWidth;card.classList.add('condition-start-cue');
  });
}
function finishConditionCue(event){
  if(event.target!==$('challenge-info')||!['condition-start-glow','condition-start-still'].includes(event.animationName))return;
  if(!event.target.getAnimations().some(animation=>animation.animationName.startsWith('condition-start-')&&animation.playState==='running'))event.target.classList.remove('condition-start-cue');
}
document.addEventListener('animationend',finishConditionCue);
document.addEventListener('animationcancel',finishConditionCue);
window.addEventListener('storage',event=>{
  if(event.key===MOTION_STORAGE_KEY||event.key===null)motion.reload();
  if(event.key===RESULT_TIMING_STORAGE_KEY||event.key===null)resultTiming.reload();
});
const wireDelete=$('wire-delete-toast');
let pendingWireDelete=null,deleteNeedsPress=false,deleteTouchConfirm=null;
let settingsTapGuard=null;
let gatePreviewKey=null,gatePreviewStarted=0,gatePreviewFrame=-1,pendingGatePhase=null;
function previewGatePhase(now=performance.now()){
  const key=session.mode==='challenge'?session.challenge:session.circuit.nodes;
  if(key!==gatePreviewKey){gatePreviewKey=key;gatePreviewStarted=now;gatePreviewFrame=-1;}
  return String(Math.floor(Math.max(0,now-gatePreviewStarted)/100)/10);
}
// A second tap at the same board position must not activate the new dialog behind it.
function blockedSettingsTap(event){return settingsTapGuard&&performance.now()<settingsTapGuard.until&&Math.hypot(event.clientX-settingsTapGuard.x,event.clientY-settingsTapGuard.y)<24;}
for(const type of ['pointerdown','click'])dialog.addEventListener(type,event=>{
  if(blockedSettingsTap(event)){event.preventDefault();event.stopImmediatePropagation();}
},true);
let message='',recordCapacity=1,recordResize=false,clockAnchor=null,dialogPage=null,dialogLayout=null,updating=false,clearedConnections=null,startPrelude=null;
// This is an entry choice, not a new circuit or saved-score mode.
let selectionPlay=false;
const dismissedClears=new WeakSet();
let clearToastRun=null,clearToastCircuit=null;
const dismissedFailures=new WeakSet();
let failureToastRun=null,failureToastCircuit=null;
const shownTutorialClears=new WeakSet();
let tutorialClearFrame=null,tutorialExample=false;
const wireLimitNotice=new WireLimitNotice($('wire-limit-notice'),$('wire-budget'),$('board'));
const board=new Board($('board'),session,render,settings,notify,()=>chime.wire(),showWireDelete,limit=>wireLimitNotice.show(limit));
const celebration=new PerfectCelebration(board.fireworksLayer,()=>board.element.viewBox.baseVal);
const outcomeSound=new OutcomeSound(chime);
const orientation=new OrientationLayout($('app'));
const desktop=new DesktopLayout();
const tutorialGuide=new TutorialGuide($('guide-bar'),$('board'),$('result-line'));
const offline=new Offline(()=>{updateNotice();if(dialog.open&&$('dialog-title').textContent==='オフラインと更新')offlineStatus();});
story=createStoryReader({chime,motion,onToggleSound:toggleSound,version:offline.version});
function prepareStory(){
  storyTransition.cancel();
  cancelConditionCue();cancelStart();cancelWireDelete();board.cancelAll();celebration.cancel();
  session.pause('story');chime.stop('story');clockAnchor=null;
  if(dialog.open)close();$('clear-toast').hidden=true;$('failure-toast').hidden=true;
}
function playStory(block,initialId=null){
  prepareStory();
  story.open({block,initialId,done:()=>{pendingStory=null;if(block==='E'){showTitle();return;}render();maybeMirrorIntro();requestConditionCue();},exit:checkpoint=>{pendingStory=checkpoint;showTitle();}});
}
function storyGallery(initialId=null){
  const fromTitle=!$('title-screen').hidden;prepareStory();
  const back=()=>{render();if(fromTitle)$('title-story').focus({preventScroll:true});else menu();};
  story.open({initialId,done:back,exit:back});
}
// Font, orientation and update-button changes can finish laying out after render.
// Reposition existing result notices from the final bounds, without redrawing
// or moving the circuit and without replaying any result sound.
let noticesFrame=null;
function scheduleNotices(){
  if(noticesFrame!==null)return;
  noticesFrame=requestAnimationFrame(()=>{noticesFrame=requestAnimationFrame(()=>{
    noticesFrame=null;
    // WebKit may report the preceding SVG scale while the rotated layout is
    // changing. Refresh only display sizes once its screen matrix has settled.
    const matrix=board.world.getScreenCTM(),scale=matrix&&Math.hypot(matrix.a,matrix.b);
    if(scale&&!board.gesture&&Math.abs(Math.max(1,(board.desktop?0.8:0.5)/scale)-board.fontFactor)>0.001)board.render();
    renderClearToast();renderFailureToast();
  });});
}
const noticesResize=new ResizeObserver(scheduleNotices);
for(const node of [$('board'),$('result-line'),document.querySelector('header')])noticesResize.observe(node);
let soundUnlock=null,automaticSoundFailed=false;
// Create/resume audio inside an actual user action. A pending resume must never
// overwrite an explicit mute, and opening a page alone must not start audio.
function prepareAutomaticSound(event){
  if(!event.isTrusted||event.target.closest('#sound,#ending-screen')||chime.muted||automaticSoundFailed||chime.context?.state==='running')return;
  soundUnlock??=chime.unlock().catch(error=>{automaticSoundFailed=true;failure(error);}).finally(()=>{soundUnlock=null;});
}
document.addEventListener('click',prepareAutomaticSound,true);
// The action may disable its own button (notably Stop). Eligibility belongs
// to the accepted press, before that action changes the controls.
const buttonPresses=new WeakMap();
document.addEventListener('click',event=>{
  const target=event.target.closest('button');if(target&&!target.disabled)buttonPresses.set(event,target);
},true);

function updateNotice(){
  $('update-notice').hidden=!offline.state.update;
  const control=$('title-update');control.hidden=!offline.state.update;control.disabled=updating;
  control.textContent='更新';
  control.setAttribute('aria-label','準備できた更新を適用する');
  control.setAttribute('aria-busy',String(offline.state.checking));
}

document.addEventListener('click',event=>{
  const target=buttonPresses.get(event);if(!target)return;
  if(target.closest('#story-screen,#ending-screen'))return;
  // An action can hide its own button before this bubbling listener runs.
  // Hidden CSS animations never finish and would replay on the next reveal.
  target.classList.remove('button-response');if(!motion.reduced&&target.getClientRects().length){void target.offsetWidth;target.classList.add('button-response');}
  if(target.id!=='sound')chime.tap();
});
function finishButtonResponse(event){
  if(event.animationName!=='button-response')return;
  // A delayed cancellation from a repeated press must not erase the new press.
  if(!event.target.getAnimations().some(animation=>animation.animationName==='button-response'&&animation.playState==='running'))event.target.classList.remove('button-response');
}
document.addEventListener('animationend',finishButtonResponse);
document.addEventListener('animationcancel',finishButtonResponse);

function notify(text) { message=text;if(!$('title-screen').hidden)$('title-error').textContent=text;render(false); }
function attempt(action) {
  try {const pending=action();if(pending?.catch)pending.catch(failure);}
  catch(error){failure(error);}
}
function failure(error) {
  if(dialog.open)$('dialog-error').textContent=error.message;
  else notify(error.message);
}
function open(title,{naturalEnding=false}={}) {
  storyTransition.cancel();
  $('challenge-info').classList.remove('condition-start-cue');
  settingsTapGuard=null;
  board.mirrorPreview=null;
  board.cancelAll();cancelWireDelete();
  celebration.cancel();cancelStart();
  const preserveTail=naturalEnding&&session.run?.status==='stopped'&&session.run.exhausted;
  session.pause('dialog');chime.stop(preserveTail?'completed':'dialog',{preserveTap:true,preserveTail});clockAnchor=null;
  $('dialog-title').textContent=title;dialog.classList.remove('menu-dialog','settings-dialog','time-dialog','challenge-dialog','motion-dialog','result-timing-dialog','help-dialog','mirror-intro','tutorial-clear-dialog','journey-dialog','journey-theme','next-suggestion','share-dialog');body.replaceChildren();body.className='';actions.replaceChildren();$('dialog-error').textContent='';$('dialog-info').hidden=true;dialogPage=null;dialogLayout=null;
  document.body.classList.remove('input-focus');
  if(!dialog.open)dialog.showModal();render(false);
}
function close() { if(updating)return;board.mirrorPreview=null;dialog.close();document.body.classList.remove('input-focus');dialogPage=null;render(); }
dialog.addEventListener('close',()=>{if(dialog.open)return;board.mirrorPreview=null;document.body.classList.remove('input-focus');dialogPage=null;render();});
dialog.addEventListener('cancel',event=>{if(updating){event.preventDefault();return;}document.body.classList.remove('input-focus');});
document.addEventListener('focusin',event=>{if(event.target.matches('input[type=text],input:not([type])'))event.target.select();});
// Safari can collapse focus-time selection during the pointer's default click.
// Reapply it only for a newly focused field; later clicks can position the caret.
let selectAfterClick=null;
document.addEventListener('pointerdown',event=>{const field=event.target.closest('input[type=text],input:not([type])');selectAfterClick=field&&document.activeElement!==field?field:null;},true);
document.addEventListener('click',event=>{
  const field=selectAfterClick;selectAfterClick=null;
  if(field===event.target)requestAnimationFrame(()=>{if(document.activeElement===field)field.select();});
});

function challengeGoal(challenge){
  const bell=id=>partName(challenge.nodes.find(point=>point.id===id),challenge.nodes);
  if(challenge.type==='return-pattern')return `星で再分岐し、鐘の最初の${challenge.count}回を${challenge.interval}秒間隔に`;
  if(challenge.type==='bell-sequence'){
    const names=challenge.goals.map(bell);
    if(!challenge.intervals)return `${names.join('→')}の順に鳴らす`;
    if(new Set(challenge.intervals).size===1)return `${challenge.intervals[0]}秒間隔で${names.join('→')}の順に鳴らす`;
    return `${names[0]}の${challenge.intervals.map((gap,index)=>`${index?'さらに':''}${gap}秒後に${names[index+1]}`).join('、')}を鳴らす`;
  }
  if(challenge.type==='delivery-all'){const names=challenge.goals.map(bell);return names.length===1?`${names[0]}に届ける`:`${names.join('・')}すべてに届ける`;}
  if(challenge.type==='interval')return `鐘を${challenge.interval}秒間隔で${challenge.count}回鳴らす`;
  return ({time:`${bell(challenge.goal)}へより早く届ける`,'time-hops':`${bell(challenge.goal)}へ早く・少ない道で届ける`,'edge-fault':`どの道が1本止まっても${bell(challenge.goal)}へ`,'prism-fault':`どのプリズムが1つ止まっても${bell(challenge.goal)}へ`}[challenge.type]);
}
function fitConditionCard(){
  const goal=$('challenge-goal');
  if($('challenge-info').hidden||desktop.active||$('app').classList.contains('text-enlarged')||!goal.clientWidth)return;
  const style=getComputedStyle(goal),key=JSON.stringify([goal.clientWidth,style.font,style.letterSpacing,document.fonts.status]);
  if(fitConditionCard.key===key)return;
  const context=fitConditionCard.context??=document.createElement('canvas').getContext('2d');
  context.font=style.font||`${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  // Use the longest condition in the whole set, never the currently selected
  // stage. Changing stages therefore cannot add or remove a reserved line.
  const lines=challenges.every(challenge=>context.measureText(challengeGoal(challenge)).width<=goal.clientWidth-2)?1:2;
  goal.style.setProperty('--condition-lines',lines);fitConditionCard.key=key;
}
function scheduleConditionFit(){
  if(scheduleConditionFit.frame!=null)return;
  scheduleConditionFit.frame=requestAnimationFrame(()=>{scheduleConditionFit.frame=null;fitConditionCard();});
}
function render(redraw=true,{records=true}={}) {
  story?.syncSettings();
  scheduleConditionCue();
  const aiming=Boolean(board.mirrorAim&&session.editable&&!startPrelude&&!dialog.open&&!story?.active&&$('title-screen').hidden);
  $('mirror-controls').hidden=!aiming;
  if(aiming){const target=board.mirrorAim.target;setText('mirror-status',target?`${objectName(target,session.circuit)}へ`:'円周をなぞる');$('mirror-status').title='回転盤の円周は、どこからでも指でなぞれます。相手に光が吸い付いたら離して結線します。周囲のタップか×で終了。左右ボタンでも相手を選べます。';}
  const readableFont=parseFloat(getComputedStyle(document.documentElement).fontSize),textEnlarged=readableFont>=20;
  // Enlarged text on a short portrait screen needs the existing full-text
  // entries, rather than a heading that leaves too little room to connect parts.
  const compact=innerHeight<=300||textEnlarged&&(innerHeight<=360||innerHeight<=480&&innerWidth<innerHeight);
  document.documentElement.style.setProperty('--layout-font',`${readableFont}px`);
  document.documentElement.style.setProperty('--layout-footer-font',getComputedStyle(document.querySelector('footer')).fontSize);
  $('app').classList.toggle('text-enlarged',textEnlarged);
  $('app').classList.toggle('compact',compact);
  const narrowControls=textEnlarged||compact||Math.abs(orientation.rotation)===90;
  setText('add-prism',narrowControls?'◇＋':'＋プリズム');setText('add-goal',narrowControls?'鐘＋':'＋鐘');
  const canRestore=clearedConnections?.cleared===session.circuit;
  setText('clear-wires',canRestore?'戻す':desktop.active?'配線クリア':textEnlarged?'消去':'クリア');$('clear-wires').setAttribute('aria-label',canRestore?'クリアした配線を戻す':'配線をすべてクリア');
  $('clear-wires').disabled=Boolean(startPrelude)||!session.editable||(!canRestore&&!session.circuit.edges.length);
  $('magnifier-toggle').setAttribute('aria-pressed',String(board.magnifier.enabled));
  setText('magnifier-toggle',desktop.active?`操作補助 ${board.magnifier.enabled?'ON':'OFF'}`:textEnlarged?'補助':board.magnifier.enabled?'補助ON':'補助OFF');
  const allTimes=session.view.showAllTimes!==false;
  $('candidate-times').hidden=session.mode!=='challenge';$('candidate-times').setAttribute('aria-pressed',String(allTimes));
  setText('candidate-times',textEnlarged?(allTimes?'全秒':'候補'):(allTimes?'秒数 全体':'秒数 候補'));
  $('candidate-times').title=allTimes?'進める候補の秒数だけに絞る':'全候補の秒数を表示する';
  $('records-panel').hidden=!session.view.recordsOpen;
  if(!session.view.recordsOpen)document.body.classList.remove('records-fullscreen');
  setText('title',session.guide?(session.guide.mode==='challenge'?(session.guide.step>=5?'三つの響きをつなぐ':'光の道をつくる'):'自由に試してみよう'):session.mode==='challenge'?`${challengeLabel(session.challenge)} ${session.challenge.name}`:session.name||'自由');
  $('app').dataset.problemId=session.challenge?.draw?.id??'';
  $('app').dataset.mode=session.mode;
  const stageNavigation=selectionPlay&&session.mode==='challenge'&&!session.guide&&!session.daily;
  $('app').classList.toggle('selection-play',stageNavigation||Boolean(session.daily)&&Math.abs(orientation.rotation)===90);
  const stageIndex=challenges.findIndex(item=>item.id===session.challenge?.id);
  $('stage-previous').hidden=$('stage-next').hidden=!stageNavigation;
  $('stage-previous').disabled=Boolean(startPrelude)||stageIndex<=0;
  $('stage-next').disabled=Boolean(startPrelude)||stageIndex<0||stageIndex===challenges.length-1;
  if(session.tour){const at=currentTourIndex();$('stage-previous').disabled=Boolean(startPrelude)||at<=0;$('stage-next').disabled=Boolean(startPrelude)||at>=tourProblems().length-1;$('stage-previous').setAttribute('aria-label','前の問題へ');$('stage-next').setAttribute('aria-label','次の問題へ');}
  else{$('stage-previous').setAttribute('aria-label','前の面へ');$('stage-next').setAttribute('aria-label','次の面へ');}
  $('condition-info').setAttribute('aria-label',stageNavigation&&!session.tour?`${challengeLabel(session.challenge)} ${session.challenge.name}。課題を選ぶ`:'現在の条件を読む');
  setText('heading-symbol',stageNavigation&&!session.tour?'⌄':'ⓘ');
  const goal=session.mode==='challenge'?challengeGoal(session.challenge):'';
  setText('condition',session.mode==='challenge'?`${session.daily?'今日の一問・':session.tour?`間隔めぐり ${currentTourIndex()+1}/${tourProblems().length}`:''}${session.tour?'':session.challenge.setName??'実践'}${session.challenge.draw?'・出題'+session.challenge.draw.number:''}・${session.challenge.stage}`:`${session.circuit.mode==='spread'?'分かれて広がる':'最速経路'}・${session.circuit.nodes.length}点 ${session.circuit.edges.length}本${session.dirty?'・未保存':''}`);
  $('challenge-info').hidden=session.mode!=='challenge'||Boolean(session.guide);
  setText('challenge-goal',textEnlarged&&Math.abs(orientation.rotation)===90?'課題':goal?.replace(/^祭壇/,'')??'');
  $('challenge-goal').classList.toggle('sequence-objective',session.challenge?.type==='bell-sequence');
  $('challenge-info').setAttribute('aria-label',`${goal}。課題と配線を全文で読む`);
  if(session.mode==='challenge'){
    const used=session.circuit.edges.length,limit=session.challenge.limit;
    const shortCounters=textEnlarged&&Math.abs(orientation.rotation)===90;
    const counter=(label,value)=>{const part=element('span','',{class:'wire-counter'});part.append(element('span',label,{class:'wire-counter-label'}),element('b',String(value),{class:'wire-count'}),element('span',shortCounters?'':'本',{class:'wire-unit'}));return part;};
    $('wire-budget').style.setProperty('--wire-digits',Math.max(1,String(limit).length));
    const budgetKey=JSON.stringify([shortCounters,textEnlarged,desktop.active,limit,used]);
    if($('wire-budget').dataset.layout!==budgetKey){
      $('wire-budget').replaceChildren(counter(`${textEnlarged||desktop.active?'':'配線 '}上限`,limit),counter('使用',used),counter('残り',limit-used));
      $('wire-budget').dataset.layout=budgetKey;
    }
    $('wire-budget').setAttribute('aria-label',`配線：上限${limit}本、使用${used}本、残り${limit-used}本`);
    $('wire-budget').dataset.remaining=String(limit-used);
    if(!stageNavigation&&(compact||shortCounters))setText('title',`課題${challengeNumber(session.challenge)}`);
  }
  $('add-controls').hidden=session.mode!=='free'||!session.editable||Boolean(session.guide);
  for(const kind of ['prism','goal'])$('add-'+kind).setAttribute('aria-pressed',String(board.addKind===kind));
  const run=session.run;
  const startBlockedReason=session.editable?session.startBlockedReason:'';
  $('stage').inert=Boolean(startPrelude);$('stage').classList.toggle('launching',Boolean(startPrelude));
  if(session.editable&&session.playOutcomes.length)savePlays();
  setText('play',startPrelude?'準備中':session.editable?'鐘を鳴らす':run.exhausted?'終了':run.status==='running'?'一時停止':'再開');
  $('play').disabled=session.editable?Boolean(startBlockedReason):run.exhausted;
  $('play').title=startBlockedReason||(!session.editable&&run?.exhausted?'動作は終了しています。停止で編集へ戻れます。':'');
  $('stop').disabled=session.editable&&!startPrelude&&!storyTransition.pending;$('next').disabled=Boolean(startPrelude)||!run||run.status!=='paused'||run.exhausted;
  $('play').dataset.state=startPrelude?'preparing':run?.status??'ready';$('play').setAttribute('aria-pressed',String(run?.status==='running'));
  setText('next',narrowControls?'次へ':'次の動き');
  $('records').setAttribute('aria-pressed',String(session.view.recordsOpen));
  setText('sound-label',chime.muted?'音なし':'音あり');$('sound').setAttribute('aria-pressed',String(!chime.muted));$('sound').setAttribute('aria-label',chime.muted?'音なし':'音あり');
  const execution=run?(run.status==='stopped'?'編集可能':run.exhausted?'動作終了':run.status==='running'?'実行中':'一時停止'):'';
  let text=run?`${execution}｜${run.format()}秒・${run.activeCount}光線`:'';
  if(session.result){
    const stateText=session.result.timeLimitReached?'時間切れ':{pending:'判定待ち',achieved:'達成',failed:'未達成',stopped:'中断',finished:'到着・動作終了',running:'実行中'}[session.result.state];
    text=`${stateText}${session.result.score?' '+displayScore(session.result.score)+'点':''}・${text}`;
    if(session.result.reason&&session.result.state!=='failed')text+='　'+playerReason();
    if(session.result.goals)text+=`　鐘 ${session.result.goals.filter(goal=>goal.first!==null).length}/${session.result.goals.length}${session.result.state==='achieved'?'・全到達 '+session.result.evaluatedTime+'秒':''}`;
  }
  if(run?.pauseReason==='load')text+='　負荷のため一時停止。状態を保持しています。';
  if(session.pendingScores.size)text+=`　成績${session.pendingScores.size}件未保存`;
  $('retry-result').hidden=session.pendingScores.size===0;
  setText('result',[text,message||startBlockedReason].filter(Boolean).join('　'));$('result').classList.toggle('error',Boolean(message));
  // Keep complete details for the existing results dialog and announcements.
  // The play screen needs the current state, not duplicate score/particle text.
  const active=run&&run.status!=='stopped'&&!run.exhausted;
  const summary=session.pendingScores.size&&!active?'成績未保存':message?'状況を確認':startBlockedReason?'点をつないでください':['load','error'].includes(run?.pauseReason)?'一時停止：状況を確認':active?(textEnlarged?execution:`${execution} · ${run.format()}秒`):session.result?'結果を見る':'';
  $('result-info').hidden=!summary||Boolean(session.guide);
  if(active&&!message&&!['load','error'].includes(run.pauseReason)){
    const host=$('result-summary');let time=host.querySelector('.elapsed'),state=host.querySelector('.execution');
    if(!time||!state){time=element('span','',{class:'elapsed'});state=element('span','',{class:'execution'});host.replaceChildren(time,state);}
    if(time.textContent!==`${run.format()}秒`)time.textContent=`${run.format()}秒`;
    if(state.textContent!==` ｜ ${execution}`)state.textContent=` ｜ ${execution}`;
  }else setText('result-summary',summary||(!session.guide&&session.circuit.nodes.some(n=>n.gate)?'開閉を見て、鐘を鳴らしてください':''));
  $('result-info').classList.toggle('error',Boolean(message));
  if(desktop.active){
    setText('desktop-time',`${run?.format()??'0'}秒`);
    $('desktop-score-row').hidden=!session.result?.score;
    setText('desktop-score',session.result?.score?`${displayScore(session.result.score)}点`:'');
    $('desktop-sidebar').classList.toggle('has-guide',Boolean(session.guide));
  }
  const selectedWire=session.circuit.edges.some(edge=>edge.id===session.selection),selectedCandidate=!selectedWire&&session.challenge?.candidates.some(edge=>edge.id===session.selection);
  const selectedMirror=session.circuit.nodes.find(n=>n.id===session.selection)?.kind==='mirror';
  const completeHint=board.addKind?'追加する位置をタップ':session.selection?`${objectName(session.selection,session.circuit,session.challenge?.candidates)}：${selectedWire?'タップで設定・長押しで削除':selectedCandidate?'未結線の候補':selectedMirror?'タップして鏡を回す':'ダブルタップで設定'}`:'起点から候補をなぞって結線';
  $('hint').dataset.fullText=completeHint;$('hint').setAttribute('aria-label',completeHint);
  setText('hint',board.addKind?'位置を選択':session.selection?'設定を開く':'結線の案内');
  $('guide-bar').hidden=!session.guide;
  const guideCopy=tutorialContent(session,matchMedia('(pointer:coarse)').matches,{example:tutorialExample});
  if(session.guide){
    setText('guide-heading',guideCopy.heading);setText('guide-count',guideCopy.count);setText('guide-text',guideCopy.text);setText('guide-note',guideCopy.note);
    $('guide-finish').hidden=!session.guide.readyToFinish;$('guide-skip').hidden=session.guide.readyToFinish;
    $('guide-next').hidden=!guideCopy.canNext;$('guide-example').hidden=!guideCopy.canExample;
    $('guide-example').setAttribute('aria-pressed',String(tutorialExample));$('guide-example').setAttribute('aria-label',tutorialExample?'お手本を隠す':'お手本を見る');setText('guide-example',tutorialExample?'隠す':'お手本');
    for(const [index,part]of [...$('guide-progress').children].entries()){part.hidden=index>=guideCopy.total;part.classList.toggle('done',session.guide.readyToFinish||index<session.guide.step);part.classList.toggle('current',!session.guide.readyToFinish&&index===session.guide.step);}
    $('guide-bar').classList.toggle('tutorial-complete',session.guide.readyToFinish);
    if(compact)setText('hint',`案内 ${$('guide-text').textContent}`);
  }
  const guide=session.guide;
  tutorialGuide.update({guide,hidden:dialog.open||story?.active||document.hidden||!$('title-screen').hidden||session.view.recordsOpen||Boolean(startPrelude),recordsOpen:session.view.recordsOpen,compact,targets:guideCopy?.targets??[],demo:guideCopy?.demo??null,key:guideCopy?.key??''});
  wireLimitNotice.update({active:session.mode==='challenge'&&session.editable&&!startPrelude&&!guide&&!session.pendingScores.size&&session.circuit.edges.length>=session.challenge.limit,limit:session.challenge?.limit});
  // Resolve the guide's reserved space before measuring SVG artwork sizes.
  // A collapsed guide must not briefly shrink the field during a redraw.
  if(redraw)board.render();else board.particles();tutorialGuide.highlight();
  board.updateGates(pendingGatePhase??previewGatePhase());
  if(guide){setText('hint','案内を読む');$('hint').setAttribute('aria-label',`チュートリアル ${guide.step+1}/${guideCopy.total}：案内を読む`);}
  if(records&&!$('records-panel').hidden)load.measure('records',renderRecords);
  renderClearToast();
  renderFailureToast();
  // The celebration plays on the board before the result card is revealed.
  // Neither its start nor its lifetime depends on the card finding room.
  const tutorialCelebrating=guide?.lesson==='harmony'&&guide.readyToFinish&&guide.run===run;
  celebration.update(run,session.result,Boolean(session.clearChoices||tutorialCelebrating)&&!dismissedClears.has(run)&&!startPrelude&&!dialog.open&&!story?.active&&$('title-screen').hidden&&!session.view.recordsOpen&&!updating&&!['load','error'].includes(run?.pauseReason)&&!endWait.interrupted.has(run),{naturalEnding:board.naturalEnding===run});
  outcomeSound.update(run,session.result,outcomeAudioEnabled(),{defer:Boolean(session.result?.timeLimitReached)&&run?.status!=='stopped'});
  scheduleTutorialClear();
}
function scheduleTutorialClear(){
  const guide=session.guide;
  if(!guide?.readyToFinish){if(guide)shownTutorialClears.delete(guide);return;}
  if(shownTutorialClears.has(guide)||tutorialClearFrame!==null)return;
  if(session.run?.status!=='stopped'||session.view.recordsOpen||dialog.open||story?.active||!$('title-screen').hidden||document.hidden||updating)return;
  // Render the completed practice first. Do not cover the arrival artwork or
  // interrupt the learner while they are reading the execution records.
  tutorialClearFrame=requestAnimationFrame(()=>{
    tutorialClearFrame=null;
    if(session.guide!==guide||!guide.readyToFinish||shownTutorialClears.has(guide)||session.run?.status!=='stopped'||session.view.recordsOpen||dialog.open||story?.active||!$('title-screen').hidden||document.hidden||updating)return;
    attempt(showTutorialClear);
  });
}
function showTutorialClear(){
  const guide=session.guide;if(!guide?.readyToFinish)return;
  shownTutorialClears.add(guide);
  open('チュートリアルクリア！',{naturalEnding:true});dialog.classList.add('tutorial-clear-dialog');
  body.append(element('div','✦',{class:'tutorial-clear-star','aria-hidden':'true'}),element('p',guide.mode==='challenge'?'あなたがつくった回路から光が分かれ、三つの鐘が響きました。':'配線の削除とつなぎ直し、プリズムの時間変更を練習できました。'));
  if(guide.mode==='challenge'){
    const melody=element('div','',{class:'tutorial-melody','aria-label':'三つの鐘の到達時刻'});
    for(const [index,note]of ['ド','ソ','高いド'].entries()){
      const item=element('div'),time=session.run?.arrivals(`G${index+1}`)?.[0]?.time;
      item.append(element('img','',{src:new URL('../../public/graphics/goal.png',import.meta.url).href,alt:'',width:'48',height:'62'}),element('strong',`鐘${index+1} · ${note}`),element('span',time?`${time}秒`:''));melody.append(item);
    }body.append(melody,element('p','一度の実行から、光を分けて音をつなぐ。この先は、鳴らす順番や間隔もあなたの工夫で。',{class:'tutorial-clear-note'}));
  }
  const time=guide.comparison?.time??session.result?.evaluatedTime??session.result?.arrivals?.[0]?.time,score=guide.comparison?.score??session.result?.score;
  if(time!=null){
    const summary=element('dl','',{class:'tutorial-clear-summary'});
    for(const [label,value,id]of [[guide.comparison?'道を変えた結果':'到達時間',guide.firstResult?`${guide.firstResult.time}秒 → ${time}秒`:`${time}秒`,'tutorial-clear-time'],...(score?[['速さのスコア',`${displayScore(score)}点`,'tutorial-clear-score']]:[])]){
      const item=element('div');item.append(element('dt',label),element('dd',value,{id}));summary.append(item);
    }body.append(summary);
  }
  body.append(element('p','クリア条件を満たしたうえで、より短い時間でクリアすると高得点になります。最速の配線で100点を目指しましょう。',{id:'tutorial-score-explanation'}),element('p','「完了して戻る」で、練習前の画面へ戻ります。',{class:'tutorial-clear-note'}));
  actions.append(button('完了して戻る',()=>{session.endGuide('completed');message='';close();},{id:'tutorial-clear-finish'}),button('練習を続ける',close,{id:'tutorial-clear-practice'}));
}
function outcomeAudioEnabled(){const tutorialClear=session.guide?.lesson==='harmony'&&session.guide.readyToFinish&&session.guide.run===session.run;return Boolean(session.clearChoices||failureOutcome()||tutorialClear)&&!chime.muted&&!document.hidden&&!startPrelude&&!dialog.open&&!story?.active&&$('title-screen').hidden&&!session.view.recordsOpen&&!updating&&!endWait.interrupted.has(session.run);}

function playerReason(){return (session.result?.reason??'').replaceAll('ゴール','鐘').replaceAll('祭壇','鐘');}
function failureArrivalData(){
  const run=session.run,challenge=session.runContext.challenge,nodes=run.circuit.raw.nodes;
  const goals=['delivery-all','bell-sequence'].includes(challenge.type)?challenge.goals:[challenge.goal];
  const rows=goals.flatMap(goal=>{
    const arrivals=run.arrivals(goal),required=['interval','return-pattern'].includes(challenge.type)?challenge.count:1;
    return Array.from({length:Math.max(required,arrivals.length)},(_,index)=>{
      const arrival=arrivals[index],previous=arrivals[index-1];
      const label=`${goals.length>1?partName(nodes.find(node=>node.id===goal),nodes)+' ':''}${index+1}回目`;
      const time=arrival?`${arrival.time}秒`:'到達なし';
      const priorBell=challenge.type==='bell-sequence'&&index===0&&goals.indexOf(goal)>0?run.arrivals(goals[goals.indexOf(goal)-1])[0]:null;
      const gap=arrival&&(previous||priorBell)?`${previous?'前回':'前の鐘'}から${run.circuit.time.format(run.circuit.time.ticks(arrival.time)-run.circuit.time.ticks((previous||priorBell).time))}秒`:'';
      return {label,time,gap};
    });
  });
  return {condition:`条件：${challengeGoal(challenge)}`,rows};
}
function failureArrivalCaption(){return session.result?.timeLimitReached?'時間切れまでの到達時刻（開始から）':'鐘が鳴った時刻（開始から）';}
function failureResultText(){
  const {condition,rows}=failureArrivalData();
  return [playerReason(),condition,failureArrivalCaption(),arrivalRowsText(rows)].join('\n');
}
function arrivalRowsText(rows){return rows.map(row=>`${row.label}：${row.time}${row.gap?'（'+row.gap+'）':''}`).join('\n');}
function failureOutcome(){
  const run=session.run;
  return Boolean(run&&session.mode==='challenge'&&!session.guide&&!session.runContext?.guide&&session.result?.challenge===session.challenge.id&&(session.result.state==='failed'||session.result.timeLimitReached&&!session.clearChoices)&&(run.exhausted||run.status==='stopped'));
}
function renderFailureToast(){
  const toast=$('failure-toast'),run=session.run;
  if(run&&failureToastRun===run&&failureToastCircuit!==session.circuit)dismissedFailures.add(run);
  toast.hidden=!failureOutcome()||run?.status!=='stopped'||dismissedFailures.has(run)||Boolean(startPrelude)||dialog.open||story?.active||!$('title-screen').hidden||session.view.recordsOpen||updating||['load','error'].includes(run?.pauseReason);
  if(toast.hidden)return;
  if(failureToastRun!==run){failureToastRun=run;failureToastCircuit=session.circuit;}
  const reason=playerReason();if($('failure-reason').textContent!==reason)$('failure-reason').textContent=reason;
  setText('failure-caption',failureArrivalCaption());
  const timing=$('failure-timing'),data=failureArrivalData(),key=JSON.stringify(data);
  if(timing.dataset.result!==key){
    $('failure-condition').textContent=data.condition;
    $('failure-arrivals').replaceChildren(...data.rows.map(row=>{
      const item=element('li');item.append(element('span',row.label+'：'),element('b',row.time));
      if(row.gap)item.append(element('small',row.gap));return item;
    }));timing.dataset.result=key;
  }
  const boardBox=$('board').getBoundingClientRect(),resultBox=$('result-line').getBoundingClientRect();
  const controls=[...document.querySelectorAll('#stage-controls button')].filter(e=>e.getClientRects().length).map(e=>e.getBoundingClientRect());
  const goals=[...$('board').querySelectorAll('.goal .node-symbol')].map(e=>{const r=e.getBoundingClientRect();return {left:Math.max(boardBox.left,r.left-44),right:Math.min(boardBox.right,r.right+44),top:Math.max(boardBox.top,r.top-44),bottom:Math.min(boardBox.bottom,r.bottom+44)};});
  for(const mark of $('board').querySelectorAll('.bell-constellation')){const r=mark.getBoundingClientRect();goals.push({left:r.left-6,right:r.right+6,top:r.top-6,bottom:r.bottom+6});}
  const overlap=(a,b)=>Math.max(0,Math.min(a.right,b.right)-Math.max(a.left,b.left))*Math.max(0,Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top));
  // Full reason in ordinary viewports. Compact notices expose a complete,
  // paginated explanation rather than squeezing or ellipsizing the reason.
  for(const {area,compact,slim=false} of [{area:boardBox,compact:false},{area:boardBox,compact:true},{area:resultBox,compact:true,slim:true}]){
    const maximum=Math.min(420,innerWidth-16,area.width-8);
    for(const width of slim?[maximum,Math.min(160,maximum)]:[maximum]){
      if(width<40)continue;
      toast.style.width=`${width}px`;toast.classList.toggle('compact-notice',compact);toast.classList.toggle('narrow-notice',width<(slim?140:220));toast.classList.toggle('slim-notice',slim);
      $('failure-title').textContent=session.result.timeLimitReached?'時間切れ':compact?'未達成':'課題未達成';$('failure-reason').hidden=compact;$('failure-timing').hidden=compact;$('failure-edit').hidden=compact;
      $('failure-details').textContent=slim||width<150?'結果':'結果を見る';
      if(toast.scrollHeight>toast.clientHeight+1)continue;
      const height=toast.getBoundingClientRect().height,pad=4;
      const xs=[area.left+(area.width-width)/2,area.left+pad,area.right-width-pad];
      const controlTop=Math.min(area.bottom-pad,...controls.filter(r=>r.top>area.top+area.height/2).map(r=>r.top-6));
      const ys=[controlTop-height,area.top+pad,area.top+(area.height-height)/2,area.bottom-height-pad];
      for(const top of ys)for(const left of xs){
        const place={left,top,right:left+width,bottom:top+height};
        if(left<area.left||top<area.top||place.right>area.right||place.bottom>area.bottom||left<0||top<0||place.right>innerWidth||place.bottom>innerHeight)continue;
        if([...goals,...controls].some(r=>overlap(place,r)>0))continue;
        // Clamp stale positions during rotation too, before the next resize
        // callback can choose a new placement. Measurement must not zoom the page.
        toast.style.left=`clamp(8px,${left}px,calc(100vw - ${width}px - 8px))`;
        toast.style.top=`clamp(8px,${top}px,calc(100dvh - ${height}px - 8px))`;return;
      }
    }
  }
  // At an extreme viewport/font combination there may be no overlay space.
  // The status button still opens the same complete reason without moving UI.
  toast.hidden=true;
}
function dismissFailure(){if(session.run)dismissedFailures.add(session.run);render(false);}
function reviewFailure(){if(!failureOutcome())return;dismissFailure();stopRun();}
function failureDetails(title='未達成の結果',text=failureResultText()){outcomeDetails(title,text);}
function outcomeDetails(title,text){
  open(title);
  // Keep each short page row free of embedded newlines. Even a two-line
  // fragment can cover the pager in a short window with enlarged text.
  const parts=String(text).split('\n').flatMap(line=>{
    const chars=Array.from(line);return Array.from({length:Math.ceil(chars.length/12)},(_,index)=>chars.slice(index*12,index*12+12).join(''));
  });
  listPage(parts,part=>element('p',part,{class:'detail-value'}));actions.append(button('戻る',close));
}

// Themes follow the stage sets; problem identities follow the score records.
function catalog(){
  if(playCatalog)return playCatalog;
  const themes=new Map();
  for(const challenge of challenges){
    if(!themes.has(challenge.set))themes.set(challenge.set,{id:challenge.set,name:challenge.setName,practice:challenge.set!=='intro',stages:[]});
    themes.get(challenge.set).stages.push({id:challenge.id,problems:challengeProblemIds(challenge)});
  }
  return playCatalog=[...themes.values()];
}
function savedScores(){try{return session.records.scores();}catch{return [];}}
function savePlays(){
  const outcomes=session.playOutcomes.splice(0);
  try{
    const earned=playLog.record(outcomes,{catalog:catalog(),scores:savedScores()});
    if(earned.length&&session.run)newBadges.set(session.run,earned);playLogError='';
  }catch(error){playLogError=error.message||'遊んだ記録を保存できませんでした。';}
  updateDailyButton();
}
function dailyRecord(day=localDay()){try{const item=playLog.read().daily?.[day];return item?.problem===dailyProblem(day).problem?item:null;}catch{return null;}}
function updateDailyButton(){
  const stars=dailyRecord()?.stars??0,compact=$('title-screen').classList.contains('title-compact');
  setText('title-daily',compact?'今日':`今日の一問${stars?' '+starText(stars):''}`);
  $('title-daily').setAttribute('aria-label',`今日の一問${stars?`、星${stars}つ`:''}`);
}
function startDaily(){const today=dailyProblem(localDay());chooseMode(()=>replace({challengeId:today.challengeId,drawId:today.drawId,daily:today.day},{selectPlay:true}),{selectPlay:true});}
let tourList=null;
function tourProblems(){return tourList??=intervalTour();}
function currentTourIndex(){const id=challengeScoreId(session.challenge);return tourProblems().findIndex(item=>item.problem===id);}
function currentTourState(from=session.tour?challengeScoreId(session.challenge):null){return tourState(playLog.read(),savedScores(),tourProblems(),from);}
function openTourProblem(item){chooseMode(()=>replace({challengeId:item.challengeId,drawId:item.drawId,tour:true},{selectPlay:true}),{selectPlay:true});}
function tourDialog(){
  open('間隔めぐり');dialog.classList.add('settings-dialog','next-suggestion');
  const state=currentTourState();
  body.append(element('p',`クリア ${state.cleared} / ${state.total}問・100点 ${state.perfect}問`,{class:'suggestion-theme'}),element('p',state.next?(state.cleared<state.total?'鐘を一定の間隔で鳴らす問題だけを、続けて遊びます。':'すべてクリアしました。続けて、100点でない問題をめぐります。'):'すべての問題で100点です。おめでとうございます！ 好きな問題を、もう一度どうぞ。'),element('p','まだクリアしていない問題から始まります。‹ › で前後の問題へ移れます。'));
  actions.append(button(state.next?(state.cleared?'続きから遊ぶ':'はじめる'):'最初から遊ぶ',()=>openTourProblem(state.next??tourProblems()[0])),button('閉じる',close));fitDialogForm();
}
function nextTourProblem(){const next=currentTourState().next;if(next)openTourProblem(next);else tourDialog();}
function shareDialog(back,day=localDay()){
  const record=dailyRecord(day);if(!record?.stars)throw new Error('今日の一問をクリアすると、結果を送れます。');
  const text=shareText(day,dailyProblem(day).theme,record);
  open('結果を送る');dialog.classList.add('settings-dialog','share-dialog');
  const field=element('textarea','',{id:'share-text',readonly:'',rows:'5','aria-label':'送る文'}),status=element('p','道や答えは含みません。',{id:'share-status',role:'status'});field.value=text;body.append(field,status);
  if(typeof navigator.share==='function')actions.append(button('送る',async()=>{
    try{await navigator.share({text});}catch(error){if(error?.name!=='AbortError')status.textContent='送る画面を開けませんでした。「コピー」をお使いください。';}
  },{id:'share-send'}));
  actions.append(button('コピー',async()=>{
    try{await navigator.clipboard.writeText(text);status.textContent='コピーしました。送りたい場所に貼り付けてください。';}
    catch{field.focus();field.select();status.textContent='自動でコピーできませんでした。選ばれている文をコピーしてください。';}
  },{id:'share-copy'}),button('戻る',back));
}
// The next recommendation is offered only after today's problem is cleared.
function showSuggestion(){
  open('次の1問');dialog.classList.add('settings-dialog','next-suggestion');
  const day=session.daily,today=day?dailyRecord(day):null;
  if(today?.stars)body.append(element('p',`今日の一問 ${starText(today.stars)}`));
  let next=null;
  try{next=suggestNext(playLog.read(),catalog(),savedScores(),{turn:dayNumber(localDay()),exclude:session.challenge?.set});}catch(error){$('dialog-error').textContent=error.message;}
  if(next){
    const stage=challenges.find(item=>item.id===next.challengeId);
    body.append(element('p',next.themeName,{class:'suggestion-theme'}),element('p',next.kind==='unplayed'?(next.first?'まだ遊んでいないテーマです。のぞいてみませんか？':'まだ見ていない問題があります。のぞいてみませんか？'):next.kind==='favorite'?'よく遊んでいるテーマです。好きな響きを、もう1問どうぞ。':next.kind==='growing'?'伸びしろのあるテーマです。もう一度挑戦してみませんか？':'100点まであと少しの問題があります。続きをどうぞ。'));
    actions.append(button(`${challengeLabel(stage)} ${stage.name}で遊ぶ`,()=>chooseMode(()=>replace({challengeId:next.challengeId,drawId:drawIdOf(next.problem)},{selectPlay:true}),{selectPlay:true})));
  }else body.append(element('p','今日の一問をクリアしました。また明日、新しい問題でお待ちしています。'));
  if(today?.stars)actions.append(button('結果を送る',()=>shareDialog(showSuggestion,day)));
  actions.append(button('タイトルへ',showTitle),button('閉じる',close));fitDialogForm();
}
function currentClearReason(){
  const context=session.runContext;
  return session.clearChoices?clearReason(session.run,context.challenge,session.result,id=>partName(context.challenge.nodes.find(node=>node.id===id),context.challenge.nodes)):'';
}
function badgeText(){
  const earned=newBadges.get(session.run);
  return earned?.length?`バッジ獲得：${earned[0].name}${earned.length>1?` ほか${earned.length-1}個`:''}`:'';
}
function clearTimeLabel(){
  const type=session.runContext?.challenge?.type;
  if(type==='return-pattern')return '指定回数まで';
  return type==='interval'?'初回到達':['delivery-all','bell-sequence'].includes(type)&&session.runContext.challenge.goals.length>1?'すべてに到達':'到達時間';
}
function renderClearToast() {
  const toast=$('clear-toast'),choices=session.clearChoices,run=session.run;
  if(run&&clearToastRun===run&&clearToastCircuit!==session.circuit)dismissedClears.add(run);
  toast.hidden=!choices||run?.status!=='stopped'||dismissedClears.has(run)||dialog.open||story?.active||!$('title-screen').hidden||session.view.recordsOpen||updating||['load','error'].includes(run?.pauseReason);
  if(toast.hidden)return;
  if(clearToastRun!==run){clearToastRun=run;clearToastCircuit=session.circuit;}
  const perfect=perfectScore(session.result.score),time=session.result.evaluatedTime,score=displayScore(session.result.score);
  $('clear-next').disabled=storyTransition.pending;
  $('clear-next').textContent=storyTransition.pending?'切替中':session.daily?'次の1問':session.tour||choices.nextChallengeId?'次へ':!selectionPlay&&storyProgress.canEnd(choices.challengeId)?'エンディングへ':'課題一覧へ';
  $('clear-time-label').textContent=clearTimeLabel();$('clear-time').textContent=time+'秒';$('clear-score').textContent=score+'点';
  $('clear-time').setAttribute('aria-label',`${clearTimeLabel()} ${time}秒`);$('clear-score').setAttribute('aria-label',`スコア ${score}点`);
  toast.classList.toggle('perfect-clear',perfect);
  const daily=session.daily?dailyRecord(session.daily):null;
  const reason=currentClearReason(),badge=badgeText();setText('clear-reason',reason);setText('clear-badge',badge);
  const boardBox=$('board').getBoundingClientRect(),resultBox=$('result-line').getBoundingClientRect();
  const controls=[...document.querySelectorAll('#stage-controls button')].filter(e=>e.getClientRects().length).map(e=>e.getBoundingClientRect());
  const goals=[...$('board').querySelectorAll('.goal .node-symbol')].map(e=>{const r=e.getBoundingClientRect();return {left:Math.max(boardBox.left,r.left-54),right:Math.min(boardBox.right,r.right+54),top:Math.max(boardBox.top,r.top-90),bottom:Math.min(boardBox.bottom,r.bottom+54)};});
  for(const motif of $('board').querySelectorAll('.bell-constellation')){const r=motif.getBoundingClientRect();goals.push({left:r.left-6,right:r.right+6,top:r.top-6,bottom:r.bottom+6});}
  const overlap=(a,b)=>Math.max(0,Math.min(a.right,b.right)-Math.max(a.left,b.left))*Math.max(0,Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top));
  for(const {area,compact,slim=false,notes=false} of [{area:boardBox,compact:false,notes:true},{area:boardBox,compact:true,notes:true},{area:boardBox,compact:false},{area:boardBox,compact:true},{area:resultBox,compact:true,slim:true}]){
    if(!notes&&!slim&&!reason&&!badge)continue;
    $('clear-reason').hidden=!notes||!reason;$('clear-badge').hidden=!notes||!badge;
    const maximum=Math.min(420,innerWidth-16,area.width-8);
    for(const width of slim?[maximum,Math.min(180,maximum)]:[maximum]){
      if(width<40)continue;
      toast.style.width=`${width}px`;toast.classList.toggle('compact-clear',compact);toast.classList.toggle('narrow',width<240);toast.classList.toggle('slim',slim);toast.classList.toggle('docked',slim);
      toast.querySelector('.clear-heading strong').textContent=slim?'達成':daily?`今日の一問 ${starText(daily.stars)}`:perfect?'100点クリア！':'課題クリア！';
      toast.querySelector('.clear-actions').hidden=slim;$('clear-details').hidden=!slim;$('clear-details').textContent=slim?'結果':'結果を見る';
      $('clear-score').textContent=(slim?score.replace(/\.00$/,''):score)+'点';
      if(toast.scrollHeight>toast.clientHeight+1)continue;
      const height=toast.getBoundingClientRect().height,pad=4;
      const xs=[area.left+(area.width-width)/2,area.left+pad,area.right-width-pad];
      const controlTop=Math.min(area.bottom-pad,...controls.filter(r=>r.top>area.top+area.height/2).map(r=>r.top-6));
      const ys=[controlTop-height,area.top+pad,area.top+(area.height-height)/2,area.bottom-height-pad];
      for(const top of ys)for(const left of xs){
        const place={left,top,right:left+width,bottom:top+height};
        if(left<area.left||top<area.top||place.right>area.right||place.bottom>area.bottom||left<0||top<0||place.right>innerWidth||place.bottom>innerHeight)continue;
        if([...goals,...controls].some(r=>overlap(place,r)>0))continue;
        toast.style.left=`clamp(8px,${left}px,calc(100vw - ${width}px - 8px))`;
        toast.style.top=`clamp(8px,${top}px,calc(100dvh - ${height}px - 8px))`;return;
      }
    }
  }
  toast.hidden=true;
}
function clearDetails(){
  if(!session.clearChoices)return;
  const sequence=['bell-sequence','return-pattern'].includes(session.runContext?.challenge?.type);
  outcomeDetails('クリアの結果',`${clearTimeLabel()}：${session.result.evaluatedTime}秒\nスコア：${displayScore(session.result.score)}点${currentClearReason()?'\n'+currentClearReason():''}${badgeText()?'\n'+badgeText():''}${sequence?'\n'+arrivalRowsText(failureArrivalData().rows):''}`);
  actions.replaceChildren(button('もう一度',()=>{close();clearAction();}),button(session.daily?'次の1問':session.tour?'次の問題へ':session.clearChoices.nextChallengeId?'次の課題へ':'課題一覧へ',()=>{close();clearAction(true);}));
}

function dismissClear(){if(session.run)dismissedClears.add(session.run);render(false);}
function clearAction(next=false,{tailFinished=false}={}){
  const choices=session.clearChoices;
  if(!choices||updating)return;
  const nextStage=challenges.findIndex(challenge=>challenge.id===choices.nextChallengeId)+1;
  const boundary=next&&!selectionPlay&&storyProgress.active&&(choices.nextChallengeId?STORY_BEFORE_STAGE[nextStage]:storyProgress.canEnd(choices.challengeId));
  const context=chime.context;
  const tail=context?.state==='running'?Math.max(0,(Math.max(chime.bellUntil,...[...chime.voices].map(voice=>voice.endTime??0))-context.currentTime)*1000):0;
  if(boundary&&!tailFinished&&tail>20){
    if(storyTransition.pending)return;
    const run=session.run,circuit=session.circuit,delay=Math.min(tail+30,MAX_STORY_TRANSITION_MS);
    chime.stop('story-transition',{preserveTap:true,fadeSeconds:delay/1000});
    storyTransition.wait(delay,()=>{
      if(session.run===run&&session.circuit===circuit&&session.clearChoices?.challengeId===choices.challengeId&&!document.hidden&&!dialog.open&&!story?.active&&!updating&&$('title-screen').hidden)clearAction(true,{tailFinished:true});
      else render(false);
    });render(false);return;
  }
  storyTransition.cancel();
  if(session.run)dismissedClears.add(session.run);
  stopRun();
  if(next){
    if(session.daily)showSuggestion();
    else if(session.tour)nextTourProblem();
    else if(choices.nextChallengeId)replace({challengeId:choices.nextChallengeId},{storyMode:!selectionPlay&&storyProgress.active?{kind:'advance',clearedId:choices.challengeId}:null});
    else if(!selectionPlay&&storyProgress.finish(choices.challengeId)==='E')playStory('E');
    else chooseMode();
  }
}

function listPage(items,makeRow,empty='まだありません。',{group,initialItem}={}) {
  const container=element('div','',{class:'dialog-list'}),rows=element('div','',{class:'dialog-list'}),pager=element('nav','',{class:'pager'});
  let start=0,end=0,initialIndex=items.indexOf(initialItem);const history=[];
  const previous=button('前へ',()=>{start=history.pop()??0;draw();}),position=element('span'),next=button('次へ',()=>{history.push(start);start=end;draw();});
  pager.append(previous,position,next);container.append(rows,pager);body.append(container);
  function draw(){
    if(!dialog.open||dialogPage!==draw)return;
    const focused=rows.contains(document.activeElement)?document.activeElement.dataset.challenge:null;
    const focusIndex=initialIndex>=0?initialIndex:items.findIndex(item=>item.id===focused);
    start=Math.min(start,Math.max(0,items.length-1));
    fill();
    while(focusIndex>=end&&end<items.length&&end>start){history.push(start);start=end;fill();}
    previous.disabled=start===0;next.disabled=end===items.length;position.textContent=items.length?`${start+1}–${end}/${items.length}`:'0/0';
    const target=initialIndex>=0?rows.querySelector('[aria-current]'):[...rows.querySelectorAll('[data-challenge]')].find(row=>row.dataset.challenge===focused);
    target?.focus({preventScroll:true});initialIndex=-1;
  }
  function fill(){
    rows.replaceChildren();end=start;
    if(!items.length)rows.append(element('p',empty));
    else while(end<items.length){
      if(group&&end>start&&group(items[end])!==group(items[start]))break;
      const row=makeRow(items[end]);rows.append(row);
      if(end>start&&row.getBoundingClientRect().bottom>rows.getBoundingClientRect().bottom+.5){row.remove();break;}
      end++;
      if(row.getBoundingClientRect().bottom>rows.getBoundingClientRect().bottom+.5)break;
    }
  }
  dialogPage=draw;requestAnimationFrame(draw);
}
new ResizeObserver(()=>{if(dialog.open){dialogLayout?.();dialogPage?.();}}).observe(body);
function fitDialogForm(adapt=()=>{},notes=[...body.children].filter(node=>node.tagName==='P'),restored=()=>{}){
  const layout=()=>{
    if(!dialog.open||dialogLayout!==layout)return;
    body.classList.remove('condensed-form');notes.forEach(node=>node.hidden=false);$('dialog-info').hidden=true;adapt(false);
    if(body.scrollHeight>body.clientHeight+1){
      body.classList.add('condensed-form');notes.forEach(node=>node.hidden=true);$('dialog-info').hidden=!notes.length;adapt(true);
    }
  };
  dialogLayout=layout;
  $('dialog-info').onclick=()=>{
    const saved={title:$('dialog-title').textContent,dialogClass:dialog.className,bodyClass:body.className,nodes:[...body.childNodes],actions:[...actions.childNodes],error:$('dialog-error').textContent,page:dialogPage,layout:dialogLayout};
    fullText('説明',notes.map(node=>node.textContent).join('\n'),()=>{
      open(saved.title);dialog.className=saved.dialogClass;body.className=saved.bodyClass;body.append(...saved.nodes);actions.append(...saved.actions);$('dialog-error').textContent=saved.error;dialogPage=saved.page;dialogLayout=saved.layout;restored();requestAnimationFrame(()=>{dialogLayout?.();dialogPage?.();});
    });
  };
  requestAnimationFrame(dialogLayout);
}

function chooseMode(after=null,{selectPlay=selectionPlay}={}) {
  if(session.guide){
    open('案内を閉じますか？');body.append(element('p','案内を閉じると、案内を開く前の配線と記録へ戻ってから課題を選べます。'));
    actions.append(button('案内を閉じて課題を選ぶ',()=>{board.cancelAll();chime.stop('dialog',{preserveTap:true});session.endGuide('skipped');message='';render();chooseMode(after,{selectPlay});}),button('案内を続ける',close));
    fitDialogForm();return;
  }
  if(!session.editable){
    open('停止して課題を選びますか？');body.append(element('p','課題を切り替える前に、現在の実行を停止します。配線と記録は停止後も確認できます。'));
    actions.append(button('停止して課題を選ぶ',()=>{stopRun();chooseMode(after,{selectPlay});}),button('戻る',close));
    fitDialogForm();return;
  }
  if(after){after();return;}
  const current=selectPlay&&$('title-screen').hidden&&session.mode==='challenge'?session.challenge:null;
  open('課題と自由');
  dialog.classList.add('challenge-dialog');
  actions.append(button('自由へ',()=>replace({sampleId:'compare'})),button('間隔めぐり',tourDialog),button('閉じる',close));
  let scores=[];
  try{scores=session.records.scores();}catch(error){$('dialog-error').textContent=error.message;}
  listPage(challenges,challenge=>{
    const best=scores.filter(score=>matchesChallengeScore(score,challenge)).sort((a,b)=>compareScores(b.score,a.score))[0];
    const text=`${challengeLabel(challenge)} ${challenge.name}${challengeNumber(challenge)>6?'［実践］':''}${best?'　'+displayScore(best.score)+'点':''}`;
    const isCurrent=challenge.id===current?.id;
    const row=button(text,()=>isCurrent?close():replace({challengeId:challenge.id},{selectPlay}),{class:'challenge-row','data-challenge':challenge.id,...(isCurrent?{'aria-current':'step'}:{})});row.replaceChildren();
    const name=element('span','',{class:'challenge-name'});name.append(element('span',challengeLabel(challenge)+' ',{class:'challenge-number'}),document.createTextNode(challenge.name));
    if(challengeNumber(challenge)>6)name.append(element('small',challenge.setName,{class:'challenge-tier'}));
    if(isCurrent)name.append(element('small','プレイ中',{class:'challenge-current'}));
    const score=element('span','',{class:'challenge-score'});score.append(element('small',Number(challenge.id.slice(1))>6?'最高点（全出題）':'最高点'),element('strong',best?displayScore(best.score)+'点':'未達成'));
    row.append(name,score);return row;
  },'まだありません。',{group:challenge=>challenge.set,initialItem:challenges.find(item=>item.id===current?.id)});
}
const TENDENCIES={unplayed:'まだ',collecting:'記録中',strong:'得意',growing:'伸びしろ',steady:'いい調子'};
function journeySummary(){return summarize(playLog.read(),catalog(),savedScores());}
function journeyRow(name,note,value,action,attributes={}){
  const row=button(`${name}　${note}　${value}`,action,{class:'challenge-row journey-row',...attributes});row.replaceChildren();
  const score=element('span','',{class:'challenge-score'});score.append(element('small',note),element('strong',value));
  row.append(element('span',name,{class:'challenge-name'}),score);return row;
}
function journey(){
  if(session.editable&&session.playOutcomes.length)savePlays();
  open('あゆみ');dialog.classList.add('challenge-dialog','journey-dialog');
  actions.append(button('閉じる',close));
  let summary;
  try{summary=journeySummary();$('dialog-error').textContent=playLogError;}
  catch(error){body.append(element('p',error.message));return;}
  const all=badges(summary);
  const items=[
    dailyRow(summary),
    tourRow(),
    {name:'バッジ',note:`遊んだ日 ${summary.days}日・100点 ${summary.perfect}問`,value:`${all.filter(badge=>badge.achieved).length} / ${all.length}`,open:()=>badgeList()},
    ...summary.themes.map(theme=>({name:theme.name,note:`100点 ${theme.perfect} / ${theme.total}問`,value:theme.practice?TENDENCIES[theme.tendency]:theme.perfect===theme.total?'達成':theme.played?'':'まだ',tendency:theme.practice?theme.tendency:null,open:()=>themeDetails(theme.id)})),
  ];
  listPage(items,item=>journeyRow(item.name,item.note,item.value,item.open,item.tendency?{'data-tendency':item.tendency}:{}));
}
function dailyRow(summary){
  const today=dailyProblem(localDay()),record=dailyRecord();
  return {name:'今日の一問',note:`${today.theme}・これまで ★${summary.dailyStars}`,value:record?starText(record.stars):'まだ',open:()=>{
    open('今日の一問');dialog.classList.add('settings-dialog','journey-theme');
    for(const line of [`今日のテーマは「${today.theme}」です。${record?`${record.tries}回挑戦して ${starText(record.stars)}。`:''}`,'同じ日は、だれが遊んでも同じ問題です。何度でも挑戦できます。','クリアで★、100点で★★、1回目の鐘で100点なら★★★。',`これまでに${summary.dailyClears}日クリアしました。休んでも減りません。`])body.append(element('p',line));
    actions.append(button('今日の一問で遊ぶ',startDaily));if(record?.stars)actions.append(button('結果を送る',()=>shareDialog(journey)));actions.append(button('戻る',journey));fitDialogForm();
  }};
}
function tourRow(){const state=currentTourState(null);return {name:'間隔めぐり',note:`クリア ${state.cleared} / ${state.total}問`,value:`100点 ${state.perfect}`,open:tourDialog};}
function badgeList(){
  open('バッジ');dialog.classList.add('challenge-dialog','journey-dialog');
  // Closest goals first, then everything already collected.
  const all=badges(journeySummary()).map((badge,index)=>({...badge,index})).sort((a,b)=>a.achieved-b.achieved||b.value/b.target-a.value/a.target||a.index-b.index);
  listPage(all,badge=>{
    const row=element('div','',{class:'challenge-row journey-badge','data-achieved':String(badge.achieved)}),score=element('span','',{class:'challenge-score'});
    score.append(element('small',badge.achieved?(badge.day?.replaceAll('-','/')??''):'あと'),element('strong',badge.achieved?'獲得':`${badge.target-badge.value}${badge.unit}`));
    row.append(element('span',`${badge.achieved?'★':'☆'} ${badge.name}`,{class:'challenge-name'}),score);return row;
  });
  actions.append(button('戻る',journey),button('閉じる',close));
}
function themeDetails(id){
  const theme=journeySummary().themes.find(item=>item.id===id),stage=challenges.find(item=>item.id===nextStage(theme));
  open(theme.name);dialog.classList.add('settings-dialog','journey-theme');
  const lines=[`${theme.total}問のうち、遊んだのは${theme.played}問、100点は${theme.perfect}問です。`];
  if(theme.practice)lines.push({
    unplayed:'まだ遊んでいないテーマです。のぞいてみませんか？',
    collecting:`あと${TENDENCY_MINIMUM-theme.recorded}問遊ぶと、得意かどうかの傾向がわかります。`,
    strong:'得意なテーマです。少ない回数で100点に届いています。',
    growing:'伸びしろのあるテーマです。もう一度挑戦すると、新しい道が見つかるかもしれません。',
    steady:'いい調子です。このまま100点を増やしていきましょう。',
  }[theme.tendency]);
  if(theme.averageTries!==null)lines.push(`100点までの平均：${theme.averageTries.toFixed(1)}回（記録を始めてから）`);
  for(const line of lines)body.append(element('p',line));
  actions.append(button(`${challengeLabel(stage)} ${stage.name}で遊ぶ`,()=>chooseMode(()=>replace({challengeId:stage.id},{selectPlay:true}))),button('戻る',journey));
  fitDialogForm();
}
function moveStage(direction){
  if(!selectionPlay||session.daily||session.mode!=='challenge'||session.guide||startPrelude)return;
  if(session.tour){const problem=tourProblems()[currentTourIndex()+direction];if(problem)openTourProblem(problem);return;}
  const target=challenges[challenges.findIndex(item=>item.id===session.challenge.id)+direction];
  if(target)chooseMode(()=>replace({challengeId:target.id}),{selectPlay:true});
}
function replace(request,{selectPlay=selectionPlay,storyMode=null}={}) {
  session.requireEditable();session.replacement(request);
  if(session.mode==='free'&&session.dirty){
    open('現在の未保存回路');body.append(element('p','読み込み前に、現在の回路をどうしますか？'));
    actions.append(button('保存して入替',()=>saveForm(()=>finishReplacement(request,{choice:'discard'},selectPlay,storyMode))),button('保存せず入替',()=>finishReplacement(request,{choice:'discard'},selectPlay,storyMode)),button('取消',close));
    fitDialogForm();
  }else finishReplacement(request,undefined,selectPlay,storyMode);
}
function finishReplacement(request,options,selectPlay=selectionPlay,storyMode=null) {
  storyTransition.cancel();
  session.replace(request,options);selectionPlay=session.mode==='challenge'&&selectPlay;close();maybeGuide();
  pendingStory=null;
  let block=null;
  if(!selectionPlay&&session.mode==='challenge'&&storyMode?.kind==='start')block=storyProgress.start(session.challenge.id);
  else if(!selectionPlay&&session.mode==='challenge'&&storyMode?.kind==='advance')block=storyProgress.advance(storyMode.clearedId,session.challenge.id);
  else storyProgress.cancel();
  if(!$('title-screen').hidden)leaveTitle({deferIntro:true});
  if(block)playStory(block);else{maybeMirrorIntro();requestConditionCue();}
}
function maybeGuide() {
  // Guides are chosen explicitly from the title/menu, including first launch.
  render();
}
function showTitle() {
  cancelConditionCue();
  interruptRun('title');board.cancelAll();
  if(dialog.open)close();$('title-screen').hidden=false;$('app').inert=true;updateDailyButton();$('title-error').textContent='';$('clear-toast').hidden=true;$('failure-toast').hidden=true;
  $('title-resume').focus();
}
function leaveTitle({deferIntro=false}={}) { $('title-screen').hidden=true;$('app').inert=false;render();if(!deferIntro){maybeMirrorIntro();requestConditionCue();} }
let mirrorIntroShown=false;
function maybeMirrorIntro(){
  if(mirrorIntroShown||dialog.open||story?.active||!$('title-screen').hidden||session.guide||!session.editable||!session.circuit.nodes.some(n=>n.kind==='mirror'))return;
  try{if(storage.getItem('prism-mirror-optics-intro-v1')==='seen')return;}catch{/* An unavailable store must not prevent playing. */}
  mirrorIntroShown=true;open('鏡を回して、光を導こう');dialog.classList.add('help-dialog','mirror-intro');
  body.append(helpArt('reflection'),element('p','鏡を1回タップすると、入ってくる光と虹色の反射光が見えます。'),element('p','離れた回転盤の、矢印が並ぶ円周を指でなぞって鏡を回しましょう。光が相手に吸い付いたら、指を離すだけでつながります。'),element('p','反射光は、入ってくる線の延長方向に近い向きから始まります。細かな角度合わせは不要です。左右の回転ボタンでも操作できます。'));
  actions.append(button('やってみる',()=>{try{storage.setItem('prism-mirror-optics-intro-v1','seen');}catch{/* Read the help again whenever needed. */}close();},{id:'mirror-intro-start'}));fitDialogForm();
}
function layoutTitle(width,height) {
  const compact=height<360||parseFloat(getComputedStyle(document.documentElement).fontSize)>=20;
  $('title-screen').classList.toggle('title-compact',compact);
  for(const [id,full,short] of [['title-start','連続プレイ','開始'],['title-challenges','選択プレイ','選択'],['title-free','自由作成','自由'],['title-tutorial','チュートリアル','案内'],['title-daily','今日の一問','今日'],['title-parts','パーツの説明','部品'],['title-about','遊び方と概要','概要'],['title-story','おはなし','物語'],['title-journey','あゆみ','歩み'],['title-resume','プレイ画面へ','続き']]){
    $(id).textContent=compact?short:full;$(id).setAttribute('aria-label',full);
  }
  updateNotice();updateDailyButton();
}
function tutorial() {leaveTitle();if(!session.guide){session.beginGuide();tutorialExample=false;}message='';render();}
function partsExplanation() {
  open('パーツの説明');dialog.classList.add('help-dialog');
  listPage(PARTS,item=>helpCard(item,partsExplanation));
  actions.append(button('閉じる',close));
}
function helpCard(item,back){
  const compact=body.clientHeight<Math.max(230,parseFloat(getComputedStyle(document.documentElement).fontSize)*16),card=button('',()=>fullText(item.name,[item.summary,item.detail].filter(Boolean).join('\n\n'),back)),copy=element('div');
  card.className=`help-card${compact?' compact':''}`;card.setAttribute('aria-label',`${item.name}の説明`);
  copy.append(element('strong',item.name));if(!compact)copy.append(element('p',item.summary));copy.append(element('small','詳しく見る'));
  card.append(helpArt(item.art),copy);return card;
}
function aboutGame() {
  open('遊び方と概要');dialog.classList.add('help-dialog');
  listPage(PLAY_GUIDE,item=>helpCard(item,aboutGame));
  actions.append(button('表示・演出',()=>motionSettings(aboutGame)),button('オフラインと更新',offlineDialog),button('閉じる',close));
  body.querySelector('.dialog-list').prepend(button('音声・レイテンシ',()=>audioSettings(aboutGame)));
}
function audioSettings(back=menu){
  open('音声・レイテンシ');dialog.classList.add('settings-dialog');
  const select=element('select','',{id:'audio-latency-mode','aria-label':'音声の遅延設定'});
  for(const [value,label]of [['playback','安定性優先'],['interactive','反応優先'],['custom','ミリ秒で指定（初期値30ms）']])select.append(element('option',label,{value}));
  select.value=typeof chime.latencyHint==='number'?'custom':chime.latencyHint;
  const custom=element('div'),input=element('input','',{id:'audio-latency-ms',type:'text',inputmode:'decimal','aria-label':'指定する遅延（ミリ秒）'});input.value=String((typeof chime.latencyHint==='number'?chime.latencyHint:DEFAULT_AUDIO_LATENCY_SECONDS)*1000);custom.append(element('label','指定する遅延（0〜1000ミリ秒）',{for:'audio-latency-ms'}),input);
  const status=element('p','',{id:'audio-latency-status',role:'status'}),note=element('p','大きい値ほど音の準備に余裕ができ、反応は遅くなることがあります。指定は希望値で、実際の遅延は端末が決めます。変更時は音を止め、次の操作で新しい音声出力を準備します。鐘や音色・計算時間は変わりません。');
  const update=()=>{custom.hidden=select.value!=='custom';dialogLayout?.();};select.addEventListener('change',update);
  const info=chime.inspectPlayback().output;status.textContent=info.baseLatency===null?'音声出力は次の操作で準備します。':`ブラウザ報告：内部 ${(info.baseLatency*1000).toFixed(2)}ms／出力 ${info.outputLatency===null?'未計測':(info.outputLatency*1000).toFixed(2)+'ms'}`;
  body.append(element('label','音の準備と反応のバランス',{for:'audio-latency-mode'}),select,custom,status,note);
  const apply=button('適用して保存',async()=>{
    const hint=select.value==='custom'?latencyFromMilliseconds(input.value):select.value;
    apply.disabled=true;try{saveAudioLatency(storage,hint);await chime.configureLatency(hint);const url=new URL(location.href);url.searchParams.delete('audioLatency');history.replaceState(history.state,'',url);status.textContent='保存しました。次の操作から適用します。';$('dialog-error').textContent='';}finally{apply.disabled=false;}
  },{id:'audio-latency-apply'});
  actions.append(apply,button('戻る',back));
  fitDialogForm(()=>{custom.hidden=select.value!=='custom';},[status,note]);update();
}
function refreshMotionSettings(){
  if(!dialog.open||$('dialog-title').textContent!=='表示・演出')return;
  for(const input of body.querySelectorAll('input[name=motion]'))input.checked=input.value===motion.preference;
  const select=$('motion-select');if(select)select.value=motion.preference;
  const status=$('motion-status');if(status)status.textContent=motion.warning||(motion.preference==='auto'?'端末設定：':'現在：')+(motion.reduced?'控えめな演出':'通常の演出');
}
function motionSettings(back=menu){
  open('表示・演出');dialog.classList.add('motion-dialog');
  const field=element('fieldset','',{class:'motion-options'}),legend=element('legend','演出の動き');
  field.append(legend);
  for(const option of MOTION_OPTIONS){
    const label=element('label'),input=element('input','',{type:'radio',name:'motion',value:option.value});
    input.addEventListener('change',()=>{try{motion.select(option.value);$('dialog-error').textContent='';}catch(error){refreshMotionSettings();failure(error);}});
    label.append(input,element('span',option.label));field.append(label);
  }
  const compact=element('div','',{class:'motion-compact',hidden:''}),select=element('select','',{id:'motion-select','aria-label':'演出の動き'});
  for(const option of MOTION_OPTIONS)select.append(element('option',option.value==='auto'?'端末に合わせる':option.label,{value:option.value}));
  select.addEventListener('change',()=>{try{motion.select(select.value);$('dialog-error').textContent='';}catch(error){refreshMotionSettings();failure(error);}});
  compact.append(element('label','演出の動き',{for:'motion-select'}),select);
  body.append(field,compact,button('結果カードのタイミング（調整用）',()=>resultTimingSettings(()=>motionSettings(back)),{id:'result-timing-open'}),element('p','',{id:'motion-status',role:'status'}),element('p','花火・鐘・星座・プリズムなどの演出を切り替えます。光の移動・時間・音はそのままです。選択はこのブラウザに保存します。'));
  actions.append(button('戻る',back),button('閉じる',close));refreshMotionSettings();
  fitDialogForm(small=>{field.hidden=small;compact.hidden=!small;},[...body.querySelectorAll('p')],refreshMotionSettings);
}
function resultTimingSettings(back){
  open('結果カードのタイミング');dialog.classList.add('settings-dialog','result-timing-dialog');body.className='result-timing-form';
  const fields=element('div','',{class:'result-timing-fields'}),inputs={};
  for(const [key,id,label]of [['clearMs','result-timing-clear','クリアしたとき（秒）'],['failureMs','result-timing-failure','失敗・時間切れのとき（秒）']]){
    const field=element('div'),input=element('input','',{id,type:'number',inputmode:'decimal',min:'0',max:'5',step:'0.1','aria-describedby':'result-timing-range'});
    input.value=(resultTiming.values[key]/1000).toFixed(1);inputs[key]=input;
    field.append(element('label',label,{for:id}),input);fields.append(field);
  }
  const range=element('p','0.0〜5.0秒、0.1秒刻み。初期値はどちらも1.6秒です。',{id:'result-timing-range'});
  const status=element('p',resultTiming.warning,{id:'result-timing-status',role:'status'});
  const note=element('p','動作が終わってから結果カードを出すまでの調整用です。このブラウザに保存し、次の再生から適用します。判定・得点は変わりません。短い値では演出の途中でカードが出ます。');
  const showSaved=text=>{for(const key of Object.keys(inputs))inputs[key].value=(resultTiming.values[key]/1000).toFixed(1);status.textContent=text;$('dialog-error').textContent='';dialogLayout?.();};
  body.append(fields,range,status,note);
  actions.append(button('適用して保存',()=>{
    const values={};
    for(const [key,input]of Object.entries(inputs)){
      const seconds=Number(input.value),ms=Math.round(seconds*1000);
      if(!input.value.trim()||!validResultWaitMs(ms)||Math.abs(seconds*1000-ms)>1e-7)throw new Error('待機時間は0.0〜5.0秒の範囲で、0.1秒刻みで入力してください。');
      values[key]=ms;
    }
    resultTiming.select(values);showSaved('保存しました。次の再生から適用します。');
  },{id:'result-timing-apply'}),button('初期値に戻す',()=>{resultTiming.reset();showSaved('両方を1.6秒に戻して保存しました。次の再生から適用します。');},{id:'result-timing-reset'}),button('戻る',back));
  fitDialogForm(()=>{},[range,note]);
}
function menu() {
  open('メニュー');
  const items=[
    ['タイトルへ',showTitle],
    ['おはなし',storyGallery],
    ['今日の一問',startDaily],
    ['間隔めぐり',()=>chooseMode(tourDialog)],
    ['課題と自由',chooseMode],
    ['あゆみ',journey],
    ['操作の案内',()=>{close();session.beginGuide();tutorialExample=false;message='';render();}],
    ['点と道の一覧',objects],
    ['保存回路',slots],
    ['実行結果を書き出す',()=>download('prism-notes-result.json',session.exportResult())],
    ['成績未保存を再試行',pendingScores],
    ['表示・演出',()=>motionSettings(menu)],
    ['音声・レイテンシ',()=>audioSettings(menu)],
    ['オフラインと更新',offlineDialog],
  ];
  if(session.mode==='free')items.splice(2,0,['回路を保存',()=>saveForm()],['回路ファイルを書き出す',()=>download('prism-notes-circuit.json',session.exportCircuit())],['回路ファイルを読む',()=>{session.requireEditable();$('import').click();}],...samples.map(sample=>[sample.name,()=>replace({sampleId:sample.id})]));
  if(!session.editable)items.unshift(['停止して編集へ',()=>{session.stop();chime.stop('stopped',{preserveTap:true});message='';close();}]);
  const short=['遊ぶ','案内','一覧','回路','結果','成績','更新'];
  const aliases=new Map(['課題と自由','操作の案内','点と道の一覧','保存回路','実行結果を書き出す','成績未保存を再試行','オフラインと更新'].map((name,index)=>[name,short[index]]));
  [['タイトルへ','表紙'],['今日の一問','今日'],['間隔めぐり','間隔'],['おはなし','物語'],['あゆみ','歩み'],['表示・演出','演出'],['音声・レイテンシ','音声'],['回路を保存','保存'],['回路ファイルを書き出す','出力'],['回路ファイルを読む','読込'],['停止して編集へ','停止'],...samples.map((sample,index)=>[sample.name,index?'循環':'比較'])].forEach(([name,label])=>aliases.set(name,label));
  dialog.classList.add('menu-dialog');body.className='menu-grid';
  const entries=items.map(([name,action])=>button(name,action));body.append(...entries);actions.append(button('閉じる',close));
  const layout=()=>{
    if(!dialog.open||dialogLayout!==layout)return;
    // Grid rows can shrink before this callback. Measure the content as well
    // so an extra item adds a column instead of clipping every row's text.
    const height=Math.max(...entries.map(entry=>{const rect=entry.getBoundingClientRect();return Math.max(rect.height,entry.scrollHeight+rect.height-entry.clientHeight);}));
    const rows=Math.max(1,Math.floor((body.clientHeight+6)/(height+5))),columns=Math.max(2,Math.ceil(entries.length/rows));
    body.style.setProperty('--menu-columns',columns);
    body.classList.toggle('tight-menu',columns>=6);
    entries.forEach((entry,index)=>{entry.textContent=items[index][0];});
    entries.forEach((entry,index)=>{if(entry.scrollWidth>entry.clientWidth+1)entry.textContent=aliases.get(items[index][0])??items[index][0];});
  };
  dialogLayout=layout;requestAnimationFrame(layout);
}
function download(name,data) {
  const url=load.measure('records',()=>URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'})));
  const link=element('a','',{href:url,download:name});document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
$('import').addEventListener('change',()=>attempt(async()=>{
  const file=$('import').files[0];$('import').value='';if(!file)return;
  const fileText=await file.text();replace({fileText});
}));

function saveForm(after=close,draftName=null) {
  session.requireFree();session.requireEditable();open('回路を保存');
  const input=element('input','',{type:'text',value:draftName??(session.name||`自由 ${new Date().toLocaleDateString('ja-JP')}`),'aria-label':'回路名'});
  body.append(element('label','回路名'),input,element('p','保存されるのは配置と設定です。実行途中や記録は含みません。'));
  const save=()=>{
    const slots=session.records.slots();
    if(slots.length<10){session.saveCircuit(input.value);after();}
    else{const name=input.value;open('置換する回路を選ぶ');body.append(element('p',`10枠が満杯です。置換する保存先を選んでください。\n保存する名前：${name}`));
      listPage(slots,slot=>button(slot.name||'名前なし',()=>{
        confirmAction(`「${slot.name||'名前なし'}」を置換`,()=>{session.saveCircuit(name,{replaceId:slot.id});after();},()=>saveForm(after,name));
        body.replaceChildren();body.append(element('p',`選んだ保存枠「${slot.name||'名前なし'}」だけを置き換えます。\n保存する名前：${name}`));
        actions.append(button('回路ファイル',()=>download('prism-notes-circuit.json',session.exportCircuit(name))));
        fitDialogForm();
      }));
      actions.append(button('取消',()=>saveForm(after,name)));
      fitDialogForm();
    }
  };
  input.addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();attempt(save);}});
  actions.append(button('保存',save),button('回路ファイル',()=>download('prism-notes-circuit.json',session.exportCircuit(input.value))),button('取消',close));
  fitDialogForm(compact=>{$('dialog-title').textContent=compact?'回路名を保存':'回路を保存';});
}
function confirmAction(title,action,cancel=close) {
  open(title);body.append(element('p',`${title}\nこの対象を変更します。`));
  actions.append(button('確定',action),button('取消',cancel));
  fitDialogForm();
}
function slots() {
  open('保存回路（10枠）');
  listPage(session.records.slots(),slot=>button(slot.name||'名前なし',()=>slotActions(slot)));
  actions.append(button('閉じる',close));
}
function slotActions(slot) {
  open(slot.name||'名前なし');
  body.append(element('p',`${slot.circuit.nodes.length}点・${slot.circuit.edges.length}本`),button('名前の全文',()=>fullText('保存回路名',slot.name,()=>slotActions(slot))));
  actions.append(button('読込',()=>replace({slotId:slot.id})),button('名前変更',()=>{
    open('回路名を変更');const input=element('input','',{type:'text',value:slot.name,'aria-label':'新しい回路名'});body.append(input);
    actions.append(button('変更',()=>{session.records.rename(slot.id,input.value);slots();}),button('取消',slots));
  }),button('削除',()=>confirmAction(`「${slot.name||'名前なし'}」を削除`,()=>{session.records.remove(slot.id);slots();},slots)));
}
function pendingScores() {
  open('成績の保存を再試行');
  listPage([...session.pendingScores.entries()],([key,candidate])=>{
    const problem=candidate.problem??challenges.find(c=>`${c.id}@${c.version}`===candidate.challenge);
    const label=problem?`${challengeLabel(problem)} ${problem.name}${problem.draw?' 出題'+problem.draw.number:''}`:'成績';
    return button(`${label} ${displayScore(candidate.score)}点`,()=>{
      if(!session.retryScore(key))throw new Error(session.scoreErrors.get(key));pendingScores();render(false);
    },{class:'challenge-row'});
  },'未保存の成績はありません。');actions.append(button('閉じる',close));
}

function offlineStatus() {
  const {ready,update,error,checking,checked}=offline.state;
  const result=checking?'更新を確認しています。':update?'更新版の準備ができました。':checked&&!error?'最新版です。':error?'更新確認を完了できませんでした。':'更新はまだ確認していません。';
  body.replaceChildren(element('p',result,{'role':'status'}),element('p',ready?'オフラインの準備が完了しています。':'オフラインの準備は未完了です。'),element('p',checking?'必要な資材の取得・保存を待っています。通信速度によって時間がかかります。':'初回準備と更新には通信が必要です。保存回路・成績を外部へ送信しません。'));
  const check=button(checking?'確認中':'準備・更新を確認',()=>offline.prepare());check.disabled=checking;
  actions.replaceChildren(check,button('閉じる',close));
  if(update){body.append(element('p','適用するまで現在の画面を保持します。'));actions.prepend(button('更新へ',updateDialog));}
  $('dialog-error').textContent=error??'';
  fitDialogForm(()=>{},[...body.querySelectorAll('p')].slice(1),offlineStatus);
}
function offlineDialog(){open('オフラインと更新');offlineStatus();}
function requestUpdate() {
  cancelStart();
  if(updateSafety(session).kind==='confirm'&&!session.run?.records.length)return applyUpdate(false);
  updateDialog();
}
function updateDialog() {
  const safety=updateSafety(session);open('更新の前に');body.append(element('p',safety.message));
  if(safety.kind==='guide')actions.append(button('案内を閉じて戻る',()=>{session.endGuide('interrupted');updateDialog();}));
  else if(safety.kind==='running')actions.append(button('停止して更新へ',()=>{session.stop();chime.stop('stopped',{preserveTap:true});clockAnchor=null;updateDialog();}));
  else if(safety.kind==='scores')actions.append(button('成績の保存を再試行',()=>{
    for(const key of session.pendingScores.keys())session.retryScore(key);
    if(session.pendingScores.size)throw new Error('成績を保存できません。現在の結果と再試行候補を保持し、更新を延期します。');
    updateDialog();
  }));
  else if(safety.kind==='circuit')actions.append(button('保存して更新へ',()=>saveForm(updateDialog)),button('保存せず更新へ',()=>confirmUpdate(true)));
  else actions.append(button('更新を適用',()=>applyUpdate(false)));
  if(session.run?.records.length)body.append(button('実行記録を書き出す',()=>download('prism-notes-result.json',session.exportResult())));
  actions.append(button('取消',close));
  fitDialogForm();
}
function confirmUpdate(discard) {
  open('更新を適用');body.append(element('p','現在の未保存回路と実行記録を閉じて更新します。保存済みの回路・成績・案内履歴は保持します。'));
  if(session.run?.records.length)body.append(button('実行記録を書き出す',()=>download('prism-notes-result.json',session.exportResult())));
  actions.append(button('更新を適用',()=>applyUpdate(discard)),button('取消',close));
  fitDialogForm();
}
async function applyUpdate(discard) {
  if(updating)return;
  const safety=updateSafety(session);
  if(safety.kind!=='confirm'&&!(discard&&safety.kind==='circuit')){updateDialog();return;}
  // Keep the confirmation modal open while asynchronous worker checks run.
  // No edit, close, escape or duplicate apply can invalidate that confirmation.
  updating=true;$('app').inert=true;$('title-screen').inert=true;
  const approvedCircuit=session.circuit;
  const controls=[...dialog.querySelectorAll('button'),...$('title-screen').querySelectorAll('button'),$('update-notice')].map(control=>({control,disabled:control.disabled}));controls.forEach(({control})=>control.disabled=true);
  try{await offline.apply(()=>{
    const current=updateSafety(session);
    return session.circuit===approvedCircuit&&(current.kind==='confirm'||(discard&&current.kind==='circuit'));
  });}
  catch(error){updating=false;$('app').inert=!$('title-screen').hidden;$('title-screen').inert=false;controls.forEach(({control,disabled})=>control.disabled=disabled);throw error;}
}

function cancelWireDelete(){
  if(!pendingWireDelete&&!wireDelete.open)return;
  pendingWireDelete=null;deleteNeedsPress=false;deleteTouchConfirm?.reset();board.removalId=null;board.cancelAll();
  if(wireDelete.open)wireDelete.close();board.render();
}
function positionWireDelete(){
  if(!wireDelete.open)return;
  const rect=wireDelete.getBoundingClientRect(),line=board.world.querySelector(`[data-edge="${CSS.escape(pendingWireDelete.id)}"] .edge-line`)?.getBoundingClientRect();
  const gap=8,bottom=Math.max(gap,innerHeight-rect.height-gap),overlap=top=>line?Math.max(0,Math.min(top+rect.height,line.bottom)-Math.max(top,line.top)):0;
  wireDelete.style.top=`${overlap(bottom)<=overlap(gap)?bottom:gap}px`;
  wireDelete.style.left=`${Math.max(gap,(innerWidth-rect.width)/2)}px`;
}
function showWireDelete(id,pointer){
  session.requireEditable();if(!session.circuit.edges.some(edge=>edge.id===id))return;
  cancelWireDelete();board.cancelAll();if(dialog.open)dialog.close();
  pendingWireDelete={id,circuit:session.circuit,hold:pointer?{id:pointer.pointerId,x:pointer.clientX,y:pointer.clientY}:null};deleteNeedsPress=Boolean(pointer);
  board.removalId=id;session.selection=id;board.render();
  $('wire-delete-target').textContent=objectName(id,session.circuit);
  wireDelete.showModal();positionWireDelete();
}
wireDelete.addEventListener('pointerdown',()=>{deleteNeedsPress=false;},true);
wireDelete.addEventListener('click',event=>{
  if(deleteNeedsPress&&event.detail!==0){event.preventDefault();event.stopImmediatePropagation();return;}
  const rect=wireDelete.getBoundingClientRect();
  if(event.target===wireDelete&&(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom)){
    // Dismiss on click so the same touch cannot activate a control underneath.
    event.preventDefault();event.stopImmediatePropagation();cancelWireDelete();
  }
},true);
function abortHeldDelete(event){cancelWireDelete();event.preventDefault();event.stopImmediatePropagation();}
document.addEventListener('pointermove',event=>{const hold=pendingWireDelete?.hold;if(hold&&event.pointerId===hold.id&&Math.hypot(event.clientX-hold.x,event.clientY-hold.y)>12)abortHeldDelete(event);},true);
document.addEventListener('pointerdown',event=>{const hold=pendingWireDelete?.hold;if(hold&&event.pointerId!==hold.id)abortHeldDelete(event);},true);
document.addEventListener('pointerup',event=>{if(pendingWireDelete?.hold?.id===event.pointerId)pendingWireDelete.hold=null;},true);
document.addEventListener('pointercancel',event=>{if(pendingWireDelete?.hold?.id===event.pointerId)abortHeldDelete(event);},true);
deleteTouchConfirm=new TouchConfirm(wireDelete,{context:()=>pendingWireDelete,beforeActivate:prepareAutomaticSound});
new TouchConfirm(dialog,{selector:'.pager button',releaseTolerance:8,context:()=>dialog.classList.contains('challenge-dialog')?dialogPage:null,beforeActivate:(event,control)=>{prepareAutomaticSound(event);control.focus({preventScroll:true});}});
new TouchConfirm(dialog,{selector:'#wire-settings-delete',context:()=>actions.querySelector('#wire-settings-delete'),allowPress:event=>!blockedSettingsTap(event),beforeActivate:prepareAutomaticSound});
wireDelete.addEventListener('close',()=>{if(!wireDelete.open)cancelWireDelete();});
$('wire-delete-cancel').addEventListener('click',cancelWireDelete);
$('wire-delete-target').addEventListener('click',()=>{
  const {id,circuit}=pendingWireDelete;cancelWireDelete();fullText('対象の名前',objectName(id,circuit),()=>showWireDelete(id));
});
$('wire-delete-ok').addEventListener('click',()=>attempt(()=>{
  const pending=pendingWireDelete;if(!pending)return;
  if(!session.editable||session.circuit!==pending.circuit){cancelWireDelete();notify('配線が変わったため、もう一度選んでください。');return;}
  session.remove(pending.id,true);cancelWireDelete();message='';render();
}));

function settings(pointer) {
  const id=session.selection;if(!id)return;
  const input=session.circuit,edge=input.edges.find(item=>item.id===id),node=input.nodes.find(item=>item.id===id);
  if(!edge&&!node){
    const candidate=session.mode==='challenge'&&session.challenge.candidates.find(item=>item.id===id);
    if(candidate){open('未結線の候補');body.append(element('p',objectName(id,input,session.challenge.candidates)),element('p',`${candidate.time}秒。まだ結線されていません。起点の星やプリズムからドラッグすると結線できます。`));actions.append(button('閉じる',close));fitDialogForm();}
    return;
  }
  open(`${objectName(id,input)}の設定`);
  dialog.classList.add('settings-dialog');
  if(pointer)settingsTapGuard={x:pointer.clientX,y:pointer.clientY,until:performance.now()+400};
  const items=[];
  items.push(['名前の全文',()=>fullText('対象の名前',objectName(id,input),settings)]);
  if(node?.kind==='mirror'&&session.editable)items.push(['盤面で鏡を回す',()=>{close();board.beginMirrorAim(id);board.render();render(false);}]);
  if(node?.gate)items.push(['開閉の周期',()=>fullText('プリズムの開閉',`${node.gate.period}秒周期で${node.gate.open}秒間開きます。閉じている間は光が順番待ちになり、次に開くと処理を始めます。処理を始めた光は、途中で閉じても最後まで進みます。`,settings)]);
  if(edge||node.kind!=='goal')items.push(['時間',()=>timeInput(id,edge?.time??node.process)]);
  if(session.mode==='free'&&edge)items.push([edge.bidirectional?'向き：両方向':'向き：片方向',()=>{
    session.requireEditable();open('道の向き');
    listPage([
      [`${objectName(edge.from,input)}から${objectName(edge.to,input)}へ`,{bidirectional:false}],
      [`${objectName(edge.to,input)}から${objectName(edge.from,input)}へ`,{bidirectional:false,reverse:true}],
      [`${objectName(edge.from,input)}と${objectName(edge.to,input)}の両方向`,{bidirectional:true}],
    ],([name,direction])=>button(name,()=>{session.setDirection(id,direction);close();}));actions.append(button('取消',close));
  }]);
  if(session.mode==='free'&&(edge||node.kind==='prism'))items.push([`使用：${(edge??node).enabled===false?'不可':'可'}`,()=>{session.setEnabled(id,(edge??node).enabled===false);close();}]);
  if(node&&session.mode==='free')items.push(['名前',()=>{
    session.requireEditable();open('点の名前');const field=element('input','',{type:'text',value:partName(node,input.nodes),'aria-label':'点の名前'});body.append(field);
    actions.append(button('確定',()=>{const next=structuredClone(session.circuit);next.nodes.find(n=>n.id===id).name=field.value;session.commitEdit(next);close();}),button('取消',close));
  }]);
  const remove=()=>{
    if(edge){
      if(session.circuit!==input)throw new Error('配線が変わったため、もう一度選んでください。');
      session.remove(id,true);message='';close();return;
    }
    session.requireEditable();const related=node?input.edges.filter(path=>path.from===id||path.to===id):[edge];
    open('選んだパーツを削除');body.append(element('p',node?`このパーツと、接続する${related.length}本の道を削除します。`:'選んだ道だけを削除します。'));
    listPage(related,path=>element('p',objectName(path.id,input)),'接続する道はありません。');
    actions.append(button('削除',()=>{session.remove(id,true);close();}),button('取消',close));
    fitDialogForm();
  };
  if(edge)actions.append(button(session.editable?'配線を削除':'停止して編集',()=>{if(session.editable)remove();else{stopRun();settings();}},session.editable?{id:'wire-settings-delete'}:{}));
  else if(node.kind!=='source'&&session.mode==='free')items.push(['削除',remove]);
  listPage(items,item=>{
    const row=button(item[0],item[1],{class:'setting-option'});
    const value=item[0]==='時間'?`${edge?.time??node.process}秒`:null;
    if(value){const label=element('span','時間'),current=element('span',value.length>18?value.slice(0,16)+'…':value,{class:'setting-value','aria-hidden':'true'});row.replaceChildren(label,current);row.title=`時間：${value}`;}
    return row;
  });actions.append(button('記録',()=>{close();showRecords();}),button('閉じる',close));
}
function fullText(title,text,back=close){
  open(title);const chunks=Array.from(String(text));const parts=[];
  for(let start=0;start<chunks.length;start+=18)parts.push(chunks.slice(start,start+18).join(''));
  listPage(parts,part=>element('p',part,{class:'detail-value'}),'名前は空欄です。');actions.append(button('戻る',back));
}
function objects(){
  open('点と道の一覧');
  listPage([...session.circuit.nodes,...session.circuit.edges],item=>button(objectName(item.id,session.circuit),()=>{session.selection=item.id;board.render();settings();}));
  actions.append(button('回路名の全文',()=>fullText('回路名',session.name,objects)),button('閉じる',close));
}
function timeInput(id,initial) {
  const editing=session.mode==='free'&&session.editable;
  open(`${objectName(id,session.circuit)}の時間`);
  dialog.classList.add('time-dialog');
  if(!editing){body.append(element('p',`${initial}秒。${session.mode==='challenge'?'課題の時間は固定です。':'停止後に編集できます。'}`));actions.append(button('戻る',settings));return;}
  const input=element('input','',{type:'text',inputmode:'decimal',value:initial,'aria-label':'秒数',enterkeyhint:'done'});
  const row=element('div','',{class:'dialog-row'}),scale=new TimeScale(['0.1']);
  const adjust=direction=>{
    const current=scale.ticks(input.value),next=current+BigInt(direction);if(next<0n)throw new Error('0秒未満にはできません。');
    const edge=session.circuit.edges.find(item=>item.id===id);
    const mirror=id=>session.circuit.nodes.some(node=>node.id===id&&node.kind==='mirror');
    const reflection=edge&&(mirror(edge.from)||edge.bidirectional&&mirror(edge.to));
    if(edge&&next<1n&&!reflection)throw new Error('道の時間は0.1秒以上です。鏡から反射する道だけ0秒にできます。');
    input.value=scale.format(next);
  };
  row.append(button('−0.1',()=>adjust(-1)),input,button('＋0.1',()=>adjust(1)));body.append(element('label','秒（0.1秒刻み）'),row);
  input.addEventListener('focus',()=>{if(matchMedia('(pointer:coarse)').matches)document.body.classList.add('input-focus');});
  const submit=()=>{session.setTime(id,input.value);close();};
  input.addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();attempt(submit);}});
  actions.append(button('確定',submit),button('取消',close));
  fitDialogForm(compact=>{$('dialog-title').textContent=`${objectName(id,session.circuit)}の時間${compact?'（秒）':''}`;});
}
function flow() {
  session.requireEditable();open('自由の流れ方');
  const mode=element('select','',{'aria-label':'流れ方'});
  mode.append(element('option','最速経路',{value:'fastest'}),element('option','分かれて広がる',{value:'spread'}));mode.value=session.circuit.mode;
  const target=element('select','',{'aria-label':'送信先'});target.append(element('option','すべての鐘へ',{value:'all'}));
  for(const node of session.circuit.nodes.filter(node=>node.kind==='goal'))target.append(element('option',partName(node,session.circuit.nodes),{value:node.id}));
  target.value=session.circuit.target??'all';
  const fields=element('div','',{class:'flow-fields'}),modeField=element('div','',{class:'flow-field'}),targetField=element('div','',{class:'flow-field'});
  modeField.append(element('label','流れ方'),mode);targetField.append(element('label','最速の送信先'),target);fields.append(modeField,targetField);body.append(fields);
  actions.append(button('確定',()=>{session.setFlow(mode.value,target.value);close();}),button('取消',close));
  fitDialogForm(compact=>fields.classList.toggle('columns',compact));
}

const recordNames={send:'送出',travel:'移動',arrival:'到着',branch:'分岐',goal:'鐘が鳴る',deadend:'行き止まり',unreachable:'到達不能','process-start':'処理開始','process-end':'処理終了'};
function showRecords(){cancelStart();session.openRecords();session.view.recordsOpen=true;chime.stop('records',{preserveTap:true});clockAnchor=null;render(false);requestAnimationFrame(resizeRecords);}
function resizeRecords(){
  document.body.classList.remove('records-fullscreen');
  orientation.syncRegions();
  const minimum=parseFloat(getComputedStyle($('record-list')).fontSize)*1.4+8;
  const empty=$('record-list').querySelector('p');
  if($('record-list').getBoundingClientRect().height<Math.max(minimum,empty?.getBoundingClientRect().height??0)||$('stage').getBoundingClientRect().height<70)document.body.classList.add('records-fullscreen');
  orientation.syncRegions();
  const list=$('record-list'),space=list.getBoundingClientRect().height,probe=button('0秒 光線0 到着',()=>{},{class:'record-row'});
  list.replaceChildren(probe);const height=probe.getBoundingClientRect().height,gap=parseFloat(getComputedStyle(list).gap)||0;
  recordCapacity=Math.max(1,Math.floor((space+gap)/(height+gap)));renderRecords();
}
new ResizeObserver(()=>{if(!recordResize){recordResize=true;requestAnimationFrame(()=>{recordResize=false;if(!$('records-panel').hidden)resizeRecords();});}}).observe($('record-list'));
function renderRecords(){
  const cases=session.view.recordTab==='cases',items=cases?session.cases:session.run?.records??[],field=cases?'casePage':'recordPage';
  const anchor=`${field}Anchor`;session.view[anchor]??=(session.view[field]??0)*recordCapacity;
  const pages=Math.max(1,Math.ceil(items.length/recordCapacity));session.view[field]=Math.max(0,Math.min(pages-1,Math.floor(session.view[anchor]/recordCapacity)));
  const page=session.view[field];$('record-title').textContent=cases?'故障ケース':'実行記録';$('record-tab').textContent=cases?'記録':'故障';$('record-tab').disabled=!session.cases.length;
  const list=$('record-list');list.replaceChildren();
  if(!items.length)list.append(element('p',cases?'故障ケースはありません。':'実行記録はまだありません。'));
  for(const item of items.slice(page*recordCapacity,(page+1)*recordCapacity)) {
    list.append(button(cases?`${objectName(item.id,session.circuit)} 不可：${item.reachable?item.time+'秒':'到達不能'}`:`${item.time}秒 光線${item.particle??'—'} ${recordNames[item.type]}`,()=>cases?caseDetails(item):recordDetails(item),{class:'record-row'}));
  }
  $('record-prev').disabled=page===0;$('record-next').disabled=page===pages-1;$('record-page').textContent=`${page+1}/${pages}・全${items.length}件`;
}
function moveRecordPage(step){
  const field=session.view.recordTab==='cases'?'casePage':'recordPage';
  session.view[`${field}Anchor`]=Math.max(0,(session.view[field]+step)*recordCapacity);renderRecords();
}
function particleRecords(id,back=close){
  open(`光線${id}の記録`);
  const records=(session.run?.records??[]).filter(item=>item.particle===id);
  listPage(records,item=>button(`${item.time}秒 ${recordNames[item.type]} ${item.node?objectName(item.node,session.circuit):''}`,()=>recordDetails(item,()=>particleRecords(id,back))),'この光線の記録はありません。');
  actions.append(button('戻る',back));
}
function recordDetails(record,back=close){
  open('記録の詳細');
  const names={type:'出来事',time:'時刻',particle:'光線番号',parent:'親の光線',node:'地点',target:'対象の鐘',edge:'道',from:'出発地点',to:'次の地点',plannedTime:'最短経路の予定時間',arrivalTime:'到着予定',hops:'通った道の本数',children:'分岐後の光線',arrivedAt:'到着時刻',wait:'待ち時間',finishTime:'処理終了予定',startedAt:'処理開始時刻',processing:'処理時間',reason:'理由'};
  const fields=Object.entries(record).flatMap(([key,value])=>(Array.isArray(value)?value:[value]).map(item=>({key,label:names[key]??key,value:key==='type'?recordNames[item]:['node','target','edge','from','to'].includes(key)&&item?objectName(item,session.circuit):item??'—'})));
  listPage(fields,({key,label,value})=>button(`${label}：${value}`,()=>['particle','parent','children'].includes(key)&&Number.isSafeInteger(value)&&value>0?particleRecords(value,()=>recordDetails(record,back)):fullText(label,value,()=>recordDetails(record,back))));actions.append(button('戻る',back));
}
function caseDetails(item){
  open(item.kind==='edge'?'道の故障':'プリズムの故障');body.append(element('p',objectName(item.id,session.circuit)),element('p',item.reachable?`${item.time}秒で鐘に届きます。`:'この故障では鐘に届きません。'));
  if(item.edges.length)body.append(button('通った道を見る',()=>fullText('通った道',item.edges.map(id=>objectName(id,session.circuit)).join('\n'),()=>caseDetails(item))));
  fitDialogForm();
  actions.append(button('このケースで鐘を鳴らす',()=>{session.stop();close();return startRun({caseId:item.id});}),button('戻る',close));
}

function interruptRun(reason){storyTransition.cancel();timeoutMotion.clear();board.endingMotion=null;celebration.cancel();cancelStart();session.pause(reason);endWait.interrupt(session.run);chime.stop(reason,{preserveTap:reason==='title'});clockAnchor=null;}
function startClock(){
  timingFor();timeoutMotion.clear();board.endingMotion=null;board.naturalEnding=null;chime.stop('restart',{preserveTap:true});chime.beginPlayback(session.mode==='challenge'?session.challenge.id:'自由作成');clockAnchor={run:session.run,clock:session.run.clock,wall:performance.now()};message='';
  const fixedPractice=session.guide?.mode==='challenge'&&session.guide.revision===2&&session.challenge?.practice===true;
  // The static field was prepared by launch. Clear only the previous run's
  // arrival art before updating particles; do not search label positions again.
  if(fixedPractice)board.renderArrivals();
  render(!fixedPractice);
}
function runCounts(){
  const run=session.run;if(!run)return {};
  let waiting=0;for(const gate of run.gates.values())waiting+=gate.queue.length-gate.head;
  return {records:run.records.length,retainedParticles:run.particles.size,active:run.activeCount,waiting};
}
function finishLoad(){
  // A slow final picture has no calculation left to pause or resume.
  // Keep completed results, outcome audio and the normal editing return alive.
  if(load.finish(runCounts())&&session.run?.status!=='stopped'&&!session.run?.exhausted){
    interruptRun('load');render(false);
  }
}
function cancelStart(){
  const token=startPrelude;if(!token)return;startPrelude=null;cancelAnimationFrame(token.frame);
  pendingGatePhase=null;
  if(token.view===session.view){Object.assign(session.view,token.original);board.transform();board.render();}
  $('stage').style.removeProperty('--launch-progress');token.cancel();render(false);
}
function launch(action){
  const view=session.view,original={zoom:view.zoom,panX:view.panX,panY:view.panY},target=board.fitView();
  const animated=view.zoom>Math.max(1,target.zoom)+.0001;
  const delay=session.editable&&session.mode==='challenge'&&session.challenge?.instantStart&&!session.guide&&!animated?0:LAUNCH_DELAY_MS;
  const token={view,original,frame:null,started:null};
  return new Promise((resolve,reject)=>{
    token.cancel=()=>resolve(false);
    startPrelude=token;board.cancelAll();session.selection=null;board.render();render(false);
    const step=now=>{
      if(startPrelude!==token)return;
      token.started??=now;const progress=delay===0?1:Math.min(1,(now-token.started)/delay),ease=1-(1-progress)**3;
      $('stage').style.setProperty('--launch-progress',progress);
      if(animated&&(!motion.reduced||progress===1)){for(const key of ['zoom','panX','panY'])view[key]=original[key]+(target[key]-original[key])*ease;board.transform();board.render();}
      if(progress<1){token.frame=requestAnimationFrame(step);return;}
      startPrelude=null;$('stage').style.removeProperty('--launch-progress');render(false);
      try{action();resolve(true);}catch(error){Object.assign(view,original);board.transform();board.render();load.current=null;reject(error);}
    };token.frame=requestAnimationFrame(step);
  });
}
function startRun(options){
  storyTransition.cancel();
  session.requireEditable();if(session.startBlockedReason)throw new Error(session.startBlockedReason);
  const phaseOffset=session.circuit.nodes.some(n=>n.gate)?board.previewPhase??previewGatePhase():'0';pendingGatePhase=phaseOffset;
  return launch(()=>{load.begin();load.measure('calculation',()=>session.start({...options,phaseOffset}));pendingGatePhase=null;session.view.recordPageAnchor=0;load.measure('display',startClock);finishLoad();});
}
function play(){
  if(startPrelude){cancelStart();return;}
  if(session.editable){return startRun();}
  else if(session.run.status==='running'){session.pause();celebration.cancel();chime.stop('paused',{preserveTap:true});clockAnchor=null;render(false);}
  else{return launch(()=>{session.resume();startClock();});}
}
function stopRun({automatic=false}={}){storyTransition.cancel();if(automatic&&session.result?.timeLimitReached)outcomeSound.update(session.run,session.result,outcomeAudioEnabled());timeoutMotion.clear();board.endingMotion=null;if(!automatic)celebration.cancel();cancelStart();if(automatic)board.naturalEnding=session.run;else board.naturalEnding=null;session.stop();chime.stop(session.run?.exhausted?'completed':'stopped',{preserveTap:true,preserveTail:automatic});clockAnchor=null;message='';render();}
function reactions(entries,{run=session.run,goalHistory=null}={}){
  const goals=entries.filter(entry=>entry.type==='goal');
  const relays=entries.filter(entry=>entry.type==='arrival'&&['prism','source','mirror'].includes(run.circuit.nodes.get(entry.node)?.kind));
  if(goals.length||relays.length)load.measure('audio',()=>{
    const challenge=session.runContext?.mode==='challenge'?session.runContext.challenge:null;
    const frequencies=goals.length&&challenge?.bellPitches?arrivalFrequencies(challenge,goalHistory??run.arrivals(),run.circuit.time):null;
    // Compare exact arrival times, not drawing frames: a slow frame can contain
    // both a bell and a different-time prism. Only equal-time prisms are omitted.
    for(const entry of goals)chime.strike({frequencyHz:frequencies?.get(entry)});
    const bellTimes=new Set(goals.map(entry=>entry.time));
    if(relays.some(entry=>!bellTimes.has(entry.time)))chime.relay();
  });
  if(!goals.length&&!relays.length)return;
  load.measure('display',()=>{
    board.arrivals([...goals,...relays]);
    for(const entry of [...goals,...relays]){
      const target=$('board').querySelector(`[data-node="${CSS.escape(entry.node)}"]`);target?.classList.add('arrived');
      setTimeout(()=>target?.classList.remove('arrived'),entry.type==='goal'?1800:1000);
    }
  });
}
function frame(now){
  if(!document.hidden&&$('title-screen').hidden&&!dialog.open&&!story?.active&&session.editable&&session.circuit.nodes.some(n=>n.gate)){
    const tick=Math.floor(now/100);if(tick!==gatePreviewFrame){gatePreviewFrame=tick;board.updateGates(pendingGatePhase??previewGatePhase(now));}
  }
  if(session.run?.status==='running'){
    if(!clockAnchor||clockAnchor.run!==session.run)clockAnchor={run:session.run,clock:session.run.clock,wall:now};
    const run=session.run,elapsed=BigInt(Math.max(0,Math.floor(now-clockAnchor.wall)));
    const ticks=clockAnchor.clock+elapsed*run.circuit.time.unit/1000n;
    load.begin();
    try{
      const entries=load.measure('calculation',()=>session.advance(run.circuit.time.format(ticks),{shouldPause:()=>load.calculationExceeded()}));
      if(run.status==='stopped'){chime.stop();clockAnchor=null;}else reactions(entries);load.measure('display',()=>render(false,{records:false}));
      if(!$('records-panel').hidden)load.measure('records',renderRecords);
      finishLoad();
    }catch(error){load.current=null;interruptRun('error');notify(error.message);}
  }
  const endingRun=timeoutMotion.update(session,performance.now(),{durationMs:timingFor().failureMs,enabled:!document.hidden&&$('title-screen').hidden&&!dialog.open&&!story?.active&&!session.view.recordsOpen&&!updating&&!endWait.interrupted.has(session.run)});
  const hadEndingMotion=Boolean(board.endingMotion);
  board.endingMotion=endingRun?{source:session.run,run:endingRun}:null;
  try{
    if(endingRun&&timeoutMotion.entries.length)reactions(timeoutMotion.entries,{run:endingRun,goalHistory:timeoutMotion.goalHistory});
    if(endingRun||hadEndingMotion)board.particles();
  }catch(error){timeoutMotion.clear();board.endingMotion=null;chime.stop('ending-error',{preserveTap:true});notify(error.message);}
  // Start the presentation wait after the final frame's work, not from the
  // animation-frame timestamp captured before calculation and artwork creation.
  const cleared=Boolean(session.clearChoices)&&!session.result?.timeLimitReached;
  if(!document.hidden&&!story?.active&&endWait.ready(session.run,performance.now(),{allowNoArrival:session.runContext?.mode==='challenge',cleared,delayMs:cleared?timingFor().clearMs:timingFor().failureMs}))attempt(()=>stopRun({automatic:true}));
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
$('home').addEventListener('click',()=>attempt(chooseMode));$('menu').addEventListener('click',()=>attempt(menu));
function showConditions(){
  const challenge=session.challenge;
  const detail=session.mode==='challenge'?`${challengeLabel(challenge)} ${challenge.name}\n${challenge.stage}\n${$('condition').textContent}\n${challengeGoal(challenge)}\n配線 使用${session.circuit.edges.length}/${challenge.limit}本（上限${challenge.limit}本・残り${challenge.limit-session.circuit.edges.length}本）\n満点の基準：${['delivery-all','bell-sequence'].includes(challenge.type)?'最後の鐘への初回到達':challenge.type==='interval'?'初回到達':'到達'}${challenge.baseline}秒${challenge.type==='time-hops'?'・'+challenge.baselineHops+'本の経路':''}\n動作上限 ${challenge.maxDuration}秒（満点の基準時間とは別）。動作終了後、クリア時は${(timingFor().clearMs/1000).toFixed(1)}秒、それ以外は${(timingFor().failureMs/1000).toFixed(1)}秒後に結果を表示し、編集へ戻ります。時間切れ後は判定を固定し、結果表示まで光の動き・到達音・演出を続けます。`:`${$('title').textContent}\n${$('condition').textContent}`;
  const returning=session.mode==='challenge'&&challenge.type==='return-pattern';
  fullText('現在の条件',detail+(returning?`\n最初の${challenge.count}回を比べ、指定回数に届いたら光を自動で止めます。光を星へ戻し、星でもう一度分岐させてください。間隔は指定した秒数との完全一致です。満点は指定回数目の到達が${challenge.baseline}秒の配線です。星の処理秒数は戻ってきた光にだけかかります。`:session.mode==='challenge'&&challenge.type==='bell-sequence'?`\n各鐘の最初の1回の到達を比べます。追加で鳴る分は順番・間隔の判定に含めません。同時到達は順番達成になりません。${challenge.intervals?'間隔は指定した秒数との完全一致で判定します。':''}`:''));
}
$('condition-info').addEventListener('click',()=>attempt(()=>selectionPlay&&session.mode==='challenge'&&!session.guide&&!session.daily&&!session.tour?chooseMode():showConditions()));$('challenge-info').addEventListener('click',showConditions);
$('stage-previous').addEventListener('click',()=>attempt(()=>moveStage(-1)));
$('stage-next').addEventListener('click',()=>attempt(()=>moveStage(1)));
$('result-info').addEventListener('click',()=>session.result?.state==='failed'?failureDetails('実行状況',$('result').textContent+'\n'+failureResultText()):fullText('実行状況',$('result').textContent+(currentClearReason()?'\n'+currentClearReason():'')+(badgeText()?'\n'+badgeText():'')+(session.runContext?.challenge?.type==='bell-sequence'?'\n'+arrivalRowsText(failureArrivalData().rows):'')));
$('play').addEventListener('click',()=>attempt(play));$('stop').addEventListener('click',()=>attempt(()=>{
  if(storyTransition.pending){storyTransition.cancel();celebration.cancel();chime.stop('story-wait-cancel',{preserveTap:true});clockAnchor=null;message='物語へ進む予約を取り消しました。';render(false);}
  else stopRun();
}));
$('next').addEventListener('click',()=>attempt(()=>{
  message='';load.begin();
  chime.beginPlayback(session.mode==='challenge'?session.challenge.id:'自由作成');
  try{reactions(load.measure('calculation',()=>session.next({shouldPause:()=>load.calculationExceeded()})));load.measure('display',()=>render(false,{records:false}));if(session.view.recordsOpen)load.measure('records',renderRecords);finishLoad();}
  catch(error){load.current=null;interruptRun('error');throw error;}
}));
$('records').addEventListener('click',()=>attempt(showRecords));$('close-records').addEventListener('click',()=>{session.view.recordsOpen=false;document.body.classList.remove('records-fullscreen');render(false);$('records').focus();});
$('record-tab').addEventListener('click',()=>{session.view.recordTab=session.view.recordTab==='cases'?'records':'cases';renderRecords();});
$('record-prev').addEventListener('click',()=>moveRecordPage(-1));
$('record-next').addEventListener('click',()=>moveRecordPage(1));
async function toggleSound({quiet=false,mediaFallback=false}={}){storyTransition.cancel();if(chime.muted){if(mediaFallback&&!(window.AudioContext??window.webkitAudioContext))chime.muted=false;else await chime.enable();automaticSoundFailed=false;if(session.run?.status==='running')chime.beginPlayback(session.mode==='challenge'?session.challenge.id:'自由作成');if(!quiet)chime.tap();}else chime.mute();render(false);}
$('sound').addEventListener('click',()=>attempt(toggleSound));
$('update-notice').addEventListener('click',()=>attempt(requestUpdate));
$('title-update').addEventListener('click',()=>attempt(requestUpdate));
$('title-start').addEventListener('click',()=>attempt(()=>chooseMode(()=>replace({challengeId:challenges[0].id},{selectPlay:false,storyMode:{kind:'start'}}))));
$('title-story').addEventListener('click',()=>attempt(storyGallery));
$('title-daily').addEventListener('click',()=>attempt(startDaily));
$('title-journey').addEventListener('click',()=>attempt(journey));
$('title-challenges').addEventListener('click',()=>attempt(()=>chooseMode(null,{selectPlay:true})));
$('title-free').addEventListener('click',()=>attempt(()=>chooseMode(()=>replace({sampleId:'compare'}))));
$('title-tutorial').addEventListener('click',()=>attempt(tutorial));
$('title-parts').addEventListener('click',()=>attempt(partsExplanation));
$('title-about').addEventListener('click',()=>attempt(aboutGame));
$('title-resume').addEventListener('click',()=>{if(pendingStory){const checkpoint=pendingStory;leaveTitle({deferIntro:true});playStory(checkpoint.block,checkpoint.id);}else leaveTitle();});
$('clear-dismiss').addEventListener('click',dismissClear);
$('clear-details').addEventListener('click',()=>attempt(clearDetails));
$('clear-again').addEventListener('click',()=>attempt(()=>clearAction()));
$('clear-next').addEventListener('click',()=>attempt(()=>clearAction(true)));
$('failure-dismiss').addEventListener('click',dismissFailure);
$('failure-edit').addEventListener('click',()=>attempt(reviewFailure));
$('failure-details').addEventListener('click',()=>attempt(failureDetails));
$('retry-result').addEventListener('click',()=>{
  let failed=false;
  for(const key of session.pendingScores.keys())if(!session.retryScore(key))failed=true;
  message=failed?'成績を保存できませんでした。今回の結果と再試行候補は保持しています。':'';render(false);
});
$('zoom-in').addEventListener('click',()=>board.zoom(1.2));$('zoom-out').addEventListener('click',()=>board.zoom(1/1.2));$('fit').addEventListener('click',()=>board.fit());
$('clear-wires').addEventListener('click',()=>attempt(()=>{
  board.cancelAll();session.requireEditable();
  if(clearedConnections?.cleared===session.circuit){session.commitEdit(clearedConnections.before);session.dirty=clearedConnections.dirty||session.saveRevision!==clearedConnections.saveRevision;session.selection=null;clearedConnections=null;}
  else{const before=structuredClone(session.circuit),dirty=session.dirty,saveRevision=session.saveRevision;session.clearConnections();clearedConnections={before,dirty,saveRevision,cleared:session.circuit};}
  message='';render();
}));
$('magnifier-toggle').addEventListener('click',()=>{board.magnifier.toggle();render(false);});
$('candidate-times').addEventListener('click',()=>{session.view.showAllTimes=session.view.showAllTimes===false;board.render();render(false);});
for(const kind of ['prism','goal'])$('add-'+kind).addEventListener('click',()=>{board.addKind=board.addKind===kind?null:kind;render(false);});
$('flow').addEventListener('click',()=>attempt(flow));
$('guide-skip').addEventListener('click',()=>attempt(()=>{session.endGuide('skipped');message='';render();}));
$('guide-finish').addEventListener('click',()=>attempt(showTutorialClear));
$('guide-next').addEventListener('click',()=>attempt(()=>{board.cancelAll();chime.stop('tutorial',{preserveTap:true,preserveTail:true});session.nextGuideLesson();tutorialExample=false;clockAnchor=null;message='';render();}));
$('guide-example').addEventListener('click',()=>{tutorialExample=!tutorialExample;render(false);});
$('hint').addEventListener('click',()=>{
  if(session.guide){
    const copy=tutorialContent(session,matchMedia('(pointer:coarse)').matches,{example:tutorialExample});
    fullText('操作の案内',copy.fullText);
    if(copy.canNext)actions.append(button('響きをつなぐ',()=>{session.nextGuideLesson();tutorialExample=false;clockAnchor=null;message='';close();}));
    if(copy.canExample)actions.append(button(tutorialExample?'お手本を隠す':'お手本を見る',()=>{tutorialExample=!tutorialExample;close();}));
    if(!session.guide.readyToFinish)actions.append(button('スキップ',()=>{session.endGuide('skipped');message='';close();}));
    if(session.guide.readyToFinish)actions.append(button('完了',()=>{close();showTutorialClear();}));
  }else fullText('操作の案内',$('hint').dataset.fullText||$('hint').textContent);
});
$('mirror-left').addEventListener('click',()=>attempt(()=>board.turnMirror(-1)));
$('mirror-right').addEventListener('click',()=>attempt(()=>board.turnMirror(1)));
$('mirror-done').addEventListener('click',()=>{board.cancelAll();board.render();render(false);});
document.addEventListener('keydown',event=>{if(story?.active||event.key!=='Escape')return;if(wireDelete.open){event.preventDefault();cancelWireDelete();}else if(!dialog.open&&session.view.recordsOpen){event.preventDefault();$('close-records').click();}});
document.addEventListener('visibilitychange',()=>{if(document.hidden){storyTransition.cancel();board.cancelAll();cancelWireDelete();celebration.cancel();cancelStart();session.pause('hidden');chime.stop();clockAnchor=null;render(false);}else{updateDailyButton();if(session.guide)render(false);scheduleConditionCue();scheduleTutorialClear();}});
// A tab closed during the short ending wait must not lose the decided run.
window.addEventListener('pagehide',()=>{if(session.playOutcomes.length)savePlays();});
// Touching the board means the player wants the wires, not the result card. The
// same gesture continues to the board; the reason stays in 「結果を見る」.
$('board').addEventListener('pointerdown',()=>{
  if(!$('clear-toast').hidden)dismissedClears.add(session.run);else if(!$('failure-toast').hidden)dismissedFailures.add(session.run);else return;
  $('clear-toast').hidden=true;$('failure-toast').hidden=true;
},true);
window.addEventListener('blur',()=>{board.cancelAll();cancelWireDelete();});
document.addEventListener('contextmenu',event=>{if(!event.target.closest('input,textarea,select,[contenteditable="true"]'))event.preventDefault();});
function viewport(){
  $('challenge-info').classList.remove('condition-start-cue');
  if(celebration.run){celebration.cancel();chime.stop();}cancelStart();
  const visual=window.visualViewport;
  // Mobile browsers can temporarily fit overflowing content by zooming out.
  // Reading that enlarged CSS viewport back into the layout preserves the error.
  const width=visual?visual.width*visual.scale:innerWidth,height=visual?visual.height*visual.scale:innerHeight;
  layoutTitle(width,height);
  orientation.update({width,height,type:screen.orientation?.type,angle:screen.orientation?.angle,legacyAngle:window.orientation,coarse:matchMedia('(pointer:coarse)').matches,editing:document.activeElement?.matches('input,textarea')});
  desktop.update({width,height,coarse:matchMedia('(pointer:coarse)').matches,rotation:orientation.rotation,fontSize:parseFloat(getComputedStyle(document.documentElement).fontSize)});
  const state={direction:screen.orientation?.type??null,angle:screen.orientation?.angle??window.orientation??null,frame:orientation.rotation,width,height,scale:visual?.scale??1};
  const previous=viewport.history?.at(-1);if(JSON.stringify(previous)!==JSON.stringify(state)){viewport.history??=[];viewport.history.push(state);if(viewport.history.length>8)viewport.history.shift();}
  cancelWireDelete();board.resize();render(false);scheduleNotices();if(session.view.recordsOpen)requestAnimationFrame(resizeRecords);
}
document.querySelector('.app-version').addEventListener('click',()=>{
  chime.stop('info',{preserveTap:true});
  fullText('表示情報',`検証 v${offline.version}\n${[...viewport.history].reverse().map(s=>`画面 ${s.width.toFixed(1)} × ${s.height.toFixed(1)} / 倍率 ${s.scale.toFixed(3)}\n向き ${s.direction??'不明'} / 端末 ${s.angle??'不明'}° / 配置 ${s.frame}°`).join('\n\n')}\n\n${playbackDiagnosticText(chime.inspectPlayback())}`);
});
window.visualViewport?.addEventListener('resize',viewport);window.addEventListener('resize',viewport);screen.orientation?.addEventListener('change',viewport);window.addEventListener('orientationchange',viewport);viewport();render();maybeGuide();
// Root font changes can resize text without dispatching a window resize event.
const fontProbe=element('span','',{'aria-hidden':'true',style:'position:fixed;left:0;top:0;width:1rem;height:1rem;opacity:0;pointer-events:none'});
document.body.append(fontProbe);let observedFont=parseFloat(getComputedStyle(document.documentElement).fontSize);
const fontResize=new ResizeObserver(()=>{const next=parseFloat(getComputedStyle(document.documentElement).fontSize);if(next!==observedFont){observedFont=next;viewport();render();}});
fontResize.observe(fontProbe);
const conditionResize=new ResizeObserver(scheduleConditionFit);conditionResize.observe($('challenge-goal'));
document.fonts.ready.then(()=>{fitConditionCard.key=null;scheduleConditionFit();});
if(offline.enabled)offline.prepare();

// Local inspection for performance verification; never stores or uploads data.
export function inspectPerformance(){return {...load.snapshot(),run:session.run?{status:session.run.status,pauseReason:session.run.pauseReason,clock:session.run.format(),...runCounts()}:null,audioVoices:chime.voices.size};}
export function inspectAudioPlayback(){return chime.inspectPlayback();}
export function inspectStory(){return {...story.inspect(),journey:storyProgress.snapshot(),pending:pendingStory?{...pendingStory}:null,transitionPending:storyTransition.pending,muted:chime.muted,latencyHint:chime.latencyHint};}

// Viewing the ending never calls StoryProgress.finish or writes a clear result.
if(new URL(location.href).searchParams.get('ending')==='1')attempt(()=>storyGallery('E1'));

import { svg } from './svg.js';
import { perfectScore } from '../core/evaluation.js';
import { scoredRoute } from '../core/clear-insight.js';
import { Scene,symbol,constellation,prismArrival,ARRIVAL_DURATION_MS } from './scene.js';
import { Magnifier } from './magnifier.js';
import { partName,objectName } from './labels.js';
import { directionMarkers } from './edge-directions.js';
import { TimeScale } from '../core/time.js';
import { gateState } from '../core/periodic.js';
import { reflect,surfaceFor,snapTarget,initialReflection,placeMirrorControl,wheelDelta } from './mirror-optics.js';

// Display only; inverse projection keeps saved/edit coordinates unchanged.
const CIRCUIT_WIDTH = 1.5;
const WIRING_HIT=Object.freeze({startMargin:8,releaseMargin:12,passMargin:4});
const MIRROR_SELECT_DELAY_MS=100;
const secondsLabel=value=>`${value.length>4?value.slice(0,2)+'…':value}s`;

export class Board {
  constructor(element, session, changed, openSettings, notify, connected=()=>{},requestDelete=()=>{},wireLimit=()=>{}) {
    Object.assign(this,{element,session,changed,openSettings,notify,connected,requestDelete,wireLimit});
    this.orientation = svg('g',{class:'board-orientation',id:'board-detail'}); this.world = svg('g'); this.particleLayer = svg('g');this.effectsLayer=svg('g',{class:'arrival-layer'});
    this.fireworksLayer=svg('g',{class:'fireworks-layer','aria-hidden':'true'});
    this.orientation.append(this.fireworksLayer,this.effectsLayer,this.world,this.particleLayer); element.append(this.orientation);
    this.scene=new Scene(element);this.arrivalPictures=new Map();this.pictureRun=null;
    this.goalHistories=new WeakMap();
    this.magnifier=new Magnifier(this);
    this.pointers = new Map(); this.gesture = null; this.lastTap = null; this.addKind = null;
    element.addEventListener('pointerdown',event=>this.down(event));
    element.addEventListener('pointermove',event=>this.move(event));
    element.addEventListener('pointerup',event=>this.up(event));
    element.addEventListener('pointercancel',event=>this.cancel(event));
    element.addEventListener('lostpointercapture',event=>{if(this.pointers.has(event.pointerId))this.cancel(event);});
    element.addEventListener('contextmenu',event=>event.preventDefault());
    document.addEventListener('pointerdown',()=>this.cancelMirrorSelection(),true);
    document.addEventListener('keydown',()=>this.cancelMirrorSelection(),true);
    element.addEventListener('wheel',event=>{event.preventDefault();this.zoom(event.deltaY<0?1.15:1/1.15,event.clientX,event.clientY);},{passive:false});
    this.resizeObserver = new ResizeObserver(()=>this.resize()); this.resizeObserver.observe(element);
    this.render(); this.resize();
  }
  resize() {
    this.angle=Number(document.documentElement.dataset.boardRotation||0);
    this.desktop=document.documentElement.classList.contains('desktop-layout');
    // Reuse the former under-star label space for the mobile circuit. This is
    // display projection only; coordinates() applies the matching inverse.
    this.projectionHeight=this.desktop?1600:1740;
    // Fill the available width instead of centering a narrow fixed-aspect diagram.
    this.frameWidth=2080*(this.element.clientWidth||1360)/(this.element.clientHeight||2080);
    this.displayWidthRatio=this.frameWidth/1360;
    this.liftKey=null;
    this.element.setAttribute('viewBox',`${500-this.frameWidth/2} -240 ${this.frameWidth} 2080`);
    if(!this.desktop&&!this.angle&&this.element.clientHeight<400){
      // Short portrait fields need the star's touch area above the overlaid
      // edit buttons. Decide from layout only, never selection or execution.
      const area=this.element.getBoundingClientRect();let bottom=area.bottom;
      for(const control of this.element.parentElement.querySelectorAll('#stage-controls button')){
        const box=control.getBoundingClientRect();
        if(box.width&&box.height&&box.bottom>area.top&&box.top<area.bottom&&box.right>area.left&&box.left<area.right)bottom=Math.min(bottom,box.top);
      }
      if(area.height)this.projectionHeight=Math.min(1740,Math.max(800,((bottom-area.top-39)*2080/area.height-240)/.92));
    }
    this.orientation.setAttribute('transform','');
    this.cancelAll(); this.transform(); this.render();
  }
  transform() {
    const {panX,panY,zoom}=this.session.view;
    const matrix=`translate(${panX} ${panY}) scale(${zoom})`;
    this.world.setAttribute('transform',matrix); this.particleLayer.setAttribute('transform',matrix);this.effectsLayer.setAttribute('transform',matrix);
    const screenMatrix=this.world.getScreenCTM();
    if(screenMatrix){const scale=Math.hypot(screenMatrix.a,screenMatrix.b);this.fontFactor=Math.max(1,(this.desktop?0.8:0.5)/scale);this.particleRadius=Math.min(9,Math.max(6,18*scale))/scale;this.element.style.setProperty('--board-factor',this.fontFactor);}
  }
  location(x,y,matrix=this.world.getScreenCTM().inverse()) {
    return new DOMPoint(x,y).matrixTransform(matrix);
  }
  position(node) {
    const display=this.session?.mode==='challenge'?this.session.challenge?.displayPositions?.[node.id]:null;
    const height=this.projectionHeight??1600,x=display?.x??node.x??.5,y=display?.y??node.y??.5;
    return {x:500+((x/(this.projectionScale??1))*1000-500)*CIRCUIT_WIDTH*(this.displayWidthRatio??1),y:height-(y/(this.projectionScale??1))*height};
  }
  coordinates(at) {const height=this.projectionHeight??1600;return {x:((at.x-500)/(CIRCUIT_WIDTH*(this.displayWidthRatio??1))+500)/1000*(this.projectionScale??1),y:(height-at.y)/height*(this.projectionScale??1)};}
  zoom(factor,x,y) {
    this.cancelMirrorSelection();if(['mirror','mirror-arrival'].includes(this.gesture?.kind))this.cancelAll();
    const rect=this.element.getBoundingClientRect();
    x ??= rect.left+rect.width/2; y ??= rect.top+rect.height/2;
    const before=this.location(x,y), old=this.session.view.zoom, next=Math.max(0.25,Math.min(6,old*factor));
    this.session.view.panX += before.x*(old-next); this.session.view.panY += before.y*(old-next);
    this.session.view.zoom=next; this.transform(); this.render();
  }
  fitView() {
    const input=this.session.run&&this.session.run.status!=='stopped'?this.session.run.circuit.raw:this.session.circuit;
    let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
    for(const node of input.nodes){const at=this.position(node);minX=Math.min(minX,at.x);minY=Math.min(minY,at.y);maxX=Math.max(maxX,at.x);maxY=Math.max(maxY,at.y);}
    const zoom=Math.min(6,(this.frameWidth??1360)*1000/1360/(maxX-minX+250),1600/(maxY-minY+300));
    return {zoom,panX:500-(minX/2+maxX/2)*zoom,panY:800-(minY/2+maxY/2)*zoom};
  }
  fit() {
    this.cancelMirrorSelection();if(['mirror','mirror-arrival'].includes(this.gesture?.kind))this.cancelAll();
    Object.assign(this.session.view,this.fitView());this.transform();this.render();
  }
  edgeCurve(a,b,edge,parallel,screenScale) {
    // Separate opposite directions with straight lanes, anchored inside the parts.
    // Stable ID order prevents a lane from moving when a candidate is connected.
    const ordered=[...parallel].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
    const index=ordered.findIndex(other=>other.id===edge.id),slot=index-(ordered.length-1)/2;
    const length=Math.hypot(b.x-a.x,b.y-a.y);
    if(!length)return {a,b,control:{x:a.x+160+slot*95,y:a.y-160-slot*95}};
    const offset=Math.max(-12,Math.min(12,slot*8))/(screenScale>0?screenScale:1)*(edge.from<edge.to?1:-1);
    const dx=-(b.y-a.y)/length*offset,dy=(b.x-a.x)/length*offset;
    const start={x:a.x+dx,y:a.y+dy},end={x:b.x+dx,y:b.y+dy};
    return {a:start,b:end,control:{x:(start.x+end.x)/2,y:(start.y+end.y)/2}};
  }
  render() {
    // These two fixed, acyclic lessons send at most one light to each prism.
    // Reserve their processing captions before playback so large-text phones
    // do not re-run the dense label search at every arrival. Other circuits,
    // including the free tutorial and queues, keep their dynamic layout.
    this.stablePracticeLabels=this.session.guide?.mode==='challenge'&&this.session.guide.revision===2&&this.session.challenge?.practice===true;
    this.world.replaceChildren(); this.curves = new Map();this.directionEdges=[]; this.transform();
    const kind=this.session.mode==='free'?'sky':this.session.challenge.world??(Number(this.session.challenge.id.slice(1))<=3?'ruins':'observatory');
    const sceneWidth=(this.frameWidth??1360)*(this.desktop?1:.85);
    this.scene.draw(sceneWidth,this.desktop?2080:(this.projectionHeight??1600),kind);this.scene.root.setAttribute('transform',`translate(${500-sceneWidth/2} ${this.desktop?-240:0})`);
    const input=this.session.run && this.session.run.status!=='stopped' ? this.session.run.circuit.raw : this.session.circuit;
    let extent=1;for(const node of input.nodes)extent=Math.max(extent,Math.abs(node.x??0.5),Math.abs(node.y??0.5));
    // Display projection only; original coordinates are retained in circuit files.
    this.projectionScale=extent>1000?extent:1;
    const nodes=new Map(input.nodes.map(node=>[node.id,node]));
    let symbolFactor=this.fontFactor??1,sideNames=Boolean(this.desktop);
    const screenMatrix=this.world.getScreenCTM(),screenScale=screenMatrix?Math.hypot(screenMatrix.a,screenMatrix.b):0;
    if(this.session.guide&&screenMatrix&&this.session.view.zoom===1&&this.session.view.panX===0&&this.session.view.panY===0){
      // The practice field can be very short with enlarged text. Fit artwork
      // inside it without moving saved points or reducing the 44px hit areas.
      const area=this.element.getBoundingClientRect();let margin=Infinity;
      for(const node of input.nodes){const at=this.position(node),x=screenMatrix.a*at.x+screenMatrix.c*at.y+screenMatrix.e,y=screenMatrix.b*at.x+screenMatrix.d*at.y+screenMatrix.f;margin=Math.min(margin,x-area.left,area.right-x,y-area.top,area.bottom-y);}
      symbolFactor=Math.min(symbolFactor,Math.max(22,margin-3)/(65*screenScale));
    }
    if(this.session.mode==='challenge'&&nodes.size>5&&screenMatrix){
      const positions=input.nodes.map(node=>this.position(node)),scale=Math.hypot(screenMatrix.a,screenMatrix.b);
      let spacing=Infinity;
      for(let i=0;i<positions.length;i++)for(let j=i+1;j<positions.length;j++)spacing=Math.min(spacing,Math.hypot(positions[i].x-positions[j].x,positions[i].y-positions[j].y)*scale);
      // Keep dense small-screen parts apart; hit areas still have a 44px minimum.
      symbolFactor=Math.min(symbolFactor,Math.max(36,spacing*.8)/(130*scale),parseFloat(getComputedStyle(document.documentElement).fontSize)>=20?44/(130*scale):Infinity);
      sideNames=this.desktop||symbolFactor<(this.fontFactor??1)&&spacing<75;
    }

    const candidates=this.session.mode==='challenge' ? this.session.challenge.candidates.filter(edge=>!input.edges.some(built=>built.id===edge.id)) : [];
    const all=[...input.edges,...candidates];
    const timeOrigin=nodes.has(this.session.selection)?this.session.selection:input.nodes.find(node=>node.kind==='source')?.id;
    const timeCards=[],previewEdges=new Set(['wire','mirror-arrival'].includes(this.gesture?.kind)?this.gesture.edges:[]);
    const parallels=new Map();
    for(const edge of all){const key=JSON.stringify([edge.from,edge.to].sort());let list=parallels.get(key);if(!list){list=[];parallels.set(key,list);}list.push(edge);}
    for (const edge of all) {
      const parallel=parallels.get(JSON.stringify([edge.from,edge.to].sort()));
      const at=parallel.findIndex(other=>other.id===edge.id);
      const curve=this.edgeCurve(this.position(nodes.get(edge.from)),this.position(nodes.get(edge.to)),edge,parallel,screenScale);
      const {a,b,control}=curve; this.curves.set(edge.id,curve);
      const candidate=candidates.includes(edge),disabled=edge.enabled===false||nodes.get(edge.from).enabled===false||nodes.get(edge.to).enabled===false;
      const group=svg('g',{'data-edge':edge.id,class:`edge${candidate?' candidate':''}${disabled?' unavailable':''}${this.session.selection===edge.id?' selected':''}${!candidate&&this.removalId===edge.id?' pending-delete':''}`,tabindex:0,role:'button','aria-label':`${candidate?'未結線の候補':'結線済みの配線'}：${partName(nodes.get(edge.from),input.nodes)} ${edge.bidirectional?'と':'から'} ${partName(nodes.get(edge.to),input.nodes)}へ、${edge.time}秒`});
      group.classList.toggle('mirror-output',nodes.get(edge.from).kind==='mirror');
      group.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();if(this.mirrorAim){this.cancelAll();this.render();this.changed(false);return;}this.session.selection=edge.id;this.openSettings();}});
      const d=`M${a.x},${a.y} Q${control.x},${control.y} ${b.x},${b.y}`;
      group.append(svg('path',{d,class:'edge-hit'}),svg('path',{d,class:'edge-backdrop'}),svg('path',{d,class:'edge-line'}));
      if(!candidate)group.append(svg('path',{d,class:'edge-core'}));
      const directions=svg('g',{class:'edge-directions','aria-hidden':'true'});group.append(directions);this.directionEdges.push({directions,curve,bidirectional:edge.bidirectional});
      // Stagger parallel labels along the path, rather than stacking at its midpoint.
      const progress=parallel.length>1?.32+.36*at/(parallel.length-1):.5;
      const middle=this.onCurve(curve,edge.from<edge.to?progress:1-progress), label=svg('g',{class:'edge-label',transform:`translate(${middle.x} ${middle.y}) rotate(${-this.angle})`});
      const factor=this.fontFactor??1,card=svg('rect',{class:'edge-label-card',rx:10*factor}),text=svg('text',{y:0,class:'edge-time'},secondsLabel(edge.time));
      label.append(card,text);if(candidate&&this.session.view.showAllTimes===false&&!previewEdges.has(edge.id)&&edge.from!==timeOrigin&&!(edge.bidirectional&&edge.to===timeOrigin))label.setAttribute('hidden','');group.append(label);
      // Candidate routes must not paint over connected routes or their cards.
      // Keep geometry/calculation order unchanged; only change the paint layer.
      const firstBuilt=candidate?this.world.querySelector('.edge:not(.candidate)'):null;
      if(firstBuilt)this.world.insertBefore(group,firstBuilt);else this.world.append(group);
      timeCards.push({card,text,factor});
    }
    for (const node of input.nodes) {
      const at=this.position(node),selected=this.session.selection===node.id;
      const group=svg('g',{'data-node':node.id,class:`node ${node.kind}${selected?' selected':''}${node.enabled===false?' unavailable':''}`,transform:`translate(${at.x} ${at.y}) rotate(${-this.angle})`,tabindex:0,role:'button','aria-label':`${partName(node,input.nodes)}${node.enabled===false?' 使用不可':''}`});
      const factor=this.fontFactor??1;
      group.append(svg('circle',{r:Math.max(65*symbolFactor,screenScale>0?22/screenScale:0),class:'node-hit'}));
      group.append(symbol(node.kind,symbolFactor));
      if(node.gate){
        group.classList.add('periodic-prism');
        group.append(svg('circle',{r:78*symbolFactor,class:'gate-ring','aria-hidden':'true'}),svg('text',{y:130*symbolFactor,class:'node-time gate-status'},'周期開閉'));
      }
      if(node.enabled===false)group.append(svg('path',{d:`M${-28*factor} ${-28*factor} L${28*factor} ${28*factor} M${28*factor} ${-28*factor} L${-28*factor} ${28*factor}`,class:'disabled-mark'}));
      const label=partName(node,input.nodes,true);
      const side=sideNames&&(!this.desktop||node.kind!=='goal'),sideSign=node.x>(this.desktop?.7:.5)?-1:1;
      const labelSide=this.desktop&&side?(sideSign<0?' node-label-left':' node-label-right'):'';
      const overPrism=['prism','mirror'].includes(node.kind);
      const name=svg('text',{x:overPrism?0:side?sideSign*(65*symbolFactor+16*factor):0,y:overPrism?6*symbolFactor:side?(this.desktop?-12*factor:0):-80*factor,class:'node-name'+(overPrism?' prism-name':labelSide)},label.length>8?`${label.slice(0,7)}…`:label);
      group.append(svg('title',{},`${label}${node.kind==='goal'?'':`：${node.process}秒`}`),name);
      if(node.kind!=='goal'){
        const sourceSide=!this.desktop&&node.kind==='source';
        const text=svg('text',{x:this.desktop||sourceSide?sideSign*(65*symbolFactor+16*factor):0,y:sourceSide?10*factor:this.desktop?26*factor:90*symbolFactor,class:'node-time'+labelSide+(sourceSide?(sideSign<0?' source-time-left':' source-time-right'):'')},secondsLabel(node.process));
        group.append(text);
      }else group.dataset.baseLabel=group.getAttribute('aria-label');
      if(this.stablePracticeLabels&&node.kind==='prism'&&Number(node.process)>0)group.append(svg('text',{y:130*factor,class:'node-state',visibility:'hidden','data-practice-status':''},'処理中'));
      if(selected&&this.session.mode==='free'&&this.session.editable) group.append(svg('circle',{cx:55*factor,cy:-45*factor,r:19*factor,'data-move':node.id,class:'move-handle'}));
      group.addEventListener('keydown',event=>{
        if(node.kind==='mirror'&&this.session.editable){
          if(['Enter',' ','ArrowLeft','ArrowRight','Escape'].includes(event.key)){event.preventDefault();if(event.key==='Escape'){this.mirrorAim=null;this.render();this.changed(false);}else{this.beginMirrorAim(node.id);if(event.key.startsWith('Arrow'))this.turnMirror(event.key==='ArrowLeft'?-1:1);else{this.render();this.changed(false);}}this.world.querySelector(`[data-node="${CSS.escape(node.id)}"]`)?.focus({preventScroll:true});}return;
        }
        if(event.key==='Enter'||event.key===' '){event.preventDefault();if(this.mirrorAim){this.cancelAll();this.render();this.changed(false);return;}this.session.selection=node.id;this.render();this.openSettings();}
      });
      this.world.append(group);
      // The overlaid name stays on the prism. Long custom names retain their
      // complete title/accessible name and settings; only the drawing is short.
      if(overPrism){const letters=Array.from(label);let count=Math.min(letters.length,8);while(count>0&&name.getComputedTextLength()>96*symbolFactor){count--;name.textContent=count?letters.slice(0,count).join('')+'…':'…';}}
    }
    const cardSizes=timeCards.map(item=>({...item,bounds:item.text.getBBox()}));
    for(const {card,factor,bounds} of cardSizes)for(const [name,value] of Object.entries({x:bounds.x-10*factor,y:bounds.y-6*factor,width:bounds.width+20*factor,height:bounds.height+12*factor}))card.setAttribute(name,value);
    const selected=this.world.querySelector(`[data-node="${CSS.escape(this.session.selection??'')}"]`);if(selected)this.world.append(selected);
    if (this.session.selection) {
      for(const group of this.world.querySelectorAll('[data-node]')) {
        if(candidates.some(edge=>edge.from===this.session.selection&&edge.to===group.dataset.node)) group.classList.add('choice');
      }
    }
    this.wireBackdrop=svg('path',{class:'wire-preview-backdrop'});this.wire=svg('path',{class:'wire-preview'});
    const firstPart=this.world.querySelector('[data-node]');this.world.insertBefore(this.wireBackdrop,firstPart);this.world.insertBefore(this.wire,firstPart);this.previewWire();
    this.drawMirrors();
    this.timeLayoutSignature=null;this.labelOrigins=new Map();
    this.liftLayout(input);
    this.particles();
    this.effectsLayer.replaceChildren();
    this.renderArrivals();
    this.updateGates(this.previewPhase??'0');
  }
  mirrorGeometry(id,incomingId=null,route=[id]) {
    const {circuit}=this.session,nodes=circuit.nodes,mirror=nodes.find(n=>n.id===id);if(mirror?.kind!=='mirror')return null;
    const origin=this.position(mirror),edges=this.session.mode==='challenge'?this.session.challenge.candidates:circuit.edges;
    const incoming=circuit.edges.find(e=>e.to===id)??circuit.edges.find(e=>e.bidirectional&&e.from===id)??edges.find(e=>e.to===id);
    const input=nodes.find(n=>n.id===(incomingId??(incoming?.to===id?incoming.from:incoming?.to)));
    const before=input?this.position(input):{x:origin.x,y:origin.y+220};
    const incident=Math.atan2(origin.y-before.y,origin.x-before.x);
    const ids=this.session.mode==='challenge'?[...new Set(edges.filter(e=>e.from===id&&e.enabled!==false).map(e=>e.to))]:nodes.filter(n=>n.id!==id).map(n=>n.id);
    const targets=ids.map(target=>{const point=this.position(nodes.find(n=>n.id===target));return {id:target,angle:Math.atan2(point.y-origin.y,point.x-origin.x),point};});
    const avoid=nodes.filter(n=>n.id!==id).map(n=>{const point=this.position(n);return {id:n.id,angle:Math.atan2(point.y-origin.y,point.x-origin.x)};});
    // Include every part when avoiding overlap in the initial forward preview.
    return {id,origin,before,incident,targets,avoid,route};
  }
  beginMirrorAim(id,incomingId=null,route=[id]) {
    this.cancelMirrorSelection();
    if(!this.session.editable)return;
    if(this.mirrorAim?.id===id&&!incomingId)return this.mirrorAim;
    const geometry=this.mirrorGeometry(id,incomingId,route);if(!geometry)return;
    const mirror=this.session.circuit.nodes.find(n=>n.id===id),applied=this.session.circuit.edges.some(e=>e.from===id&&e.to===mirror.reflectTo||e.bidirectional&&e.to===id&&e.from===mirror.reflectTo)?geometry.targets.find(t=>t.id===mirror.reflectTo):null;
    const outgoing=applied?.angle??initialReflection(geometry.incident,geometry.avoid);
    this.session.selection=id;this.mirrorAim={...geometry,surface:surfaceFor(geometry.incident,outgoing),target:applied?.id??null,rawSurface:surfaceFor(geometry.incident,outgoing)};
    this.mirrorAim.control=this.mirrorControlPosition(geometry.origin);
    const control=this.mirrorAim.control;this.mirrorAim.controlScreen=new DOMPoint(control.x,control.y).matrixTransform(this.world.getScreenCTM());
    return this.mirrorAim;
  }
  cancelMirrorSelection(){clearTimeout(this.mirrorSelectionTimer);this.mirrorSelectionTimer=null;}
  queueMirrorSelection(id,incomingId){
    this.cancelMirrorSelection();
    const circuit=this.session.circuit;
    this.mirrorSelectionTimer=setTimeout(()=>{
      this.mirrorSelectionTimer=null;
      const doc=this.element.ownerDocument;
      if(this.session.circuit!==circuit||!this.session.editable||this.gesture||this.pointers.size||doc.hidden||!this.element.getClientRects().length||this.element.closest('[inert]')||doc.querySelector('dialog[open]'))return;
      this.beginMirrorAim(id,incomingId);this.render();this.changed(false);
    },MIRROR_SELECT_DELAY_MS);
  }
  mirrorControlPosition(origin){
    const matrix=this.world.getScreenCTM(),point=new DOMPoint(origin.x,origin.y).matrixTransform(matrix),area=this.element.getBoundingClientRect();
    const obstacles=[...this.world.querySelectorAll('[data-node] .node-hit')].map(node=>node.getBoundingClientRect());
    for(const node of this.element.parentElement.querySelectorAll('#stage-controls button')){
      const r=node.getBoundingClientRect();if(r.width&&r.bottom>area.top&&r.top<area.bottom&&r.right>area.left&&r.left<area.right)obstacles.push(r);
    }
    const centre=placeMirrorControl({bounds:area,origin:point,obstacles});
    return new DOMPoint(centre.x,centre.y).matrixTransform(matrix.inverse());
  }
  aimMirror(surface,chosen=null) {
    const aim=this.mirrorAim;if(!aim)return;
    const previous=aim.target;
    aim.rawSurface=surface;
    const target=chosen??snapTarget(reflect(aim.incident,surface),aim.targets,aim.target);
    let valid=target;
    if(target)try{if(!(aim.route.length===1&&this.session.circuit.nodes.find(n=>n.id===aim.id)?.reflectTo===target&&this.session.circuit.edges.some(e=>e.from===aim.id&&e.to===target)))this.session.planConnections([...aim.route,target]);}catch{valid=null;}
    aim.target=valid;aim.surface=valid?surfaceFor(aim.incident,aim.targets.find(t=>t.id===valid).angle):surface;
    this.drawMirrors();this.updateWireTimeFocus();if(previous!==aim.target)this.changed(false);
  }
  turnMirror(direction) {
    const aim=this.mirrorAim;if(!aim)return;
    // Coarse buttons visit recipients, rather than demanding a tiny angular
    // difference when a near prism and a distant bell almost share a bearing.
    const tau=2*Math.PI,wrap=angle=>(angle%tau+tau)%tau;
    const targets=aim.targets.filter(t=>{try{if(!this.mirrorIsConnected(aim.id,t.id))this.session.planConnections([...aim.route,t.id]);return true;}catch{return false;}}).sort((a,b)=>wrap(a.angle)-wrap(b.angle)||a.id.localeCompare(b.id));
    if(!targets.length)return;
    const index=targets.findIndex(t=>t.id===aim.target),outgoing=reflect(aim.incident,aim.surface);
    const target=index>=0?targets[(index+direction+targets.length)%targets.length]:targets.reduce((a,b)=>wrap(direction*(a.angle-outgoing))<=wrap(direction*(b.angle-outgoing))?a:b);
    this.aimMirror(surfaceFor(aim.incident,target.angle),target.id);
    if(aim.target)try{const same=this.mirrorIsConnected(aim.id,aim.target);this.session.setMirrorDirection(aim.id,aim.target);if(!same)this.connected(aim.target);}catch(error){this.notify(error.message);}
    this.render();this.changed(false);
  }
  mirrorIsConnected(id,to){return this.session.circuit.nodes.find(n=>n.id===id)?.reflectTo===to&&this.session.circuit.edges.some(e=>e.from===id&&e.to===to||e.bidirectional&&e.to===id&&e.from===to);}
  drawMirrors() {
    this.world.querySelectorAll('.mirror-optics,.mirror-face,.mirror-control,.mirror-selection,.mirror-target').forEach(e=>e.classList.contains('mirror-target')?e.classList.remove('mirror-target'):e.remove());
    this.world.classList.toggle('mirror-aiming',Boolean(this.mirrorAim&&this.session.editable));
    const factor=this.fontFactor??1,scale=Math.hypot(this.world.getScreenCTM()?.a??1,this.world.getScreenCTM()?.b??0);
    for(const node of this.session.circuit.nodes.filter(n=>n.kind==='mirror')){
      const active=this.mirrorAim?.id===node.id&&this.session.editable,geometry=active?this.mirrorAim:this.mirrorGeometry(node.id);if(!geometry)continue;
      const {origin,incident,targets,before}=geometry;
      const applied=this.session.circuit.edges.some(e=>e.from===node.id&&e.to===node.reflectTo||e.bidirectional&&e.to===node.id&&e.from===node.reflectTo)?targets.find(t=>t.id===node.reflectTo):null;
      const surface=active?geometry.surface:surfaceFor(incident,applied?.angle??initialReflection(incident,geometry.avoid)),outgoing=reflect(incident,surface);
      const face=svg('g',{class:'mirror-face',transform:`translate(${origin.x} ${origin.y}) rotate(${surface*180/Math.PI})`,'data-mirror-face':node.id,'data-surface':surface,'data-incident':incident,'data-outgoing':outgoing});
      face.append(svg('line',{x1:-46*factor,x2:46*factor,y1:0,y2:0,class:'mirror-surface'}));
      this.world.append(face);
      if(!active)continue;
      const selection=svg('g',{class:'mirror-selection','aria-hidden':'true'}),radius=40/scale;
      selection.append(svg('circle',{r:radius,class:'mirror-selection-halo'}),svg('circle',{r:radius+5/scale,class:'mirror-selection-ring'}));
      const selected=this.world.querySelector(`[data-node="${CSS.escape(node.id)}"]`);selected?.prepend(selection);
      const target=targets.find(t=>t.id===geometry.target),length=Math.max(this.frameWidth??1360,this.projectionHeight??1740)*1.5;
      const end=target?.point??{x:origin.x+Math.cos(outgoing)*length,y:origin.y+Math.sin(outgoing)*length};
      const rays=svg('g',{class:'mirror-optics','data-mirror-aim':node.id,'data-target':target?.id??'','data-outgoing':outgoing,'aria-hidden':'true'});
      const gradient=svg('linearGradient',{id:'mirror-aim-rainbow',gradientUnits:'userSpaceOnUse',x1:origin.x,y1:origin.y,x2:end.x,y2:end.y});
      for(const [offset,color]of [['0%','#fff4c0'],['25%','#ffbce6'],['50%','#c3baff'],['75%','#9deaff'],['100%','#d7ffc8']])gradient.append(svg('stop',{offset,'stop-color':color}));
      const defs=svg('defs');defs.append(gradient);rays.append(defs,svg('path',{d:`M${before.x} ${before.y} L${origin.x} ${origin.y}`,class:'mirror-incident'}),svg('path',{d:`M${origin.x} ${origin.y} L${end.x} ${end.y}`,class:'mirror-reflection'}));
      const group=this.world.querySelector(`[data-node="${CSS.escape(target?.id??'')}"]`);group?.classList.add('mirror-target');
      this.world.insertBefore(rays,this.world.querySelector('[data-node]'));
      const control=this.location(geometry.controlScreen.x,geometry.controlScreen.y),wheelRadius=32/scale;geometry.control=control;
      const dial=svg('g',{class:'mirror-control','data-mirror-control':node.id,transform:`translate(${control.x} ${control.y})`});
      dial.append(svg('circle',{r:53/scale,class:'mirror-control-pad'}));
      const ornament=svg('g',{class:'mirror-control-ornament','aria-hidden':'true'});
      ornament.append(svg('circle',{r:48/scale,class:'mirror-control-rim'}),svg('circle',{r:22/scale,class:'mirror-control-lens'}));
      let ticks='';
      for(let i=0;i<12;i++){
        const angle=i*Math.PI/6,inner=(i%3===0?41:43)/scale,outer=46/scale;
        ticks+=`M${inner*Math.cos(angle)} ${inner*Math.sin(angle)} L${outer*Math.cos(angle)} ${outer*Math.sin(angle)} `;
      }
      ornament.append(svg('path',{d:ticks,class:'mirror-control-ticks'}));
      // A small star marks the centre; the broad illuminated rim is the control.
      const star=svg('path',{d:'M0 -14 L3 -4 L11 0 L3 4 L0 14 L-3 4 L-11 0 L-3 -4 Z',transform:`scale(${1/scale})`,class:'mirror-control-star'});
      ornament.append(star,svg('circle',{r:2.5/scale,class:'mirror-control-spark'}));dial.append(ornament,svg('circle',{r:wheelRadius,class:'mirror-control-track'}));
      for(const centre of [-Math.PI/2,Math.PI/6,5*Math.PI/6]){
        const start=centre-22*Math.PI/180,end=centre+22*Math.PI/180;
        const a={x:wheelRadius*Math.cos(start),y:wheelRadius*Math.sin(start)},b={x:wheelRadius*Math.cos(end),y:wheelRadius*Math.sin(end)};
        let d=`M${a.x} ${a.y} A${wheelRadius} ${wheelRadius} 0 0 1 ${b.x} ${b.y}`;
        for(const [tip,direction] of [[a,start-Math.PI/2],[b,end+Math.PI/2]]){
          const left=direction+Math.PI-.6,right=direction+Math.PI+.6,length=6/scale;
          d+=` M${tip.x+length*Math.cos(left)} ${tip.y+length*Math.sin(left)} L${tip.x} ${tip.y} L${tip.x+length*Math.cos(right)} ${tip.y+length*Math.sin(right)}`;
        }
        dial.append(svg('path',{d,class:'mirror-wheel-arrow','aria-hidden':'true'}));
      }
      const caption=svg('text',{x:0,y:47/scale,'text-anchor':'middle',transform:`rotate(${-this.angle})`,class:'mirror-control-caption','font-size':12/scale});caption.textContent='鏡を回す';dial.append(caption);
      this.world.append(dial);
    }
  }
  updateGates(offset='0'){
    this.previewPhase=offset;
    const run=this.session.run,live=run&&run.status!=='stopped',input=live?run.circuit.raw:this.session.circuit;
    const gated=input.nodes.filter(n=>n.gate);if(!gated.length)return;
    const scale=live?run.circuit.time:new TimeScale(['0.1',offset,...gated.flatMap(n=>Object.values(n.gate))]);
    const at=live?run.clock:scale.ticks(offset);
    for(const node of gated){
      const group=this.world.querySelector(`[data-node="${CSS.escape(node.id)}"]`);if(!group)continue;
      const state=gateState(node.gate,scale,at),remaining=scale.seconds(state.remaining).toFixed(1),text=`${state.open?'開':'閉'} · ${remaining}秒`;
      group.classList.toggle('gate-open',state.open);group.classList.toggle('gate-closed',!state.open);
      const label=group.querySelector('.gate-status');if(label&&label.textContent!==text)label.textContent=text;
      group.setAttribute('aria-label',`${partName(node,input.nodes)}、${state.open?'開いています。閉じるまで':'閉じています。開くまで'}${remaining}秒`);
      const circle=group.querySelector('.gate-ring');if(circle)circle.style.strokeDasharray=`${Math.max(.01,Number(state.phase*1000n/scale.ticks(node.gate.period))/1000)*490*(this.fontFactor??1)} ${490*(this.fontFactor??1)}`;
    }
  }
  liftLayout(input) {
    // Decide once for a field/layout, never as wires are added or execution starts.
    // Only the SVG view changes: saved coordinates, pan/zoom and inverse input stay intact.
    if(!this.frameWidth)return;
    const key=JSON.stringify([this.element.clientWidth,this.element.clientHeight,this.angle,this.desktop,getComputedStyle(document.documentElement).fontSize,Boolean(this.session.guide),input.nodes.map(n=>[n.id,n.kind,n.x,n.y,n.name,n.process])]);
    if(this.liftKey===key)return;this.liftKey=key;
    const height=this.element.clientHeight;if(!height)return;
    this.element.setAttribute('viewBox',`${500-this.frameWidth/2} -240 ${this.frameWidth} 2080`);
    const original=this.world.getAttribute('transform');this.world.setAttribute('transform','');
    const inverse=this.element.getScreenCTM()?.inverse();let top=Infinity;
    if(inverse)for(const item of this.world.querySelectorAll('.node-symbol,.node-name,.node-time')){
      const b=item.getBBox(),m=item.getScreenCTM();if(!m)continue;
      for(const x of [b.x,b.x+b.width])for(const y of [b.y,b.y+b.height])top=Math.min(top,new DOMPoint(x,y).matrixTransform(m).matrixTransform(inverse).y);
    }
    this.world.setAttribute('transform',original??'');
    const unit=2080/height,lift=Number.isFinite(top)?Math.max(0,Math.min(24*unit,top+240-8*unit)):0;
    this.element.setAttribute('viewBox',`${500-this.frameWidth/2} ${-240+lift} ${this.frameWidth} 2080`);
  }
  fitTimeLabels() {
    const worldMatrix=this.world.getScreenCTM();
    if(!worldMatrix)return;
    const area=this.element.getBoundingClientRect();
    const labels=[...this.world.querySelectorAll('.node-name:not(.prism-name)'),...this.world.querySelectorAll('.node-time'),...this.world.querySelectorAll('.edge-label-card')].map(item=>item.classList.contains('edge-label-card')?item.parentElement:item).filter(label=>!label.hasAttribute('hidden')&&!(label.classList.contains('node-name')&&label.closest('.goal')));
    this.world.querySelectorAll('.edge-label-leader').forEach(item=>item.remove());
    for(const label of labels){
      if(!this.labelOrigins.has(label))this.labelOrigins.set(label,label.getAttribute('transform')??'');
      else label.setAttribute('transform',this.labelOrigins.get(label));
    }
    const measurements=labels.map(label=>({label,bounds:label.getBoundingClientRect(),matrix:label.getScreenCTM(),card:Boolean(label.querySelector('.edge-label-card'))}));
    // Place wider cards before small ones, so narrow gaps remain usable.
    measurements.sort((a,b)=>Number(a.card)-Number(b.card)||(a.card?Math.round(b.bounds.width*b.bounds.height)-Math.round(a.bounds.width*a.bounds.height):0));
    const placements=[],worldInverse=worldMatrix.inverse();
    const occupied=new Map(),cellSize=64;
    const cells=rect=>{const keys=[];for(let x=Math.floor(rect.left/cellSize);x<=Math.floor(rect.right/cellSize);x++)for(let y=Math.floor(rect.top/cellSize);y<=Math.floor(rect.bottom/cellSize);y++)keys.push(`${x}/${y}`);return keys;};
    const reserve=rect=>{for(const key of cells(rect)){if(!occupied.has(key))occupied.set(key,[]);occupied.get(key).push(rect);}};
    const measureOverlap=rect=>[...new Set(cells(rect).flatMap(key=>occupied.get(key)??[]))].reduce((sum,other)=>sum+Math.max(0,Math.min(rect.right,other.right+3)-Math.max(rect.left,other.left-3))*Math.max(0,Math.min(rect.bottom,other.bottom+3)-Math.max(rect.top,other.top-3)),0);
    for(const node of this.world.querySelectorAll('.node-symbol,.node-state,.goal .node-name,.mirror-control-pad'))reserve(node.getBoundingClientRect());
    for(const control of this.element.parentElement.querySelectorAll('#stage-controls button'))reserve(control.getBoundingClientRect());
    let directionsReserved=false;
    const reserveDirections=()=>{
      if(directionsReserved)return;directionsReserved=true;
      const obstacles=[...new Set([...occupied.values()].flat()),...[...this.world.querySelectorAll('.node-hit')].map(node=>node.getBoundingClientRect())],otherMarkers=[];
      for(const edge of this.directionEdges){
        const points=Array.from({length:33},(_,i)=>{const at=this.onCurve(edge.curve,i/32);return new DOMPoint(at.x,at.y).matrixTransform(worldMatrix);});
        edge.markers=directionMarkers({points,obstacles,otherMarkers,area,bidirectional:edge.bidirectional});
        for(const marker of edge.markers){reserve(marker.rect);otherMarkers.push(marker.rect);}
      }
    };
    // Reserve a small visible part of each route before movable text. A star's
    // name or an opaque card must not cover all of a short connection.
    reserveDirections();
    for(const {label,bounds,matrix,card} of measurements){
      if(!matrix)continue;
      // Occupancy stays fixed while choosing this label. Reuse the same
      // overlap result for scoring, expansion and the final clear-place filter.
      const overlaps=new WeakMap(),overlap=rect=>{if(!overlaps.has(rect))overlaps.set(rect,measureOverlap(rect));return overlaps.get(rect);};
      const positions=[];
      // Prefer a free segment of the same route before moving a card off its line.
      const edge=card&&label.closest('[data-edge]'),curve=edge&&this.curves.get(edge.dataset.edge);
      if(curve)for(const fraction of [.5,.4,.6,.3,.7,.2,.8]){
        const at=this.onCurve(curve,fraction),point=new DOMPoint(at.x,at.y).matrixTransform(worldMatrix);
        const left=bounds.left+point.x-matrix.e,top=bounds.top+point.y-matrix.f;
        if(left<area.left+3||left+bounds.width>area.right-3||top<area.top+3||top+bounds.height>area.bottom-3)continue;
        const rect={left,top,right:left+bounds.width,bottom:top+bounds.height};
        positions.push({rect,dx:left-bounds.left,dy:top-bounds.top,onPath:true,score:overlap(rect)*1000+Math.hypot(left-bounds.left,top-bounds.top)});
      }
      const offsets=[0,-1,1,-2,2];
      const addPosition=(x,y)=>{
        const left=Math.max(area.left+3,Math.min(area.right-3-bounds.width,x));
        const top=Math.max(area.top+3,Math.min(area.bottom-3-bounds.height,y));
        const rect={left,top,right:left+bounds.width,bottom:top+bounds.height};
        positions.push({rect,dx:left-bounds.left,dy:top-bounds.top,score:overlap(rect)*1000+Math.hypot(left-bounds.left,top-bounds.top)+(card&&(left!==bounds.left||top!==bounds.top)?80:0)});
      };
      const addPositions=values=>{for(const x of values)for(const y of values)addPosition(bounds.left+x*Math.max(12,bounds.width*.75),bounds.top+y*Math.max(12,bounds.height*.8));};
      addPositions(offsets);
      // Dense challenge routes may need more room than the nearby five positions.
      // Extend the search only when every nearby position still overlaps a part.
      if(positions.every(position=>overlap(position.rect)>0))addPositions([...offsets,-3,3,-4,4,-5,5,-6,6,-7,7,-8,8]);
      // A regular grid can miss a clear strip along the board's edge when
      // enlarged cards nearly fill it. Test the exact edge/obstacle boundaries.
      if(positions.every(position=>overlap(position.rect)>0)){
        const others=[...new Set([...occupied.values()].flat())],xs=[area.left+3,area.right-3-bounds.width],ys=[area.top+3,area.bottom-3-bounds.height];
        for(const x of xs)for(const y of [...ys,...others.flatMap(rect=>[rect.top-bounds.height-4,rect.bottom+4])])addPosition(x,y);
        for(const y of ys)for(const x of others.flatMap(rect=>[rect.left-bounds.width-4,rect.right+4]))addPosition(x,y);
        // Interior gaps can lie between two labels without touching a board edge.
        if(positions.every(position=>overlap(position.rect)>0)){
          const innerX=[...new Set(others.flatMap(rect=>[rect.left-bounds.width-4,rect.right+4]).map(x=>Math.max(area.left+3,Math.min(area.right-3-bounds.width,x))))];
          const innerY=[...new Set(others.flatMap(rect=>[rect.top-bounds.height-4,rect.bottom+4]).map(y=>Math.max(area.top+3,Math.min(area.bottom-3-bounds.height,y))))];
          for(const x of innerX)for(const y of innerY)addPosition(x,y);
        }
      }
      const clearPositions=positions.filter(position=>overlap(position.rect)===0);
      const best=(clearPositions.length?clearPositions:positions).reduce((a,b)=>a.score<=b.score?a:b),inverse=matrix.inverse();
      const placement={label,transform:`${this.labelOrigins.get(label)} translate(${inverse.a*best.dx+inverse.c*best.dy} ${inverse.b*best.dx+inverse.d*best.dy})`};
      if(card&&!best.onPath&&Math.hypot(best.dx,best.dy)>8){
        const origin=new DOMPoint(matrix.e,matrix.f).matrixTransform(worldInverse),end=new DOMPoint((best.rect.left+best.rect.right)/2,(best.rect.top+best.rect.bottom)/2).matrixTransform(worldInverse);
        placement.leader=`M${origin.x} ${origin.y} L${end.x} ${end.y}`;
      }
      placements.push(placement);
      reserve(best.rect);
    }
    reserveDirections();
    for(const {label,transform,leader} of placements){label.setAttribute('transform',transform);if(leader)label.parentElement.insertBefore(svg('path',{d:leader,class:'edge-label-leader'}),label);}
    this.updateDirections();
  }
  updateDirections(){
    const matrix=this.world.getScreenCTM();if(!matrix)return;
    const inverse=matrix.inverse();
    for(const {directions,markers} of this.directionEdges){
      directions.replaceChildren();
      for(const marker of markers??[]){
        const vertices=marker.vertices.map(p=>new DOMPoint(p.x,p.y).matrixTransform(inverse));
        const [a,tip,b]=vertices,notch={x:(a.x+b.x)*.35+tip.x*.3,y:(a.y+b.y)*.35+tip.y*.3};
        const d=vertices.map((p,i)=>`${i?'L':'M'}${p.x} ${p.y}`).join(' ')+` L${notch.x} ${notch.y} Z`,group=svg('g',{class:'edge-direction-marker','data-direction':marker.direction,'data-display-size':marker.size});
        group.append(svg('path',{d,class:'edge-direction-shadow'}),svg('path',{d,class:'edge-direction'}));directions.append(group);
      }
    }
  }
  renderArrivals() {
    const run=this.session.run;
    if(this.pictureRun!==run||(run?.status==='stopped'&&this.naturalEnding!==run)){this.arrivalPictures.clear();this.pictureRun=run;}
    for(const art of this.effectsLayer.querySelectorAll('[data-arrival-key]'))if(!this.arrivalPictures.has(art.dataset.arrivalKey))art.remove();
    const now=performance.now();
    for(const [id,picture] of this.arrivalPictures){
      if(now-picture.at>=picture.duration){this.arrivalPictures.delete(id);this.effectsLayer.querySelector(`[data-arrival-key="${CSS.escape(id)}"]`)?.remove();continue;}
      if(this.effectsLayer.querySelector(`[data-arrival-key="${CSS.escape(id)}"]`))continue;
      const node=run.circuit.nodes.get(picture.node),draw=picture.kind==='goal'?constellation:prismArrival;
      const art=draw(this.position(node),this.fontFactor??1,this.angle,picture.particle,Math.max(0,now-picture.at));
      art.setAttribute('data-arrival-key',id);art.setAttribute('data-arrival-node',picture.node);
      this.effectsLayer.append(art);
    }
    this.placeConstellations();
  }
  placeConstellations() {
    if(!this.effectsLayer.querySelector('.bell-constellation'))return;
    const area=this.element.getBoundingClientRect(),pad=8;
    if(area.width<1||area.height<1)return;
    const occupied=[...this.world.querySelectorAll('.node-symbol'),...document.querySelectorAll('#stage-controls button')].filter(e=>e.getClientRects().length&&!e.closest('[hidden]')).map(e=>e.getBoundingClientRect());
    const labels=[...this.world.querySelectorAll('.node-name,.edge-label-card')].filter(e=>e.getClientRects().length&&!e.closest('[hidden]')).map(e=>e.getBoundingClientRect());
    const overlap=(a,b)=>Math.max(0,Math.min(a.right,b.right)-Math.max(a.left,b.left))*Math.max(0,Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top));
    // Measure all existing artwork before writing any placements. Repeated SVG
    // read/write cycles otherwise force a full layout for each concurrent bell.
    const motifs=[...this.effectsLayer.querySelectorAll('.bell-constellation')].map(motif=>{
      const art=motif.parentElement,target=this.world.querySelector(`[data-node="${CSS.escape(art.dataset.arrivalNode)}"] .node-symbol`),matrix=art.getScreenCTM();
      return target&&matrix?{motif,matrix,bell:target.getBoundingClientRect()}:null;
    }).filter(Boolean),placements=[];
    for(const {motif,matrix,bell} of motifs){
      const cx=(bell.left+bell.right)/2,cy=(bell.top+bell.bottom)/2;
      const maximum=Math.min(156,area.height-2*pad,(area.width-2*pad)/.88),heights=[maximum,maximum*.85,maximum*.7,maximum*.55,maximum*.4,maximum*.25,maximum*.18,maximum*.12];
      let best=null,bestCost=Infinity;
      for(const height of heights){
        const width=height*.88;
        const positions=[[cx-width/2,bell.top-12-height],[bell.right+12,cy-height/2],[bell.left-12-width,cy-height/2]];
        if(height<=maximum*.4)positions.push([cx-width/2,bell.bottom+12],[area.left+pad,bell.bottom+12],[area.right-pad-width,bell.bottom+12],[area.left+pad,area.top+pad],[area.right-pad-width,area.top+pad],[area.left+pad,area.bottom-pad-height],[area.right-pad-width,area.bottom-pad-height]);
        if(height<=maximum*.18)for(let step=0;step<=24;step++)for(const x of [area.left+pad,area.right-pad-width])positions.push([x,area.top+pad+(area.height-height-pad*2)*step/24]);
        for(const [x,y] of positions){
          const rect={left:x,top:y,right:x+width,bottom:y+height};
          if(x<area.left+pad||y<area.top+pad||rect.right>area.right-pad||rect.bottom>area.bottom-pad)continue;
          const clearance=Math.max(2,height*.03+1),cost=occupied.reduce((sum,r)=>sum+overlap(rect,{left:r.left-clearance,right:r.right+clearance,top:r.top-clearance,bottom:r.bottom+clearance}),0)*100000+labels.reduce((sum,r)=>sum+overlap(rect,r),0);
          if(cost<bestCost){best=rect;bestCost=cost;}
          if(cost===0)break;
        }
        if(bestCost===0)break;
      }
      // An exceptionally small view still gets the complete silhouette, never a crop.
      best??={left:area.left+pad,top:area.top+pad,right:area.left+pad+maximum*.88,bottom:area.top+pad+maximum};
      const center=new DOMPoint((best.left+best.right)/2,(best.top+best.bottom)/2).matrixTransform(matrix.inverse()),scale=(best.bottom-best.top)/400/Math.hypot(matrix.a,matrix.b);
      placements.push({motif,transform:`translate(${center.x} ${center.y}) scale(${scale})`});
      occupied.push(best);
    }
    for(const {motif,transform} of placements)motif.setAttribute('transform',transform);
  }
  arrivals(entries) {
    if(this.pictureRun!==this.session.run){this.arrivalPictures.clear();this.pictureRun=this.session.run;}
    for(const entry of entries){
      const kind=this.session.run.circuit.nodes.get(entry.node)?.kind;
      if(entry.type!=='goal'&&!(entry.type==='arrival'&&['prism','source','mirror'].includes(kind)))continue;
      const id=`${entry.particle}:${entry.node}:${entry.time}`,duration=ARRIVAL_DURATION_MS[kind==='goal'?'goal':'prism'];
      this.arrivalPictures.set(id,{node:entry.node,particle:entry.particle,kind,at:performance.now(),duration});
      const run=this.session.run;
      setTimeout(()=>{if(this.pictureRun===run){this.arrivalPictures.delete(id);this.effectsLayer.querySelector(`[data-arrival-key="${CSS.escape(id)}"]`)?.remove();}},duration);
    }
    this.renderArrivals();
  }
  onCurve({a,b,control},fraction) {
    const r=1-fraction;return {x:r*r*a.x+2*r*fraction*control.x+fraction*fraction*b.x,y:r*r*a.y+2*r*fraction*control.y+fraction*fraction*b.y};
  }
  updateGoalMarkers() {
    const run=this.session.run;
    let history=run&&this.goalHistories.get(run);
    if(run&&!history){history={circuit:this.session.circuit,cursor:0,counts:new Map(),last:new Set(),time:null};this.goalHistories.set(run,history);}
    if(history)for(;history.cursor<run.records.length;history.cursor++){
      const entry=run.records[history.cursor];if(entry.type!=='goal')continue;
      history.counts.set(entry.node,(history.counts.get(entry.node)??0)+1);
      if(history.time!==entry.time){history.last.clear();history.time=entry.time;}
      history.last.add(entry.node);
    }
    const visible=history&&(run.status!=='stopped'||history.circuit===this.session.circuit);
    for(const group of this.world.querySelectorAll('.goal')){
      const id=group.dataset.node,count=visible?(history.counts.get(id)??0):0,last=count>0&&history.last.has(id),state=`${count}:${last}`;
      if(group.dataset.arrivalState===state)continue;group.dataset.arrivalState=state;
      group.classList.toggle('has-arrived',count>0);group.classList.toggle('last-arrival',last);group.dataset.arrivalCount=count;
      group.setAttribute('aria-label',group.dataset.baseLabel+(count?`、到達${count}回${last?'、最後の到達':''}`:''));
    }
  }
  // After a cleared run below 100, keep the light's scored route readable. The
  // mark belongs to the unchanged wiring and disappears with the first edit.
  updateScoredRoute() {
    const run=this.session.run,history=run&&this.goalHistories.get(run);
    const visible=Boolean(run&&run.status==='stopped'&&history?.circuit===this.session.circuit&&this.session.clearChoices&&!perfectScore(this.session.result.score));
    if(visible&&this.scoredRun!==run){this.scoredRun=run;this.scoredEdges=scoredRoute(run,this.session.runContext.challenge).edges;}
    this.world.classList.toggle('route-review',visible);
    for(const group of this.world.querySelectorAll('.edge'))group.classList.toggle('scored-route',visible&&this.scoredEdges.has(group.dataset.edge));
  }
  particles() {
    this.particleLayer.replaceChildren();
    const official=this.session.run;
    const run=this.endingMotion&&this.endingMotion.source===official&&official?.status!=='stopped'?this.endingMotion.run:official;
    this.updateGoalMarkers();this.updateScoredRoute();
    if(!run||run.status==='stopped'){if(this.timeLayoutSignature!==''){const initial=this.timeLayoutSignature===null;this.timeLayoutSignature='';if(!this.stablePracticeLabels||initial)this.fitTimeLabels();}return;}
    const states=[];
    for(const group of this.world.querySelectorAll('[data-node]')){
      const existing=group.querySelector('.node-state'),gate=run.gates.get(group.dataset.node),waiting=gate.queue.length-gate.head;
      if(waiting||gate.current!==null){const text=`${gate.current!==null?'処理中':''}${waiting?' 待ち'+waiting:''}`;states.push(`${group.dataset.node}:${text}`);if(existing){if(existing.textContent!==text)existing.textContent=text;existing.removeAttribute('visibility');}else group.append(svg('text',{y:(group.classList.contains('source')?-160:130)*(this.fontFactor??1),class:'node-state'},text));}
      else if(existing?.hasAttribute('data-practice-status'))existing.setAttribute('visibility','hidden');
      else existing?.remove();
    }
    const signature=states.join('/');if(this.timeLayoutSignature!==signature){const initial=this.timeLayoutSignature===null;this.timeLayoutSignature=signature;if(!this.stablePracticeLabels||initial)this.fitTimeLabels();}
    for(const particle of run.particles.values()) {
      let at;
      if(particle.status==='moving') {
        const curve=this.curves.get(particle.edge); if(!curve)continue;
        // Calculate a bounded ratio without turning huge absolute times into Numbers.
        const travelled=run.clock-particle.departed,duration=particle.due-particle.departed;
        const fraction=duration===0n?1:Number(travelled*10000n/duration)/10000;
        const directed=particle.from===run.circuit.edges.get(particle.edge).from?curve:{a:curve.b,b:curve.a,control:curve.control};
        at=this.onCurve(directed,fraction);
        const tail=this.onCurve(directed,Math.max(0,fraction-.045));
        this.particleLayer.append(svg('path',{d:`M${tail.x} ${tail.y} L${at.x} ${at.y}`,class:'light-trail'}));
      } else if(['waiting','processing','deadend'].includes(particle.status)) at=this.position(run.circuit.nodes.get(particle.node));
      else continue;
      const radius=this.particleRadius??18,active=particle.status!=='deadend';
      const light=svg('g',{class:`light-particle ${particle.status}`,transform:`translate(${at.x} ${at.y})`,'aria-hidden':'true'});
      if(active)light.append(svg('circle',{r:radius*3,class:'particle-glow'}));
      light.append(svg('circle',{r:radius,class:`particle ${particle.status}`}));
      if(active)light.append(svg('circle',{cx:-radius*.25,cy:-radius*.25,r:radius*.3,class:'particle-spark'}));
      this.particleLayer.append(light);
    }
  }
  down(event) {
    if(event.button!==0)return;event.preventDefault();this.element.setPointerCapture(event.pointerId);
    this.stopHold();
    this.pointers.set(event.pointerId,{x:event.clientX,y:event.clientY});
    if(this.pointers.size>=2){this.mirrorAim=null;if(this.pointers.size===2)this.gesture={kind:'pinch',distance:this.distance(),center:this.pointerCenter()};this.drawMirrors();this.updateWireTimeFocus();this.setWirePreview('');this.magnifier.hide();this.changed(false);return;}
    const mirrorHandle=event.target.closest('[data-mirror-control],[data-mirror-face]');
    const tappedMirror=mirrorHandle?.dataset.mirrorControl??mirrorHandle?.dataset.mirrorFace??event.target.closest('[data-node]')?.dataset.node;
    if(this.mirrorAim&&!event.target.dataset.move&&this.session.circuit.nodes.find(n=>n.id===tappedMirror)?.kind!=='mirror'){
      // Leaving the dedicated rotation mode consumes this contact. It must
      // never start a wire, a long-press deletion, or a settings activation.
      this.cancelAll();this.gesture={kind:'held'};this.render();this.changed(false);return;
    }
    const directEdge=event.target.closest('[data-edge]');
    const directNode=mirrorHandle?.dataset.mirrorControl??mirrorHandle?.dataset.mirrorFace??event.target.closest('[data-node]')?.dataset.node??(!directEdge&&!this.addKind&&this.session.editable?this.wireTarget(event.clientX,event.clientY):null);
    const card=event.target.closest('.edge-label')&&directEdge&&!directEdge.classList.contains('candidate');
    const edge=directNode?null:card?directEdge.dataset.edge:this.edgeTarget(event.clientX,event.clientY)??directEdge?.dataset.edge;
    const node=directNode??(!edge&&!this.addKind&&this.session.editable?this.wireTarget(event.clientX,event.clientY):null);
    if(node&&this.session.editable&&this.session.mode==='challenge')this.session.view.showAllTimes=false;
    const mirror=this.session.circuit.nodes.find(n=>n.id===node)?.kind==='mirror'&&this.session.editable&&!event.target.dataset.move;
    if(mirror)this.beginMirrorAim(node);else this.mirrorAim=null;
    if(node||edge){this.session.selection=node??edge;this.render();this.changed(false);}else this.drawMirrors();
    const matrix=this.world.getScreenCTM().inverse(), at=this.location(event.clientX,event.clientY,matrix);
    this.gesture={kind:event.target.dataset.move?'move':node?'wire':event.pointerType==='touch'?'idle':'pan',id:node??edge,route:node?[node]:[],start:at,last:at,x:event.clientX,y:event.clientY,matrix,moved:false,panX:this.session.view.panX,panY:this.session.view.panY};
    if(mirror){
      const aim=this.mirrorAim;this.gesture.kind='mirror';this.gesture.surface=aim.surface;
      this.gesture.rotationOrigin=event.target.closest('[data-mirror-control]')?aim.control:aim.origin;
      const origin=this.gesture.rotationOrigin,screen=this.world.getScreenCTM(),scale=Math.hypot(screen.a,screen.b);
      this.gesture.rotationPoint=mirrorHandle?{x:(at.x-origin.x)*scale,y:(at.y-origin.y)*scale}:null;
    }
    if(edge&&!node&&!this.addKind&&this.session.editable&&this.session.circuit.edges.some(item=>item.id===edge)){
      const gesture=this.gesture;
      this.holdTimer=setTimeout(()=>{
        this.holdTimer=null;
        if(this.gesture!==gesture||gesture.moved||this.pointers.size!==1||!this.session.editable)return;
        gesture.kind='held';this.lastTap=null;this.requestDelete(edge,event);
      },550);
    }
    if(node&&this.session.editable&&!mirror)this.magnifier.show(event,`${objectName(node,this.session.circuit)}から結線`);else if(mirror)this.magnifier.hide();
  }
  distance() {const [a,b]=[...this.pointers.values()];return Math.hypot(a.x-b.x,a.y-b.y);}
  pointerCenter() {const [a,b]=[...this.pointers.values()];return {x:(a.x+b.x)/2,y:(a.y+b.y)/2};}
  edgeTarget(x,y) {
    const matrix=this.world.getScreenCTM();if(!matrix)return null;
    let nearest=null,distance=14;
    const point=({x,y})=>({x:matrix.a*x+matrix.c*y+matrix.e,y:matrix.b*x+matrix.d*y+matrix.f});
    for(const edge of this.session.circuit.edges){
      const curve=this.curves.get(edge.id);if(!curve)continue;let previous=point(curve.a);
      for(let n=1;n<=16;n++){
        const current=point(this.onCurve(curve,n/16));
        const dx=current.x-previous.x,dy=current.y-previous.y,length=dx*dx+dy*dy,fraction=length?Math.max(0,Math.min(1,((x-previous.x)*dx+(y-previous.y)*dy)/length)):0;
        const gap=Math.hypot(x-previous.x-dx*fraction,y-previous.y-dy*fraction);
        if(gap<distance){distance=gap;nearest=edge.id;}previous=current;
      }
    }
    return nearest;
  }
  wireTarget(x,y,{route=null,final=false}={}) {
    const from=route?.at(-1),terminal=route?.length>1&&this.session.circuit.nodes.find(n=>n.id===from)?.kind==='goal';
    let nearest=null,distance=Infinity;
    for(const group of this.world.querySelectorAll('[data-node]')){
      const id=group.dataset.node,hit=group.querySelector('.node-hit')?.getBoundingClientRect();if(!hit?.width||!hit.height)continue;
      const radius=Math.min(hit.width,hit.height)/2;
      const tolerance=radius+(route?(final?WIRING_HIT.releaseMargin:WIRING_HIT.passMargin):WIRING_HIT.startMargin);
      const gap=Math.hypot(x-hit.left-hit.width/2,y-hit.top-hit.height/2);
      if(gap>tolerance||gap>=distance)continue;
      if(route&&id!==from){if(terminal)continue;try{this.session.planConnections([...route,id]);}catch{continue;}}
      nearest=id;distance=gap;
    }
    return nearest;
  }
  move(event,final=false) {
    if(!this.pointers.has(event.pointerId)||!this.gesture)return;
    this.pointers.set(event.pointerId,{x:event.clientX,y:event.clientY});const gesture=this.gesture;
    if(gesture.kind==='pinch') {
      if(this.pointers.size<2)return;const distance=this.distance(),center=this.pointerCenter(),matrix=this.world.getScreenCTM().inverse();
      // Two fingers move the view deliberately; one finger remains for wiring.
      const dx=center.x-gesture.center.x,dy=center.y-gesture.center.y,zoom=this.session.view.zoom;
      this.session.view.panX+=(matrix.a*dx+matrix.c*dy)*zoom;this.session.view.panY+=(matrix.b*dx+matrix.d*dy)*zoom;this.transform();
      if(gesture.distance>0)this.zoom(distance/gesture.distance,center.x,center.y);gesture.distance=distance;gesture.center=center;return;
    }
    const threshold=event.pointerType==='touch'&&this.session.circuit.edges.some(edge=>edge.id===gesture.id)?12:7;
    gesture.moved ||= Math.hypot(event.clientX-gesture.x,event.clientY-gesture.y)>threshold;
    if(gesture.moved)this.stopHold();
    gesture.last=this.location(event.clientX,event.clientY,gesture.matrix);
    if(gesture.kind==='pan'&&gesture.moved) {
      const zoom=this.session.view.zoom;this.session.view.panX=gesture.panX+(gesture.last.x-gesture.start.x)*zoom;this.session.view.panY=gesture.panY+(gesture.last.y-gesture.start.y)*zoom;this.transform();
    } else if(gesture.kind==='mirror'&&gesture.moved&&this.session.editable) {
      const aim=this.mirrorAim;if(!aim)return;
      const origin=gesture.rotationOrigin??aim.origin,screen=this.world.getScreenCTM(),scale=Math.hypot(screen.a,screen.b);
      const point={x:(gesture.last.x-origin.x)*scale,y:(gesture.last.y-origin.y)*scale},delta=wheelDelta(gesture.rotationPoint,point);
      gesture.rotationPoint=point;
      if(delta){gesture.surface+=delta;gesture.rotated=true;this.aimMirror(gesture.surface);}
      this.magnifier.hide();
    } else if(gesture.kind==='wire'&&gesture.moved&&this.session.editable) {
      this.checkWireLimit(event);
      const target=this.wireTarget(event.clientX,event.clientY,{route:gesture.route,final});
      const from=gesture.route.at(-1),terminal=gesture.route.length>1&&this.session.circuit.nodes.find(n=>n.id===from)?.kind==='goal';
      if(final)gesture.releaseTarget=target;
      if(target&&target!==from&&!terminal){
        // Cue each accepted target; the stroke stays provisional until release.
        try{const plan=this.session.planConnections([...gesture.route,target]);gesture.edges=plan.added;gesture.route.push(target);this.session.selection=target;this.connected(target);
          if(this.session.circuit.nodes.find(n=>n.id===target)?.kind==='mirror'){gesture.kind='mirror-arrival';this.session.selection=null;}
          this.render();this.changed(false);
        }catch{/* An invalid intermediate target does not commit part of the stroke. */}
      }
      this.previewWire();if(gesture.kind==='mirror-arrival')this.magnifier.hide();else this.magnifier.show(event,`${gesture.route.map(id=>partName(this.session.circuit.nodes.find(node=>node.id===id),this.session.circuit.nodes,true)).join('→')}`);
    } else if(gesture.kind==='move'&&gesture.moved&&this.session.editable) {
      const group=this.world.querySelector(`[data-node="${CSS.escape(gesture.id)}"]`);
      group?.setAttribute('transform',`translate(${gesture.last.x} ${gesture.last.y}) rotate(${-this.angle})`);
      this.magnifier.show(event,`${objectName(gesture.id,this.session.circuit)}を移動`);
    }
  }
  checkWireLimit(event) {
    const gesture=this.gesture,{session}=this;
    if(session.circuit.nodes.find(n=>n.id===gesture.route?.at(-1))?.kind==='mirror'&&session.circuit.edges.some(e=>e.from===gesture.route.at(-1)))return;
    if(session.mode!=='challenge'||gesture.limitNotified||session.circuit.edges.length+(gesture.edges?.length??0)<session.challenge.limit)return;
    const from=gesture.route.at(-1);
    if(gesture.route.length>1){
      if(session.circuit.nodes.find(node=>node.id===from)?.kind==='goal')return;
      const hit=this.world.querySelector(`[data-node="${CSS.escape(from)}"] .node-hit`)?.getBoundingClientRect();
      // The last available section is valid. Warn only on a further attempt,
      // after leaving that part, not on release at its centre.
      if(!hit||Math.hypot(event.clientX-hit.left-hit.width/2,event.clientY-hit.top-hit.height/2)<=Math.min(hit.width,hit.height)/2+WIRING_HIT.passMargin)return;
    }
    gesture.limitNotified=true;this.wireLimit(session.challenge.limit);
  }
  wireTimeTarget() {
    if(this.mirrorAim?.target){return (this.session.mode==='challenge'?this.session.challenge.candidates:this.session.circuit.edges).find(e=>e.from===this.mirrorAim.id&&e.to===this.mirrorAim.target)?.id??null;}
    const gesture=this.gesture;
    if(gesture?.kind!=='wire'||!gesture.moved||!this.session.editable)return null;
    const matrix=this.world.getScreenCTM();if(!matrix)return null;
    const point=at=>({x:matrix.a*at.x+matrix.c*at.y+matrix.e,y:matrix.b*at.x+matrix.d*at.y+matrix.f});
    const cursor=point(gesture.last),from=gesture.route.at(-1),node=this.session.circuit.nodes.find(item=>item.id===from);
    const origin=point(this.position(node));
    // Start the preview after a small move, even while the finger covers the part.
    const hit=this.world.querySelector(`[data-node="${CSS.escape(from)}"] .node-hit`)?.getBoundingClientRect();
    const nearPart=Math.hypot(cursor.x-origin.x,cursor.y-origin.y)<Math.max(14,(hit?Math.min(hit.width,hit.height)/2:22)+WIRING_HIT.releaseMargin),previousEdge=gesture.edges?.at(-1)??null;
    if(Math.hypot(cursor.x-origin.x,cursor.y-origin.y)<14||node.kind==='goal')return nearPart?previousEdge:null;
    let nearest=null,distance=26,secondDistance=Infinity;
    const destinations=new Set((this.session.mode==='challenge'?this.session.challenge.candidates:[]).filter(edge=>edge.from===from).map(edge=>edge.to));
    for(const to of destinations){
      let id;try{id=this.session.planConnections([...gesture.route,to]).added.at(-1);}catch{continue;}
      const curve=this.curves.get(id);if(!curve)continue;
      if(nearPart){
        const tangent=point(curve.control),dx=tangent.x-origin.x,dy=tangent.y-origin.y,length=Math.hypot(dx,dy);
        if(!length||((cursor.x-origin.x)*dx+(cursor.y-origin.y)*dy)/length<6)continue;
      }
      let previous=point(curve.a),edgeDistance=Infinity;
      for(let n=1;n<=24;n++){
        const current=point(this.onCurve(curve,n/24)),dx=current.x-previous.x,dy=current.y-previous.y,length=dx*dx+dy*dy;
        const fraction=length?Math.max(0,Math.min(1,((cursor.x-previous.x)*dx+(cursor.y-previous.y)*dy)/length)):0;
        const gap=Math.hypot(cursor.x-previous.x-dx*fraction,cursor.y-previous.y-dy*fraction);
        edgeDistance=Math.min(edgeDistance,gap);previous=current;
      }
      if(edgeDistance<distance){secondDistance=nearest?distance:Infinity;distance=edgeDistance;nearest=id;}else secondDistance=Math.min(secondDistance,edgeDistance);
    }
    // At a branch, wait for a clear direction instead of choosing an arbitrary tie.
    if(nearPart&&(!nearest||secondDistance-distance<3))return previousEdge;
    return nearest;
  }
  updateWireTimeFocus() {
    const id=this.wireTimeTarget(),planned=new Set(['wire','mirror','mirror-arrival'].includes(this.gesture?.kind)?this.gesture.edges:[]);
    for(const group of this.world.querySelectorAll('[data-edge]')){group.classList.toggle('wiring-focus',group.dataset.edge===id);group.classList.toggle('wiring-planned',planned.has(group.dataset.edge));}
    this.wire?.classList.toggle('mirror-direction-preview',this.session.circuit.nodes.find(n=>n.id===this.gesture?.route?.at(-1))?.kind==='mirror');
    return id;
  }
  setWirePreview(d) {
    this.wire?.setAttribute('d',d);this.wireBackdrop?.setAttribute('d',d);
  }
  previewWire() {
    const focused=this.updateWireTimeFocus(),gesture=this.gesture;
    if(!this.wire||gesture?.kind!=='wire'||!gesture.moved){this.setWirePreview('');return;}
    // Challenge previews colour the actual curved candidate, including parallel
    // routes. Show the finger's free tail only when no next line is identified.
    if(this.session.mode==='challenge'&&focused&&!gesture.edges?.includes(focused)){this.setWirePreview('');return;}
    const route=this.session.mode==='challenge'?gesture.route.slice(-1):gesture.route;
    const points=route.map(id=>this.position(this.session.circuit.nodes.find(n=>n.id===id)));
    points.push(gesture.last);this.setWirePreview(points.map((p,i)=>`${i?'L':'M'}${p.x},${p.y}`).join(' '));
  }
  up(event) {
    this.stopHold();
    this.move(event,true);const gesture=this.gesture;this.pointers.delete(event.pointerId);this.magnifier.hide();
    if(!gesture||gesture.kind==='held'){this.gesture=null;return;}
    if(gesture.kind==='pinch'){if(this.pointers.size===0)this.cancelAll();return;}
    this.gesture=null;this.setWirePreview('');
    try {
      if(gesture.kind==='mirror'&&this.session.editable){
        const aim=this.mirrorAim;
        if(gesture.rotated&&aim?.target){
          const same=this.mirrorIsConnected(aim.id,aim.target);
          if(gesture.route.length===1)this.session.setMirrorDirection(aim.id,aim.target);else this.session.connectPath([...gesture.route,aim.target]);
          // A committed reflection finishes this gesture. Keeping rotation open
          // would consume the next wiring drag just to dismiss its controls.
          this.mirrorAim=null;this.session.selection=aim.target;
          if(!same)this.connected(aim.target);
        }else{
          if(gesture.route.length>1)this.session.connectPath(gesture.route);
          if(aim){const {control,controlScreen}=aim;this.mirrorAim=null;this.beginMirrorAim(aim.id,gesture.route.at(-2));Object.assign(this.mirrorAim,{control,controlScreen});}
        }
        this.lastTap=null;
      } else if(['wire','mirror-arrival'].includes(gesture.kind)&&gesture.moved&&this.session.editable) {
        // A missed final target discards only the unaccepted tail. Explicit
        // cancellation still clears the entire provisional gesture in cancelAll.
        if(gesture.route.length>1){
          this.session.connectPath(gesture.route);
          if(gesture.kind==='mirror-arrival'){this.session.selection=null;this.lastTap=null;this.queueMirrorSelection(gesture.route.at(-1),gesture.route.at(-2));}
        }
      } else if(gesture.kind==='move'&&gesture.moved&&this.session.editable) {const at=this.coordinates(gesture.last);this.session.moveNode(gesture.id,at.x,at.y);}
      else if(!gesture.moved) {
        if(this.addKind&&['pan','idle'].includes(gesture.kind)&&!gesture.id){const at=this.coordinates(gesture.last);this.session.addNode(this.addKind,at.x,at.y);this.addKind=null;}
        else if(gesture.id) {
          const now=performance.now();
          const built=this.session.circuit.edges.some(edge=>edge.id===gesture.id);
          if(built||(this.lastTap?.id===gesture.id&&now-this.lastTap.time<400)){this.lastTap=null;this.openSettings(event);}
          else this.lastTap={id:gesture.id,time:now};
        }
      }
    } catch(error){this.notify(error.message);}
    this.render();this.changed(false);
  }
  cancel(event) {this.pointers.delete(event.pointerId);this.cancelAll();this.render();}
  stopHold() {clearTimeout(this.holdTimer);this.holdTimer=null;}
  cancelAll() {const wasAiming=Boolean(this.mirrorAim);this.cancelMirrorSelection();this.stopHold();this.gesture=null;this.mirrorAim=null;this.updateWireTimeFocus();this.pointers.clear();this.lastTap=null;this.setWirePreview('');this.magnifier.hide();this.drawMirrors();if(wasAiming)this.changed(false);}
}

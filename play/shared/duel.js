const modes={
 'rabbit-sokoban':['兔兔推箱子','同图挑战。可撤销、重开，双方交卷后比较通关最低步数。'],
 'cat-2048':['猫猫 2048','三分钟，比最大数字，再比合并得分。'],
 'dog-blocks':['狗狗落块','90 秒同序消行，比较消行数。'],
 'turtle-snake':['乌龟贪吃蛇','90 秒收集嫩叶，碰撞后休息三秒再出发。'],
 'penguin-breakout':['企鹅打砖块','同场清砖竞速，率先清完第一片冰原获胜。'],
 'otter-slide':['水獭滑块','还原相同拼图，比完成用时。'],
 'owl-sudoku':['猫头鹰数独','独立完成同一道数独，比完成用时。'],
 'fox-mines':['狐狸扫雷','同图探索，触雷暂停五秒，先找到所有安全格获胜。'],
 'raccoon-music':['浣熊小乐队','同一段十六拍乐谱，比命中拍数，同分比最高连击。'],
 'hamster-memory':['仓鼠翻翻乐','轮流翻两张牌，配对得分并继续，七对牌全部翻开后结算。'],
 'panda-reversi':['熊猫黑白棋','黑先白后，无棋可下时跳过，终盘子多者胜。'],
 'pig-go':['猪猪围棋','黑先白后，先提五子获胜。连续停着按提子数结算。'],
 'hedgehog-catch':['刺猬围捕','围方点击空地放障，逃方点击相邻格移动。两局交换角色，同为逃脱或围住时比较步数。']
};
const game=new URLSearchParams(location.search).get('game');
const [title,rules]=modes[game];
const $=id=>document.getElementById(id), frame=document.querySelector('iframe');
document.querySelector('h1').textContent=title+' · 岛主挑战';
$('rules').textContent=rules;$('back').href='../games/'+game+'/';
const endpoint='/api/duels/'+game;
let room, loaded='',busy=false,layout='',clockOffset=0,best=null,complete=false,food=0,revive=0;
const race=['otter-slide','owl-sudoku','fox-mines','penguin-breakout'].includes(game);
function button(box,label,fn){const el=document.createElement('button');el.textContent=label;el.onclick=fn;box.append(el);return el;}
async function sync(action,extra={}){
 if(busy){if(action)setTimeout(()=>sync(action,extra),60);return;}
 busy=true;
 try{
 const response=await fetch(endpoint,action?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,code:room?.code,version:room?.version,...extra})}:{});
 const data=await response.json();if(!response.ok){if(action)setTimeout(()=>sync(),0);throw Error(data.error);}
 room=data;if(room)clockOffset=room.now-Date.now();render();if(action)$('error').textContent='';
 }catch(e){$('error').textContent=e.message;}finally{busy=false;}
}
function render(){
 const now=Date.now()+clockOffset;
 const active=room?.start&&now>=room.start, ended=room?.done.every(Boolean);
 const stage=!room?'lobby':ended?'end':!active?'wait':'play';
 const key=[stage,room?.code,room?.ready.join(),room?.done.join()].join(':');
 if(key!==layout){
 layout=key;const c=$('controls');c.replaceChildren();
 if(!room){button(c,'创建房间',()=>sync('create'));const input=document.createElement('input');input.placeholder='房间码';input.maxLength=8;c.append(input);button(c,'加入',()=>sync('join',{code:input.value.trim().toLowerCase()}));}
 else{
 if(stage==='wait'&&!room.ready[room.seat])button(c,'准备',()=>sync('ready'));
 if(stage==='play'&&!room.shared&&!room.done[room.seat])button(c,'完成挑战',()=>{const g=frame.contentWindow?.islandGame?.game;const score=game==='rabbit-sokoban'&&g?.state==='won'?Math.min(best??Infinity,g.moves):best;sync('finish',{score});});
 if(stage==='end')button(c,'再来一局',()=>sync('again'));
 if(stage==='play'&&game==='pig-go')button(c,'停着',()=>sync('move',{cell:-1}));
 button(c,'关闭房间',()=>{if(confirm('结束双方的房间？'))sync('close');});}
 }
 if(!room||loaded&&loaded!==room.code){frame.hidden=true;frame.removeAttribute('src');loaded='';best=null;complete=false;food=0;revive=0;}
 $('board').replaceChildren();
 if(!room){$('status').textContent='两位岛主登录后，用房间码会合。';return;}
 const me=room.seat, scores=room.scores;
 const low=race||game==='rabbit-sokoban';
 const values=scores.map(n=>n??(low?Infinity:0));
 const result=values[0]===values[1]?'平局':(low?values[me]<values[1-me]:values[me]>values[1-me])?'你获胜了':'对方获胜';
 const format=n=>n===null?'—':game==='raccoon-music'?Math.floor(n/100)+'拍 / '+n%100+'连击':race?(n/1000).toFixed(1)+'秒':game==='cat-2048'?Math.floor(n/10000000)+' / '+n%10000000:n;
 $('status').textContent='房间码 '+room.code+' · '+(ended?result:!active?(room.start?'倒数 '+Math.ceil((room.start-now)/1000):'等待双方准备'):room.shared?(room.turn===me?'轮到你':'等待对方'):(room.done[me]?'已交卷':room.remaining?'剩余 '+Math.max(0,Math.ceil(room.remaining-(now-room.start)/1000))+' 秒':'挑战中'))+' · 你 '+format(scores[me])+' / 对方 '+format(scores[1-me]);
 if(active&&room.shared){drawBoard();return;}
 if(active&&!ended&&!room.done[me]&&!loaded){loaded=room.code;best=scores[me];frame.src='../games/'+game+'/?duelSeed='+room.seed;frame.hidden=false;}
 frame.inert=ended||room.done[me];
}
function drawBoard(){
 const n=game==='hamster-memory'?7:game==='panda-reversi'?8:9;
 const count=game==='hamster-memory'?14:n*n;
 $('board').style.gridTemplateColumns='repeat('+n+',1fr)';
 for(let i=0;i<count;i++){
 let label;
 if(game==='hamster-memory')label=room.faces[i]===null?'？':['🍎','🍋','🍇','🍐','🍑','🥝','🍓'][room.faces[i]];
 else if(game==='hedgehog-catch'){const x=i%9,y=Math.floor(i/9);label=room.pos[0]===x&&room.pos[1]===y?'🦔':room.walls[x][y]?'🌳':'·';}
 else {const v=room.board[i];label=v===1?'●':v?'○':'·';}
 const b=button($('board'),label,()=>sync('move',{cell:i}));b.disabled=room.done[0]||room.turn!==room.seat;
 if(game==='hedgehog-catch'&&Math.floor(i/9)%2)b.style.transform='translateX(35%)';
 }
}
frame.onload=()=>{
 if(!loaded)return;
 const w=frame.contentWindow,d=w.document;
 w.addEventListener('animal-arcade:complete',()=>{if(race)complete=true;});
 const block=(game!=='rabbit-sokoban'?'#restart,':'')+'#level-select,#hint,#new-game,#level,#scramble,#size,#difficulty,.restart-button,.retry-button';
 d.querySelector('.duel-entry')?.remove();
 d.querySelectorAll(block).forEach(e=>e.hidden=true);
 if(game==='rabbit-sokoban'){const sel=d.querySelector('#level-select');sel.value=room.seed%sel.options.length;sel.dispatchEvent(new Event('change'));}
 if(game==='fox-mines')d.querySelector('.cell')?.click();
 d.querySelector('#start')?.click();
};
function sample(){
 if(!loaded||!room||room.done[room.seat]||busy)return;
 if(room.remaining && Date.now()+clockOffset>=room.start+room.remaining*1000)return;
 const w=frame.contentWindow,d=w.document,g=w.islandGame?.game;
 let score=null, finish=false;
 if(game==='rabbit-sokoban'&&g?.state==='won')score=g.moves;
 if(game==='dog-blocks'&&g){score=g.rows;finish=['won','lost'].includes(g.state);}
 if(game==='turtle-snake'&&g){
 score=food+g.foodCount;
 if(['won','lost'].includes(g.state)){if(!revive)revive=Date.now()+3000;if(Date.now()>=revive){food=score;d.querySelector('#start').click();revive=0;}}
 }
 if(game==='cat-2048'&&w.duelCat){const c=w.duelCat;score=Math.max(...c.grid.cells.flat().map(t=>t?.value||0))*10000000+c.score;finish=c.over;}
 if(game==='penguin-breakout'&&g){
 if(g.state==='stage'||g.level>1)complete=true;
 if(g.state==='serve'||g.state==='lost'){
 if(!revive)revive=Date.now()+3000;
 if(Date.now()>=revive){g.lives=5;g.state='serve';d.querySelector('#start').click();revive=0;}
 }
 }
 if(game==='owl-sudoku'&&w.duelSolved)complete=true;
 if(game==='raccoon-music'&&Number.isInteger(w.duelHits)){score=w.duelHits;finish=true;}
 if(race&&complete){score=Math.max(0,Date.now()+clockOffset-room.start);finish=true;}
 if(score!==null)best=best===null?score:game==='rabbit-sokoban'?Math.min(best,score):Math.max(best,score);
 if(finish||best!==room.scores[room.seat]){sync(finish?'finish':'score',{score:best});return true;}
}
sync();setInterval(()=>{if(!sample())sync();},400);

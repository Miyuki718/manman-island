import {randomBytes, randomInt} from 'node:crypto';
import './play/games/panda-reversi/vendor.js';
import './play/games/panda-reversi/engine.js';
import './play/games/pig-go/vendor.js';
import './play/games/pig-go/engine.js';
import './play/games/hedgehog-catch/engine.js';

const games = new Set('dog-blocks cat-2048 fox-mines rabbit-sokoban turtle-snake otter-slide hamster-memory owl-sudoku panda-reversi penguin-breakout pig-go hedgehog-catch raccoon-music'.split(' '));
const limits = {'dog-blocks':90,'cat-2048':180,'turtle-snake':90};
const shared = new Set(['panda-reversi','pig-go','hedgehog-catch','hamster-memory']);
function shuffle(cards) {
  for(let i=cards.length-1;i>0;i--){const j=randomInt(i+1); [cards[i],cards[j]]=[cards[j],cards[i]];}
  return cards;
}
function fresh(game,players){
  return {game,players,code:randomBytes(4).toString('hex'),ready:[false,false],start:0,
    scores:[null,null],done:[false,false],turn:0,moves:[],version:0,board:game==="panda-reversi"?new ReversiMatch().board().flat():[],seed:randomInt(1,2147483647),
    cards:game==='hamster-memory'?shuffle(Array.from({length:14},(_,i)=>i%7)):[],open:[],taken:[],
    walls:game==='hedgehog-catch'?HedgehogEngine.generate():[],pos:[4,4],leg:0,rounds:[]};
}
function finish(r,a,b){r.scores=[a,b];r.done=[true,true];}
function move(r,i){
  if(!Number.isInteger(i))return false;
  const seat=r.turn;
  if(r.game==='hamster-memory'){
    if(i<0||i>=14||r.taken.includes(i)||r.open.includes(i)||r.hideAt>Date.now())return false;
    r.open.push(i);
    if(r.open.length===2){
      if(r.cards[r.open[0]]===r.cards[i]){r.taken.push(...r.open);r.open=[];r.scores[seat]=(r.scores[seat]||0)+1;}
      else {r.hideAt=Date.now()+1400;r.turn=1-seat;}
    }
    if(r.taken.length===14)r.done=[true,true];
  }else if(r.game==='hedgehog-catch'){
    if(i<0||i>=81)return false;
    const x=i%9,y=Math.floor(i/9);
    if(r.walls[x][y]||String(r.pos)===String([x,y]))return false;
    if(seat===r.leg){r.walls[x][y]=true;r.moves.push(i);}
    else {if(!HedgehogEngine.neighbours(...r.pos,9).some(p=>String(p)===String([x,y])))return false;r.pos=[x,y];}
    const escaped=HedgehogEngine.edge(...r.pos,9);
    if(escaped||!Number.isFinite(HedgehogEngine.route(r.walls,...r.pos).distance)){
      r.rounds.push({winner:escaped?1-r.leg:r.leg,count:r.moves.length,escaped});
      if(r.leg===1){const [a,b]=r.rounds;let winner=a.winner===b.winner?a.winner:a.count===b.count?-1:a.count<b.count?a.winner:b.winner;finish(r,Number(winner===0),Number(winner===1));}
      else {r.leg=1;r.turn=1;r.pos=[4,4];r.walls=structuredClone(r.initial);r.moves=[];}
    }else r.turn=1-seat;
  }else{
    const go=r.game==='pig-go', n=go?9:8;
    if(i< (go?-1:0)||i>=n*n)return false;
    const g=go?new GoMatch():new ReversiMatch();
    function play(k){return k===-1?g.pass():g.play(Math.floor(k/n),k%n);}
    r.moves.forEach(play);
    const result=play(i);
    if(go?typeof result==='number':!result)return false;
    r.moves.push(i);r.board=g.board().flat();
    if(go){r.scores[seat]=(r.scores[seat]||0)+(result.length||0);r.turn=1-seat;if(r.scores[seat]>=5||g.passes===2)r.done=[true,true];}
    else {r.turn=g.turn-1;const s=g.scores();r.scores=[s.black,s.white];if(g.ended)r.done=[true,true];}
  }
  r.version++;return true;
}
export function makeDuels(db,ErrorType){
  db.exec('CREATE TABLE IF NOT EXISTS duels(game TEXT PRIMARY KEY, state TEXT NOT NULL)');
  const read=db.prepare('SELECT state FROM duels WHERE game=?'), save=db.prepare('INSERT OR REPLACE INTO duels VALUES(?,?)');
  return (game,user,b)=>{
    const fail=(msg)=>{throw new ErrorType(409,msg);};
    if(!games.has(game))throw new ErrorType(404,'未知游戏');
    let r=JSON.parse(read.get(game)?.state||'null');
    if(!r&&b?.action==='create'){r=fresh(game,[user.id]);r.initial=structuredClone(r.walls);}
    if(!r){if(b)fail('房间不存在');return null;}
    let seat=r.players.indexOf(user.id);
    if(seat<0&&b?.action==='join'&&b.code===r.code&&r.players.length===1){r.players.push(user.id);seat=1;}
    if(seat<0){if(b)fail('请使用正确的房间码加入');return null;}
    if(r.hideAt&&Date.now()>=r.hideAt){r.open=[];r.hideAt=0;}
    if(r.start&&limits[game]&&Date.now()>=r.start+limits[game]*1000)r.done=[true,true];
    if(b&&!['create','join'].includes(b.action)){
      if(b.code!==r.code)fail('房间已更换');
      if(b.action==='close'){db.prepare('DELETE FROM duels WHERE game=?').run(game);return null;}
      if(b.action==='ready'){r.ready[seat]=true;if(r.ready.every(Boolean)&&!r.start)r.start=Date.now()+3000;}
      else if(b.action==='again'&&r.done.every(Boolean)){r=fresh(game,r.players.reverse());r.initial=structuredClone(r.walls);seat=1-seat;}
      else {
        if(!r.start||Date.now()<r.start||r.done[seat])fail('当前不能操作');
        if(shared.has(game)){if(b.action!=='move'||seat!==r.turn||b.version!==r.version||!move(r,b.cell))fail('当前走法无效');}
        else if(['score','finish'].includes(b.action)){
          if(b.score!==null&&(!Number.isSafeInteger(b.score)||b.score<0))fail('无效成绩');
          if(b.score!==null){const old=r.scores[seat];r.scores[seat]=old===null?b.score:game==='rabbit-sokoban'?Math.min(old,b.score):Math.max(old,b.score);}
          if(b.action==='finish')r.done[seat]=true;
        }else fail('无效操作');
      }
    }
    save.run(game,JSON.stringify(r));
    const {cards,players,initial,...view}=r;
    return {...view,seat,remaining:limits[game]||0,shared:shared.has(game),now:Date.now(),faces:cards.map((v,i)=>r.open.includes(i)||r.taken.includes(i)?v:null)};
  };
}

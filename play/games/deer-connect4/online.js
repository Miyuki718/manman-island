const el = id => document.getElementById(id);
let room = null;
let busy = false;
const colors = ['empty','gold','leaf'];
const names = ['', '金色', '绿色'];
const buttons = Array.from({length:7}, (_, column) => {
  const button = document.createElement('button');
  button.textContent = '↓';
  button.setAttribute('aria-label', '第' + (column+1) + '列');
  button.onclick = () => sync({action:'move', column});
  el('columns').append(button);
  return button;
});
function render() {
  el('room').hidden = !room;
  el('lobby').hidden = !!room;
  if (!room) { el('status').textContent = '创建房间，或输入另一位岛主分享的房间码。'; return; }
  el('details').textContent = '房间码 ' + room.code + ' · 你执' + names[room.seat];
  el('status').textContent = !room.ready ? '等待另一位岛主加入' : room.ended ?
    (room.winner ? names[room.winner] + '获胜' : '平局') : room.turn === room.seat ? '轮到你落子' : '等待对方落子';
  el('rematch').hidden = !room.ended;
  buttons.forEach((button, col) => button.disabled = !room.ready || room.ended || room.turn !== room.seat || !!room.board[0][col]);
  el('board').replaceChildren(...room.board.flat().map(value => {
    const cell = document.createElement('span');
    cell.className = 'aa-cell';
    const stone = document.createElement('span');
    stone.className = 'aa-stone ' + colors[value];
    cell.append(stone);
    return cell;
  }));
}
async function sync(input) {
  if (busy) {
    if (input) setTimeout(() => sync(input), 50);
    return;
  }
  busy = true;
  try {
    const response = await fetch('/api/connect4', input ? {method:'POST', headers:{'Content-Type':'application/json','X-Room-Request':'1'},
      body:JSON.stringify(input)} : {});
    const result = await response.json();
    if (response.status === 401) {
      el('room').hidden = el('lobby').hidden = true;
      el('status').textContent = '请先点击右上角「岛主登录」，登录后再回来。';
      return;
    }
    if (!response.ok) throw new Error(result.error);
    if (input) el('error').textContent = '';
    room = result;
    render();
  } catch (err) { el('error').textContent = err.message; }
  finally { busy = false; }
}
function action(type, extra = {}) {
  sync({action:type, code:room?.code, revision:room?.revision, ...extra});
}
buttons.forEach((button,column) => button.onclick = () => action('move',{column}));
el('create').onclick = () => action('create');
el('join').onclick = () => action('join',{code:el('code').value.trim().toUpperCase()});
el('rematch').onclick = () => action('rematch');
el('closeRoom').onclick = () => { if (confirm('结束双方的房间？')) action('close'); };
sync();
setInterval(() => sync(), 800);

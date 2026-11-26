import { randomBytes } from 'node:crypto';
import './play/games/deer-connect4/vendor.js';
import './play/games/deer-connect4/engine.js';

export function createArena(db, RequestError) {
  db.exec('CREATE TABLE IF NOT EXISTS connect_room (id INTEGER PRIMARY KEY, state TEXT NOT NULL)');
  const read = db.prepare('SELECT state FROM connect_room WHERE id=1');
  const save = db.prepare('INSERT OR REPLACE INTO connect_room VALUES (1,?)');
  function fail(message) { throw new RequestError(409, message); }

  return function act(user, input) {
    let room = JSON.parse(read.get()?.state ?? 'null');
    let seat = room?.players.indexOf(user.id) + 1 || 0;
    if (input?.action === 'create' && !room) {
      room = {code: randomBytes(4).toString('hex').toUpperCase(), players:[user.id], moves:[], revision:0};
      seat = 1;
    } else if (input?.action === 'join') {
      if (!room || room.code !== input.code) fail('房间码不正确。');
      if (!seat) { room.players.push(user.id); seat = 2; }
    } else if (input && !seat) fail('请先创建或加入房间。');
    if (!seat) return null;

    let game = new globalThis.ConnectMatch();
    for (const column of room.moves) game.play(column);
    if (input && !['create','join'].includes(input.action)) {
      if (input.code !== room.code || input.revision !== room.revision) fail('对局已更新，请重试。');
      if (input.action === 'move') {
        if (room.players.length !== 2 || seat !== game.turn || !game.play(input.column)) fail('当前不能在这里落子。');
        room.moves.push(input.column);
      } else if (input.action === 'rematch' && game.ended) {
        room.players.reverse();
        seat = 3-seat;
        room.moves = [];
        game = new globalThis.ConnectMatch();
      } else if (input.action === 'close') {
        db.prepare('DELETE FROM connect_room WHERE id=1').run();
        return null;
      } else fail('当前无法执行此操作。');
    }
    if (input) { room.revision++; save.run(JSON.stringify(room)); }
    return {code:room.code, revision:room.revision, seat, ready:room.players.length===2,
      board:game.board(), turn:game.turn, winner:game.winner, ended:game.ended};
  };
}

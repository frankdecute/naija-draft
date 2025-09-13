// server.js
// Naija Draft (10x10) — Authoritative WebSocket Server
// ----------------------------------------------------
// Features: rooms, invites, full Naija rules (men back-capture,
// flying kings, multi-jump, seize on missed capture, force-capture toggle),
// Naija draws, best-of-3 (one set), resign, draw-offer/accept.
//
// Run:
//   npm init -y
//   npm install ws nanoid
//   node server.js
//
// Env:
//   PORT=8080 node server.js
//
// Notes:
// - In-memory rooms (sufficient for MVP). For production, persist as needed.

import { WebSocketServer } from 'ws';
import { nanoid } from 'nanoid';

const PORT = process.env.PORT || 8080;
const wss = new WebSocketServer({ port: PORT });
console.log(`WS server listening on :${PORT}`);

const P1 = 1, P2 = 2;
const FORWARD = { [P1]: -1, [P2]: +1 };
const N = 10;
const PLAY_ON_DARK = true;
const MEN_BACK_CAPTURE = true;
const KINGS_FLY = true;
const INITIAL_PER_SIDE = 20;

function isDark(r,c){ return (r+c)%2===0; }
function playable(r,c){ return PLAY_ON_DARK ? isDark(r,c) : !isDark(r,c); }
function inside(r,c){ return r>=0 && r<N && c>=0 && c<N; }
function cloneBoard(b){ return b.map(row=>row.map(c=>({p:c.p,k:c.k}))); }
function emptyBoard(){ return Array.from({length:N},()=>Array.from({length:N},()=>({p:0,k:false}))); }
function cellsOf(b,player){ const v=[]; for(let r=0;r<N;r++)for(let c=0;c<N;c++) if(b[r][c].p===player)v.push({r,c}); return v; }
function allDiag(){ return [[1,1],[1,-1],[-1,1],[-1,-1]]; }
function menStepDirs(p){ const d=FORWARD[p]; return [[d,1],[d,-1]]; }

function setupBoard(starter){
  const B = emptyBoard();
  for(let r=0;r<N;r++)for(let c=0;c<N;c++){
    if(!playable(r,c)) continue;
    if(r<=3) B[r][c] = {p:P2,k:false};
    else if(r>=N-4) B[r][c] = {p:P1,k:false};
  }
  return {
    B, turn: starter, selected: null, chainFrom: null,
    captured: { [P1]:0, [P2]:0 },
    lastMissed: null, seizeMode: false,
    FORCE_CAPTURE: false,
    drawOfferedBy: null,
    scoreGames: { [P1]:0, [P2]:0 },
    scoreSets: { [P1]:0, [P2]:0 }
  };
}

function stepMoves(B,r,c){
  const here = B[r][c]; if(!here.p) return [];
  const out=[];
  if(here.k && KINGS_FLY){
    for(const [dr,dc] of allDiag()){
      let rr=r+dr, cc=c+dc;
      while(inside(rr,cc) && playable(rr,cc) && B[rr][cc].p===0){
        out.push({from:{r,c}, to:{r:rr,c:cc}, jump:false, captured:[]});
        rr+=dr; cc+=dc;
      }
    }
  } else if(here.k && !KINGS_FLY){
    for(const [dr,dc] of allDiag()){
      const rr=r+dr, cc=c+dc;
      if(inside(rr,cc) && playable(rr,cc) && B[rr][cc].p===0)
        out.push({from:{r,c}, to:{r:rr,c:cc}, jump:false, captured:[]});
    }
  } else {
    for(const [dr,dc] of menStepDirs(here.p)){
      const rr=r+dr, cc=c+dc;
      if(inside(rr,cc) && playable(rr,cc) && B[rr][cc].p===0)
        out.push({from:{r,c}, to:{r:rr,c:cc}, jump:false, captured:[]});
    }
  }
  return out;
}

function captureMoves(B,r,c){
  const here = B[r][c]; if(!here.p) return [];
  const out=[];
  if(here.k && KINGS_FLY){
    for(const [dr,dc] of allDiag()){
      let rr=r+dr, cc=c+dc;
      while(inside(rr,cc) && playable(rr,cc) && B[rr][cc].p===0){ rr+=dr; cc+=dc; }
      if(inside(rr,cc) && playable(rr,cc) && B[rr][cc].p && B[rr][cc].p!==here.p){
        const er=rr, ec=cc;
        rr+=dr; cc+=dc;
        while(inside(rr,cc) && playable(rr,cc) && B[rr][cc].p===0){
          out.push({from:{r,c}, to:{r:rr,c:cc}, jump:true, captured:[{r:er,c:ec}]});
          rr+=dr; cc+=dc;
        }
      }
    }
  } else {
    const jumpDirs = here.k ? allDiag()
                            : (MEN_BACK_CAPTURE ? allDiag() : menStepDirs(here.p));
    for(const [dr,dc] of jumpDirs){
      const r1=r+dr, c1=c+dc, r2=r1+dr, c2=c1+dc;
      if(!inside(r2,c2) || !playable(r2,c2)) continue;
      if(B[r1][c1].p && B[r1][c1].p!==here.p && B[r2][c2].p===0)
        out.push({from:{r,c}, to:{r:r2,c:c2}, jump:true, captured:[{r:r1,c:c1}]});
    }
  }
  return out;
}

function movesFrom(B,r,c){
  return [...captureMoves(B,r,c), ...stepMoves(B,r,c)];
}

function allMoves(B,player,FORCE_CAPTURE){
  const steps=[], jumps=[];
  for(const pos of cellsOf(B,player)){
    for(const m of movesFrom(B,pos.r,pos.c)){
      (m.jump?jumps:steps).push(m);
    }
  }
  if(FORCE_CAPTURE && jumps.length) return jumps;
  return jumps.length ? [...jumps, ...steps] : steps;
}

function moreCapturesFrom(B,r,c){
  const here = B[r][c]; if(!here.p) return [];
  const out=[];
  if(here.k && KINGS_FLY){
    for(const [dr,dc] of allDiag()){
      let rr=r+dr, cc=c+dc;
      while(inside(rr,cc) && playable(rr,cc) && B[rr][cc].p===0){ rr+=dr; cc+=dc; }
      if(inside(rr,cc) && playable(rr,cc) && B[rr][cc].p && B[rr][cc].p!==here.p){
        const er=rr, ec=cc;
        rr+=dr; cc+=dc;
        while(inside(rr,cc) && playable(rr,cc) && B[rr][cc].p===0){
          out.push({to:{r:rr,c:cc}, kill:{r:er,c:ec}});
          rr+=dr; cc+=dc;
        }
      }
    }
  } else {
    const jumpDirs = here.k ? allDiag()
                            : (MEN_BACK_CAPTURE ? allDiag() : menStepDirs(here.p));
    for(const [dr,dc] of jumpDirs){
      const r1=r+dr, c1=c+dc, r2=r1+dr, c2=c1+dc;
      if(!inside(r2,c2) || !playable(r2,c2)) continue;
      if(B[r1][c1].p && B[r1][c1].p!==here.p && B[r2][c2].p===0)
        out.push({to:{r:r2,c:c2}, kill:{r:r1,c:c1}});
    }
  }
  return out;
}

function offendersFor(B,player){
  const offs=[];
  for(const pos of cellsOf(B,player)){
    if(captureMoves(B,pos.r,pos.c).length) offs.push({r:pos.r,c:pos.c});
  }
  return offs;
}

function materialCounts(B){
  let m1=0,k1=0,m2=0,k2=0;
  for(let r=0;r<N;r++)for(let c=0;c<N;c++){
    const p=B[r][c];
    if(p.p===P1){ p.k?k1++:m1++; }
    else if(p.p===P2){ p.k?k2++:m2++; }
  }
  return {m1,k1,m2,k2};
}
function matches(a,b){ return a.m===b.m && a.k===b.k; }
function isDrawByMaterial(B){
  const {m1,k1,m2,k2}=materialCounts(B);
  const A={m:m1,k:k1}, Bm={m:m2,k:k2};
  const combos=[
    [{m:2,k:1},{m:0,k:1}],
    [{m:1,k:2},{m:0,k:1}],
    [{m:0,k:3},{m:0,k:1}],
    [{m:0,k:2},{m:0,k:1}],
    [{m:1,k:1},{m:0,k:1}],
    [{m:0,k:1},{m:0,k:1}],
  ];
  for(const [x,y] of combos){
    if((matches(A,x)&&matches(Bm,y))||(matches(A,y)&&matches(Bm,x))) return true;
  }
  return false;
}

function applyMove(state, move){
  // returns { stateChanged, gameOver?, draw?, winner?, reason? }
  const S = state;
  const mover = S.turn;
  const offendersAtStart = offendersFor(S.B, mover);

  // Find a matching move among legal moves
  const legal = allMoves(S.B, mover, S.FORCE_CAPTURE);
  const found = legal.find(m => m.from.r===move.from.r && m.from.c===move.from.c &&
                                m.to.r===move.to.r && m.to.c===move.to.c);
  if(!found) return { error: "Illegal move" };

  const {from,to,captured:caps} = found;
  const piece = S.B[from.r][from.c];
  S.B[from.r][from.c] = {p:0,k:false};
  S.B[to.r][to.c] = piece;

  let wasCapture=false;
  if(caps && caps.length){
    wasCapture=true;
    for(const x of caps){
      if(S.B[x.r][x.c].p){
        const victim=S.B[x.r][x.c].p;
        S.B[x.r][x.c]={p:0,k:false};
        S.captured[victim]++;
      }
    }
  }

  // promotion after landing
  if(!piece.k){
    if(piece.p===P1 && to.r===0) piece.k=true;
    if(piece.p===P2 && to.r===N-1) piece.k=true;
  }

  // chain?
  if(wasCapture){
    const next = moreCapturesFrom(S.B, to.r, to.c);
    if(next.length){
      S.chainFrom = {r:to.r,c:to.c};
      S.selected = {r:to.r,c:to.c};
      S.lastMissed = null; S.seizeMode=false;
      return { stateChanged:true };
    }
  }

  S.chainFrom=null; S.selected=null;

  if(!wasCapture && offendersAtStart.length && !S.FORCE_CAPTURE){
    S.lastMissed = { offenderPlayer:mover, offenders: offendersAtStart, valid:true };
  } else {
    S.lastMissed = null;
  }

  S.turn = (S.turn===P1?P2:P1);

  // end checks
  const myMoves = allMoves(S.B, S.turn, S.FORCE_CAPTURE);
  const myCount = cellsOf(S.B, S.turn).length;
  const opp = (S.turn===P1?P2:P1);
  const oppCount = cellsOf(S.B, opp).length;

  if(oppCount===0) return { stateChanged:true, gameOver:true, winner:S.turn, reason:'Opponent has no seeds left.' };
  if(myCount===0)  return { stateChanged:true, gameOver:true, winner:opp, reason:'Captured all seeds.' };
  if(myMoves.length===0) return { stateChanged:true, gameOver:true, winner:opp, reason:'Opponent is blocked (no legal move).' };
  if(isDrawByMaterial(S.B)) return { stateChanged:true, draw:true, reason:'Draw by Naija material patterns.' };

  return { stateChanged:true };
}

function applySeize(state, pick){
  const S = state;
  if(!S.lastMissed || !S.lastMissed.valid || S.FORCE_CAPTURE) return { error:"Seize not available" };
  if(S.turn === S.lastMissed.offenderPlayer) return { error:"Wrong turn for seize" };
  const ok = S.lastMissed.offenders.some(o => o.r===pick.r && o.c===pick.c);
  if(!ok) return { error:"Picked piece is not an offender" };
  if(S.B[pick.r][pick.c].p !== S.lastMissed.offenderPlayer) return { error:"Offender not found" };

  S.B[pick.r][pick.c] = {p:0,k:false};
  S.captured[S.lastMissed.offenderPlayer]++;
  S.lastMissed = null;
  S.seizeMode = false;
  return { stateChanged:true };
}

function endGameAndScore(S, winner, reason){
  S.scoreGames[winner]++;
  let setWon = false;
  if(S.scoreGames[winner]===3){
    S.scoreGames[P1]=0; S.scoreGames[P2]=0;
    S.scoreSets[winner]++; setWon = true;
  }
  // restart next game with current starter preference
  const starter = S.turn; // keep alternating feel; you can choose to use UI pref instead
  const fresh = setupBoard(starter);
  // carry over scores & options
  fresh.scoreGames = S.scoreGames;
  fresh.scoreSets  = S.scoreSets;
  fresh.FORCE_CAPTURE = S.FORCE_CAPTURE;
  return { newState:fresh, winner, reason, setWon };
}

// ---- Rooms ----
const rooms = new Map();
// room = { id, clients:Set<ws>, state, prefs, createdAt, host, players: {red?, brown?} }

function makeRoomId(){ return nanoid(6).toUpperCase(); }

function broadcast(room, payload){
  const msg = JSON.stringify(payload);
  for(const ws of room.clients){
    if(ws.readyState === ws.OPEN) ws.send(msg);
  }
}

function send(ws, obj){ ws.send(JSON.stringify(obj)); }

function currentColorForJoin(room){
  if(!room.players.red) return 'red';
  if(!room.players.brown) return 'brown';
  return null;
}

wss.on('connection', ws => {
  ws._roomId = null;
  ws._color = null;

  ws.on('message', data => {
    let msg = null; try{ msg = JSON.parse(data.toString()); } catch(e){ return; }

    // CREATE ROOM
    if(msg.type === 'create_room'){
      const roomId = makeRoomId();
      const starter = msg.prefs?.starter === 'brown' ? P2 : P1;
      const state = setupBoard(starter);
      state.FORCE_CAPTURE = !!msg.prefs?.forceCapture;

      const room = {
        id: roomId,
        clients: new Set(),
        state,
        createdAt: Date.now(),
        players: { red: null, brown: null }
      };
      rooms.set(roomId, room);

      room.clients.add(ws); ws._roomId = roomId; ws._color = 'red'; room.players.red = ws;
      send(ws, { type:'room_joined', roomId, you:'red' });
      send(ws, { type:'state', roomId, state: publicState(room.state) });
      return;
    }

    // JOIN ROOM
    if(msg.type === 'join_room'){
      const room = rooms.get(msg.roomId);
      if(!room){ send(ws,{type:'error', message:'Room not found'}); return; }
      const color = currentColorForJoin(room);
      if(!color){ send(ws,{type:'error', message:'Room full'}); return; }
      room.clients.add(ws); ws._roomId = room.id; ws._color = color; room.players[color] = ws;
      send(ws, { type:'room_joined', roomId:room.id, you:color });
      broadcast(room, { type:'opponent_joined', roomId:room.id });
      broadcast(room, { type:'state', roomId:room.id, state: publicState(room.state) });
      return;
    }

    // All other messages require being in a room
    const room = rooms.get(ws._roomId || '');
    if(!room) { send(ws,{type:'error', message:'Join a room first'}); return; }
    const S = room.state;

    // APPLY PREFS (restart)
    if(msg.type === 'apply_prefs'){
      const starter = msg.prefs?.starter === 'brown' ? P2 : P1;
      S.FORCE_CAPTURE = !!msg.prefs?.forceCapture;
      const fresh = setupBoard(starter);
      fresh.FORCE_CAPTURE = S.FORCE_CAPTURE;
      fresh.scoreGames = S.scoreGames;
      fresh.scoreSets  = S.scoreSets;
      room.state = fresh;
      broadcast(room, { type:'state', roomId:room.id, state: publicState(room.state) });
      return;
    }

    // MOVE
    if(msg.type === 'move'){
      // Enforce turn and color
      const player = (ws._color==='red') ? P1 : P2;
      if(player !== S.turn){ send(ws,{type:'error', message:'Not your turn'}); return; }
      const res = applyMove(S, msg);
      if(res.error){ send(ws,{type:'error', message:res.error}); return; }
      if(res.gameOver){
        const { newState, winner, reason, setWon } = endGameAndScore(S, res.winner, res.reason);
        room.state = newState;
        broadcast(room, { type:'game_over', roomId:room.id, winner: (winner===P1?'red':'brown'), reason, setWon });
        broadcast(room, { type:'state', roomId:room.id, state: publicState(room.state) });
        return;
      }
      if(res.draw){
        // Draw -> restart next game (scores unchanged)
        const starter = S.turn; // carry current
        const fresh = setupBoard(starter);
        fresh.FORCE_CAPTURE = S.FORCE_CAPTURE;
        fresh.scoreGames = S.scoreGames;
        fresh.scoreSets  = S.scoreSets;
        room.state = fresh;
        broadcast(room, { type:'draw', roomId:room.id, reason: res.reason });
        broadcast(room, { type:'state', roomId:room.id, state: publicState(room.state) });
        return;
      }
      broadcast(room, { type:'state', roomId:room.id, state: publicState(room.state) });
      return;
    }

    // SEIZE FLOW
    if(msg.type === 'seize_request'){
      // Only opponent of offender, and seize available
      if(!S.lastMissed || !S.lastMissed.valid || S.FORCE_CAPTURE){ send(ws,{type:'error', message:'Seize not available'}); return; }
      const reqPlayer = (ws._color==='red')?P1:P2;
      if(reqPlayer === S.lastMissed.offenderPlayer){ send(ws,{type:'error', message:'Offender cannot seize'}); return; }
      // Return offenders list
      send(ws,{type:'seize_ready', roomId:room.id, offenders:S.lastMissed.offenders});
      return;
    }
    if(msg.type === 'seize_pick'){
      const reqPlayer = (ws._color==='red')?P1:P2;
      if(reqPlayer === S.lastMissed?.offenderPlayer){ send(ws,{type:'error', message:'Offender cannot seize'}); return; }
      const res = applySeize(S, {r:msg.r, c:msg.c});
      if(res.error){ send(ws,{type:'error', message:res.error}); return; }
      // After seize, still same turn (the one who seized)
      broadcast(room, { type:'seized', roomId:room.id });
      broadcast(room, { type:'state', roomId:room.id, state: publicState(room.state) });
      return;
    }

    // DRAW OFFER / ACCEPT
    if(msg.type === 'offer_draw'){
      if(S.drawOfferedBy) return;
      S.drawOfferedBy = (ws._color==='red')?P1:P2;
      broadcast(room, { type:'draw_offered', by: ws._color });
      return;
    }
    if(msg.type === 'accept_draw'){
      if(!S.drawOfferedBy) return;
      S.drawOfferedBy = null;
      const starter = S.turn;
      const fresh = setupBoard(starter);
      fresh.FORCE_CAPTURE = S.FORCE_CAPTURE;
      fresh.scoreGames = S.scoreGames;
      fresh.scoreSets  = S.scoreSets;
      room.state = fresh;
      broadcast(room, { type:'draw', roomId:room.id, reason: 'Mutual agreement' });
      broadcast(room, { type:'state', roomId:room.id, state: publicState(room.state) });
      return;
    }

    // RESIGN
    if(msg.type === 'resign'){
      const loser = (ws._color==='red')?P1:P2;
      const winner = (loser===P1?P2:P1);
      const { newState, reason, setWon } = endGameAndScore(S, winner, 'Resignation');
      room.state = newState;
      broadcast(room, { type:'game_over', roomId:room.id, winner:(winner===P1?'red':'brown'), reason:'Resignation', setWon });
      broadcast(room, { type:'state', roomId:room.id, state: publicState(room.state) });
      return;
    }

    send(ws,{type:'error', message:'Unknown message'});
  });

  ws.on('close', () => {
    const room = rooms.get(ws._roomId || '');
    if(!room) return;
    room.clients.delete(ws);
    if(room.players.red===ws) room.players.red=null;
    if(room.players.brown===ws) room.players.brown=null;
    if(room.clients.size===0){
      rooms.delete(room.id);
    }
  });
});

function publicState(S){
  return {
    B: S.B, turn: S.turn,
    captured: S.captured,
    lastMissed: S.lastMissed ? { offenderPlayer: S.lastMissed.offenderPlayer, offenders: S.lastMissed.offenders, valid:S.lastMissed.valid } : null,
    seizeMode: false, // client drives UI glow when we send seize_ready
    FORCE_CAPTURE: S.FORCE_CAPTURE,
    scoreGames: S.scoreGames, scoreSets: S.scoreSets,
    drawOfferedBy: S.drawOfferedBy
  };
}

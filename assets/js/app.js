/*
 * 天元五子棋 · 对局控制与界面逻辑
 */
(function () {
  'use strict';

  const SIZE = 15;
  const CELLS = SIZE * SIZE;
  const BLACK = 1, WHITE = 2;
  const PREFS_KEY = 'tianyuan-gomoku-prefs-v1';
  const ENGINE_NS = window.GomokuEngine;

  const LEVELS = {
    novice: {
      name: '入门', note: '入门 · 轻松上手',
      options: { timeMs: 240, maxDepth: 2, useVCF: false, rootWidth: 14, widthScale: 0.6, vcfMaxPlies: 5 },
    },
    adept: {
      name: '高手', note: '高手 · 有点挑战',
      options: { timeMs: 550, maxDepth: 4, useVCF: true, rootWidth: 18, widthScale: 0.78, vcfMaxPlies: 7 },
    },
    master: {
      name: '大师', note: '大师 · 攻守兼备',
      options: { timeMs: 1300, maxDepth: 10, useVCF: true, rootWidth: 22, widthScale: 0.92, vcfMaxPlies: 11 },
    },
    grandmaster: {
      name: '宗师', note: '宗师 · 最强形态',
      options: { timeMs: 2600, maxDepth: 16, useVCF: true, rootWidth: 26, widthScale: 1, vcfMaxPlies: 17 },
    },
  };
  const LEVEL_KEYS = ['novice', 'adept', 'master', 'grandmaster'];
  const HINT_OPTIONS = { timeMs: 720, maxDepth: 8, useVCF: true, rootWidth: 22, widthScale: 0.92, vcfMaxPlies: 11 };

  const state = {
    board: new Uint8Array(CELLS),
    moves: [],
    playerSide: BLACK,
    level: 'grandmaster',
    phase: 'player',          // player | thinking | over
    winner: 0,                // 0 = 和棋, 1 = 黑胜, 2 = 白胜
    winLine: [],
    winAt: 0,
    lastDrop: null,
    hoverCell: -1,
    cursorCell: 112,
    keyboardCursor: false,
    hintCell: -1,
    hintStart: 0,
    hintUntil: 0,
    hintPending: false,
    muted: false,
    modalOpen: false,
  };

  const dom = {};
  let boardView = null;
  let audio = null;
  let modalTimer = 0;
  let toastTimer = 0;
  let nudgeAt = 0;
  let aiScheduleTimer = 0;
  let thinkClock = 0;
  let thinkStart = 0;

  // ---------------- 基础辅助 ----------------
  function $(id) { return document.getElementById(id); }
  function aiSide() { return 3 - state.playerSide; }
  function coord(cell) {
    return String.fromCharCode(65 + (cell % SIZE)) + (Math.floor(cell / SIZE) + 1);
  }
  function levelConfig() { return LEVELS[state.level]; }
  function canUndo() {
    for (let i = state.moves.length - 1; i >= 0; i--) {
      if (state.moves[i].player === state.playerSide) return true;
    }
    return false;
  }
  function formatNodes(n) {
    n = n || 0;
    if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(1) + 'k';
    return String(n);
  }
  function formatTime(ms) {
    ms = Math.max(0, ms || 0);
    if (ms < 1000) return Math.round(ms) + ' ms';
    return (ms / 1000).toFixed(2) + ' s';
  }

  // ---------------- 偏好设置 ----------------
  function loadPrefs() {
    let p = {};
    try { p = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') || {}; } catch (e) { p = {}; }
    if (p.side === BLACK || p.side === WHITE) state.playerSide = p.side;
    if (LEVELS[p.level]) state.level = p.level;
    state.muted = !!p.muted;
  }
  function savePrefs() {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({
        side: state.playerSide, level: state.level, muted: state.muted,
      }));
    } catch (e) { /* 隐私模式下忽略 */ }
  }

  // ---------------- AI 调度：优先 Web Worker，失败时回退主线程 ----------------
  const aiBridge = {
    worker: null,
    workerOkay: true,
    active: null,
    seq: 0,
    syncEngine: null,

    init: function () {
      this.workerOkay = typeof Worker !== 'undefined';
      this.spawn();
    },
    spawn: function () {
      if (!this.workerOkay) { this.worker = null; return; }
      let w;
      try {
        w = new Worker('assets/js/worker.js');
      } catch (e) {
        this.worker = null;
        this.workerOkay = false;
        return;
      }
      w.onmessage = function (ev) {
        if (aiBridge.worker !== w) return;
        aiBridge.onMessage(ev.data);
      };
      w.onerror = function () {
        aiBridge.failWorker(w);
      };
      this.worker = w;
    },
    failWorker: function (w) {
      if (this.worker !== w) return;
      try { w.terminate(); } catch (e) { /* ignore */ }
      this.worker = null;
      this.workerOkay = false;
      const req = this.active;
      if (req && !req.cancelled && !req.fallbackTimer) {
        req.fallbackTimer = setTimeout(function () {
          req.fallbackTimer = null;
          aiBridge.runSync(req);
        }, 40);
      }
    },
    restartWorker: function () {
      if (this.worker) {
        const w = this.worker;
        this.worker = null;
        try { w.terminate(); } catch (e) { /* ignore */ }
      }
      this.spawn();
    },
    onMessage: function (msg) {
      if (!msg || msg.type === 'ready') return;
      const req = this.active;
      if (!req || req.cancelled || msg.id !== req.id) return;
      if (msg.type === 'progress') {
        if (req.cbs && req.cbs.onProgress) {
          try { req.cbs.onProgress(msg.progress); } catch (e) { /* ignore */ }
        }
      } else if (msg.type === 'result') {
        this.active = null;
        if (req.cbs && req.cbs.onDone) req.cbs.onDone(msg.result);
      } else if (msg.type === 'error') {
        this.active = null;
        if (req.cbs && req.cbs.onError) req.cbs.onError(new Error(msg.message || 'AI 引擎错误'));
      }
    },
    request: function (kind, board, player, options, cbs) {
      this.cancel();
      const id = ++this.seq;
      const req = {
        id: id, kind: kind, player: player, options: options || {}, cbs: cbs || {},
        cancelled: false, fallbackTimer: null,
      };
      this.active = req;
      if (this.worker) {
        try {
          this.worker.postMessage(Object.assign({}, req.options, {
            type: kind === 'hint' ? 'hint' : 'search',
            id: id, kind: kind, board: Array.from(board), player: player,
          }));
        } catch (e) {
          this.failWorker(this.worker);
        }
      } else {
        req.fallbackTimer = setTimeout(function () {
          req.fallbackTimer = null;
          aiBridge.runSync(req);
        }, 36);
      }
      return req;
    },
    runSync: function (req) {
      if (req.cancelled || this.active !== req) return;
      try {
        if (!ENGINE_NS) throw new Error('AI 引擎未加载');
        if (!this.syncEngine) this.syncEngine = new ENGINE_NS.Engine({ ttBits: 19 });
        const opts = Object.assign({}, req.options, {
          onProgress: function (p) {
            if (!req.cancelled && req.cbs && req.cbs.onProgress) {
              try { req.cbs.onProgress(p); } catch (e) { /* ignore */ }
            }
          },
        });
        const result = this.syncEngine.search(Array.from(state.board), req.player, opts);
        if (req.cancelled || this.active !== req) return;
        this.active = null;
        if (req.cbs && req.cbs.onDone) req.cbs.onDone(result);
      } catch (err) {
        if (req.cancelled || this.active !== req) return;
        this.active = null;
        if (req.cbs && req.cbs.onError) req.cbs.onError(err);
      }
    },
    cancel: function () {
      const req = this.active;
      if (!req) return;
      req.cancelled = true;
      if (req.fallbackTimer) { clearTimeout(req.fallbackTimer); req.fallbackTimer = null; }
      this.active = null;
      // Worker 内的搜索无法中断，直接终止并重建 Worker
      if (this.worker) this.restartWorker();
    },
  };

  // ---------------- 提示与轻提示 ----------------
  function toast(msg, duration) {
    if (!dom.toast) return;
    dom.toast.textContent = msg;
    dom.toast.classList.add('is-show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { dom.toast.classList.remove('is-show'); }, duration || 2200);
  }
  function nudge(msg) {
    const now = performance.now();
    if (now - nudgeAt < 900) return;
    nudgeAt = now;
    toast(msg, 1500);
  }

  // ---------------- 界面状态 ----------------
  function resetTelemetry() {
    dom.metaDepth.textContent = '—';
    dom.metaNodes.textContent = '—';
    dom.metaTime.textContent = '—';
  }
  function setThinkingTelemetry() {
    dom.metaDepth.textContent = '—';
    dom.metaNodes.textContent = '—';
    dom.metaTime.textContent = '0.00 s';
  }
  function setTelemetryProgress(p) {
    if (!p) return;
    dom.metaDepth.textContent = (p.depth || 0) + ' 层';
    dom.metaNodes.textContent = formatNodes(p.nodes);
    dom.metaTime.textContent = formatTime(p.timeMs);
  }
  function setTelemetryResult(res) {
    if (!res) return;
    let depth;
    if (res.source === 'vcf') depth = 'VCF';
    else if (res.source === 'opening') depth = '开局';
    else if (res.source === 'win' || res.source === 'forced' || res.source === 'lost') depth = '1 层';
    else if (res.depth > 0) depth = res.depth + ' 层';
    else depth = '—';
    dom.metaDepth.textContent = depth;
    dom.metaNodes.textContent = formatNodes((res.nodes || 0) + (res.vcfNodes || 0));
    dom.metaTime.textContent = formatTime(res.timeMs);
  }

  function updateUI() {
    const s = state, lv = LEVELS[s.level];
    dom.soundBtn.classList.toggle('is-muted', s.muted);
    dom.soundBtn.setAttribute('aria-label', s.muted ? '开启音效' : '关闭音效');
    dom.soundBtn.title = s.muted ? '音效已关闭' : '音效已开启';

    dom.sideBtns.forEach(function (b) {
      const on = Number(b.dataset.side) === s.playerSide;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    dom.levelBtns.forEach(function (b) {
      const on = b.dataset.level === s.level;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    dom.levelNote.textContent = lv.note;

    let title, eyebrow, sub, stonePlayer = s.playerSide;
    if (s.phase === 'thinking') {
      stonePlayer = aiSide();
      eyebrow = 'AI 推演中';
      title = lv.name + '正在思考';
      sub = s.moves.length === 0 ? '执黑先行 · AI 即将落下第一子' : '正在计算最佳落点，请稍候片刻';
    } else if (s.phase === 'over') {
      if (s.winner === 0) {
        eyebrow = '对局结束'; title = '和棋'; sub = '棋盘已满，双方旗鼓相当。';
      } else if (s.winner === s.playerSide) {
        eyebrow = '对局结束'; title = '你赢了'; sub = '五子连珠，漂亮的一手！'; stonePlayer = s.winner;
      } else {
        eyebrow = '对局结束'; title = '惜败'; sub = lv.name + '技高一筹，复盘后再战一局吧。'; stonePlayer = s.winner;
      }
    } else {
      eyebrow = '你的回合'; title = '轮到你落子';
      if (s.moves.length === 0) sub = '执黑先行 · 落下第一子开启对局';
      else if (s.moves.length === 1) sub = '执白后手 · 轮到你应对';
      else sub = '你执' + (s.playerSide === BLACK ? '黑' : '白') + ' · 对手 ' + lv.name + ' · 第 ' + (s.moves.length + 1) + ' 手';
    }
    dom.statusEyebrow.textContent = eyebrow;
    dom.statusTitle.textContent = title;
    dom.statusSub.textContent = sub;
    dom.statusCard.classList.toggle('is-thinking', s.phase === 'thinking');
    dom.thinkingBar.hidden = s.phase !== 'thinking';
    dom.thinkingBar.setAttribute('aria-hidden', s.phase === 'thinking' ? 'false' : 'true');

    const stoneClass = 'stone-big ' + (stonePlayer === BLACK ? 'stone-black' : 'stone-white');
    if (dom.turnStoneEl.className !== stoneClass) dom.turnStoneEl.className = stoneClass;

    dom.undoBtn.disabled = !canUndo() || s.phase === 'thinking';
    dom.hintBtn.disabled = s.phase !== 'player' || s.hintPending;
    dom.hintBtn.classList.toggle('is-busy', s.hintPending);
    dom.newBtn.classList.toggle('is-busy', s.phase === 'thinking');
    dom.moveCountBadge.textContent = '第 ' + s.moves.length + ' 手';

    let aria = '十五路五子棋棋盘。';
    if (s.phase === 'thinking') aria += 'AI 正在思考。';
    else if (s.phase === 'over') {
      aria += s.winner === 0 ? '对局以和棋结束。'
        : '对局结束，' + (s.winner === s.playerSide ? '你' : 'AI') + '执' + (s.winner === BLACK ? '黑' : '白') + '获胜。';
    } else aria += '轮到你落子，你执' + (s.playerSide === BLACK ? '黑' : '白') + '。';
    if (s.moves.length) {
      const last = s.moves[s.moves.length - 1];
      aria += '最后一手：' + (last.byAI ? 'AI ' : '你 ') + coord(last.cell) + '。';
    }
    aria += '点击交叉点落子，或使用方向键移动、回车落子。';
    dom.canvas.setAttribute('aria-label', aria);
    document.body.dataset.phase = s.phase;
  }

  function renderHistory() {
    const list = dom.historyList;
    list.innerHTML = '';
    if (!state.moves.length) {
      const p = document.createElement('p');
      p.className = 'history-empty';
      p.id = 'historyEmpty';
      p.textContent = '落子后，棋谱会记录在这里。';
      list.appendChild(p);
      return;
    }
    const frag = document.createDocumentFragment();
    const total = state.moves.length;
    state.moves.forEach(function (m, i) {
      const row = document.createElement('div');
      row.className = 'history-move' + (m.byAI ? ' is-ai' : '') +
        (i === total - 1 ? ' is-last' : '') +
        (state.phase === 'over' && state.winner !== 0 && i === total - 1 ? ' is-win' : '');
      const no = document.createElement('span');
      no.className = 'h-no'; no.textContent = String(i + 1);
      const stone = document.createElement('span');
      stone.className = 'mini-stone ' + (m.player === BLACK ? 'mini-black' : 'mini-white');
      const co = document.createElement('span');
      co.className = 'h-coord'; co.textContent = coord(m.cell);
      const tag = document.createElement('span');
      tag.className = 'h-tag';
      tag.textContent = m.byAI ? (m.source === 'vcf' ? 'VCF' : 'AI') : '你';
      row.appendChild(no); row.appendChild(stone); row.appendChild(co); row.appendChild(tag);
      frag.appendChild(row);
    });
    list.appendChild(frag);
    list.scrollTop = list.scrollHeight;
  }

  // ---------------- 结果弹窗 ----------------
  function clearModalTimer() {
    if (modalTimer) { clearTimeout(modalTimer); modalTimer = 0; }
  }
  function showModal() {
    if (state.phase !== 'over') return;
    clearModalTimer();
    const s = state, lv = LEVELS[s.level];
    const won = s.winner !== 0 && s.winner === s.playerSide;
    const lost = s.winner !== 0 && s.winner !== s.playerSide;
    const draw = s.winner === 0;
    dom.modal.classList.toggle('is-loss', lost);
    dom.modal.classList.toggle('is-draw', draw);
    dom.resultSeal.textContent = draw ? '和' : (won ? '胜' : '负');
    dom.modalKicker.textContent = draw ? '对局结束'
      : (s.winner === s.playerSide ? '你' : 'AI') + '执' + (s.winner === BLACK ? '黑' : '白') + ' · 第 ' + s.moves.length + ' 手';
    dom.modalTitle.textContent = draw ? '和棋' : (won ? '你赢了' : '惜败');
    if (draw) dom.modalDesc.textContent = '棋盘已满，双方都未能连成五子。势均力敌的一局。';
    else if (won) dom.modalDesc.textContent = '五子连珠，第 ' + s.moves.length + ' 手锁定胜局。' +
      (s.level === 'grandmaster' ? '你战胜了宗师，棋力惊人！' : '漂亮的进攻，再来一局试试更高难度？');
    else dom.modalDesc.textContent = lv.name + '在第 ' + s.moves.length + ' 手连成五子。复盘一下关键落点，再战一局。';
    dom.modalMoves.textContent = String(s.moves.length);
    dom.modalSide.textContent = s.playerSide === BLACK ? '黑棋' : '白棋';
    dom.modalLevel.textContent = lv.name;
    dom.toast.classList.remove('is-show');
    dom.modalBackdrop.hidden = false;
    state.modalOpen = true;
    setTimeout(function () {
      if (state.modalOpen && !dom.modalBackdrop.hidden) dom.againBtn.focus();
    }, 80);
  }
  function hideModal(silent) {
    dom.modalBackdrop.hidden = true;
    state.modalOpen = false;
    clearModalTimer();
    if (!silent) dom.canvas.focus({ preventScroll: true });
  }

  // ---------------- 计时与 AI 回合 ----------------
  function stopThinkingClock() {
    if (thinkClock) { clearInterval(thinkClock); thinkClock = 0; }
  }
  function startThinkingClock() {
    stopThinkingClock();
    thinkStart = performance.now();
    setThinkingTelemetry();
    thinkClock = setInterval(function () {
      if (state.phase !== 'thinking') return;
      dom.metaTime.textContent = ((performance.now() - thinkStart) / 1000).toFixed(2) + ' s';
    }, 90);
  }
  function clearAISchedule() {
    if (aiScheduleTimer) { clearTimeout(aiScheduleTimer); aiScheduleTimer = 0; }
  }
  function scheduleAI(delay) {
    clearAISchedule();
    state.phase = 'thinking';
    state.hintCell = -1; state.hintStart = 0; state.hintUntil = 0;
    state.hoverCell = -1;
    startThinkingClock();
    updateUI();
    boardView.requestRender();
    aiScheduleTimer = setTimeout(function () {
      aiScheduleTimer = 0;
      beginAISearch();
    }, delay);
  }
  function beginAISearch() {
    if (state.phase !== 'thinking') return;
    const lv = LEVELS[state.level];
    aiBridge.request('search', state.board, aiSide(), lv.options, {
      onProgress: function (p) {
        if (state.phase !== 'thinking') return;
        setTelemetryProgress(p);
      },
      onDone: function (res) {
        if (state.phase !== 'thinking') return;
        handleAIResult(res);
      },
      onError: function () {
        if (state.phase !== 'thinking') return;
        stopThinkingClock();
        state.phase = 'player';
        updateUI();
        toast('AI 推演出现异常，请重新落子或开始新对局', 2600);
      },
    });
  }
  function nearestEmptyCell(from) {
    const fr = Math.floor(from / SIZE), fc = from % SIZE;
    let best = -1, bestD = 1e9;
    for (let i = 0; i < CELLS; i++) {
      if (state.board[i]) continue;
      const d = Math.abs(Math.floor(i / SIZE) - fr) + Math.abs((i % SIZE) - fc);
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  }
  function handleAIResult(res) {
    if (state.phase !== 'thinking') return;
    stopThinkingClock();
    let mv = res && typeof res.move === 'number' ? res.move : -1;
    if (mv < 0 || mv >= CELLS || state.board[mv] !== 0) {
      mv = nearestEmptyCell(112);
      if (mv < 0) { finishGame(0, []); return; }
      res = Object.assign({}, res || {}, { move: mv, source: 'fallback' });
    }
    const ended = applyMove(mv, aiSide(), { byAI: true, result: res });
    if (!ended) {
      state.phase = 'player';
      updateUI();
    }
  }

  // ---------------- 落子与胜负 ----------------
  function findWinLine(board, cell, player) {
    return ENGINE_NS.findWinLine(board, cell, player);
  }

  function applyMove(cell, player, meta) {
    meta = meta || {};
    state.board[cell] = player;
    state.moves.push({
      cell: cell, player: player, byAI: !!meta.byAI,
      source: meta.result ? meta.result.source : null,
    });
    state.lastDrop = { cell: cell, player: player, start: performance.now() };
    state.hintCell = -1; state.hintStart = 0; state.hintUntil = 0;
    state.hoverCell = -1;
    if (meta.result) setTelemetryResult(meta.result);
    const line = findWinLine(state.board, cell, player);
    renderHistory();
    audio.stone(player, !!meta.byAI);
    boardView.requestRender();
    if (line.length) { finishGame(player, line); return true; }
    if (state.moves.length === CELLS) { finishGame(0, []); return true; }
    return false;
  }

  function finishGame(winner, line) {
    clearAISchedule();
    stopThinkingClock();
    state.phase = 'over';
    state.winner = winner;
    state.winLine = line || [];
    state.winAt = performance.now();
    state.hoverCell = -1; state.hintCell = -1; state.hintPending = false;
    updateUI();
    renderHistory();
    boardView.requestRender();
    if (winner === 0) audio.draw();
    else if (winner === state.playerSide) audio.win();
    else audio.lose();
    clearModalTimer();
    modalTimer = setTimeout(function () {
      modalTimer = 0;
      showModal();
    }, 680);
  }

  function tryPlayerMove(cell) {
    if (state.phase === 'over') { nudge('对局已结束，点击「新对局」或按 N 再来一局'); return; }
    if (state.phase === 'thinking') { nudge('AI 正在思考，请稍候'); return; }
    if (cell < 0 || cell >= CELLS) return;
    if (state.board[cell] !== 0) { nudge('这里已经有棋子了'); return; }
    if (state.hintPending) { state.hintPending = false; aiBridge.cancel(); }
    state.hintCell = -1; state.hintStart = 0; state.hintUntil = 0;
    const ended = applyMove(cell, state.playerSide, { byAI: false });
    if (ended) return;
    scheduleAI(170);
  }

  function cancelHintWork() {
    if (state.hintPending) {
      state.hintPending = false;
      aiBridge.cancel();
    }
    state.hintCell = -1; state.hintStart = 0; state.hintUntil = 0;
  }

  function undo() {
    if (state.phase === 'thinking') { nudge('AI 正在思考，请稍候再悔棋'); return; }
    let target = -1;
    for (let i = state.moves.length - 1; i >= 0; i--) {
      if (state.moves[i].player === state.playerSide) { target = i; break; }
    }
    if (target < 0) return;
    clearModalTimer();
    hideModal(true);
    cancelHintWork();
    stopThinkingClock();
    const keep = state.moves.slice(0, target);
    state.board.fill(0);
    state.moves = [];
    for (let i = 0; i < keep.length; i++) {
      const m = keep[i];
      state.board[m.cell] = m.player;
      state.moves.push({ cell: m.cell, player: m.player, byAI: m.byAI, source: m.source });
    }
    state.phase = 'player';
    state.winner = 0; state.winLine = []; state.winAt = 0;
    state.lastDrop = null; state.hoverCell = -1; state.hintPending = false;
    resetTelemetry();
    renderHistory();
    audio.undo();
    updateUI();
    boardView.requestRender();
    toast('已悔棋，轮到你重新落子', 1600);
    dom.canvas.focus({ preventScroll: true });
  }

  function newGame() {
    clearAISchedule();
    aiBridge.cancel();
    stopThinkingClock();
    clearModalTimer();
    hideModal(true);
    state.board.fill(0);
    state.moves = [];
    state.phase = 'player';
    state.winner = 0; state.winLine = []; state.winAt = 0;
    state.lastDrop = null; state.hoverCell = -1; state.keyboardCursor = false; state.cursorCell = 112;
    state.hintCell = -1; state.hintStart = 0; state.hintUntil = 0; state.hintPending = false;
    resetTelemetry();
    renderHistory();
    if (state.playerSide === WHITE) {
      scheduleAI(380);
    } else {
      updateUI();
      boardView.requestRender();
    }
  }

  function selectSide(side) {
    if (side !== BLACK && side !== WHITE) return;
    if (side === state.playerSide) return;
    state.playerSide = side;
    savePrefs();
    audio.select();
    newGame();
    toast('已切换为执' + (side === BLACK ? '黑 · 先手' : '白 · 后手') + '，新对局开始', 1800);
  }

  function selectLevel(level) {
    if (!LEVELS[level] || level === state.level) return;
    state.level = level;
    savePrefs();
    audio.select();
    if (state.phase === 'thinking') {
      clearAISchedule();
      aiBridge.cancel();
      stopThinkingClock();
      scheduleAI(60);
    } else {
      cancelHintWork();
      updateUI();
    }
    toast('AI 棋力已切换为「' + LEVELS[level].name + '」', 1700);
  }

  function requestHint() {
    if (state.phase === 'over') { nudge('对局已结束，来一局新的吧'); return; }
    if (state.phase === 'thinking') { nudge('AI 正在思考，请稍候'); return; }
    if (state.hintPending) return;
    state.hintPending = true;
    state.hintCell = -1; state.hintStart = 0; state.hintUntil = 0;
    updateUI();
    boardView.requestRender();
    toast('正在为你推演最佳落点…', 1200);
    aiBridge.request('hint', state.board, state.playerSide, HINT_OPTIONS, {
      onDone: function (res) {
        state.hintPending = false;
        if (state.phase !== 'player') { updateUI(); return; }
        if (res && res.move >= 0 && state.board[res.move] === 0) {
          state.hintCell = res.move;
          state.hintStart = performance.now();
          state.hintUntil = state.hintStart + 5200;
          audio.hint();
          boardView.requestRender();
          const d = res.source === 'vcf' ? 'VCF 算杀' : (res.depth > 0 ? '推演 ' + res.depth + ' 层' : '');
          toast('推荐落点：' + coord(res.move) + (d ? ' · ' + d : ''), 2600);
        } else {
          toast('当前局面没有找到合适的落点', 1800);
        }
        updateUI();
      },
      onError: function () {
        state.hintPending = false;
        updateUI();
        toast('求招失败，请稍后再试', 1800);
      },
    });
  }

  function toggleSound() {
    state.muted = !state.muted;
    audio.setMuted(state.muted);
    savePrefs();
    if (!state.muted) { audio.unlock(); audio.select(); }
    updateUI();
    toast(state.muted ? '音效已关闭' : '音效已开启', 1300);
  }

  // ---------------- 键盘与指针交互 ----------------
  function moveKeyboardCursor(dr, dc) {
    if (!state.keyboardCursor) {
      state.keyboardCursor = true;
      if (state.board[state.cursorCell]) {
        const ne = nearestEmptyCell(state.cursorCell);
        if (ne >= 0) state.cursorCell = ne;
      }
    }
    let r = Math.floor(state.cursorCell / SIZE) + dr;
    let c = (state.cursorCell % SIZE) + dc;
    r = Math.max(0, Math.min(SIZE - 1, r));
    c = Math.max(0, Math.min(SIZE - 1, c));
    state.cursorCell = r * SIZE + c;
    state.hoverCell = -1;
    boardView.requestRender();
  }

  function trapModalFocus(ev) {
    const items = [dom.modalClose, dom.againBtn, dom.reviewBtn];
    const idx = items.indexOf(document.activeElement);
    if (ev.shiftKey) {
      if (idx <= 0) { ev.preventDefault(); items[items.length - 1].focus(); }
    } else if (idx < 0 || idx === items.length - 1) {
      ev.preventDefault(); items[0].focus();
    }
  }

  function bindEvents() {
    dom.newBtn.addEventListener('click', function () { audio.unlock(); audio.select(); newGame(); });
    dom.undoBtn.addEventListener('click', function () { audio.unlock(); undo(); });
    dom.hintBtn.addEventListener('click', function () { audio.unlock(); requestHint(); });
    dom.soundBtn.addEventListener('click', function () { toggleSound(); });
    dom.sideBtns.forEach(function (b) {
      b.addEventListener('click', function () { selectSide(Number(b.dataset.side)); });
    });
    dom.levelBtns.forEach(function (b) {
      b.addEventListener('click', function () { selectLevel(b.dataset.level); });
    });
    dom.againBtn.addEventListener('click', function () {
      audio.unlock(); audio.select(); newGame();
      if (state.phase === 'player') dom.canvas.focus({ preventScroll: true });
    });
    dom.reviewBtn.addEventListener('click', function () { hideModal(false); });
    dom.modalClose.addEventListener('click', function () { hideModal(false); });
    dom.modalBackdrop.addEventListener('pointerdown', function (ev) {
      if (ev.target === dom.modalBackdrop) hideModal(false);
    });

    dom.canvas.addEventListener('pointermove', function (ev) {
      if (ev.pointerType === 'touch' || state.phase !== 'player') {
        if (state.hoverCell !== -1) { state.hoverCell = -1; boardView.requestRender(); }
        return;
      }
      const cell = boardView.cellFromPoint(ev.clientX, ev.clientY);
      const next = (cell >= 0 && state.board[cell] === 0) ? cell : -1;
      if (next !== state.hoverCell) { state.hoverCell = next; boardView.requestRender(); }
    });
    dom.canvas.addEventListener('pointerleave', function () {
      if (state.hoverCell !== -1) { state.hoverCell = -1; boardView.requestRender(); }
    });
    dom.canvas.addEventListener('pointerdown', function (ev) {
      if (ev.pointerType === 'mouse' && ev.button !== 0) return;
      dom.canvas.focus({ preventScroll: true });
      audio.unlock();
      state.keyboardCursor = false;
      state.hoverCell = -1;
      const cell = boardView.cellFromPoint(ev.clientX, ev.clientY);
      if (state.phase === 'player' && cell >= 0 && state.board[cell] === 0) state.cursorCell = cell;
      if (cell >= 0) tryPlayerMove(cell);
      else if (state.phase === 'thinking') nudge('AI 正在思考，请稍候');
      boardView.requestRender();
    });

    dom.canvas.addEventListener('keydown', function (ev) {
      const key = ev.key;
      if (key === 'ArrowUp') { ev.preventDefault(); moveKeyboardCursor(-1, 0); }
      else if (key === 'ArrowDown') { ev.preventDefault(); moveKeyboardCursor(1, 0); }
      else if (key === 'ArrowLeft') { ev.preventDefault(); moveKeyboardCursor(0, -1); }
      else if (key === 'ArrowRight') { ev.preventDefault(); moveKeyboardCursor(0, 1); }
      else if (key === 'Enter' || key === ' ') {
        ev.preventDefault();
        if (!state.keyboardCursor) {
          state.keyboardCursor = true;
          if (state.board[state.cursorCell]) {
            const ne = nearestEmptyCell(state.cursorCell);
            if (ne >= 0) state.cursorCell = ne;
          }
        }
        state.hoverCell = -1;
        tryPlayerMove(state.cursorCell);
      }
    });

    document.addEventListener('keydown', function (ev) {
      if (ev.defaultPrevented) return;
      const key = ev.key;
      if (state.modalOpen) {
        if (key === 'Escape') { ev.preventDefault(); hideModal(false); }
        else if (key === 'Tab') trapModalFocus(ev);
        return;
      }
      if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
      if (key === 'n' || key === 'N') { ev.preventDefault(); newGame(); }
      else if (key === 'u' || key === 'U') { ev.preventDefault(); undo(); }
      else if (key === 'h' || key === 'H') { ev.preventDefault(); requestHint(); }
      else if (key === 'Escape') {
        state.hoverCell = -1; state.keyboardCursor = false;
        boardView.requestRender();
      }
    });

    document.addEventListener('pointerdown', function () { audio.unlock(); }, { once: true, passive: true });
    document.addEventListener('keydown', function () { audio.unlock(); }, { once: true });
  }

  // ---------------- 启动 ----------------
  function boot() {
    [
      'soundBtn', 'boardWrap', 'boardCanvas', 'turnStone', 'statusEyebrow', 'statusTitle', 'statusSub',
      'metaDepth', 'metaNodes', 'metaTime', 'thinkingBar', 'newBtn', 'undoBtn', 'hintBtn',
      'moveCountBadge', 'historyList', 'toast', 'modalBackdrop', 'modalClose', 'resultSeal',
      'modalKicker', 'modalTitle', 'modalDesc', 'modalMoves', 'modalSide', 'modalLevel',
      'againBtn', 'reviewBtn', 'sideControl', 'levelControl', 'levelNote',
    ].forEach(function (id) { dom[id] = $(id); });
    dom.canvas = dom.boardCanvas;
    dom.canvasEl = dom.boardCanvas;
    dom.statusCard = document.querySelector('.status-card');
    dom.turnStoneEl = document.querySelector('#turnStone .stone-big');
    dom.modal = document.querySelector('.result-modal');
    dom.sideBtns = Array.prototype.slice.call(document.querySelectorAll('#sideControl .seg-btn'));
    dom.levelBtns = Array.prototype.slice.call(document.querySelectorAll('#levelControl .seg-btn'));

    audio = window.GomokuAudio.create();
    loadPrefs();
    audio.setMuted(state.muted);

    boardView = window.GomokuBoardView.create(dom.canvas, function () { return state; });
    bindEvents();
    aiBridge.init();

    resetTelemetry();
    renderHistory();
    updateUI();
    boardView.requestRender();

    if (state.playerSide === WHITE) scheduleAI(420);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();

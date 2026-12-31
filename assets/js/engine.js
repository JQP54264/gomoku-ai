/*
 * 天元五子棋 · AI 引擎
 * 算法：增量棋型评估 + 置换表 + 迭代加深 + Alpha-Beta/PVS + 必胜延伸 + VCF 连续冲四算杀
 * 纯 JavaScript 实现，可在 Web Worker 或主线程运行。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./engine-tables.js'));
  } else {
    root.GomokuEngine = factory(root.GomokuTables);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (T) {
  'use strict';

  const {
    SIZE, W, BOARD_LEN, EMPTY, BLACK, WHITE, BORDER,
    MATE, MATE_THRESHOLD, STEPS,
    REAL_CELLS, PAD_TO_COMPACT, NEIGH2,
    CELL_LINE_ID, CELL_LINE_WEIGHT, NUM_LINES, LINE_LEN,
    P_NONE, P_OPEN2, P_BLOCK3, P_OPEN3, P_DOUBLE3, P_FOUR, P_FOUR3, P_DOUBLE4, P_OPEN4, P_FIVE,
    IS_FOUR_CLASS, CLASS_ORDER, CENTER_BONUS,
    TABLE_MAX_LEN, TABLES, ensureTables,
  } = T;

  const nowFn = (typeof performance !== 'undefined' && performance.now)
    ? () => performance.now()
    : () => Date.now();

  const INF = 2000000000;
  const MAX_PLY = 256;
  const SLOT = 32;
  const EXT_LIMIT = 10;

  const GEN_NORMAL = 0, GEN_WIN = 1, GEN_FORCED = 2, GEN_LOST = 3, GEN_EMPTY = 4;
  const TT_EXACT = 1, TT_LOWER = 2, TT_UPPER = 3;
  const TIMEOUT = { timeout: true };

  // ---------------- Zobrist 哈希（确定性随机） ----------------
  const Z = (function () {
    let state = 0x1a2b3c4d;
    function next() {
      state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
      return state | 0;
    }
    const zlo1 = new Int32Array(BOARD_LEN), zhi1 = new Int32Array(BOARD_LEN);
    const zlo2 = new Int32Array(BOARD_LEN), zhi2 = new Int32Array(BOARD_LEN);
    for (let p = 0; p < 225; p++) {
      const c = REAL_CELLS[p];
      zlo1[c] = next(); zhi1[c] = next();
      zlo2[c] = next(); zhi2[c] = next();
      if (zlo1[c] === 0 && zhi1[c] === 0) zhi1[c] = 1;
      if (zlo2[c] === 0 && zhi2[c] === 0) zhi2[c] = 1;
    }
    return { zlo1, zhi1, zlo2, zhi2, turnLo: next() | 1, turnHi: next() | 1 };
  })();

  class Engine {
    constructor(options) {
      ensureTables();
      options = options || {};
      const ttBits = Math.max(14, Math.min(20, options.ttBits || 19));
      this.ttBits = ttBits;
      this.ttSize = 1 << ttBits;
      this.ttMask = this.ttSize - 1;
      this.ttKeyLo = new Int32Array(this.ttSize);
      this.ttKeyHi = new Int32Array(this.ttSize);
      this.ttScore = new Int32Array(this.ttSize);
      this.ttMove = new Int16Array(this.ttSize).fill(-1);
      this.ttDepth = new Int8Array(this.ttSize);
      this.ttFlag = new Uint8Array(this.ttSize);

      this.board = new Uint8Array(BOARD_LEN).fill(BORDER);
      for (let i = 0; i < 225; i++) this.board[REAL_CELLS[i]] = 0;
      this.neigh = new Int16Array(BOARD_LEN);
      this.lineCode = new Int32Array(NUM_LINES);
      this.linePackedB = new Int32Array(NUM_LINES);
      this.linePackedW = new Int32Array(NUM_LINES);
      this.totalScoreB = 0; this.totalScoreW = 0;
      this.totalFoursB = 0; this.totalFoursW = 0;
      this.hashLo = 0; this.hashHi = 0;
      this.moveCount = 0;

      // 搜索栈（按 ply 索引）
      this.hCell = new Int16Array(MAX_PLY);
      this.hPlayer = new Uint8Array(MAX_PLY);
      this.hOldCode = new Int32Array(MAX_PLY * 4);
      this.hOldPB = new Int32Array(MAX_PLY * 4);
      this.hOldPW = new Int32Array(MAX_PLY * 4);

      // 候选着法缓冲区（按 ply 分区，每层 32 个）
      this.mvCell = new Int16Array(MAX_PLY * SLOT);
      this.mvCls = new Uint8Array(MAX_PLY * SLOT);
      this.mvScore = new Float64Array(MAX_PLY * SLOT);

      this.longCacheB = new Map();
      this.longCacheW = new Map();
      this.hist = new Int32Array(BOARD_LEN);

      this.nodes = 0;
      this.vcfNodes = 0;
      this.deadline = Infinity;
      this.stm = BLACK;
      this.rootWidth = 24;
      this.widthScale = 1;
      this._lb = 0; this._lw = 0;
      this.genFlag = GEN_NORMAL;
      this.genCount = 0;
      this.genWinCell = -1;
      this.genForcedCell = -1;
      this.genOppA = -1;
      this.genOppB = -1;
      this.vcfTimeout = false;
      this.vcfDeadline = Infinity;
    }

    // ---------------- 棋盘状态管理 ----------------
    loadBoard(boardArray, sideToMove) {
      const board = this.board;
      for (let ci = 0; ci < 225; ci++) board[REAL_CELLS[ci]] = 0;
      this.neigh.fill(0);
      this.lineCode.fill(0);
      this.linePackedB.fill(0);
      this.linePackedW.fill(0);
      this.hist.fill(0);
      this.totalScoreB = this.totalScoreW = 0;
      this.totalFoursB = this.totalFoursW = 0;
      this.hashLo = 0; this.hashHi = 0;
      let stones = 0;
      for (let ci = 0; ci < 225; ci++) {
        const p = boardArray[ci] | 0;
        if (p !== BLACK && p !== WHITE) continue;
        const pad = REAL_CELLS[ci];
        board[pad] = p;
        stones++;
        if (p === BLACK) { this.hashLo ^= Z.zlo1[pad]; this.hashHi ^= Z.zhi1[pad]; }
        else { this.hashLo ^= Z.zlo2[pad]; this.hashHi ^= Z.zhi2[pad]; }
        const nb = NEIGH2[pad];
        for (let k = 0; k < nb.length; k++) this.neigh[nb[k]]++;
        const rb = pad * 4;
        for (let k = 0; k < 4; k++) {
          const lid = CELL_LINE_ID[rb + k];
          if (lid >= 0) this.lineCode[lid] += p * CELL_LINE_WEIGHT[rb + k];
        }
      }
      for (let lid = 0; lid < NUM_LINES; lid++) {
        this._computeLine(LINE_LEN[lid], this.lineCode[lid]);
        const pb = this._lb, pw = this._lw;
        this.linePackedB[lid] = pb; this.linePackedW[lid] = pw;
        this.totalScoreB += pb >> 4; this.totalFoursB += pb & 15;
        this.totalScoreW += pw >> 4; this.totalFoursW += pw & 15;
      }
      if (sideToMove === WHITE) { this.hashLo ^= Z.turnLo; this.hashHi ^= Z.turnHi; }
      this.stm = sideToMove;
      this.moveCount = stones;
    }

    _computeLine(L, code) {
      if (L <= TABLE_MAX_LEN) {
        this._lb = TABLES.TABLE_B[L][code];
        this._lw = TABLES.TABLE_W[L][code];
        return;
      }
      const key = L * 16777216 + code;
      const b = this.longCacheB.get(key);
      if (b !== undefined) {
        this._lb = b;
        this._lw = this.longCacheW.get(key);
        return;
      }
      const pair = T.packLong(code, L);
      this._lb = pair[0]; this._lw = pair[1];
      if (this.longCacheB.size > 350000) {
        this.longCacheB.clear(); this.longCacheW.clear();
      }
      this.longCacheB.set(key, pair[0]);
      this.longCacheW.set(key, pair[1]);
    }

    make(pad, player, ply) {
      const board = this.board;
      board[pad] = player;
      if (player === BLACK) { this.hashLo ^= Z.zlo1[pad]; this.hashHi ^= Z.zhi1[pad]; }
      else { this.hashLo ^= Z.zlo2[pad]; this.hashHi ^= Z.zhi2[pad]; }
      this.hashLo ^= Z.turnLo; this.hashHi ^= Z.turnHi;

      const nb = NEIGH2[pad];
      for (let k = 0; k < nb.length; k++) this.neigh[nb[k]]++;

      const rb = pad * 4, sb = ply * 4;
      for (let k = 0; k < 4; k++) {
        const lid = CELL_LINE_ID[rb + k];
        if (lid < 0) continue;
        const w = CELL_LINE_WEIGHT[rb + k];
        const oldCode = this.lineCode[lid];
        const oldPB = this.linePackedB[lid], oldPW = this.linePackedW[lid];
        const si = sb + k;
        this.hOldCode[si] = oldCode;
        this.hOldPB[si] = oldPB; this.hOldPW[si] = oldPW;
        const newCode = oldCode + player * w;
        this.lineCode[lid] = newCode;
        this._computeLine(LINE_LEN[lid], newCode);
        const nbP = this._lb, nwP = this._lw;
        this.linePackedB[lid] = nbP; this.linePackedW[lid] = nwP;
        this.totalScoreB += (nbP >> 4) - (oldPB >> 4);
        this.totalFoursB += (nbP & 15) - (oldPB & 15);
        this.totalScoreW += (nwP >> 4) - (oldPW >> 4);
        this.totalFoursW += (nwP & 15) - (oldPW & 15);
      }
      this.hCell[ply] = pad;
      this.hPlayer[ply] = player;
      this.moveCount++;
    }

    unmake(pad, player, ply) {
      const board = this.board;
      board[pad] = 0;
      if (player === BLACK) { this.hashLo ^= Z.zlo1[pad]; this.hashHi ^= Z.zhi1[pad]; }
      else { this.hashLo ^= Z.zlo2[pad]; this.hashHi ^= Z.zhi2[pad]; }
      this.hashLo ^= Z.turnLo; this.hashHi ^= Z.turnHi;

      const nb = NEIGH2[pad];
      for (let k = 0; k < nb.length; k++) this.neigh[nb[k]]--;

      const rb = pad * 4, sb = ply * 4;
      for (let k = 0; k < 4; k++) {
        const lid = CELL_LINE_ID[rb + k];
        if (lid < 0) continue;
        const si = sb + k;
        const curPB = this.linePackedB[lid], curPW = this.linePackedW[lid];
        const oldPB = this.hOldPB[si], oldPW = this.hOldPW[si];
        this.totalScoreB += (oldPB >> 4) - (curPB >> 4);
        this.totalFoursB += (oldPB & 15) - (curPB & 15);
        this.totalScoreW += (oldPW >> 4) - (curPW >> 4);
        this.totalFoursW += (oldPW & 15) - (curPW & 15);
        this.lineCode[lid] = this.hOldCode[si];
        this.linePackedB[lid] = oldPB;
        this.linePackedW[lid] = oldPW;
      }
      this.moveCount--;
    }

    // ---------------- 点位棋型快速查表 ----------------
    // 返回 packed：低 4 位为黑方落子棋型，高 4 位为白方落子棋型
    packedAt(pad) {
      const b = this.board;
      const t1 = TABLES.SHAPE1, t2 = TABLES.SHAPE2, combo = TABLES.COMBO;
      const s0 = 1, s1 = W, s2 = W + 1, s3 = W - 1;
      let r0 = b[pad - 4 * s0] | (b[pad - 3 * s0] << 2) | (b[pad - 2 * s0] << 4) | (b[pad - s0] << 6) |
        (b[pad + s0] << 8) | (b[pad + 2 * s0] << 10) | (b[pad + 3 * s0] << 12) | (b[pad + 4 * s0] << 14);
      let r1 = b[pad - 4 * s1] | (b[pad - 3 * s1] << 2) | (b[pad - 2 * s1] << 4) | (b[pad - s1] << 6) |
        (b[pad + s1] << 8) | (b[pad + 2 * s1] << 10) | (b[pad + 3 * s1] << 12) | (b[pad + 4 * s1] << 14);
      let r2 = b[pad - 4 * s2] | (b[pad - 3 * s2] << 2) | (b[pad - 2 * s2] << 4) | (b[pad - s2] << 6) |
        (b[pad + s2] << 8) | (b[pad + 2 * s2] << 10) | (b[pad + 3 * s2] << 12) | (b[pad + 4 * s2] << 14);
      let r3 = b[pad - 4 * s3] | (b[pad - 3 * s3] << 2) | (b[pad - 2 * s3] << 4) | (b[pad - s3] << 6) |
        (b[pad + s3] << 8) | (b[pad + 2 * s3] << 10) | (b[pad + 3 * s3] << 12) | (b[pad + 4 * s3] << 14);
      const cb = combo[t1[r0] | (t1[r1] << 4) | (t1[r2] << 8) | (t1[r3] << 12)];
      const cw = combo[t2[r0] | (t2[r1] << 4) | (t2[r2] << 8) | (t2[r3] << 12)];
      return cb | (cw << 4);
    }

    // ---------------- 候选着法生成（带排序） ----------------
    _generate(stm, limit, ttMove, ply) {
      const board = this.board, neigh = this.neigh;
      const base = ply * SLOT;
      const order = CLASS_ORDER, center = CENTER_BONUS, hist = this.hist;
      const ttBonus = ttMove >= 4 ? 1e12 : 0;
      let n = 0, oppCount = 0, oppA = -1, oppB = -1;

      for (let ci = 0; ci < 225; ci++) {
        const cell = REAL_CELLS[ci];
        if (board[cell] !== 0 || neigh[cell] === 0) continue;
        const packed = this.packedAt(cell);
        const cb = packed & 15, cw = packed >> 4;
        const mine = stm === BLACK ? cb : cw;
        const opp = stm === BLACK ? cw : cb;
        if (mine === P_FIVE) {
          this.genFlag = GEN_WIN; this.genWinCell = cell; this.genCount = 0;
          return GEN_WIN;
        }
        if (opp === P_FIVE) {
          oppCount++;
          if (oppA < 0) oppA = cell; else if (oppB < 0) oppB = cell;
        }
        let score = order[mine] + order[opp] * 0.9 + center[cell] + (neigh[cell] << 1) + hist[cell];
        if (cell === ttMove) score += ttBonus;

        if (n < limit) {
          let pos = n;
          while (pos > 0 && this.mvScore[base + pos - 1] < score) {
            this.mvCell[base + pos] = this.mvCell[base + pos - 1];
            this.mvCls[base + pos] = this.mvCls[base + pos - 1];
            this.mvScore[base + pos] = this.mvScore[base + pos - 1];
            pos--;
          }
          this.mvCell[base + pos] = cell;
          this.mvCls[base + pos] = mine;
          this.mvScore[base + pos] = score;
          n++;
        } else if (score > this.mvScore[base + limit - 1]) {
          let pos = limit - 1;
          while (pos > 0 && this.mvScore[base + pos - 1] < score) {
            this.mvCell[base + pos] = this.mvCell[base + pos - 1];
            this.mvCls[base + pos] = this.mvCls[base + pos - 1];
            this.mvScore[base + pos] = this.mvScore[base + pos - 1];
            pos--;
          }
          this.mvCell[base + pos] = cell;
          this.mvCls[base + pos] = mine;
          this.mvScore[base + pos] = score;
        }
      }

      if (oppCount >= 2) {
        this.genFlag = GEN_LOST; this.genOppA = oppA; this.genOppB = oppB; this.genCount = 0;
        return GEN_LOST;
      }
      if (oppCount === 1) {
        this.genFlag = GEN_FORCED; this.genForcedCell = oppA; this.genCount = 1;
        this.mvCell[base] = oppA; this.mvCls[base] = 0; this.mvScore[base] = 0;
        return GEN_FORCED;
      }
      if (n === 0) {
        this.genFlag = GEN_EMPTY; this.genCount = 0;
        return GEN_EMPTY;
      }
      this.genFlag = GEN_NORMAL; this.genCount = n;
      return GEN_NORMAL;
    }

    _widthFor(depth, ply) {
      if (ply === 0) return this.rootWidth;
      let w;
      if (depth >= 6) w = 9;
      else if (depth >= 4) w = 11;
      else if (depth >= 2) w = 13;
      else w = 15;
      w = Math.round(w * this.widthScale);
      return w < 4 ? 4 : (w > SLOT ? SLOT : w);
    }

    // ---------------- Alpha-Beta / PVS 搜索 ----------------
    _negamax(depth, alpha, beta, ply, stm, extLeft) {
      const self = this;
      self.nodes++;
      if ((self.nodes & 1023) === 0 && self.deadline !== Infinity && nowFn() >= self.deadline) throw TIMEOUT;

      // 己方已有四格窗口：轮到己方落子即可成五
      const fours = stm === BLACK ? self.totalFoursB : self.totalFoursW;
      if (fours > 0) return MATE - (ply + 1);
      if (depth <= 0) {
        const own = stm === BLACK ? self.totalScoreB : self.totalScoreW;
        const opp = stm === BLACK ? self.totalScoreW : self.totalScoreB;
        return own - ((opp * 105 / 100) | 0);
      }

      const alphaOrig = alpha, betaOrig = beta;
      // 置换表探测
      const ttIdx = self.hashLo & self.ttMask;
      let ttMove = -1;
      if (self.ttKeyLo[ttIdx] === self.hashLo && self.ttKeyHi[ttIdx] === self.hashHi) {
        ttMove = self.ttMove[ttIdx];
        if (self.ttDepth[ttIdx] >= depth) {
          let ts = self.ttScore[ttIdx];
          if (ts > MATE_THRESHOLD) ts -= ply;
          else if (ts < -MATE_THRESHOLD) ts += ply;
          const fl = self.ttFlag[ttIdx];
          if (fl === TT_EXACT) return ts;
          if (fl === TT_LOWER) { if (ts > alpha) alpha = ts; }
          else { if (ts < beta) beta = ts; }
          if (alpha >= beta) return ts;
        }
      }
      const g = self._generate(stm, self._widthFor(depth, ply), ttMove, ply);
      if (g === GEN_WIN) return MATE - (ply + 1);
      if (g === GEN_LOST) return -(MATE - (ply + 2));
      if (g === GEN_EMPTY) return 0;

      const forced = g === GEN_FORCED;
      const base = ply * SLOT;
      const count = self.genCount;
      let best = -INF, bestMove = -1;

      for (let i = 0; i < count; i++) {
        const cell = self.mvCell[base + i];
        const cls = self.mvCls[base + i];
        const ordScore = self.mvScore[base + i];
        self.make(cell, stm, ply);
        let nd = depth - 1, ne = extLeft;
        if ((forced || IS_FOUR_CLASS[cls]) && extLeft > 0) { nd = depth; ne = extLeft - 1; }
        let score;
        if (i === 0) {
          score = -self._negamax(nd, -beta, -alpha, ply + 1, 3 - stm, ne);
        } else {
          score = -self._negamax(nd, -alpha - 1, -alpha, ply + 1, 3 - stm, ne);
          if (score > alpha && score < beta) {
            score = -self._negamax(nd, -beta, -alpha, ply + 1, 3 - stm, ne);
          }
        }
        self.unmake(cell, stm, ply);
        if (score > best) {
          best = score; bestMove = cell;
          if (score > alpha) alpha = score;
        }
        if (alpha >= beta) {
          if (ordScore < 100000) {
            const hv = self.hist[cell] + depth * depth;
            self.hist[cell] = hv > 4000 ? 4000 : hv;
          }
          break;
        }
      }

      // 置换表写入（相对当前窗口的边界类型）
      let stored = best;
      if (stored > MATE_THRESHOLD) stored += ply;
      else if (stored < -MATE_THRESHOLD) stored -= ply;
      if (self.ttKeyLo[ttIdx] !== self.hashLo || self.ttKeyHi[ttIdx] !== self.hashHi || depth >= self.ttDepth[ttIdx]) {
        self.ttKeyLo[ttIdx] = self.hashLo; self.ttKeyHi[ttIdx] = self.hashHi;
        self.ttScore[ttIdx] = stored;
        self.ttMove[ttIdx] = bestMove;
        self.ttDepth[ttIdx] = depth;
        self.ttFlag[ttIdx] = best <= alphaOrig ? TT_UPPER : (best >= betaOrig ? TT_LOWER : TT_EXACT);
      }
      return best;
    }

    _rootSearch(depth, stm, count, extLeft) {
      const self = this;
      const base = 0;
      // 优先搜索置换表中的主着
      const ttIdx = self.hashLo & self.ttMask;
      if (self.ttKeyLo[ttIdx] === self.hashLo && self.ttKeyHi[ttIdx] === self.hashHi) {
        const tm = self.ttMove[ttIdx];
        if (tm >= 0 && self.mvCell[base] !== tm) {
          for (let i = 1; i < count; i++) {
            if (self.mvCell[base + i] === tm) {
              const c = self.mvCell[base], cl = self.mvCls[base];
              self.mvCell[base] = tm; self.mvCls[base] = self.mvCls[base + i];
              self.mvCell[base + i] = c; self.mvCls[base + i] = cl;
              break;
            }
          }
        }
      }

      let alpha = -INF, best = -INF, bestMove = -1;
      for (let i = 0; i < count; i++) {
        self.nodes++;
        if ((self.nodes & 511) === 0 && self.deadline !== Infinity && nowFn() >= self.deadline) throw TIMEOUT;
        const cell = self.mvCell[base + i];
        const cls = self.mvCls[base + i];
        self.make(cell, stm, 0);
        let nd = depth - 1, ne = extLeft;
        if (IS_FOUR_CLASS[cls] && extLeft > 0) { nd = depth; ne = extLeft - 1; }
        let score;
        if (i === 0) {
          score = -self._negamax(nd, -INF, INF, 1, 3 - stm, ne);
        } else {
          score = -self._negamax(nd, -alpha - 1, -alpha, 1, 3 - stm, ne);
          if (score > alpha) {
            score = -self._negamax(nd, -INF, -alpha, 1, 3 - stm, ne);
          }
        }
        self.unmake(cell, stm, 0);
        if (score > best) {
          best = score; bestMove = cell;
          if (score > alpha) alpha = score;
        }
        if (best >= MATE - 3) break;
      }
      // 写入根节点精确值，供下一轮迭代排序
      let stored = best;
      if (stored > MATE_THRESHOLD) stored += 0;
      self.ttKeyLo[ttIdx] = self.hashLo; self.ttKeyHi[ttIdx] = self.hashHi;
      self.ttScore[ttIdx] = stored; self.ttMove[ttIdx] = bestMove;
      self.ttDepth[ttIdx] = depth; self.ttFlag[ttIdx] = TT_EXACT;
      return { move: bestMove, score: best };
    }

    // ---------------- VCF 连续冲四算杀 ----------------
    _vcfFiveCells(player) {
      const board = this.board, neigh = this.neigh;
      const cells = [];
      for (let ci = 0; ci < 225; ci++) {
        const cell = REAL_CELLS[ci];
        if (board[cell] !== 0 || neigh[cell] === 0) continue;
        const packed = this.packedAt(cell);
        const cls = player === BLACK ? packed & 15 : packed >> 4;
        if (cls === P_FIVE) cells.push(cell);
      }
      return cells;
    }

    _vcfExpired() {
      this.vcfNodes++;
      if ((this.vcfNodes & 63) === 0 && nowFn() >= this.vcfDeadline) this.vcfTimeout = true;
      return this.vcfTimeout;
    }

    // 返回从当前攻击方开始的一条强制胜路径（交替：攻、守、攻…），找不到返回 null
    _vcfAttack(attacker, remaining, stackPly) {
      const self = this;
      if (self._vcfExpired()) return null;
      if (remaining < 1) return null;
      const defender = 3 - attacker;
      const board = self.board, neigh = self.neigh;
      const canFour = remaining >= 3;

      let defCount = 0, defCell = -1;
      const candCells = [], candCls = [];
      for (let ci = 0; ci < 225; ci++) {
        const cell = REAL_CELLS[ci];
        if (board[cell] !== 0 || neigh[cell] === 0) continue;
        const packed = self.packedAt(cell);
        const cb = packed & 15, cw = packed >> 4;
        const mine = attacker === BLACK ? cb : cw;
        const opp = attacker === BLACK ? cw : cb;
        if (mine === P_FIVE) return [cell];
        if (!canFour) continue;
        if (opp === P_FIVE) {
          defCount++;
          if (defCell < 0) defCell = cell;
        }
        if (IS_FOUR_CLASS[mine]) { candCells.push(cell); candCls.push(mine); }
      }
      if (!canFour) return null;
      if (defCount >= 2) return null;

      // 若对方已有唯一成五点，则当前着法必须同时堵住该点并形成冲四
      let count = candCells.length;
      if (count === 0) return null;
      const order = [];
      for (let i = 0; i < count; i++) {
        if (defCount === 1 && candCells[i] !== defCell) continue;
        order.push(i);
      }
      if (order.length === 0) return null;
      order.sort((a, b) => CLASS_ORDER[candCls[b]] - CLASS_ORDER[candCls[a]] ||
        CENTER_BONUS[candCells[b]] - CENTER_BONUS[candCells[a]]);

      for (let oi = 0; oi < order.length; oi++) {
        if (self.vcfTimeout) return null;
        const cell = candCells[order[oi]];
        self.make(cell, attacker, stackPly);
        // 对方是否有立即成五（有则对方直接取胜，此路不通）
        const defWins = self._vcfFiveCells(defender);
        if (defWins.length > 0) {
          self.unmake(cell, attacker, stackPly);
          continue;
        }
        const attWins = self._vcfFiveCells(attacker);
        if (attWins.length >= 2) {
          // 双成五点/活四：对方只能堵一个，下一手成五
          self.unmake(cell, attacker, stackPly);
          return [cell, attWins[0], attWins[1]];
        }
        if (attWins.length === 1 && remaining >= 3) {
          const block = attWins[0];
          self.make(block, defender, stackPly + 1);
          const tail = self._vcfAttack(attacker, remaining - 2, stackPly + 2);
          self.unmake(block, defender, stackPly + 1);
          self.unmake(cell, attacker, stackPly);
          if (tail) return [cell, block].concat(tail);
          if (self.vcfTimeout) return null;
        } else {
          self.unmake(cell, attacker, stackPly);
        }
      }
      return null;
    }

    _findVCF(attacker, maxPlies, deadline) {
      this.vcfNodes = 0;
      this.vcfTimeout = false;
      this.vcfDeadline = deadline;
      for (let plies = 3; plies <= maxPlies; plies += 2) {
        if (nowFn() >= deadline) { this.vcfTimeout = true; return null; }
        const path = this._vcfAttack(attacker, plies, 0);
        if (path) return path;
        if (this.vcfTimeout) return null;
      }
      return null;
    }

    // ---------------- 对外接口 ----------------
    search(boardArray, player, options) {
      const t0 = nowFn();
      const opts = options || {};
      const timeMs = opts.timeMs === undefined ? 1500 : Number(opts.timeMs) || 0;
      const maxDepth = Math.max(2, Number(opts.maxDepth) || 8);
      const useVCF = opts.useVCF !== false;
      this.rootWidth = Math.max(4, Math.min(SLOT - 1, Number(opts.rootWidth) || 24));
      this.widthScale = opts.widthScale === undefined ? 1 : Number(opts.widthScale) || 1;

      this.longCacheB.clear(); this.longCacheW.clear();
      this.ttKeyLo.fill(0); this.ttKeyHi.fill(0);
      this.nodes = 0; this.vcfNodes = 0; this.vcfTimeout = false;
      this.deadline = Infinity;
      this.loadBoard(boardArray, player);

      let stones = 0;
      for (let i = 0; i < 225; i++) if (boardArray[i]) stones++;
      if (stones === 0) {
        return { move: 7 * 15 + 7, score: 0, depth: 0, nodes: 0, vcfNodes: 0, timeMs: nowFn() - t0, source: 'opening' };
      }

      const g = this._generate(player, this.rootWidth, -1, 0);
      const elapsed = () => nowFn() - t0;
      if (g === GEN_WIN) {
        return { move: PAD_TO_COMPACT[this.genWinCell], score: MATE - 1, depth: 1, nodes: 0, vcfNodes: 0, timeMs: elapsed(), source: 'win' };
      }
      if (g === GEN_LOST) {
        return { move: PAD_TO_COMPACT[this.genOppA], score: -(MATE - 2), depth: 1, nodes: 0, vcfNodes: 0, timeMs: elapsed(), source: 'lost' };
      }
      if (g === GEN_EMPTY) {
        return { move: -1, score: 0, depth: 0, nodes: 0, vcfNodes: 0, timeMs: elapsed(), source: 'draw' };
      }
      if (g === GEN_FORCED) {
        return { move: PAD_TO_COMPACT[this.genForcedCell], score: 0, depth: 1, nodes: 0, vcfNodes: 0, timeMs: elapsed(), source: 'forced' };
      }

      const rootCount = this.genCount;

      // 先算己方 VCF：发现必胜即落子
      if (useVCF) {
        const vcfShare = timeMs > 0 ? Math.min(900, Math.max(40, timeMs * 0.35)) : Infinity;
        const vcfDeadline = t0 + vcfShare;
        const vcfDeadlineClamped = timeMs > 0 ? Math.min(vcfDeadline, t0 + timeMs * 0.5) : Infinity;
        const path = this._findVCF(player, Number(opts.vcfMaxPlies) || 15, vcfDeadlineClamped);
        if (path) {
          return {
            move: PAD_TO_COMPACT[path[0]],
            score: MATE - path.length,
            depth: path.length,
            nodes: 0,
            vcfNodes: this.vcfNodes,
            timeMs: elapsed(),
            source: 'vcf',
            vcfPath: path.map((p) => PAD_TO_COMPACT[p]),
          };
        }
      }

      this.deadline = timeMs > 0 ? t0 + timeMs : Infinity;
      let completed = 0, bestMove = -1, bestScore = 0, lastCompleted = -1;
      for (let d = 2; d <= maxDepth; d += 2) {
        if (this.deadline !== Infinity && nowFn() >= this.deadline - 4) break;
        let res;
        try {
          res = this._rootSearch(d, player, rootCount, EXT_LIMIT);
        } catch (e) {
          if (e === TIMEOUT) break;
          throw e;
        }
        if (res && res.move >= 0) {
          bestMove = res.move; bestScore = res.score; completed = d; lastCompleted = d;
          if (opts.onProgress) {
            try {
              opts.onProgress({
                depth: d,
                score: Math.abs(bestScore) >= MATE_THRESHOLD ? bestScore : Math.max(-999999, Math.min(999999, bestScore)),
                nodes: this.nodes,
                vcfNodes: this.vcfNodes,
                timeMs: elapsed(),
              });
            } catch (_) { /* 回调异常不影响搜索 */ }
          }
          if (Math.abs(bestScore) >= MATE_THRESHOLD) break;
        }
      }
      if (bestMove < 0) {
        // 时间极短时退化为排序首选着
        bestMove = this.mvCell[0];
        bestScore = 0;
      }
      return {
        move: PAD_TO_COMPACT[bestMove],
        score: bestScore,
        depth: completed,
        nodes: this.nodes,
        vcfNodes: this.vcfNodes,
        timeMs: elapsed(),
        source: completed > 0 ? 'search' : 'fallback',
      };
    }
  }

  return {
    Engine,
    SIZE,
    MATE,
    BLACK,
    WHITE,
    compactToCoord(compact) {
      const r = Math.floor(compact / 15), c = compact % 15;
      return String.fromCharCode(65 + c) + (r + 1);
    },
    // 返回经过 cell 的完整连珠（长度 >= 5 表示获胜），无则返回空数组
    findWinLine(board, cell, player) {
      const drs = [0, 1, 1, 1], dcs = [1, 0, 1, -1];
      const r0 = Math.floor(cell / SIZE), c0 = cell % SIZE;
      for (let d = 0; d < 4; d++) {
        const dr = drs[d], dc = dcs[d];
        const forward = [];
        let rr = r0 + dr, cc = c0 + dc;
        while (rr >= 0 && rr < SIZE && cc >= 0 && cc < SIZE && board[rr * SIZE + cc] === player) {
          forward.push(rr * SIZE + cc); rr += dr; cc += dc;
        }
        const backward = [];
        rr = r0 - dr; cc = c0 - dc;
        while (rr >= 0 && rr < SIZE && cc >= 0 && cc < SIZE && board[rr * SIZE + cc] === player) {
          backward.push(rr * SIZE + cc); rr -= dr; cc -= dc;
        }
        if (backward.length + forward.length + 1 >= 5) {
          return backward.reverse().concat([cell], forward);
        }
      }
      return [];
    },
  };
});

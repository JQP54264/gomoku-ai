/*
 * 天元五子棋 · 引擎基础表
 * 纯 JavaScript 实现，无任何外部依赖。
 * 负责：棋盘坐标映射、棋型分类表、单线棋型评分表、组合威胁表。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.GomokuTables = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const SIZE = 15;
  const PAD = 4;                 // 四周各留 4 格哨兵，便于 9 格窗口无边界判断
  const W = SIZE + PAD * 2;      // 23
  const BOARD_LEN = W * W;       // 529
  const EMPTY = 0, BLACK = 1, WHITE = 2, BORDER = 3;

  const MATE = 1000000000;
  const MATE_THRESHOLD = 900000000;

  // 方向步长：横、竖、右下斜、左下斜
  const STEPS = [1, W, W + 1, W - 1];
  // 某点落在棋盘内的 4 条线：lineId 与三进制权重
  const CELL_LINE_ID = new Int16Array(BOARD_LEN * 4).fill(-1);
  const CELL_LINE_WEIGHT = new Int32Array(BOARD_LEN * 4);

  const REAL_CELLS = new Int16Array(SIZE * SIZE); // compact -> padded
  const PAD_TO_COMPACT = new Int16Array(BOARD_LEN).fill(-1);
  const NEIGH2 = new Array(BOARD_LEN);            // padded cell -> 半径 2 内其它实格

  const pow3 = new Int32Array(SIZE + 1);
  pow3[0] = 1;
  for (let i = 1; i <= SIZE; i++) pow3[i] = pow3[i - 1] * 3;

  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      const compact = r * SIZE + c;
      const pad = (r + PAD) * W + (c + PAD);
      REAL_CELLS[compact] = pad;
      PAD_TO_COMPACT[pad] = compact;
    }
  }
  for (let pad = 0; pad < BOARD_LEN; pad++) {
    if (PAD_TO_COMPACT[pad] < 0) continue;
    const list = [];
    const pr = Math.floor(pad / W), pc = pad % W;
    for (let dr = -2; dr <= 2; dr++) {
      for (let dc = -2; dc <= 2; dc++) {
        if (!dr && !dc) continue;
        const q = (pr + dr) * W + (pc + dc);
        if (q >= 0 && q < BOARD_LEN && PAD_TO_COMPACT[q] >= 0) list.push(q);
      }
    }
    NEIGH2[pad] = Int16Array.from(list);
  }

  // ---------------- 线段构建 ----------------
  const LINES = [];
  function addLine(cells) {
    if (cells.length < 5) return;
    LINES.push(Int16Array.from(cells));
  }
  // 行
  for (let r = 0; r < SIZE; r++) {
    const cells = [];
    for (let c = 0; c < SIZE; c++) cells.push(REAL_CELLS[r * SIZE + c]);
    addLine(cells);
  }
  // 列
  for (let c = 0; c < SIZE; c++) {
    const cells = [];
    for (let r = 0; r < SIZE; r++) cells.push(REAL_CELLS[r * SIZE + c]);
    addLine(cells);
  }
  // 右下斜 (\)
  for (let c0 = 0; c0 < SIZE; c0++) {
    const cells = [];
    for (let r = 0, c = c0; r < SIZE && c < SIZE; r++, c++) cells.push(REAL_CELLS[r * SIZE + c]);
    addLine(cells);
  }
  for (let r0 = 1; r0 < SIZE; r0++) {
    const cells = [];
    for (let r = r0, c = 0; r < SIZE && c < SIZE; r++, c++) cells.push(REAL_CELLS[r * SIZE + c]);
    addLine(cells);
  }
  // 左下斜 (/)
  for (let c0 = 0; c0 < SIZE; c0++) {
    const cells = [];
    for (let r = 0, c = c0; r < SIZE && c >= 0; r++, c--) cells.push(REAL_CELLS[r * SIZE + c]);
    addLine(cells);
  }
  for (let r0 = 1; r0 < SIZE; r0++) {
    const cells = [];
    for (let r = r0, c = SIZE - 1; r < SIZE && c >= 0; r++, c--) cells.push(REAL_CELLS[r * SIZE + c]);
    addLine(cells);
  }

  const NUM_LINES = LINES.length; // 72
  const LINE_LEN = new Uint8Array(NUM_LINES);
  for (let id = 0; id < NUM_LINES; id++) {
    const line = LINES[id];
    LINE_LEN[id] = line.length;
    for (let pos = 0; pos < line.length; pos++) {
      const pad = line[pos];
      // 找到该格在本点 4 个引用中的第一个空槽
      const base = pad * 4;
      let slot = 0;
      while (slot < 4 && CELL_LINE_ID[base + slot] !== -1) slot++;
      CELL_LINE_ID[base + slot] = id;
      CELL_LINE_WEIGHT[base + slot] = pow3[pos];
    }
  }

  // ---------------- 棋型常量 ----------------
  // 单方向棋型（用于查表）
  const D_NONE = 0, D_OPEN2 = 1, D_BLOCK3 = 2, D_OPEN3 = 3, D_FOUR = 4, D_OPEN4 = 5, D_FIVE = 6;
  // 落子后的综合威胁等级
  const P_NONE = 0, P_OPEN2 = 1, P_BLOCK3 = 2, P_OPEN3 = 3, P_DOUBLE3 = 4,
        P_FOUR = 5, P_FOUR3 = 6, P_DOUBLE4 = 7, P_OPEN4 = 8, P_FIVE = 9;

  const IS_FOUR_CLASS = new Uint8Array(10);
  IS_FOUR_CLASS[P_FOUR] = 1;
  IS_FOUR_CLASS[P_FOUR3] = 1;
  IS_FOUR_CLASS[P_DOUBLE4] = 1;
  IS_FOUR_CLASS[P_OPEN4] = 1;

  // 走法排序分值（仅用于排序，与最终局面评估无关）
  const CLASS_ORDER = [0, 140, 2600, 32000, 190000, 110000, 760000, 860000, 980000, 10000000];

  // 单线评分权重（静态评估）
  const LINE_SCORE_FIVE = 5000000;
  const LINE_SCORE_OPEN4 = 350000;
  const LINE_SCORE_FOURWIN = 28000;
  const LINE_SCORE_OPEN3 = 24000;
  const LINE_SCORE_BLOCK3 = 2200;
  const LINE_SCORE_OPEN2 = 850;
  const PACK_FIVE = LINE_SCORE_FIVE * 16;

  const OPEN3_PATTERNS = ['011100', '001110', '011010', '010110'];
  const BLOCK3_PATTERNS = ['211100', '211010', '210110', '001112', '010112', '011012'];
  const OPEN2_PATTERNS = ['001100', '011000', '000110', '010100', '001010'];

  function countOcc(s, pat) {
    let n = 0, i = 0;
    while ((i = s.indexOf(pat, i)) !== -1) { n++; i++; }
    return n;
  }

  // 9 格窗口（下标 4 为己方落子）单方向棋型分类
  function classifyWindow(s) {
    if (s.indexOf('11111') !== -1) return D_FIVE;
    if (s.indexOf('011110') !== -1) return D_OPEN4;
    // 检查包含中心点的 5 格窗口是否恰有 4 子 1 空
    for (let st = 0; st <= 4; st++) {
      let ones = 0, zeros = 0;
      for (let j = 0; j < 5; j++) {
        const c = s.charCodeAt(st + j);
        if (c === 49) ones++;
        else if (c === 48) zeros++;
      }
      if (ones === 4 && zeros === 1) return D_FOUR;
    }
    for (let i = 0; i < OPEN3_PATTERNS.length; i++) if (s.indexOf(OPEN3_PATTERNS[i]) !== -1) return D_OPEN3;
    for (let i = 0; i < BLOCK3_PATTERNS.length; i++) if (s.indexOf(BLOCK3_PATTERNS[i]) !== -1) return D_BLOCK3;
    for (let i = 0; i < OPEN2_PATTERNS.length; i++) if (s.indexOf(OPEN2_PATTERNS[i]) !== -1) return D_OPEN2;
    return D_NONE;
  }

  // 单线完整评分：返回 pack = score * 16 + fourWindows
  // 字符串两端已补 '2' 作为边界/对方棋子
  function patternPack(s) {
    if (s.indexOf('11111') !== -1) return PACK_FIVE;
    let score = 0, fours = 0;
    if (s.indexOf('011110') !== -1) score += LINE_SCORE_OPEN4;
    const n = s.length;
    for (let i = 0; i <= n - 5; i++) {
      let ones = 0, zeros = 0;
      for (let j = 0; j < 5; j++) {
        const c = s.charCodeAt(i + j);
        if (c === 49) ones++;
        else if (c === 48) zeros++;
      }
      if (ones === 4 && zeros === 1) { fours++; score += LINE_SCORE_FOURWIN; }
    }
    for (let i = 0; i < OPEN3_PATTERNS.length; i++) score += countOcc(s, OPEN3_PATTERNS[i]) * LINE_SCORE_OPEN3;
    for (let i = 0; i < BLOCK3_PATTERNS.length; i++) score += countOcc(s, BLOCK3_PATTERNS[i]) * LINE_SCORE_BLOCK3;
    for (let i = 0; i < OPEN2_PATTERNS.length; i++) score += countOcc(s, OPEN2_PATTERNS[i]) * LINE_SCORE_OPEN2;
    return score * 16 + fours;
  }

  // 将三进制线段编码解码为两方视角字符串并评分
  function packLong(code, L) {
    const a1 = new Array(L + 2), a2 = new Array(L + 2);
    a1[0] = '2'; a2[0] = '2';
    let x = code;
    for (let i = 0; i < L; i++) {
      const d = x % 3;
      x = (x / 3) | 0;
      a1[i + 1] = d === 0 ? '0' : (d === 1 ? '1' : '2');
      a2[i + 1] = d === 0 ? '0' : (d === 1 ? '2' : '1');
    }
    a1[L + 1] = '2'; a2[L + 1] = '2';
    return [patternPack(a1.join('')), patternPack(a2.join(''))];
  }

  // ---------------- 惰性构建的查表 ----------------
  const TABLE_MAX_LEN = 9;
  const TABLES = {
    ready: false,
    SHAPE1: null, SHAPE2: null, COMBO: null,
    TABLE_B: new Array(SIZE + 1).fill(null),
    TABLE_W: new Array(SIZE + 1).fill(null),
  };
  const CENTER_BONUS = new Float64Array(BOARD_LEN);

  function buildCenterBonus() {
    for (let r = 0; r < SIZE; r++) {
      for (let c = 0; c < SIZE; c++) {
        const pad = REAL_CELLS[r * SIZE + c];
        const d = Math.abs(r - 7) + Math.abs(c - 7);
        CENTER_BONUS[pad] = Math.max(0, 14 - d) * 3;
      }
    }
  }

  function ensureTables() {
    if (TABLES.ready) return;
    TABLES.ready = true;
    buildCenterBonus();

    // 1) 9 格窗口单方向棋型表（2^16 = 65536 个原始窗口编码）
    const SHAPE1 = new Uint8Array(65536);
    const SHAPE2 = new Uint8Array(65536);
    const M1 = ['0', '1', '2', '2'];
    const M2 = ['0', '2', '1', '2'];
    for (let raw = 0; raw < 65536; raw++) {
      const d = raw;
      let s1 = '', s2 = '';
      for (let k = 0; k < 4; k++) {
        const v = (d >> (k * 2)) & 3;
        s1 += M1[v]; s2 += M2[v];
      }
      s1 += '1'; s2 += '1';
      for (let k = 4; k < 8; k++) {
        const v = (d >> (k * 2)) & 3;
        s1 += M1[v]; s2 += M2[v];
      }
      SHAPE1[raw] = classifyWindow(s1);
      SHAPE2[raw] = classifyWindow(s2);
    }
    TABLES.SHAPE1 = SHAPE1;
    TABLES.SHAPE2 = SHAPE2;

    // 2) 四方向组合威胁表（16 位：每个方向 4 bit）
    const COMBO = new Uint8Array(65536);
    for (let a = 0; a <= D_FIVE; a++) {
      for (let b = 0; b <= D_FIVE; b++) {
        for (let c = 0; c <= D_FIVE; c++) {
          for (let d = 0; d <= D_FIVE; d++) {
            let five = 0, open4 = 0, four = 0, open3 = 0, block3 = 0, open2 = 0;
            const arr = [a, b, c, d];
            for (let k = 0; k < 4; k++) {
              const v = arr[k];
              if (v === D_FIVE) five++;
              else if (v === D_OPEN4) open4++;
              else if (v === D_FOUR) four++;
              else if (v === D_OPEN3) open3++;
              else if (v === D_BLOCK3) block3++;
              else if (v === D_OPEN2) open2++;
            }
            let cls = P_NONE;
            if (five) cls = P_FIVE;
            else if (open4) cls = P_OPEN4;
            else if (four >= 2) cls = P_DOUBLE4;
            else if (four >= 1 && open3 >= 1) cls = P_FOUR3;
            else if (open3 >= 2) cls = P_DOUBLE3;
            else if (four >= 1) cls = P_FOUR;
            else if (open3 >= 1) cls = P_OPEN3;
            else if (block3 >= 1) cls = P_BLOCK3;
            else if (open2 >= 1) cls = P_OPEN2;
            COMBO[a | (b << 4) | (c << 8) | (d << 12)] = cls;
          }
        }
      }
    }
    TABLES.COMBO = COMBO;

    // 3) 长度 5~9 的线段评分表（三进制编码）
    for (let L = 5; L <= TABLE_MAX_LEN; L++) {
      const total = pow3[L];
      const tb = new Int32Array(total);
      const tw = new Int32Array(total);
      for (let code = 0; code < total; code++) {
        const pair = packLong(code, L);
        tb[code] = pair[0];
        tw[code] = pair[1];
      }
      TABLES.TABLE_B[L] = tb;
      TABLES.TABLE_W[L] = tw;
    }
  }

  return {
    SIZE, PAD, W, BOARD_LEN, EMPTY, BLACK, WHITE, BORDER,
    MATE, MATE_THRESHOLD, STEPS,
    REAL_CELLS, PAD_TO_COMPACT, NEIGH2,
    CELL_LINE_ID, CELL_LINE_WEIGHT,
    LINES, NUM_LINES, LINE_LEN, pow3,
    D_NONE, D_OPEN2, D_BLOCK3, D_OPEN3, D_FOUR, D_OPEN4, D_FIVE,
    P_NONE, P_OPEN2, P_BLOCK3, P_OPEN3, P_DOUBLE3, P_FOUR, P_FOUR3, P_DOUBLE4, P_OPEN4, P_FIVE,
    IS_FOUR_CLASS, CLASS_ORDER, CENTER_BONUS,
    TABLE_MAX_LEN, TABLES, ensureTables, packLong, patternPack, classifyWindow,
  };
});

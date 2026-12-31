/*
 * 天元五子棋 · 引擎回归测试
 * 运行：node --test tests/
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const T = require('../assets/js/engine-tables.js');
const G = require('../assets/js/engine.js');
const { Engine, findWinLine, compactToCoord } = G;

T.ensureTables();

const SIZE = 15;
const cell = (r, c) => r * SIZE + c;
const coord = (r, c) => compactToCoord(cell(r, c));

function makeBoard(stones) {
  const b = new Uint8Array(SIZE * SIZE);
  for (const s of stones) {
    const [r, c, p] = s;
    b[r * SIZE + c] = p;
  }
  return b;
}

// 远离主战场的零散棋子，用来凑手数而不制造威胁
const FAR_B = [[0, 0, 1], [0, 2, 1], [14, 14, 1], [14, 12, 1]];
const FAR_W = [[0, 0, 2], [0, 2, 2], [14, 14, 2], [14, 12, 2]];
const FAR_W_WIDE = [[0, 0, 2], [0, 1, 2], [14, 14, 2], [14, 13, 2]];

function assertLegalMove(board, res) {
  assert.ok(Number.isInteger(res.move), '应返回整数落点');
  assert.ok(res.move >= 0 && res.move < 225, '落点应在棋盘内');
  assert.equal(board[res.move], 0, '落点必须是空位');
  assert.ok(Number.isFinite(res.timeMs) && res.timeMs >= 0);
}

// ---------------- 基础表 ----------------

test('基础表：72 条线段、长度分布与三进制权重正确', () => {
  assert.equal(T.NUM_LINES, 72);
  let full = 0;
  const lens = new Set();
  for (let i = 0; i < T.NUM_LINES; i++) {
    const len = T.LINE_LEN[i];
    assert.equal(len, T.LINES[i].length);
    assert.ok(len >= 5 && len <= 15, '线段长度应在 5~15 之间');
    lens.add(len);
    if (len === 15) full++;
  }
  assert.equal(full, 32, '15 条横线 + 15 条竖线 + 2 条长斜线');
  assert.equal(lens.size, 11, '应覆盖 5~15 全部长度');

  // 天元所在格应有 4 条线，且权重为 3 的幂
  const center = T.REAL_CELLS[cell(7, 7)];
  const base = center * 4;
  for (let k = 0; k < 4; k++) {
    const lid = T.CELL_LINE_ID[base + k];
    const w = T.CELL_LINE_WEIGHT[base + k];
    assert.ok(lid >= 0 && lid < T.NUM_LINES);
    const pos = Array.prototype.indexOf.call(T.LINES[lid], center);
    assert.ok(pos >= 0);
    assert.equal(w, Math.pow(3, pos));
  }
});

test('基础表：单线评分能识别活三、冲四、活四与五连', () => {
  const pack = (s) => T.patternPack('2' + s + '2');
  const open3 = pack('011100') >> 4;
  const four = pack('211110');
  assert.ok(open3 >= 20000, '活三应有较高分值');
  assert.equal(four & 15, 1, '冲四应恰有一个成五点窗口');
  const open4 = pack('011110');
  assert.equal(open4 & 15, 2, '活四应有两个成五点窗口');
  assert.ok((open4 >> 4) > 300000);
  assert.equal(pack('0111100') >> 4 >= pack('011110') >> 4, true);
  assert.ok(pack('11111') > 4000000);
  // 9 格窗口分类：中心落子后形成活四 / 冲四 / 五连
  assert.equal(T.classifyWindow('001111000'), T.D_OPEN4);
  assert.equal(T.classifyWindow('211110002'), T.D_FOUR);
  assert.equal(T.classifyWindow('011111000'), T.D_FIVE);
});

// ---------------- 增量状态一致性 ----------------

test('增量更新与全量重建完全一致，回退后恢复空盘', () => {
  let seed = 0x13579bdf;
  const rnd = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const e = new Engine({ ttBits: 14 });
  const fresh = new Engine({ ttBits: 14 });

  for (let round = 0; round < 12; round++) {
    const b = new Uint8Array(225);
    e.loadBoard(b, 1);
    const placed = [];
    const count = 12 + Math.floor(rnd() * 40);
    let player = 1;
    for (let i = 0; i < count; i++) {
      let ci;
      do { ci = Math.floor(rnd() * 225); } while (b[ci]);
      const pad = T.REAL_CELLS[ci];
      e.make(pad, player, i);
      b[ci] = player;
      placed.push([pad, player]);
      player = 3 - player;

      fresh.loadBoard(b, player);
      assert.equal(e.hashLo, fresh.hashLo, 'hashLo 应一致');
      assert.equal(e.hashHi, fresh.hashHi, 'hashHi 应一致');
      assert.equal(e.totalScoreB, fresh.totalScoreB);
      assert.equal(e.totalScoreW, fresh.totalScoreW);
      assert.equal(e.totalFoursB, fresh.totalFoursB);
      assert.equal(e.totalFoursW, fresh.totalFoursW);
      assert.equal(e.moveCount, fresh.moveCount);
      for (let lid = 0; lid < T.NUM_LINES; lid++) {
        assert.equal(e.lineCode[lid], fresh.lineCode[lid]);
        assert.equal(e.linePackedB[lid], fresh.linePackedB[lid]);
        assert.equal(e.linePackedW[lid], fresh.linePackedW[lid]);
      }
      assert.deepEqual(Array.from(e.neigh), Array.from(fresh.neigh));
    }
    for (let i = placed.length - 1; i >= 0; i--) {
      e.unmake(placed[i][0], placed[i][1], i);
    }
    assert.equal(e.hashLo, 0);
    assert.equal(e.hashHi, 0);
    assert.equal(e.totalScoreB, 0);
    assert.equal(e.totalScoreW, 0);
    assert.equal(e.totalFoursB, 0);
    assert.equal(e.totalFoursW, 0);
    assert.equal(e.moveCount, 0);
    for (let ci = 0; ci < 225; ci++) assert.equal(e.board[T.REAL_CELLS[ci]], 0);
  }
});

// ---------------- 规则与基本着法 ----------------

test('空盘：黑方首手落天元，空盘不触发 VCF', () => {
  const e = new Engine({ ttBits: 14 });
  const b = makeBoard([]);
  const res = e.search(b, 1, { timeMs: 200, maxDepth: 8, useVCF: true });
  assert.equal(res.move, cell(7, 7));
  assert.equal(res.source, 'opening');
  assert.equal(coord(7, 7), 'H8');
});

test('满盘无五连：判和并返回 -1', () => {
  // 经验证的满盘和棋图案：任意方向最长连子都不超过 2
  const shift = [0, 1, 1, 0];
  const b = new Uint8Array(225);
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      const v = ((Math.floor((c + shift[r % 4] * 2) / 2) + Math.floor(r / 2)) % 2) + 1;
      b[r * SIZE + c] = v;
    }
  }
  for (let i = 0; i < 225; i++) assert.ok(findWinLine(b, i, b[i]).length === 0, '图案本身不应含五连');

  const e = new Engine({ ttBits: 14 });
  const res = e.search(b, 2, { timeMs: 200, maxDepth: 8, useVCF: true });
  assert.equal(res.move, -1);
  assert.equal(res.source, 'draw');
});

test('立即取胜：己方冲四时直接补成五', () => {
  // 黑：H8 I8 J8 K8，右侧 L8 被白封堵，左侧 G8 成五
  const b = makeBoard([[7, 7, 1], [7, 8, 1], [7, 9, 1], [7, 10, 1], [7, 11, 2]].concat(FAR_W.slice(1)));
  const e = new Engine({ ttBits: 14 });
  const res = e.search(b, 1, { timeMs: 300, maxDepth: 8, useVCF: true });
  assert.equal(res.move, cell(7, 6));
  assert.equal(res.source, 'win');
  assert.ok(res.score >= T.MATE_THRESHOLD - 10);
});

test('必挡冲四：对方唯一成五点必须封堵（即便己方另有活三）', () => {
  // 白：I8 J8 K8 L8，M8 已被黑封，唯一成五点 H8
  // 黑：G4 H4 I4 另有一条活三，但轮黑只能先堵 H8
  const b = makeBoard([
    [7, 8, 2], [7, 9, 2], [7, 10, 2], [7, 11, 2], [7, 12, 1],
    [3, 6, 1], [3, 7, 1], [3, 8, 1],
    [0, 0, 2], [14, 14, 2],
  ]);
  const e = new Engine({ ttBits: 14 });
  const res = e.search(b, 1, { timeMs: 300, maxDepth: 8, useVCF: true });
  assert.equal(res.move, cell(7, 7));
  assert.equal(res.source, 'forced');
});

test('双成五点无解：对方活四时如实返回必败', () => {
  // 白：I8 J8 K8 L8，两端 H8、M8 均空
  const b = makeBoard([[7, 8, 2], [7, 9, 2], [7, 10, 2], [7, 11, 2], [3, 6, 1], [3, 7, 1], [3, 8, 1]].concat(FAR_W));
  const e = new Engine({ ttBits: 14 });
  const res = e.search(b, 1, { timeMs: 300, maxDepth: 8, useVCF: true });
  assert.ok(res.move === cell(7, 7) || res.move === cell(7, 12));
  assert.equal(res.source, 'lost');
  assert.ok(res.score <= -(T.MATE_THRESHOLD - 10));
});

test('双三突点：己方走出双活三抢先手，对方必须抢占同一点', () => {
  // 黑：H9 J9 I8 I10，中央 I9 是双三要点
  const stones = [[8, 7, 1], [8, 9, 1], [7, 8, 1], [9, 8, 1]].concat(FAR_W_WIDE);
  const e = new Engine({ ttBits: 14 });
  const b = makeBoard(stones);

  const attack = e.search(b, 1, { timeMs: 900, maxDepth: 12, useVCF: true, rootWidth: 24, widthScale: 1, vcfMaxPlies: 11 });
  assertLegalMove(b, attack);
  assert.equal(attack.move, cell(8, 8), '黑方应抢占双三要点 I9');
  assert.ok(attack.score >= T.MATE_THRESHOLD, '双三先手应被评估为必胜');

  const defend = e.search(b, 2, { timeMs: 900, maxDepth: 12, useVCF: true, rootWidth: 24, widthScale: 1, vcfMaxPlies: 11 });
  assertLegalMove(b, defend);
  assert.equal(defend.move, cell(8, 8), '白方应抢先在 I9 防守');
});

test('活三防守：对方活三时必须封堵或制造更强先手', () => {
  // 白：H8 I8 J8 活三；黑只有零散子，无法制造冲四，只能堵 G8 或 K8
  const b = makeBoard([[7, 7, 2], [7, 8, 2], [7, 9, 2], [6, 5, 1], [9, 5, 1], [4, 4, 1], [10, 10, 1]]);
  const e = new Engine({ ttBits: 14 });
  const res = e.search(b, 1, { timeMs: 700, maxDepth: 10, useVCF: true, rootWidth: 22, widthScale: 0.92, vcfMaxPlies: 9 });
  assertLegalMove(b, res);
  assert.ok(res.move === cell(7, 6) || res.move === cell(7, 10),
    '应封堵白方活三两端之一，实际：' + compactToCoord(res.move));
});

// ---------------- VCF 算杀 ----------------

test('VCF：四三胜（连续冲四）能直接算出杀棋', () => {
  // 黑：F6 G7 H8（斜线三子，E5 已被白封）+ H9 J9（横线跳二）
  // 黑落 I9 同时形成斜线冲四（J10 成五）与横线活三
  const stones = [
    [5, 5, 1], [6, 6, 1], [7, 7, 1], [8, 7, 1], [8, 9, 1],
    [4, 4, 2], [0, 0, 2], [14, 14, 2], [0, 14, 2],
  ];
  const b = makeBoard(stones);
  const e = new Engine({ ttBits: 16 });
  const res = e.search(b, 1, { timeMs: 800, maxDepth: 12, useVCF: true, rootWidth: 24, widthScale: 1, vcfMaxPlies: 11 });
  assertLegalMove(b, res);
  assert.equal(res.move, cell(8, 8), '应落 I9 发动四三胜');
  assert.equal(res.source, 'vcf');
  assert.ok(Array.isArray(res.vcfPath) && res.vcfPath.length >= 3);
  assert.equal(res.vcfPath[0], cell(8, 8));
  // 算杀路径上的点必须都在初始棋盘上为空，且首尾有致胜落点
  for (const p of res.vcfPath) assert.equal(b[p], 0);
  assert.ok(res.score >= T.MATE - 100);
});

test('VCF：双四胜能直接算出杀棋', () => {
  // 斜线 F6 G7 H8 + 横线 H9 J9 K9，I9 同时形成两个冲四
  const stones = [
    [5, 5, 1], [6, 6, 1], [7, 7, 1], [8, 7, 1], [8, 9, 1], [8, 10, 1],
    [4, 4, 2], [8, 11, 2], [0, 0, 2], [14, 14, 2],
  ];
  const b = makeBoard(stones);
  const e = new Engine({ ttBits: 16 });
  const res = e.search(b, 1, { timeMs: 800, maxDepth: 12, useVCF: true, rootWidth: 24, widthScale: 1, vcfMaxPlies: 11 });
  assertLegalMove(b, res);
  assert.equal(res.move, cell(8, 8), '应落 I9 形成双四');
  assert.equal(res.source, 'vcf');
  assert.ok(res.score >= T.MATE - 100);
});

// ---------------- 性能、限时与健壮性 ----------------

test('限时：中盘搜索遵守时限并返回合法结果', () => {
  // 取自实战的 7 手开局，白方走
  const b = makeBoard([
    [7, 7, 1], [6, 7, 2], [6, 6, 1], [8, 8, 2], [8, 6, 1], [8, 7, 2], [5, 6, 1],
  ]);
  const e = new Engine({ ttBits: 16 });
  const budget = 400;
  const t0 = Date.now();
  const res = e.search(b, 2, {
    timeMs: budget, maxDepth: 16, useVCF: true, rootWidth: 26, widthScale: 1, vcfMaxPlies: 17,
  });
  const wall = Date.now() - t0;
  assertLegalMove(b, res);
  assert.ok(wall < budget + 1500, '搜索应在时限附近结束，实际耗时 ' + wall + 'ms');
  assert.ok(res.depth >= 2, '至少应完成 2 层迭代加深，实际 ' + res.depth);
  assert.ok(res.source === 'search' || res.source === 'vcf' || res.source === 'forced' || res.source === 'win');
  assert.ok(res.nodes > 0 || res.source === 'vcf');
});

test('健壮性：极短时限与高深度上限也不会崩溃', () => {
  const b = makeBoard([
    [7, 7, 1], [7, 8, 2], [8, 8, 1], [6, 6, 2], [8, 7, 1], [9, 9, 2],
  ]);
  const e = new Engine({ ttBits: 14 });
  for (const timeMs of [1, 10, 40]) {
    const res = e.search(b, 1, { timeMs, maxDepth: 24, useVCF: true, rootWidth: 26, widthScale: 1, vcfMaxPlies: 17 });
    assertLegalMove(b, res);
  }
  // 同一局面上重复搜索，结果应保持合法（置换表在每次搜索前被重置）
  const r1 = e.search(b, 1, { timeMs: 120, maxDepth: 4, useVCF: false, rootWidth: 16, widthScale: 0.8 });
  const r2 = e.search(b, 1, { timeMs: 120, maxDepth: 4, useVCF: false, rootWidth: 16, widthScale: 0.8 });
  assertLegalMove(b, r1);
  assertLegalMove(b, r2);
});

test('进度回调：迭代加深会汇报深度、节点与用时', () => {
  const b = makeBoard([[7, 7, 1], [7, 8, 2], [8, 8, 1], [6, 6, 2], [8, 7, 1]]);
  const seen = [];
  const e = new Engine({ ttBits: 14 });
  e.search(b, 2, {
    timeMs: 600, maxDepth: 6, useVCF: false, rootWidth: 18, widthScale: 0.9,
    onProgress: (p) => seen.push(p),
  });
  assert.ok(seen.length >= 1, '应至少完成一次迭代并触发回调');
  for (const p of seen) {
    assert.ok(p.depth >= 2);
    assert.ok(p.nodes > 0);
    assert.ok(Number.isFinite(p.timeMs) && p.timeMs >= 0);
  }
});

// ---------------- 连珠检测与 Worker 协议 ----------------

test('连珠检测：横、竖、斜与长连均正确', () => {
  const b = new Uint8Array(225);
  // 横向 5 连（G8..K8）
  for (let c = 6; c <= 10; c++) b[cell(7, c)] = 1;
  assert.equal(findWinLine(b, cell(7, 8), 1).length, 5);
  assert.equal(findWinLine(b, cell(7, 7), 1).length, 5);
  assert.equal(findWinLine(b, cell(7, 6), 1).length, 5);
  assert.equal(findWinLine(b, cell(7, 10), 1).length, 5);
  assert.equal(findWinLine(b, cell(7, 3), 1).length, 0);
  // 贴着五连旁边落子会连成六连（长连同样算胜）
  assert.equal(findWinLine(b, cell(7, 5), 1).length, 6);

  // 竖向 6 连（长连）
  for (let r = 2; r <= 7; r++) b[cell(r, 3)] = 2;
  assert.equal(findWinLine(b, cell(5, 3), 2).length, 6);

  // 斜向 5 连
  for (let k = 0; k < 5; k++) b[cell(9 + k, 1 + k)] = 1;
  assert.equal(findWinLine(b, cell(11, 3), 1).length, 5);

  // 反斜 5 连
  for (let k = 0; k < 5; k++) b[cell(1 + k, 13 - k)] = 2;
  assert.equal(findWinLine(b, cell(3, 11), 2).length, 5);

  // 白棋落在黑棋连线上不构成白方胜利
  b[cell(7, 12)] = 2;
  assert.equal(findWinLine(b, cell(7, 12), 2).length, 0);
});

test('Worker 脚本：预热后能正确响应 search 消息', () => {
  const workerSrc = fs.readFileSync(path.join(__dirname, '..', 'assets', 'js', 'worker.js'), 'utf8');
  const posted = [];
  const sandbox = {
    GomokuTables: T,
    GomokuEngine: G,
    importScripts: () => {},
    self: { onmessage: null, postMessage: (m) => posted.push(m) },
    performance,
    setTimeout,
    clearTimeout,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(workerSrc, sandbox, { filename: 'worker.js' });

  assert.equal(posted[0] && posted[0].type, 'ready', 'Worker 启动后应发送 ready');

  const board = Array.from(makeBoard([[7, 7, 1], [7, 8, 2], [8, 8, 1]]));
  sandbox.self.onmessage({
    data: {
      type: 'search', id: 7, kind: 'search', board, player: 2,
      timeMs: 80, maxDepth: 2, useVCF: false, rootWidth: 14, widthScale: 0.6, vcfMaxPlies: 5,
    },
  });
  const result = posted.find((m) => m.type === 'result' && m.id === 7);
  assert.ok(result, '应回复 result 消息');
  assert.equal(result.kind, 'search');
  assert.ok(Number.isInteger(result.result.move) && board[result.result.move] === 0 && result.result.move >= 0);

  // 非法输入不应抛异常，只忽略
  assert.doesNotThrow(() => sandbox.self.onmessage({ data: { type: 'noop' } }));
  assert.doesNotThrow(() => sandbox.self.onmessage({}));
});

/*
 * 天元五子棋 · 棋盘绘制
 * 负责：木纹棋盘、棋子精灵、落子动画、最后一手标记、五连高亮与推荐落点。
 */
(function (root) {
  'use strict';

  const SIZE = 15;
  const STARS = [[3, 3], [3, 11], [11, 3], [11, 11], [7, 7]];
  const TAU = Math.PI * 2;

  function seeded(seed) {
    let s = seed >>> 0;
    return function () {
      s = (s + 0x6D2B79F5) >>> 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function easeOutBack(t) {
    const c1 = 1.70158, c3 = c1 + 1;
    const p = t - 1;
    return 1 + c3 * p * p * p + c1 * p * p;
  }

  function paintWood(c, S) {
    const bg = c.createLinearGradient(0, 0, S, S);
    bg.addColorStop(0, '#e8bc76');
    bg.addColorStop(0.42, '#dca760');
    bg.addColorStop(1, '#c68c48');
    c.fillStyle = bg;
    c.fillRect(0, 0, S, S);

    const glow = c.createRadialGradient(S * 0.22, S * 0.12, 0, S * 0.22, S * 0.12, S * 0.95);
    glow.addColorStop(0, 'rgba(255, 243, 210, 0.34)');
    glow.addColorStop(0.55, 'rgba(255, 232, 184, 0.08)');
    glow.addColorStop(1, 'rgba(255, 232, 184, 0)');
    c.fillStyle = glow;
    c.fillRect(0, 0, S, S);

    const rnd = seeded(20240917);
    // 横向木纹：细长、略带起伏的深浅线条
    for (let i = 0; i < 58; i++) {
      const y0 = rnd() * (S + 80) - 40;
      const amp = 2 + rnd() * S * 0.018;
      const freq = (0.6 + rnd() * 1.8) / S * 5.2;
      const phase = rnd() * TAU;
      const light = rnd() < 0.28;
      const alpha = light ? 0.03 + rnd() * 0.055 : 0.025 + rnd() * 0.075;
      c.beginPath();
      for (let x = -12; x <= S + 12; x += S / 26) {
        const y = y0 + Math.sin(x * freq + phase) * amp + Math.sin(x * freq * 2.6 + phase * 1.4) * amp * 0.3;
        if (x === -12) c.moveTo(x, y); else c.lineTo(x, y);
      }
      c.strokeStyle = light ? 'rgba(255, 236, 194, ' + alpha + ')' : 'rgba(94, 52, 18, ' + alpha + ')';
      c.lineWidth = 0.5 + rnd() * Math.max(1, S * 0.0032);
      c.stroke();
    }
    // 淡淡的山水纹 / 年轮弧线
    for (let k = 0; k < 3; k++) {
      const cx = rnd() * S, cy = rnd() * S;
      for (let j = 0; j < 3; j++) {
        c.beginPath();
        c.ellipse(cx, cy, S * (0.12 + rnd() * 0.24), S * (0.025 + rnd() * 0.07), -0.22 + rnd() * 0.44, 0, TAU);
        c.strokeStyle = 'rgba(92, 50, 17, ' + (0.03 + rnd() * 0.025) + ')';
        c.lineWidth = 1 + rnd() * 2;
        c.stroke();
      }
    }
    // 木孔与细微高光噪点
    const speckles = Math.round(S * S / 780);
    for (let i = 0; i < speckles; i++) {
      const x = rnd() * S, y = rnd() * S, r = 0.25 + rnd() * 1.05;
      c.fillStyle = rnd() < 0.55 ? 'rgba(80, 44, 14, 0.075)' : 'rgba(255, 240, 204, 0.06)';
      c.beginPath();
      c.arc(x, y, r, 0, TAU);
      c.fill();
    }
    // 四周压暗与底部投影感
    const edge = c.createRadialGradient(S * 0.5, S * 0.46, S * 0.28, S * 0.5, S * 0.5, S * 0.78);
    edge.addColorStop(0, 'rgba(78, 40, 8, 0)');
    edge.addColorStop(0.78, 'rgba(78, 40, 8, 0.05)');
    edge.addColorStop(1, 'rgba(66, 32, 5, 0.24)');
    c.fillStyle = edge;
    c.fillRect(0, 0, S, S);
  }

  function paintGrid(c, S, margin, gap) {
    const end = margin + gap * 14;
    const lineColor = 'rgba(58, 34, 12, 0.66)';
    c.lineCap = 'round';
    for (let i = 0; i < SIZE; i++) {
      const outer = i === 0 || i === SIZE - 1;
      c.strokeStyle = outer ? 'rgba(50, 28, 9, 0.82)' : lineColor;
      c.lineWidth = outer ? Math.max(1.4, S * 0.0024) : Math.max(0.9, S * 0.00155);
      const p = margin + i * gap;
      c.beginPath(); c.moveTo(margin, p); c.lineTo(end, p); c.stroke();
      c.beginPath(); c.moveTo(p, margin); c.lineTo(p, end); c.stroke();
    }
    // 星位
    for (let i = 0; i < STARS.length; i++) {
      const r = STARS[i][0], col = STARS[i][1];
      const x = margin + col * gap, y = margin + r * gap;
      c.beginPath();
      c.arc(x, y, gap * (r === 7 && col === 7 ? 0.105 : 0.09), 0, TAU);
      c.fillStyle = 'rgba(46, 25, 8, 0.86)';
      c.fill();
    }
    // 坐标标识
    c.fillStyle = 'rgba(68, 38, 13, 0.66)';
    c.font = '600 ' + Math.max(9, Math.round(S * 0.0195)) + 'px Georgia, "Times New Roman", serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    for (let i = 0; i < SIZE; i++) {
      c.fillText(String.fromCharCode(65 + i), margin + i * gap, margin * 0.46);
      c.fillText(String(i + 1), margin * 0.43, margin + i * gap + 0.5);
    }
  }

  function makeStoneSprite(isBlack, radius, dpr) {
    const pad = Math.ceil(radius * 0.8);
    const size = Math.ceil(radius * 2 + pad * 2);
    const can = document.createElement('canvas');
    can.width = Math.max(1, Math.round(size * dpr));
    can.height = Math.max(1, Math.round(size * dpr));
    const c = can.getContext('2d');
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    const cx = size / 2, cy = size / 2;

    // 投影
    c.save();
    c.shadowColor = 'rgba(26, 13, 4, 0.58)';
    c.shadowBlur = radius * 0.42;
    c.shadowOffsetX = radius * 0.1;
    c.shadowOffsetY = radius * 0.22;
    c.fillStyle = isBlack ? '#101112' : '#d9cfbd';
    c.beginPath(); c.arc(cx, cy, radius, 0, TAU); c.fill();
    c.restore();

    // 棋子主体：左上高光，右下暗部
    const g = c.createRadialGradient(cx - radius * 0.36, cy - radius * 0.4, radius * 0.05, cx, cy, radius * 1.04);
    if (isBlack) {
      g.addColorStop(0, '#9aa2a7');
      g.addColorStop(0.17, '#5d6367');
      g.addColorStop(0.45, '#272a2d');
      g.addColorStop(0.8, '#0d0e0f');
      g.addColorStop(1, '#040505');
    } else {
      g.addColorStop(0, '#ffffff');
      g.addColorStop(0.28, '#fcf8ef');
      g.addColorStop(0.62, '#eae1d0');
      g.addColorStop(0.9, '#cbbda5');
      g.addColorStop(1, '#ad9e84');
    }
    c.beginPath(); c.arc(cx, cy, radius, 0, TAU); c.fillStyle = g; c.fill();

    // 边缘：黑子留一圈冷光，白子有温润的暗边
    c.lineWidth = Math.max(0.6, radius * 0.028);
    c.strokeStyle = isBlack ? 'rgba(255, 255, 255, 0.11)' : 'rgba(95, 74, 44, 0.46)';
    c.beginPath(); c.arc(cx, cy, radius - c.lineWidth * 0.5, 0, TAU); c.stroke();

    // 底部内阴影
    c.save();
    c.beginPath(); c.arc(cx, cy, radius * 0.94, 0.08 * Math.PI, 0.92 * Math.PI);
    c.strokeStyle = isBlack ? 'rgba(0, 0, 0, 0.48)' : 'rgba(104, 85, 55, 0.2)';
    c.lineWidth = radius * 0.1;
    c.stroke();
    c.restore();

    // 左上高光斑
    c.save();
    c.translate(cx - radius * 0.34, cy - radius * 0.4);
    c.rotate(-0.62);
    const hg = c.createRadialGradient(0, 0, 0, 0, 0, radius * 0.42);
    hg.addColorStop(0, isBlack ? 'rgba(255,255,255,0.5)' : 'rgba(255,255,255,0.98)');
    hg.addColorStop(0.48, isBlack ? 'rgba(255,255,255,0.14)' : 'rgba(255,255,255,0.4)');
    hg.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = hg;
    c.beginPath(); c.ellipse(0, 0, radius * 0.4, radius * 0.21, 0, 0, TAU); c.fill();
    c.restore();

    return { canvas: can, size: size };
  }

  function create(canvas, getState) {
    const ctx = canvas.getContext('2d');
    const v = { S: 0, scale: 1, margin: 0, gap: 0, radius: 0, cache: null, black: null, white: null };
    let raf = 0;

    function rebuild() {
      const rect = canvas.getBoundingClientRect();
      const S = rect.width;
      if (!S || S < 10) return;
      const dpr = Math.max(1, Math.min(root.devicePixelRatio || 1, 2.5));
      const px = Math.max(1, Math.round(S * dpr));
      if (v.S === S && canvas.width === px && v.cache) return;
      v.S = S;
      v.scale = px / S;
      v.margin = S * 0.079;
      v.gap = (S - v.margin * 2) / 14;
      v.radius = v.gap * 0.435;
      canvas.width = px;
      canvas.height = px;

      const cache = document.createElement('canvas');
      cache.width = px; cache.height = px;
      const cc = cache.getContext('2d');
      cc.setTransform(v.scale, 0, 0, v.scale, 0, 0);
      paintWood(cc, S);
      paintGrid(cc, S, v.margin, v.gap);
      v.cache = cache;
      v.black = makeStoneSprite(true, v.radius, v.scale);
      v.white = makeStoneSprite(false, v.radius, v.scale);
      requestRender();
    }

    function drawSprite(sprite, x, y, scale, alpha) {
      const size = sprite.size * scale;
      ctx.globalAlpha = alpha;
      ctx.drawImage(sprite.canvas, x - size / 2, y - size / 2, size, size);
      ctx.globalAlpha = 1;
    }

    function centerOf(cell) {
      const r = Math.floor(cell / SIZE), c = cell % SIZE;
      return { x: v.margin + c * v.gap, y: v.margin + r * v.gap };
    }

    function render(now) {
      const s = getState();
      if (!v.cache || !v.S) return;
      let animating = false;
      const S = v.S, gap = v.gap, radius = v.radius;

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(v.cache, 0, 0);
      ctx.setTransform(v.scale, 0, 0, v.scale, 0, 0);

      // 五连高亮：先画一条柔光连接线，再画棋子
      const hasWin = s.winLine && s.winLine.length >= 2;
      let pulse = 0.85;
      if (hasWin) {
        const wt = s.winAt ? (now - s.winAt) / 1000 : 10;
        pulse = 0.72 + 0.28 * Math.sin(wt * 4.2);
        if (wt < 4.6) animating = true;
        const a = centerOf(s.winLine[0]), b = centerOf(s.winLine[s.winLine.length - 1]);
        ctx.save();
        ctx.lineCap = 'round';
        ctx.strokeStyle = 'rgba(255, 206, 112, ' + (0.24 + pulse * 0.12) + ')';
        ctx.lineWidth = gap * 0.52;
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
        ctx.strokeStyle = 'rgba(255, 239, 198, ' + (0.42 + pulse * 0.3) + ')';
        ctx.lineWidth = Math.max(2, gap * 0.1);
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
        ctx.restore();
      }

      // 棋子按落子顺序绘制，后落者在上
      const moves = s.moves || [];
      const drop = s.lastDrop;
      for (let i = 0; i < moves.length; i++) {
        const m = moves[i];
        const p = centerOf(m.cell);
        let scale = 1, alpha = 1;
        if (drop && i === moves.length - 1 && drop.cell === m.cell) {
          const dt = (now - drop.start) / 240;
          if (dt < 1) {
            animating = true;
            const q = Math.max(0, dt);
            scale = 0.7 + 0.3 * easeOutBack(q);
            alpha = Math.min(1, 0.35 + q * 1.6);
          }
        }
        drawSprite(m.player === 1 ? v.black : v.white, p.x, p.y, scale, alpha);
      }

      // 键盘光标
      if (s.keyboardCursor && document.activeElement === canvas && s.phase === 'player' &&
          s.cursorCell >= 0) {
        const p = centerOf(s.cursorCell);
        ctx.save();
        ctx.strokeStyle = 'rgba(255, 240, 206, 0.92)';
        ctx.lineWidth = Math.max(1.6, gap * 0.055);
        ctx.shadowColor = 'rgba(40, 20, 4, 0.55)';
        ctx.shadowBlur = 4;
        ctx.beginPath(); ctx.arc(p.x, p.y, radius * 1.0, 0, TAU); ctx.stroke();
        ctx.restore();
      }

      // 悬停预落子
      if (s.hoverCell >= 0 && s.phase === 'player' && !s.board[s.hoverCell]) {
        const p = centerOf(s.hoverCell);
        drawSprite(s.playerSide === 1 ? v.black : v.white, p.x, p.y, 1, 0.42);
      }

      // 最后一手标记
      if (moves.length) {
        const last = moves[moves.length - 1];
        const p = centerOf(last.cell);
        ctx.save();
        ctx.fillStyle = last.player === 1 ? '#f3c674' : '#d24c35';
        ctx.shadowColor = last.player === 1 ? 'rgba(0,0,0,0.55)' : 'rgba(80, 15, 5, 0.4)';
        ctx.shadowBlur = 3;
        ctx.beginPath(); ctx.arc(p.x, p.y, gap * 0.105, 0, TAU); ctx.fill();
        ctx.restore();
      }

      // 五连棋子光环
      if (hasWin) {
        ctx.save();
        ctx.strokeStyle = 'rgba(255, 222, 148, ' + (0.55 + pulse * 0.4) + ')';
        ctx.lineWidth = Math.max(1.8, gap * 0.07);
        ctx.shadowColor = 'rgba(255, 196, 92, ' + (0.55 + pulse * 0.4) + ')';
        ctx.shadowBlur = gap * 0.34;
        for (let i = 0; i < s.winLine.length; i++) {
          const p = centerOf(s.winLine[i]);
          ctx.beginPath(); ctx.arc(p.x, p.y, radius * 1.04, 0, TAU); ctx.stroke();
        }
        ctx.restore();
      }

      // 推荐落点
      if (s.hintCell >= 0 && s.phase === 'player' && !s.board[s.hintCell]) {
        if (now > s.hintUntil) {
          s.hintCell = -1;
          s.hintUntil = 0;
          s.hintStart = 0;
        } else {
          animating = true;
          const p = centerOf(s.hintCell);
          const t = s.hintStart ? (now - s.hintStart) / 1000 : 0;
          const hp = 0.78 + 0.22 * Math.sin(t * 5.4);
          ctx.save();
          ctx.translate(p.x, p.y);
          const glow = ctx.createRadialGradient(0, 0, radius * 0.2, 0, 0, radius * 1.75);
          glow.addColorStop(0, 'rgba(255, 224, 154, ' + (0.26 * hp) + ')');
          glow.addColorStop(1, 'rgba(255, 224, 154, 0)');
          ctx.fillStyle = glow;
          ctx.beginPath(); ctx.arc(0, 0, radius * 1.75, 0, TAU); ctx.fill();
          ctx.rotate(t * 0.7);
          ctx.strokeStyle = 'rgba(255, 234, 188, ' + (0.72 + 0.28 * hp) + ')';
          ctx.lineWidth = Math.max(1.8, gap * 0.07);
          ctx.lineCap = 'round';
          ctx.setLineDash([gap * 0.3, gap * 0.21]);
          ctx.shadowColor = 'rgba(65, 32, 5, 0.5)';
          ctx.shadowBlur = 4;
          ctx.beginPath(); ctx.arc(0, 0, radius * 1.24, 0, TAU); ctx.stroke();
          ctx.setLineDash([]);
          ctx.rotate(-t * 0.7);
          const d = gap * 0.17;
          ctx.fillStyle = 'rgba(255, 238, 196, 0.96)';
          ctx.beginPath();
          ctx.moveTo(0, -d); ctx.lineTo(d * 0.72, 0); ctx.lineTo(0, d); ctx.lineTo(-d * 0.72, 0);
          ctx.closePath(); ctx.fill();
          ctx.restore();
        }
      }

      if (animating) {
        if (!raf) raf = root.requestAnimationFrame(frame);
      }
    }

    function frame(now) {
      raf = 0;
      render(now);
    }

    function requestRender() {
      if (!raf) raf = root.requestAnimationFrame(frame);
    }

    function cellFromPoint(clientX, clientY) {
      if (!v.S) return -1;
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return -1;
      const x = (clientX - rect.left) * (v.S / rect.width);
      const y = (clientY - rect.top) * (v.S / rect.height);
      const c = Math.round((x - v.margin) / v.gap);
      const r = Math.round((y - v.margin) / v.gap);
      if (r < 0 || r >= SIZE || c < 0 || c >= SIZE) return -1;
      const cx = v.margin + c * v.gap, cy = v.margin + r * v.gap;
      // 触屏给出略宽松的命中范围，同时避免误落到相邻交叉点
      if (Math.hypot(x - cx, y - cy) > v.gap * 0.96) return -1;
      return r * SIZE + c;
    }

    function resize() {
      rebuild();
      requestRender();
    }

    if (root.ResizeObserver) {
      const ro = new ResizeObserver(resize);
      if (canvas.parentElement) ro.observe(canvas.parentElement);
    }
    root.addEventListener('resize', resize);
    resize();

    return { resize: resize, requestRender: requestRender, cellFromPoint: cellFromPoint };
  }

  root.GomokuBoardView = { create: create };
})(window);

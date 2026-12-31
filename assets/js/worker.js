/*
 * 天元五子棋 · AI Worker
 * 将搜索放在独立线程，保证棋盘与界面始终流畅。
 */
importScripts('engine-tables.js', 'engine.js');

(function () {
  'use strict';
  let engine = null;
  // 预先构建棋型表与置换表，避免首次搜索（或取消后重建 Worker）时额外等待
  try { engine = new GomokuEngine.Engine({ ttBits: 19 }); } catch (err) { engine = null; }

  self.onmessage = function (event) {
    const msg = event.data || {};
    if (msg.type !== 'search' && msg.type !== 'hint') return;
    try {
      if (!engine) engine = new GomokuEngine.Engine({ ttBits: 19 });
      const result = engine.search(msg.board, msg.player, {
        timeMs: msg.timeMs,
        maxDepth: msg.maxDepth,
        useVCF: msg.useVCF,
        rootWidth: msg.rootWidth,
        widthScale: msg.widthScale,
        vcfMaxPlies: msg.vcfMaxPlies,
        onProgress: function (progress) {
          self.postMessage({ type: 'progress', id: msg.id, kind: msg.kind, progress: progress });
        },
      });
      self.postMessage({ type: 'result', id: msg.id, kind: msg.kind, result: result });
    } catch (err) {
      self.postMessage({ type: 'error', id: msg.id, kind: msg.kind, message: String((err && err.message) || err) });
    }
  };

  self.postMessage({ type: 'ready' });
})();

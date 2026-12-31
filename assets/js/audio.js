/*
 * 天元五子棋 · 音效
 * 使用 Web Audio API 实时合成木质落子声与胜负提示音，不依赖任何音频文件。
 */
(function (root) {
  'use strict';

  function create() {
    let ctx = null;
    let noiseBuf = null;
    let muted = false;

    function ensure() {
      if (muted) return null;
      try {
        const AC = root.AudioContext || root.webkitAudioContext;
        if (!AC) return null;
        if (!ctx) ctx = new AC();
        if (ctx.state === 'suspended') { const p = ctx.resume(); if (p && p.catch) p.catch(function () {}); }
        return ctx;
      } catch (e) {
        return null;
      }
    }

    function makeNoise(c) {
      if (noiseBuf) return noiseBuf;
      const len = Math.floor(c.sampleRate * 0.06);
      noiseBuf = c.createBuffer(1, len, c.sampleRate);
      const data = noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) {
        const env = Math.pow(1 - i / len, 2.6);
        data[i] = (Math.random() * 2 - 1) * env;
      }
      return noiseBuf;
    }

    function tone(freq, at, dur, type, vol, endFreq) {
      const c = ensure();
      if (!c) return;
      const o = c.createOscillator();
      const g = c.createGain();
      o.type = type || 'sine';
      o.frequency.setValueAtTime(freq, at);
      if (endFreq) o.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), at + dur);
      g.gain.setValueAtTime(0.0001, at);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol || 0.1), at + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
      o.connect(g); g.connect(c.destination);
      o.start(at); o.stop(at + dur + 0.03);
    }

    function noise(at, dur, vol, band, q) {
      const c = ensure();
      if (!c) return;
      const src = c.createBufferSource();
      src.buffer = makeNoise(c);
      const f = c.createBiquadFilter();
      f.type = 'bandpass'; f.frequency.value = band || 1400; f.Q.value = q || 0.9;
      const g = c.createGain();
      g.gain.setValueAtTime(vol || 0.08, at);
      g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
      src.connect(f); f.connect(g); g.connect(c.destination);
      src.start(at); src.stop(at + dur + 0.02);
    }

    return {
      unlock: function () { ensure(); },
      setMuted: function (v) { muted = !!v; },
      isMuted: function () { return muted; },
      stone: function (player, isAI) {
        const c = ensure();
        if (!c) return;
        const t = c.currentTime + 0.005;
        const base = player === 1 ? 640 : 730;
        const level = isAI ? 0.09 : 0.13;
        tone(base, t, 0.085, 'triangle', level, base * 0.34);
        tone(base * 1.5, t, 0.03, 'sine', level * 0.35, base * 0.8);
        noise(t, 0.05, isAI ? 0.055 : 0.075, player === 1 ? 1500 : 1800, 0.8);
      },
      undo: function () {
        const c = ensure();
        if (!c) return;
        const t = c.currentTime + 0.005;
        tone(520, t, 0.09, 'triangle', 0.06, 310);
      },
      hint: function () {
        const c = ensure();
        if (!c) return;
        const t = c.currentTime + 0.005;
        tone(880, t, 0.16, 'sine', 0.055);
        tone(1318.5, t + 0.07, 0.22, 'sine', 0.045);
      },
      select: function () {
        const c = ensure();
        if (!c) return;
        const t = c.currentTime + 0.005;
        tone(740, t, 0.05, 'sine', 0.04);
      },
      win: function () {
        const c = ensure();
        if (!c) return;
        const t = c.currentTime + 0.03;
        const notes = [523.25, 659.25, 783.99, 1046.5];
        notes.forEach(function (f, i) {
          tone(f, t + i * 0.11, 0.42, 'triangle', 0.09);
          tone(f * 2, t + i * 0.11, 0.3, 'sine', 0.022);
        });
        tone(1568, t + 0.45, 0.65, 'sine', 0.045);
      },
      lose: function () {
        const c = ensure();
        if (!c) return;
        const t = c.currentTime + 0.03;
        const notes = [392, 329.63, 261.63];
        notes.forEach(function (f, i) {
          tone(f, t + i * 0.15, 0.48, 'triangle', 0.075);
          tone(f / 2, t + i * 0.15, 0.5, 'sine', 0.035);
        });
      },
      draw: function () {
        const c = ensure();
        if (!c) return;
        const t = c.currentTime + 0.03;
        tone(440, t, 0.3, 'triangle', 0.06);
        tone(440, t + 0.17, 0.42, 'triangle', 0.055);
      }
    };
  }

  root.GomokuAudio = { create: create };
})(window);

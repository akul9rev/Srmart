/**
 * SRMART Campus Marketplace — Sound Effects Engine
 * Pure Web Audio API synthesis: zero network overhead, zero latency, ₹0 cost.
 */

let lastChimeAt = 0;

export function playMessageChime() {
  if (typeof window === 'undefined') return;

  // Several realtime paths can deliver the same message; play at most once per 1.5s
  const nowMs = Date.now();
  if (nowMs - lastChimeAt < 1500) return;
  lastChimeAt = nowMs;

  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    // Gentle 2-tone melodic chime: 520Hz (C5) ramping to 660Hz (E5)
    osc.type = 'sine';
    osc.frequency.setValueAtTime(520, now);
    osc.frequency.exponentialRampToValueAtTime(660, now + 0.08);

    // Warm, non-intrusive volume curve
    gain.gain.setValueAtTime(0.08, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now);
    osc.stop(now + 0.3);

    // Release audio context resources after completion
    setTimeout(() => {
      ctx.close().catch(() => {});
    }, 350);
  } catch (e) {
    // Silent fail if browser audio policy blocks autoplay prior to user interaction
  }
}

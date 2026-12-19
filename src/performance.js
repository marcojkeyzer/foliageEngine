/* Lightweight frame statistics. Times are wall-clock frame intervals, not a
   GPU timer query; draw calls and triangles include color + shadow passes when
   the renderer's info reset is performed at the start of the frame. */
export class PerformanceMonitor {
  constructor() {
    this.frameTimes = [];
    this.reset();
  }

  reset() {
    this.frameTimes.length = 0;
    this.session = {
      start: performance.now(), frames: 0, calls: 0, triangles: 0,
    };
  }

  tick(dt, calls, triangles) {
    const now = performance.now();
    this.frameTimes.push({ time: now, dt, calls, triangles });
    if (this.frameTimes.length > 120) this.frameTimes.shift();
    this.session.frames++;
    this.session.calls += calls;
    this.session.triangles += triangles;
  }

  live() {
    const cutoff = performance.now() - 5000;
    const frames = this.frameTimes.filter((frame) => frame.time >= cutoff);
    if (frames.length < 2) {
      return { fps: 0, frameMs: 0, worstFrameMs: 0, drawCalls: 0, triangles: 0 };
    }
    const elapsed = frames[frames.length - 1].time - frames[0].time;
    const intervals = frames.length - 1;
    let calls = 0, triangles = 0, worstFrameMs = 0;
    for (const frame of frames) {
      calls += frame.calls;
      triangles += frame.triangles;
      worstFrameMs = Math.max(worstFrameMs, frame.dt * 1000);
    }
    return {
      fps: intervals * 1000 / Math.max(1, elapsed),
      frameMs: elapsed / intervals,
      worstFrameMs,
      drawCalls: calls / frames.length,
      triangles: triangles / frames.length,
    };
  }

  sessionStats() {
    const elapsedMs = performance.now() - this.session.start;
    const frames = this.session.frames;
    if (!frames) {
      return { fps: 0, frameMs: 0, drawCalls: 0, triangles: 0, frames: 0, elapsedMs };
    }
    return {
      fps: frames * 1000 / elapsedMs,
      frameMs: elapsedMs / frames,
      drawCalls: this.session.calls / frames,
      triangles: this.session.triangles / frames,
      frames,
      elapsedMs,
    };
  }
}

export class CaptureError extends Error {
  constructor({ asset = 'forest', view = null, stage = 'unknown', cause, fallback = null }) {
    const detail = cause instanceof Error ? cause.message : String(cause || 'Unknown capture error');
    const viewLabel = Number.isInteger(view) ? `view ${view}` : 'all views';
    super(`Capture failed · asset: ${asset} · ${viewLabel} · stage: ${stage} · ${detail}`, { cause });
    this.name = 'CaptureError';
    this.code = 'CAPTURE_FAILED';
    this.asset = asset;
    this.view = Number.isInteger(view) ? view : null;
    this.stage = stage;
    this.fallback = fallback;
    this.underlyingError = detail;
  }

  toJSON() {
    return {
      name: this.name,
      code: this.code,
      asset: this.asset,
      view: this.view,
      stage: this.stage,
      underlyingError: this.underlyingError,
      fallback: this.fallback,
      message: this.message,
      stack: this.stack,
    };
  }
}

export function asCaptureError(error, context = {}) {
  if (error instanceof CaptureError) return error;
  return new CaptureError({ ...context, cause: error });
}

export function formatCaptureError(error) {
  const diagnostic = asCaptureError(error);
  return [
    `Asset: ${diagnostic.asset}`,
    `View: ${diagnostic.view === null ? 'all / not view-specific' : diagnostic.view}`,
    `Stage: ${diagnostic.stage}`,
    `Error: ${diagnostic.underlyingError}`,
    diagnostic.fallback ? `Fallback: ${diagnostic.fallback}` : 'Fallback: full 3D geometry remains active',
  ].join('\n');
}

/** Bound asynchronous capture work so a hidden tab or stuck worker cannot leave
 * progress spinning forever. Synchronous driver calls still report their stage
 * before entry, making a driver-level stall diagnosable. */
export async function withCaptureTimeout(promise, stage, timeoutMs = 120000) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return promise;
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(`Capture stage '${stage}' timed out after ${timeoutMs} ms.`);
      error.code = 'CAPTURE_TIMEOUT';
      reject(error);
    }, timeoutMs);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

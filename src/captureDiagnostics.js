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

const WEBGL_ERRORS = {
  0x0500: 'INVALID_ENUM',
  0x0501: 'INVALID_VALUE',
  0x0502: 'INVALID_OPERATION',
  0x0505: 'OUT_OF_MEMORY',
  0x0506: 'INVALID_FRAMEBUFFER_OPERATION',
  0x9242: 'CONTEXT_LOST_WEBGL',
};

/** Throw the driver error that gl.readPixels/render would otherwise leave silent. */
export function assertWebGLSuccess(gl, operation) {
  const code = gl.getError();
  if (code === gl.NO_ERROR) return;
  const name = WEBGL_ERRORS[code] || `0x${code.toString(16)}`;
  const error = new Error(`WebGL ${operation} failed: ${name} (0x${code.toString(16)}).`);
  error.code = 'WEBGL_CAPTURE_ERROR';
  error.webglError = code;
  throw error;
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

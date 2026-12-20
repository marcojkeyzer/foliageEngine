import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CaptureError, asCaptureError, formatCaptureError, withCaptureTimeout, assertWebGLSuccess,
} from '../src/captureDiagnostics.js';

test('capture errors preserve asset, view, stage, cause, and fallback', () => {
  const cause = new Error('readPixels returned INVALID_OPERATION');
  const error = new CaptureError({
    asset: 'tree[2] (hero variant)', view: 7, stage: 'readback-color', cause,
    fallback: 'full geometry remains active',
  });
  assert.equal(error.cause, cause);
  assert.equal(error.code, 'CAPTURE_FAILED');
  assert.deepEqual(
    (({ asset, view, stage, underlyingError, fallback }) => (
      { asset, view, stage, underlyingError, fallback }
    ))(error),
    {
      asset: 'tree[2] (hero variant)', view: 7, stage: 'readback-color',
      underlyingError: cause.message, fallback: 'full geometry remains active',
    }
  );
  const message = formatCaptureError(error);
  assert.match(message, /Asset: tree\[2\]/);
  assert.match(message, /View: 7/);
  assert.match(message, /Stage: readback-color/);
  assert.match(message, /INVALID_OPERATION/);
  assert.match(message, /Fallback: full geometry/);
  assert.equal(asCaptureError(error), error);
});

test('non-capture errors gain diagnostic context', () => {
  const error = asCaptureError(new Error('encoder exploded'), {
    asset: 'grove[1]', view: 3, stage: 'compression',
  });
  assert.equal(error.asset, 'grove[1]');
  assert.equal(error.view, 3);
  assert.equal(error.stage, 'compression');
  assert.equal(error.underlyingError, 'encoder exploded');
});

test('WebGL driver errors are surfaced instead of failing silently', () => {
  const gl = { NO_ERROR: 0, INVALID_OPERATION: 0x0502, getError: () => 0x0502 };
  assert.throws(
    () => assertWebGLSuccess(gl, 'color readback'),
    (error) => error.code === 'WEBGL_CAPTURE_ERROR'
      && error.webglError === 0x0502
      && /color readback.*INVALID_OPERATION/.test(error.message)
  );
  gl.getError = () => 0;
  assert.doesNotThrow(() => assertWebGLSuccess(gl, 'color readback'));
});

test('asynchronous capture stages time out instead of waiting forever', async () => {
  await assert.rejects(
    withCaptureTimeout(new Promise(() => {}), 'test-stage', 5),
    (error) => error.code === 'CAPTURE_TIMEOUT' && /test-stage/.test(error.message)
  );
  assert.equal(await withCaptureTimeout(Promise.resolve(42), 'test-stage', 100), 42);
});

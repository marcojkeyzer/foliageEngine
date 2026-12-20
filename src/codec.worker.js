import { KTX2Encoder } from 'texture-codec/codecs/ktx2';
import { registerBundledWasmLoaders } from 'texture-codec/codecs/runtime';

registerBundledWasmLoaders({
  'basis-encoder': () => import('texture-codec/wasm/basis-encoder'),
});

const encoder = new KTX2Encoder();
let queue = Promise.resolve();

async function handle({ id, imageData, options }) {
  try {
    const result = await encoder.encode(imageData, options);
    self.postMessage({ id, ok: true, result }, [result.data.buffer]);
  } catch (error) {
    self.postMessage({
      id,
      ok: false,
      error: { message: error.message, stack: error.stack },
    });
  }
}

self.onmessage = (event) => {
  // KTX2Encoder is stateful; canceled and replacement bakes may share the
  // worker briefly, so requests must remain sequential.
  queue = queue.then(() => handle(event.data));
};

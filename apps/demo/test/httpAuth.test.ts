import assert from 'node:assert/strict';
import { constants, createPublicKey, verify, randomFillSync } from 'node:crypto';
import test from 'node:test';
import { createHttpKeyStore } from '../src/hdc/httpAuth.ts';

test('普通 HTTP 缺少 subtle 时复用临时密钥，按 HDC 参数签名', async (t) => {
  const originalCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  t.after(() => {
    Object.defineProperty(globalThis, 'crypto', originalCrypto!);
    Reflect.deleteProperty(globalThis, 'self');
    Reflect.deleteProperty(globalThis, 'location');
    Reflect.deleteProperty(globalThis, 'Worker');
  });
  Object.assign(globalThis, { location: { protocol: 'http:' } });
  assert.equal(createHttpKeyStore(), undefined);
  Object.defineProperty(globalThis, 'crypto', { value: { getRandomValues: randomFillSync } });
  const worker = {
    onmessage: null as ((event: { data: string }) => void) | null,
    postMessage(data: string | Uint8Array | undefined) {
      self.onmessage!({ data } as MessageEvent);
    },
  };
  Object.assign(globalThis, {
    self: { postMessage: (data: string) => worker.onmessage!({ data }) },
    Worker: class {
      constructor() {
        return worker;
      }
    },
  });
  await import('../src/hdc/httpAuth.worker.ts');
  const store = createHttpKeyStore()!;
  const pem = await store.getPublicKeyPem();
  const key = createPublicKey(pem);
  assert.equal(key.asymmetricKeyDetails?.modulusLength, 3072);
  for (const token of ['挑战', Uint8Array.of(0, 255, 128)]) {
    const signature = await store.signToken(token);
    assert.ok(
      verify(
        'sha512',
        Buffer.from(token),
        {
          key,
          padding: constants.RSA_PKCS1_PSS_PADDING,
          saltLength: 64,
        },
        Buffer.from(signature, 'base64'),
      ),
    );
  }
  assert.equal(await store.getPublicKeyPem(), pem);
});

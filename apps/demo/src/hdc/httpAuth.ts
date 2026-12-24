import type { HdcClientOptions } from '@webhdc/core';

export function createHttpKeyStore(): HdcClientOptions['keyStore'] {
  if (location.protocol !== 'http:' || globalThis.crypto?.subtle) return undefined;

  // 只在设备要求鉴权时启动，重连复用本页的密钥。串行处理，保证每个响应对应当前请求。
  let worker: Worker | undefined;
  let pending = Promise.resolve();
  function request(token?: string | Uint8Array) {
    const result = pending.then(
      () =>
        new Promise<string>((resolve, reject) => {
          worker ??= new Worker(new URL('./httpAuth.worker.ts', import.meta.url), {
            type: 'module',
          });
          worker.onmessage = ({ data }) => resolve(data);
          worker.onerror = (event) => {
            worker?.terminate();
            worker = undefined;
            reject(new Error(event.message || 'HTTP 鉴权失败，请检查浏览器是否支持安全随机数'));
          };
          worker.postMessage(token);
        }),
    );
    pending = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
  return { getPublicKeyPem: () => request(), signToken: request };
}

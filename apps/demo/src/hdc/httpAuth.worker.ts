import forge from 'node-forge';

// 私钥仅保留在当前页面的工作线程中，不写入 HTTP 来源的持久存储。
const prng = {
  getBytesSync(count: number) {
    return forge.util.binary.raw.encode(crypto.getRandomValues(new Uint8Array(count)));
  },
};
const keys = forge.pki.rsa.generateKeyPair({ bits: 3072, e: 65537, prng });

self.onmessage = ({ data }: MessageEvent<string | Uint8Array | undefined>) => {
  if (data === undefined) {
    self.postMessage(forge.pki.publicKeyToPem(keys.publicKey).replaceAll('\r\n', '\n'));
    return;
  }
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const digest = forge.md.sha512.create();
  digest.update(forge.util.binary.raw.encode(bytes));
  const padding = forge.pss.create({
    md: forge.md.sha512.create(),
    mgf: forge.mgf.mgf1.create(forge.md.sha512.create()),
    saltLength: 64,
    prng,
  });
  self.postMessage(forge.util.encode64(keys.privateKey.sign(digest, padding)));
};

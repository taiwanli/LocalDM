/**
 * Optional Ed25519 / RSA / ECDSA plugin signature verification.
 * Manifest fields: "signature" (base64) and "publicKey" (PEM). Signatures cover
 * the exact UTF-8 bytes of the plugin entry file. Trust is established by
 * pinning SHA-256 fingerprints in settings.pluginsTrustedKeys (one per line).
 */

import { createHash, createPublicKey, verify } from 'node:crypto';

export type PluginSignatureStatus = 'unsigned' | 'valid' | 'invalid' | 'untrusted';

export interface PluginSignatureResult {
  status: PluginSignatureStatus;
  signerFingerprint?: string;
  detail?: string;
}

export function publicKeyFingerprint(publicKeyPem: string): string {
  const key = createPublicKey(publicKeyPem);
  const der = key.export({ type: 'spki', format: 'der' });
  return createHash('sha256').update(der).digest('hex');
}

/** Normalize the trusted-key setting: one SHA-256 fingerprint per line (optional "sha256:" prefix). */
export function parseTrustedFingerprints(setting: string | undefined): string[] {
  return String(setting || '')
    .split(/[\r\n,;]+/)
    .map((line) => line.trim().toLowerCase().replace(/^sha256:/, ''))
    .filter((line) => /^[a-f0-9]{64}$/.test(line) || /^[a-z0-9+/=]{43,44}$/.test(line));
}

function normalizeFingerprint(value: string): string {
  return value.trim().toLowerCase().replace(/^sha256:/, '');
}

export function verifyPluginSignature(
  code: string,
  manifest: { signature?: unknown; publicKey?: unknown },
  trustedKeysSetting?: string,
): PluginSignatureResult {
  const signatureRaw = typeof manifest.signature === 'string' ? manifest.signature.trim() : '';
  if (!signatureRaw) return { status: 'unsigned' };
  const publicKeyRaw = typeof manifest.publicKey === 'string' ? manifest.publicKey.trim() : '';
  if (!publicKeyRaw) return { status: 'invalid', detail: 'manifest 声明了 signature 但缺少 publicKey' };
  let signerFingerprint = '';
  try {
    signerFingerprint = publicKeyFingerprint(publicKeyRaw);
  } catch (error) {
    return {
      status: 'invalid',
      detail: `publicKey 无法解析：${error instanceof Error ? error.message : String(error)}`,
    };
  }
  let signature: Buffer;
  try {
    signature = Buffer.from(signatureRaw, 'base64');
  } catch {
    return { status: 'invalid', signerFingerprint, detail: 'signature 不是有效的 Base64' };
  }
  if (!signature.length) return { status: 'invalid', signerFingerprint, detail: 'signature 为空' };
  try {
    const key = createPublicKey(publicKeyRaw);
    const keyType = key.asymmetricKeyType || '';
    const data = Buffer.from(code, 'utf8');
    const ok =
      keyType === 'ed25519' || keyType === 'ed448'
        ? verify(null, data, key, signature)
        : verify('sha256', data, key, signature);
    if (!ok) return { status: 'invalid', signerFingerprint, detail: '签名校验失败：脚本内容与签名不匹配' };
  } catch (error) {
    return {
      status: 'invalid',
      signerFingerprint,
      detail: `签名校验异常：${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const trusted = parseTrustedFingerprints(trustedKeysSetting);
  if (String(trustedKeysSetting || '').trim() && trusted.length === 0) {
    return {
      status: 'untrusted',
      signerFingerprint,
      detail: '受信任指纹配置为空或格式无效，已按安全策略拒绝加载',
    };
  }
  if (trusted.length > 0 && !trusted.includes(normalizeFingerprint(signerFingerprint))) {
    return {
      status: 'untrusted',
      signerFingerprint,
      detail: `签名有效但签名密钥不在信任列表中（指纹 ${signerFingerprint.slice(0, 16)}…）`,
    };
  }
  return { status: 'valid', signerFingerprint };
}
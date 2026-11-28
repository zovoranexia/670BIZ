import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { ENV, type Env } from '../config/env.js';

/** Hashing, tokens and AES-256-GCM used for gateway credentials, webhook secrets and the vault. */
@Injectable()
export class CryptoService {
  private readonly key: Buffer;
  readonly keyVersion: number;

  constructor(@Inject(ENV) private readonly env: Env) {
    this.key = Buffer.from(env.ENCRYPTION_KEY, 'base64');
    this.keyVersion = env.ENCRYPTION_KEY_VERSION;
  }

  /** SHA-256 hex; used for refresh tokens, API keys and one-time tokens (never stored raw). */
  sha256(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }

  /** URL-safe random token. 32 bytes = 256 bits. */
  token(bytes = 32): string {
    return randomBytes(bytes).toString('base64url');
  }

  hmac(secret: string, payload: string): string {
    return createHmac('sha256', secret).update(payload).digest('hex');
  }

  safeEqual(a: string, b: string): boolean {
    const x = Buffer.from(a);
    const y = Buffer.from(b);
    return x.length === y.length && timingSafeEqual(x, y);
  }

  /** Returns `v<keyVersion>.<iv>.<tag>.<ciphertext>` (all base64url). */
  encrypt(plaintext: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [`v${this.keyVersion}`, iv.toString('base64url'), tag.toString('base64url'), ct.toString('base64url')].join('.');
  }

  decrypt(payload: string): string {
    const [, iv, tag, ct] = payload.split('.');
    if (!iv || !tag || !ct) throw new Error('Malformed ciphertext');
    const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(ct, 'base64url')), decipher.final()]).toString('utf8');
  }

  /** License key shape: 670B-XXXX-XXXX-XXXX-XXXX (no ambiguous characters). */
  licenseKey(): string {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const bytes = randomBytes(16);
    const chars = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
    return `670B-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}-${chars.slice(12, 16)}`;
  }

  licenseSignature(parts: (string | number)[]): string {
    return this.hmac(this.env.LICENSE_SIGNING_SECRET, parts.join('|'));
  }
}

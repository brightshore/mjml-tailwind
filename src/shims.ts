// Web APIs that Tailwind and lightningcss-wasm expect but a bare JavaScript engine (an embedded
// V8, say) may not have. Each is installed only when missing, so browsers and Node keep their own.

import { decodeUtf8, encodeUtf8 } from './core/utf8.js';

type Bytes = ArrayBuffer | ArrayBufferView;

function toBytes(input?: Bytes): Uint8Array {
  if (!input) return new Uint8Array(0);
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
}

class ShimTextEncoder {
  readonly encoding = 'utf-8';
  encode(input = ''): Uint8Array {
    return encodeUtf8(String(input));
  }
  encodeInto(input: string, dest: Uint8Array): { read: number; written: number } {
    let read = 0;
    let written = 0;
    for (const ch of input) {
      const bytes = encodeUtf8(ch);
      if (written + bytes.length > dest.length) break;
      dest.set(bytes, written);
      written += bytes.length;
      read += ch.length;
    }
    return { read, written };
  }
}

class ShimTextDecoder {
  readonly encoding: string;
  constructor(label = 'utf-8') {
    this.encoding = label.toLowerCase().replace('utf8', 'utf-8');
  }
  decode(input?: Bytes): string {
    const bytes = toBytes(input);
    if (this.encoding === 'latin1' || this.encoding === 'iso-8859-1') {
      let s = '';
      for (const b of bytes) s += String.fromCharCode(b);
      return s;
    }
    if (this.encoding === 'utf-16' || this.encoding === 'utf-16le') {
      let s = '';
      for (let i = 0; i + 1 < bytes.length; i += 2)
        s += String.fromCharCode((bytes[i] as number) | ((bytes[i + 1] as number) << 8));
      return s;
    }
    return decodeUtf8(bytes);
  }
}

function clone<T>(value: T, seen = new Map<unknown, unknown>()): T {
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return seen.get(value) as T;
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    seen.set(value, out);
    for (const v of value) out.push(clone(v, seen));
    return out as T;
  }
  if (value instanceof Map) {
    const out = new Map();
    seen.set(value, out);
    for (const [k, v] of value) out.set(clone(k, seen), clone(v, seen));
    return out as T;
  }
  if (value instanceof Set) {
    const out = new Set();
    seen.set(value, out);
    for (const v of value) out.add(clone(v, seen));
    return out as T;
  }
  if (value instanceof Date) return new Date(value.getTime()) as T;
  const out: Record<string, unknown> = {};
  seen.set(value, out);
  for (const [k, v] of Object.entries(value)) out[k] = clone(v, seen);
  return out as T;
}

export function installShims(target: Record<string, unknown> = globalThis as never): void {
  if (typeof target.TextEncoder !== 'function') target.TextEncoder = ShimTextEncoder;
  if (typeof target.TextDecoder !== 'function') target.TextDecoder = ShimTextDecoder;
  if (typeof target.queueMicrotask !== 'function')
    target.queueMicrotask = (fn: () => void) => {
      Promise.resolve().then(fn);
    };
  if (typeof target.structuredClone !== 'function') target.structuredClone = <T>(v: T) => clone(v);
  const crypto = (target.crypto ?? {}) as { getRandomValues?: unknown };
  if (typeof crypto.getRandomValues !== 'function') {
    // Only seeds hashing inside lightningcss; not used for anything secret.
    crypto.getRandomValues = <A extends ArrayBufferView>(array: A): A => {
      const bytes = toBytes(array);
      for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
      return array;
    };
    if (!target.crypto) target.crypto = crypto;
  }
}

installShims();

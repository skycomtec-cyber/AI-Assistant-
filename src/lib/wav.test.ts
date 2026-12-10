import { describe, expect, it } from 'vitest';
import { encodeWav } from './wav';

const text = async (blob: Blob) => new TextDecoder().decode(await blob.arrayBuffer());

describe('encodeWav', () => {
  it('writes a mono 16-bit WAV header the server can read', async () => {
    const blob = encodeWav(new Float32Array([0, 0.5, -0.5]), 16000);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const view = new DataView(bytes.buffer);
    expect(blob.type).toBe('audio/wav');
    expect(bytes.length).toBe(44 + 3 * 2);
    expect(await text(blob.slice(0, 4))).toBe('RIFF');
    expect(await text(blob.slice(8, 16))).toBe('WAVEfmt ');
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(16000);
    expect(view.getUint16(34, true)).toBe(16);
    expect(view.getUint32(40, true)).toBe(6);
  });

  it('keeps loud samples inside the 16-bit range', async () => {
    const blob = encodeWav(new Float32Array([2, -2]), 16000);
    const view = new DataView(await blob.arrayBuffer());
    expect(view.getInt16(44, true)).toBe(32767);
    expect(view.getInt16(46, true)).toBe(-32768);
  });
});

/**
 * @module @zenith/observability/remote-write-wire
 *
 * The Prometheus remote_write 1.0 wire format: a `prometheus.WriteRequest` in Protocol Buffers, compressed with the
 * Snappy block format (`Content-Encoding: snappy`, `Content-Type: application/x-protobuf`). It is what Prometheus'
 * receiver, Mimir, Cortex, Thanos and VictoriaMetrics accept.
 *
 *   message WriteRequest { repeated TimeSeries timeseries = 1; }
 *   message TimeSeries   { repeated Label labels = 1; repeated Sample samples = 2; }
 *   message Label        { string name = 1; string value = 2; }
 *   message Sample       { double value = 1; int64 timestamp = 2; }
 *
 * The Snappy encoder writes literal elements only: a valid stream every decoder reads, without the compression
 * (metric payloads are small; the spec requires the framing, not a ratio). The decoders are for tests and tools.
 */
import type { Label, TimeSeries } from "./metric-registry.ts";

// ── Protocol Buffers ────────────────────────────────────────────────────────

class Writer {
  private chunks: number[] = [];
  varint(n: number | bigint): void {
    let v = BigInt.asUintN(64, BigInt(n));
    while (v >= 0x80n) {
      this.chunks.push(Number(v & 0x7fn) | 0x80);
      v >>= 7n;
    }
    this.chunks.push(Number(v));
  }
  tag(field: number, wire: number): void {
    this.varint((field << 3) | wire);
  }
  bytes(field: number, b: Uint8Array): void {
    this.tag(field, 2);
    this.varint(b.length);
    for (const x of b) this.chunks.push(x);
  }
  string(field: number, s: string): void {
    this.bytes(field, new TextEncoder().encode(s));
  }
  double(field: number, v: number): void {
    this.tag(field, 1);
    const buf = new Uint8Array(8);
    new DataView(buf.buffer).setFloat64(0, v, true);
    for (const x of buf) this.chunks.push(x);
  }
  int64(field: number, v: number): void {
    this.tag(field, 0);
    this.varint(BigInt(Math.trunc(v)));
  }
  finish(): Uint8Array {
    return Uint8Array.from(this.chunks);
  }
}

/** The labels of one series: global ones merged in (the series' own win), sorted by name as the spec requires. */
function seriesLabels(own: readonly Label[], global: readonly Label[]): Label[] {
  const byName = new Map<string, string>();
  for (const l of global) byName.set(l.name, l.value);
  for (const l of own) byName.set(l.name, l.value);
  return [...byName].filter(([, v]) => v !== "").map(([name, value]) => ({ name, value }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** A `WriteRequest` for `series`: samples of the same label set travel in one TimeSeries, oldest first. */
export function encodeWriteRequest(
  series: readonly TimeSeries[],
  globalLabels: readonly Label[] = [],
  now = Date.now(),
): Uint8Array {
  const grouped = new Map<string, { labels: Label[]; samples: Array<[number, number]> }>();
  for (const ts of series) {
    const labels = seriesLabels(ts.labels, globalLabels);
    const key = labels.map((l) => `${l.name}\u0000${l.value}`).join("\u0001");
    const g = grouped.get(key) ?? { labels, samples: [] };
    g.samples.push([ts.value, ts.timestamp ?? now]);
    grouped.set(key, g);
  }
  const req = new Writer();
  for (const { labels, samples } of grouped.values()) {
    const ts = new Writer();
    for (const l of labels) {
      const lw = new Writer();
      lw.string(1, l.name);
      lw.string(2, l.value);
      ts.bytes(1, lw.finish());
    }
    for (const [value, timestamp] of samples.sort((a, b) => a[1] - b[1])) {
      const sw = new Writer();
      sw.double(1, value);
      sw.int64(2, timestamp);
      ts.bytes(2, sw.finish());
    }
    req.bytes(1, ts.finish());
  }
  return req.finish();
}

// ── Snappy block format ─────────────────────────────────────────────────────

const MAX_LITERAL = 65_536;

/** Snappy block format with literal elements only. */
export function snappyEncode(input: Uint8Array): Uint8Array<ArrayBuffer> {
  const out: number[] = [];
  let n = input.length;
  do { // preamble: uncompressed length as a varint
    out.push((n & 0x7f) | (n > 0x7f ? 0x80 : 0));
    n >>>= 7;
  } while (n > 0);
  for (let i = 0; i < input.length; i += MAX_LITERAL) {
    const len = Math.min(MAX_LITERAL, input.length - i);
    const m = len - 1;
    if (m < 60) out.push(m << 2);
    else if (m < 0x100) out.push(60 << 2, m);
    else out.push(61 << 2, m & 0xff, m >>> 8);
    for (let j = i; j < i + len; j++) out.push(input[j]);
  }
  return Uint8Array.from(out);
}

/** Snappy block format decoder (literals and copies), for tests and tools. */
export function snappyDecode(input: Uint8Array): Uint8Array {
  let pos = 0, len = 0, shift = 0;
  for (;;) {
    const b = input[pos++];
    len |= (b & 0x7f) << shift;
    if (!(b & 0x80)) break;
    shift += 7;
  }
  const out = new Uint8Array(len);
  let o = 0;
  while (pos < input.length) {
    const tag = input[pos++];
    const type = tag & 3;
    if (type === 0) {
      let l = tag >>> 2;
      if (l >= 60) {
        const bytes = l - 59;
        l = 0;
        for (let k = 0; k < bytes; k++) l |= input[pos++] << (8 * k);
      }
      l += 1;
      out.set(input.subarray(pos, pos + l), o);
      pos += l;
      o += l;
      continue;
    }
    let l: number, off: number;
    if (type === 1) {
      l = ((tag >>> 2) & 7) + 4;
      off = ((tag >>> 5) << 8) | input[pos++];
    } else if (type === 2) {
      l = (tag >>> 2) + 1;
      off = input[pos] | (input[pos + 1] << 8);
      pos += 2;
    } else {
      l = (tag >>> 2) + 1;
      off = input[pos] | (input[pos + 1] << 8) | (input[pos + 2] << 16) | (input[pos + 3] << 24);
      pos += 4;
    }
    for (let k = 0; k < l; k++, o++) out[o] = out[o - off];
  }
  if (o !== len) throw new Error("snappy: length mismatch");
  return out;
}

/** Decodes a `WriteRequest` (for tests and tools). */
export function decodeWriteRequest(
  buf: Uint8Array,
): Array<{ labels: Label[]; samples: Array<{ value: number; timestamp: number }> }> {
  const fields = (b: Uint8Array) => {
    const out: Array<
      { field: number; wire: number; data?: Uint8Array; num?: bigint; dbl?: number }
    > = [];
    let p = 0;
    const varint = () => {
      let v = 0n, s = 0n;
      for (;;) {
        const x = b[p++];
        v |= BigInt(x & 0x7f) << s;
        if (!(x & 0x80)) return v;
        s += 7n;
      }
    };
    while (p < b.length) {
      const key = Number(varint());
      const field = key >>> 3, wire = key & 7;
      if (wire === 2) {
        const l = Number(varint());
        out.push({ field, wire, data: b.subarray(p, p + l) });
        p += l;
      } else if (wire === 0) out.push({ field, wire, num: varint() });
      else if (wire === 1) {
        out.push({
          field,
          wire,
          dbl: new DataView(b.buffer, b.byteOffset + p, 8).getFloat64(0, true),
        });
        p += 8;
      } else throw new Error(`protobuf: unsupported wire type ${wire}`);
    }
    return out;
  };
  const text = (d?: Uint8Array) => new TextDecoder().decode(d);
  return fields(buf).filter((f) => f.field === 1).map((ts) => {
    const parts = fields(ts.data!);
    return {
      labels: parts.filter((f) => f.field === 1).map((l) => {
        const lf = fields(l.data!);
        return {
          name: text(lf.find((x) => x.field === 1)?.data),
          value: text(lf.find((x) => x.field === 2)?.data),
        };
      }),
      samples: parts.filter((f) => f.field === 2).map((s) => {
        const sf = fields(s.data!);
        return {
          value: sf.find((x) => x.field === 1)?.dbl ?? 0,
          timestamp: Number(BigInt.asIntN(64, sf.find((x) => x.field === 2)?.num ?? 0n)),
        };
      }),
    };
  });
}

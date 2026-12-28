// A cell that uses the bindings of data (R2). The same file runs on the local provider and on workerd
// (tests/integration/cells-parity.test.ts).

// What of an object can leave the cell: its body is read here.
async function plain(o) {
  if (!o || typeof o !== "object" || !("httpEtag" in o)) return o;
  const { key, size, etag, httpEtag, version, uploaded, httpMetadata, customMetadata, range } = o;
  const headers = new Headers();
  o.writeHttpMetadata(headers);
  return {
    ...{ key, size, etag, httpEtag, version, uploaded, httpMetadata, customMetadata, range },
    checksums: o.checksums.toJSON(),
    headers: Object.fromEntries(headers),
    ...("body" in o
      ? { isStream: o.body instanceof ReadableStream, text: await o.text(), used: o.bodyUsed }
      : {}),
  };
}
const trying = async (fn) => {
  try {
    return { value: await fn() };
  } catch (e) {
    return { name: e.name, message: e.message, code: e.code, httpStatus: e.httpStatus };
  }
};
// A stream of `size` bytes, in pieces, that may fail after some of them.
function bytes(size, failAt = Infinity) {
  let sent = 0;
  return new ReadableStream({
    pull(c) {
      if (sent >= failAt) throw new Error("the source broke");
      if (sent >= size) return c.close();
      const n = Math.min(65536, size - sent);
      c.enqueue(new Uint8Array(n).fill(sent / 65536 % 251));
      sent += n;
    },
  });
}

export class Data {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }
  r2(bucket, method, ...args) {
    return trying(async () => {
      const r = await this.env[bucket][method](...args);
      return r?.objects
        ? { ...r, objects: await Promise.all(r.objects.map(plain)) }
        : await plain(r);
    });
  }
  // With the headers of a request, as `get(key, { range: request.headers, onlyIf: request.headers })`.
  r2Headers(key, headers) {
    const h = new Headers(headers);
    return trying(async () => await plain(await this.env.FILES.get(key, { range: h, onlyIf: h })));
  }
  r2Put(key, how) {
    return trying(async () => {
      const value = {
        blob: () => new Blob(["blob"]),
        view: () => new Uint8Array([104, 105, 33]).subarray(0, 2),
        headers: () => "x",
        nothing: () => null,
        number: () => 7,
      }[how]();
      const options = how === "headers"
        ? {
          httpMetadata: new Headers({ "content-type": "text/plain", "cache-control": "no-cache" }),
        }
        : undefined;
      return await plain(await this.env.FILES.put(key, value, options));
    });
  }
  // Writes a stream and reads it back without holding it.
  r2Large(key, size, failAt) {
    return trying(async () => {
      await this.env.FILES.put(key, bytes(size, failAt));
      const o = await this.env.FILES.get(key);
      let read = 0;
      let wrong = 0;
      for await (const chunk of o.body) {
        for (const b of chunk) {
          if (b !== Math.floor(read / 65536) % 251) wrong++;
          read++;
        }
      }
      return { size: o.size, read, wrong };
    });
  }
  r2Multipart(key, sizes, end = "complete", options) {
    return trying(async () => {
      const made = await this.env.FILES.createMultipartUpload(key, options);
      const up = this.env.FILES.resumeMultipartUpload(key, made.uploadId);
      const parts = await Promise.all(sizes.map((n, i) => up.uploadPart(i + 1, bytes(n))));
      if (end === "abort") {
        await up.abort();
        return await trying(() => up.uploadPart(1, "late"));
      }
      const o = await up.complete(parts.reverse());
      const again = await up.complete(parts);
      return { ...await plain(o), same: again.version === o.version, uploadId: made.uploadId };
    });
  }
  // D1: `steps` are calls of the database `name`, each with its statement and parameters.
  d1(name, method, sql, params = [], ...args) {
    return trying(() => this.env[name].prepare(sql).bind(...params)[method](...args));
  }
  d1Batch(name, list) {
    const db = this.env[name];
    return trying(() => db.batch(list.map(([sql, ...params]) => db.prepare(sql).bind(...params))));
  }
  d1Call(name, method, ...args) {
    return trying(async () => await this.env[name][method](...args));
  }
  names() {
    return Object.keys(this.env).sort();
  }
  // The end of the first part and the start of the second one.
  async r2Edge(key, offset, length) {
    return new Uint8Array(
      await (await this.env.FILES.get(key, { range: { offset, length } })).arrayBuffer(),
    );
  }
}

// The same code, with the grant of a part of the bucket.
export class Part extends Data {}

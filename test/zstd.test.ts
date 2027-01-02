import assert from "node:assert/strict";
import { test } from "node:test";
import * as zlib from "node:zlib";
import { unpack } from "../src/archive/unpack.js";

test("zstd: whole files are read in full, and bytes after the last frame are noticed", { skip: !zlib.zstdCompressSync && "needs zstd in Node" }, () => {
  const { ZSTD_c_checksumFlag, ZSTD_c_contentSizeFlag, ZSTD_c_compressionLevel } = zlib.constants;
  const texts = ["", "a", "x".repeat(300), "x".repeat(500_000), Array.from({ length: 40_000 }, (_, i) => `${i} ${Math.sin(i)}`).join("\n")];
  const skippable = Buffer.from([0x53, 0x2a, 0x4d, 0x18, 3, 0, 0, 0, 1, 2, 3]);
  for (const text of texts) {
    for (const checksum of [0, 1]) {
      for (const size of [0, 1]) {
        const params = { [ZSTD_c_checksumFlag]: checksum, [ZSTD_c_contentSizeFlag]: size, [ZSTD_c_compressionLevel]: 3 };
        const frame = zlib.zstdCompressSync(Buffer.from(text), { params });
        const read = (packed: Uint8Array) => unpack("zstd", packed, 1e8);
        const whole = read(frame);
        assert.deepEqual([Buffer.from(whole.data).equals(Buffer.from(text)), whole.problem], [true, undefined], `${text.length} ${checksum} ${size}`);
        const two = read(Buffer.concat([frame, skippable, frame]));
        assert.deepEqual([Buffer.from(two.data).equals(Buffer.from(text + text)), two.problem], [true, undefined], `two of ${text.length}`);
        const first = read(Buffer.concat([skippable, skippable, frame, skippable]));
        assert.deepEqual([Buffer.from(first.data).equals(Buffer.from(text)), first.problem], [true, undefined], `after one, ${text.length}`);
        for (const tail of ["\n", "\nkey", "\nkey and more text"]) {
          assert.equal(read(Buffer.concat([frame, Buffer.from(tail)])).problem, "corrupt", `${text.length} ${JSON.stringify(tail)}`);
        }
        if (text) assert.equal(read(frame.subarray(0, -1)).problem, "corrupt");
      }
    }
  }
});

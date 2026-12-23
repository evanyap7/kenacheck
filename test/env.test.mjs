import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadEnv } from "../src/env.mjs";

test("loadEnv: CRLF, quotes, comments, never overrides, missing file is fine", () => {
  const dir = mkdtempSync(join(tmpdir(), "kenacheck-")), f = join(dir, ".env");
  writeFileSync(f, "# note\r\nKC_T_A=\"one two\"\r\nKC_T_B = three\r\nKC_T_C=new\r\nnot a line\r\n");
  process.env.KC_T_C = "old";
  try {
    loadEnv(f); loadEnv(join(dir, "missing"));
    assert.deepEqual([process.env.KC_T_A, process.env.KC_T_B, process.env.KC_T_C], ["one two", "three", "old"]);
  } finally { for (const k of ["KC_T_A", "KC_T_B", "KC_T_C"]) delete process.env[k]; rmSync(dir, { recursive: true }); }
});

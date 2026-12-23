import { readFileSync, existsSync } from "node:fs";

// tiny .env loader (no dependency): CRLF safe, strips one pair of quotes, skips # comments,
// never overrides a value already set in process.env.
export function loadEnv(path = ".env") {
  if (!existsSync(path)) return;
  for (const raw of readFileSync(path, "utf8").split(/\r?\n/)) {
    const line = raw.trim(); if (!line || line.startsWith("#")) continue;
    const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/); if (!m) continue;
    const v = m[2].replace(/^(["'])(.*)\1$/, "$2");
    if (!process.env[m[1]]) process.env[m[1]] = v;
  }
}

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../scripts/check-tags.sh");
// Built at runtime so this file does not itself trip the guard.
const WRITE = ["write", "Contract"].join("");
const BROADCAST = ["--", "broadcast"].join("");
const ALTANA = ["@altananetwork", "sdk"].join("/");

function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "check-tags-"));
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), body);
  }
  return root;
}
const run = (root: string) => spawnSync("bash", [SCRIPT, root], { encoding: "utf8" });

describe("check-tags.sh", () => {
  it("passes when sends live only in tagged.ts", () => {
    const r = run(fixture({ "packages/chain/src/tagged.ts": `wallet.${WRITE}({})`, "agent/src/a.ts": "ok()" }));
    expect(r.status).toBe(0);
  });
  it("fails on a send outside tagged.ts", () => {
    const r = run(fixture({ "agent/src/a.ts": `await wallet.${WRITE}({})` }));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("agent/src/a.ts");
  });
  it("ignores node_modules", () => {
    expect(run(fixture({ "node_modules/x/i.js": `c.${WRITE}()` })).status).toBe(0);
  });
  it("allows the Altana SDK only in altana.ts", () => {
    expect(run(fixture({ "packages/chain/src/altana.ts": `import "${ALTANA}"` })).status).toBe(0);
    const r = run(fixture({ "agent/src/a.ts": `import { createClient } from "${ALTANA}"` }));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("Altana SDK");
  });
  it("fails on a forge broadcast in a script", () => {
    const r = run(fixture({ "package.json": `{"scripts":{"d":"forge script D ${BROADCAST}"}}` }));
    expect(r.status).toBe(1);
  });
});

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

test("Windows launcher quotes worker script paths", () => {
  const content = fs.readFileSync("windows-start-all.bat", "utf8");

  assert.match(content, /call "%~dp0windows-start-sync-rules\.bat"/);
  assert.match(content, /call "%~dp0windows-start-poll\.bat"/);
});

test("Windows worker scripts keep the window open when prerequisites are missing", () => {
  for (const file of ["windows-start-poll.bat", "windows-start-sync-rules.bat"]) {
    const content = fs.readFileSync(file, "utf8");

    assert.match(content, /where node/);
    assert.match(content, /where npm/);
    assert.match(content, /if not exist "\.env"/);
    assert.match(content, /if not exist "node_modules"/);
    assert.match(content, /:fail/);
    assert.match(content, /pause/);
  }
});

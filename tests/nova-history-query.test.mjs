import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import { parseNovaHistoryLimit } from "../src/lib/nova-history-query.ts";

test("history limits default, cap, and reject malformed values before data access", () => {
  assert.equal(parseNovaHistoryLimit(null, 20, 30), 20);
  assert.equal(parseNovaHistoryLimit("1", 20, 30), 1);
  assert.equal(parseNovaHistoryLimit("999", 20, 30), 30);
  for (const raw of ["", "0", "-1", "NaN", "Infinity", "1.5", "1e2", " 2", "999999999999999999999"]) {
    assert.equal(parseNovaHistoryLimit(raw, 20, 30), null, raw);
  }
});

test("history route validates list and thread limits after authorization and Preview gate", async () => {
  const route = await fs.readFile(new URL("../src/app/api/nova/history/route.ts", import.meta.url), "utf8");
  const auth = route.indexOf("requireProjectRole(");
  const preview = route.indexOf("novaProtectedAvailability().available");
  const list = route.indexOf('parseNovaHistoryLimit(query.get("limit")');
  const messages = route.indexOf('parseNovaHistoryLimit(query.get("messages")');
  assert.ok(auth >= 0 && preview > auth && list > preview && messages > preview);
  assert.match(route, /return json\(\{ ok: false, error: .* \}, 400\)/);
});

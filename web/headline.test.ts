import assert from "node:assert/strict";
import { test } from "node:test";
import { headline, noMarks } from "./headline.ts";

test("a name with underscores keeps them", () => {
  assert.equal(headline("Fixed the `parse_date` helper in date_utils.ts. 3 tests fixed."), "Fixed the parse_date helper in date_utils.ts.");
  assert.equal(noMarks("Set MAX_RETRIES and __init__ in my_config.py"), "Set MAX_RETRIES and init in my_config.py");
  assert.equal(noMarks("snake_case_name and class_"), "snake_case_name and class_");
});

test("emphasis marks still go", () => {
  assert.equal(noMarks("_Done_, **all** tests __pass__ with `pnpm test`"), "Done, all tests pass with pnpm test");
  assert.equal(headline("## **Fixed** the [login page](https://example.com/x). More."), "Fixed the login page.");
  assert.equal(headline("\n\n> _Shipped_ it!"), "Shipped it!");
});

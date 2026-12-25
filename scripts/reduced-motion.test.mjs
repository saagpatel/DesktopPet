import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path) =>
  readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");

test("Reduce Motion reaches the pet window and the panel", () => {
  for (const page of ["panel-main.tsx", "pet-main.tsx"]) {
    assert.match(read(page), /import "\.\/tailwind\.css"/, page);
  }
  const [, rule] = read("tailwind.css").split(
    "@media (prefers-reduced-motion: reduce)",
  );
  assert.match(rule ?? "", /animation: none !important/);
  assert.match(rule ?? "", /transition: none !important/);
});

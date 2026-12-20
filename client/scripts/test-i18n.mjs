import assert from "node:assert/strict";
import { en } from "../src/i18n/en.ts";
import { zh } from "../src/i18n/zh.ts";
import { normalizeLanguage, translate } from "../src/i18n/core.ts";

function extractPlaceholders(str) {
  return Array.from(str.matchAll(/\{([a-zA-Z0-9_]+)\}/g), (m) => m[1]).sort();
}

const enKeys = Object.keys(en).sort();
const zhKeys = Object.keys(zh).sort();

assert.deepEqual(
  zhKeys,
  enKeys,
  `Mismatch between en (${enKeys.length}) and zh (${zhKeys.length}) translation keys`
);

for (const key of enKeys) {
  const enVal = en[key];
  const zhVal = zh[key];
  assert.equal(typeof enVal, "string", `en[${key}] must be string`);
  assert.equal(typeof zhVal, "string", `zh[${key}] must be string`);
  assert.ok(enVal.trim().length > 0, `en[${key}] must be non-empty`);
  assert.ok(zhVal.trim().length > 0, `zh[${key}] must be non-empty`);

  const enParams = extractPlaceholders(enVal);
  const zhParams = extractPlaceholders(zhVal);
  assert.deepEqual(
    zhParams,
    enParams,
    `Placeholder mismatch for key "${key}": en=${JSON.stringify(enParams)} zh=${JSON.stringify(zhParams)}`
  );
}

// normalizeLanguage checks
assert.equal(normalizeLanguage("zh"), "zh");
assert.equal(normalizeLanguage("zh-CN"), "zh");
assert.equal(normalizeLanguage("zh-Hans"), "zh");
assert.equal(normalizeLanguage("ZH_TW"), "zh");
assert.equal(normalizeLanguage("en"), "en");
assert.equal(normalizeLanguage("en-US"), "en");
assert.equal(normalizeLanguage("fr"), "en");
assert.equal(normalizeLanguage(null), "en");
assert.equal(normalizeLanguage(undefined), "en");

// translate interpolation checks
assert.equal(
  translate("en", "hosts.pinnedSection", { count: 3 }),
  "Pinned Hosts (3)"
);
assert.equal(
  translate("zh", "hosts.pinnedSection", { count: 3 }),
  "置顶主机 (3)"
);
assert.equal(
  translate("zh", "toast.vaultSyncedMsg", { pushed: 2, pulled: 5, cursor: 99 }),
  "已推送 2 项，拉取 5 项（游标 #99）。"
);

console.log(`i18n checks passed (${enKeys.length} keys verified across en/zh).`);

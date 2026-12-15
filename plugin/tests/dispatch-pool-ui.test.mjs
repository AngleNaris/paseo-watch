import "./backend-loader.mjs";
import assert from "node:assert/strict";
import test from "node:test";

const { DispatchPoolSchema } = await import("../shared/contracts.ts");
const {
  buildSingleRule,
  deriveDispatchPoolMode,
  describeDispatchPool,
  dispatchPoolsEqual,
  findUnavailableRules,
  getModelSelectionState,
  getProviderSelectionState,
  isThinkingSelected,
  normalizeDispatchPool,
  toggleModelRule,
  toggleProviderRule,
  toggleThinkingRule,
} = await import("../client/dispatchPoolModel.ts");

const CATALOG = [
  {
    id: "codex",
    label: "Codex",
    available: true,
    models: [
      { id: "gpt-5.4", label: "GPT-5.4", thinkingOptions: ["low", "medium", "high"] },
      { id: "gpt-5.4-mini", label: "GPT-5.4 Mini" },
    ],
    modes: [{ id: "default", label: "Default" }],
  },
  {
    id: "claude",
    label: "Claude",
    available: true,
    models: [
      { id: "claude-sonnet-4", label: "Claude Sonnet 4", thinkingOptions: ["medium", "high"] },
    ],
    modes: [{ id: "default", label: "Default" }],
  },
  {
    id: "offline-cli",
    label: "Offline CLI",
    available: false,
    models: [{ id: "m1", label: "M1" }],
    modes: [],
  },
];

test("deriveDispatchPoolMode accurately maps all four pool modes", () => {
  assert.equal(deriveDispatchPoolMode([]), "auto");
  assert.equal(deriveDispatchPoolMode("all"), "all");
  assert.equal(deriveDispatchPoolMode([{ provider: "codex" }]), "single");
  assert.equal(
    deriveDispatchPoolMode([
      { provider: "codex", model: "gpt-5.4", thinkingOptionId: "high" },
      { provider: "claude", model: "claude-sonnet-4" },
    ]),
    "multi",
  );
});

test("normalizeDispatchPool sanitizes invalid fragments, compacts subsumed rules, and validates against schema", () => {
  const normalized = normalizeDispatchPool(
    [
      { provider: "codex", model: "gpt-5.4", thinkingOptionId: "low" },
      { provider: "codex", model: "gpt-5.4", thinkingOptionId: "medium" },
      { provider: "codex", model: "gpt-5.4", thinkingOptionId: "high" },
      { provider: "claude" },
      { provider: "claude", model: "claude-sonnet-4", thinkingOptionId: "high" },
      { provider: " ", model: "*" },
      { provider: "bad/provider", model: "x" },
      { provider: "remote-only", model: "", thinkingOptionId: "high" },
    ],
    CATALOG,
  );

  // All 3 codex gpt-5.4 thinking levels collapse to model-wide { provider: "codex", model: "gpt-5.4" }.
  // claude child rule is subsumed by { provider: "claude" }.
  // remote-only loses empty model and orphan thinkingOptionId, preserving { provider: "remote-only" }.
  assert.deepEqual(normalized, [
    { provider: "codex", model: "gpt-5.4" },
    { provider: "claude" },
    { provider: "remote-only" },
  ]);
  assert.doesNotThrow(() => DispatchPoolSchema.parse(normalized));
});

test("multi-select provider, model, and thinking toggles expand and collapse accurately", () => {
  let rules = toggleProviderRule([], "codex", CATALOG);
  assert.deepEqual(rules, [{ provider: "codex" }]);
  assert.equal(getProviderSelectionState(rules, "codex"), "all");
  assert.equal(getModelSelectionState(rules, "codex", "gpt-5.4"), "inherited");
  assert.equal(isThinkingSelected(rules, "codex", "gpt-5.4", "high"), true);

  // Unchecking one thinking level under a provider-wide rule expands sibling models + remaining levels.
  rules = toggleThinkingRule(rules, "codex", "gpt-5.4", "low", CATALOG);
  assert.deepEqual(rules, [
    { provider: "codex", model: "gpt-5.4-mini" },
    { provider: "codex", model: "gpt-5.4", thinkingOptionId: "medium" },
    { provider: "codex", model: "gpt-5.4", thinkingOptionId: "high" },
  ]);
  assert.equal(getProviderSelectionState(rules, "codex"), "partial");
  assert.equal(getModelSelectionState(rules, "codex", "gpt-5.4"), "partial");
  assert.equal(isThinkingSelected(rules, "codex", "gpt-5.4", "low"), false);
  assert.equal(isThinkingSelected(rules, "codex", "gpt-5.4", "high"), true);

  // Re-checking "low" compacts gpt-5.4 back to model-wide { provider: "codex", model: "gpt-5.4" }.
  rules = toggleThinkingRule(rules, "codex", "gpt-5.4", "low", CATALOG);
  assert.deepEqual(rules, [
    { provider: "codex", model: "gpt-5.4-mini" },
    { provider: "codex", model: "gpt-5.4" },
  ]);

  // Toggling off gpt-5.4-mini removes only that model.
  rules = toggleModelRule(rules, "codex", "gpt-5.4-mini", CATALOG);
  assert.deepEqual(rules, [{ provider: "codex", model: "gpt-5.4" }]);
  assert.doesNotThrow(() => DispatchPoolSchema.parse(rules));
});

test("single-lock rules and unavailable/foreign rule detection preserve saved remote entries", () => {
  const locked = buildSingleRule("codex", "gpt-5.4", "high");
  assert.deepEqual(locked, [{ provider: "codex", model: "gpt-5.4", thinkingOptionId: "high" }]);
  assert.doesNotThrow(() => DispatchPoolSchema.parse(locked));
  assert.match(describeDispatchPool(locked, CATALOG), /单选锁定.*Codex.*GPT-5\.4.*high/);
  assert.match(describeDispatchPool([{ provider: "codex", model: "gpt-5.4" }], CATALOG), /全部等级：low\/medium\/high/);

  const mixed = [
    { provider: "codex", model: "gpt-5.4", thinkingOptionId: "high" },
    { provider: "offline-cli", model: "m1" },
    { provider: "remote-gemini", model: "gemini-3.1-pro", thinkingOptionId: "xhigh" },
  ];
  const unavailable = findUnavailableRules(mixed, CATALOG);
  assert.deepEqual(unavailable, [
    { provider: "offline-cli", model: "m1" },
    { provider: "remote-gemini", model: "gemini-3.1-pro", thinkingOptionId: "xhigh" },
  ]);

  // Toggling claude must NOT drop preserved foreign/unavailable rules.
  const updated = toggleProviderRule(mixed, "claude", CATALOG);
  assert.equal(updated.some((r) => r.provider === "remote-gemini"), true);
  assert.equal(updated.some((r) => r.provider === "offline-cli"), true);
  assert.equal(updated.some((r) => r.provider === "claude"), true);
  assert.equal(dispatchPoolsEqual(mixed, [...mixed].reverse()), true);
});

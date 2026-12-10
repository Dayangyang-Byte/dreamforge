// Smoke test for src/webmcp.js with a fake document.modelContext.
import assert from "node:assert/strict";

const registered = [];
let aborted = false;
globalThis.document = {
  modelContext: {
    registerTool: async (tool, { signal }) => {
      signal.addEventListener("abort", () => { aborted = true; });
      registered.push(tool);
    }
  }
};
const { registerImageTools } = await import("../src/webmcp.js");

const models = [
  { id: "forge", label: "Forge", creditCost: 0, qualityOptions: [] },
  { id: "gpt-image-2", label: "GPT Image 2", creditCost: 2, qualityOptions: [{ id: "1k", creditCost: 2 }, { id: "4k", creditCost: 5 }] }
];
const presets = [
  { id: "custom", label: "自定义", category: "custom", style: "custom", prompt: "" },
  { id: "ppt-cover", label: "PPT 封面", hint: "留白", category: "ppt", style: "s1", prompt: "生成一张16:9封面" },
  { id: "cat", label: "猫咪", hint: "橘猫", category: "art", style: "s2", prompt: "一只橘猫" }
];
const enText = { "ppt-cover": ["PPT Cover", "Whitespace"], cat: ["Cat", "Orange cat"] };
let state = { form: { prompt: "", model: "gpt-image-2", gptQuality: "1k", ratio: "16:9", ratioLocked: false, references: [] }, models, language: "zh", user: null };
let revealed = 0;
const cleanup = registerImageTools({
  models,
  getState: () => state,
  setForm: (updater) => { state = { ...state, form: updater(state.form) }; },
  waitForForm: async (isApplied) => isApplied(state.form),
  getEffectiveRatio: (form) => form.ratioLocked ? form.ratio : form.ratio,
  revealPrompt: () => { revealed += 1; },
  templates: { presets, enText, categoryLabels: { ppt: "PPT 设计" }, categoryEn: { ppt: "PPT Design" }, categoryOrder: ["custom", "ppt", "art", "empty"] }
});
assert.equal(registered.length, 4);
assert.ok(registered.every((tool) => tool.name.length <= 30 && tool.description.length <= 500));
const run = (name, args = {}) => registered.find((tool) => tool.name === name).execute(args);
const rejects = async (name, args, pattern) => assert.rejects(run(name, args), pattern);

const setup = JSON.parse(await run("get_image_setup"));
assert.deepEqual(setup.models[1].qualities, ["1k (2 credits)", "4k (5 credits)"]);
assert.equal(setup.templateCategories, undefined);
assert.ok(JSON.stringify(setup).length < 1500, "get_image_setup output should stay small");

const cats = JSON.parse(await run("list_prompt_templates"));
assert.equal(cats.categories[1].label, "PPT 设计");
const list = JSON.parse(await run("list_prompt_templates", { category: "art" }));
assert.equal(list.templates[0].label, "猫咪");
const listEn = JSON.parse(await run("list_prompt_templates", { category: "art", query: "orange" }));
assert.equal(listEn.templates[0].label, "猫咪");
await rejects("list_prompt_templates", { category: "nope" }, /Unknown category "nope". Valid ids: custom, ppt, art/);

const applied = JSON.parse(await run("apply_prompt_template", { template_id: "ppt-cover" }));
assert.equal(applied.promptFilled, true);
assert.equal(state.form.prompt, "生成一张16:9封面");
// A prompt that the user typed themselves is never overwritten by a template.
await run("set_image_prompt", { prompt: "用户自己写的提示词" });
const kept = JSON.parse(await run("apply_prompt_template", { template_id: "cat" }));
assert.equal(kept.promptKept, true);
assert.equal(state.form.prompt, "用户自己写的提示词");
assert.equal(state.form.promptTemplate, "cat");
await rejects("apply_prompt_template", { template_id: "nope" }, /Unknown template_id/);

const set = JSON.parse(await run("set_image_prompt", { prompt: "  一只橘猫坐在窗边 9:16 ", model: "gpt-image-2", quality: "4k", ratio: "9:16" }));
assert.equal(state.form.prompt, "一只橘猫坐在窗边 9:16");
assert.equal(state.form.gptQuality, "4k");
assert.equal(state.form.ratioLocked, true);
assert.equal(set.current.creditsPerImage, 5);
assert.equal(set.current.ratio, "9:16");
assert.equal(revealed, 2);
const free = JSON.parse(await run("set_image_prompt", { prompt: "x", model: "forge" }));
assert.equal(state.form.gptQuality, "4k");
assert.equal(free.current.creditsPerImage, 0);
await rejects("set_image_prompt", { prompt: "" }, /non-empty/);
await rejects("set_image_prompt", { prompt: "a".repeat(4001) }, /the limit is 4000/);
await rejects("set_image_prompt", { prompt: "x", model: "nope" }, /Unknown model "nope". Valid ids: forge, gpt-image-2/);
await rejects("set_image_prompt", { prompt: "x", model: "gpt-image-2", quality: "2k" }, /no quality "2k". Valid: 1k, 4k/);
await rejects("set_image_prompt", { prompt: "x", model: "forge", quality: "1k" }, /no quality options/);
await rejects("set_image_prompt", { prompt: "x", ratio: "5:4" }, /Unknown ratio "5:4"/);

cleanup();
assert.equal(aborted, true);
delete globalThis.document;
const noop = registerImageTools({ models });
assert.equal(typeof noop, "function");
noop();
assert.equal(registered.length, 4);
console.log("webmcp smoke test: all assertions passed");

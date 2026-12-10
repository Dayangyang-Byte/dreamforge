/*
 * WebMCP tools for DreamForge Studio (https://webmcp.org).
 *
 * A browser agent (Chrome / Edge with WebMCP, ChatGPT Desktop, ...) can read the
 * generator setup and prepare the form. Nothing here starts a generation or spends
 * credits: the user always presses the Generate button.
 *
 * When the browser has no WebMCP support, registerImageTools() is a no-op.
 */

const ratioIds = ["16:9", "9:16", "1:1", "3:4"];
const maxPromptLength = 4000;
const maxListedTemplates = 25;

const ratioText = {
  zh: { "16:9": "横图", "9:16": "竖图", "1:1": "方图", "3:4": "封面" },
  en: { "16:9": "Landscape", "9:16": "Portrait", "1:1": "Square", "3:4": "Cover" }
};

function modelContext() {
  if (typeof document !== "undefined" && document.modelContext?.registerTool) return document.modelContext;
  if (typeof navigator !== "undefined" && navigator.modelContext?.registerTool) return navigator.modelContext;
  return null;
}

function fail(message) {
  throw new Error(message);
}

function text(state, zh, en) {
  return state.language === "en" ? en : zh;
}

function currentModel(state) {
  return state.models.find((item) => item.id === state.form.model) || state.models[0] || null;
}

function creditCost(state, model, qualityId) {
  const quality = (model?.qualityOptions || []).find((item) => item.id === qualityId);
  return quality?.creditCost ?? model?.creditCost ?? 0;
}

function snapshot(state, getEffectiveRatio) {
  const { form } = state;
  const model = currentModel(state);
  return {
    model: model?.id || form.model,
    quality: model?.qualityOptions?.length ? form.gptQuality : undefined,
    ratio: getEffectiveRatio(form),
    referenceImages: form.references?.length || 0,
    promptCharacters: String(form.prompt || "").length,
    creditsPerImage: creditCost(state, model, form.gptQuality)
  };
}

function qualityOptions(model) {
  return (model?.qualityOptions || []).map((item) => `${item.id} (${item.creditCost} credits)`);
}

function templateLabel(template, state, enText) {
  if (state.language !== "en") return template.label || template.id;
  return enText?.[template.id]?.[0] || template.label || template.id;
}

function categoryLabel(categoryId, state, categoryLabels, categoryEn) {
  return state.language === "en" ? categoryEn?.[categoryId] || categoryLabels?.[categoryId] || categoryId
    : categoryLabels?.[categoryId] || categoryEn?.[categoryId] || categoryId;
}

export function registerImageTools(options) {
  const context = modelContext();
  if (!context) return () => {};

  const { getState, setForm, waitForForm, getEffectiveRatio, templates = {}, models = [] } = options;
  const modelIds = models.map((item) => item.id);
  const controller = new AbortController();
  const { signal } = controller;

  function readyState() {
    const state = getState();
    if (!state) fail("The app is still loading. Retry once.");
    return state;
  }

  const tools = [
    {
      name: "get_image_setup",
      description:
        "Read the DreamForge image generator setup: available models with credit cost per image, aspect ratios, " +
        "and the current form values. Read-only. Call it before set_image_prompt.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true },
      async execute() {
        const state = readyState();
        return JSON.stringify({
          language: state.language,
          signedIn: Boolean(state.user),
          models: state.models.map((item) => ({
            id: item.id,
            label: item.label,
            creditsPerImage: item.creditCost,
            ...(item.qualityOptions?.length ? { qualities: qualityOptions(item) } : {})
          })),
          ratios: ratioIds.map((id) => `${id} ${ratioText[state.language]?.[id] || ratioText.zh[id]}`),
          current: snapshot(state, getEffectiveRatio),
          nextStep: "Call set_image_prompt, then tell the user to review the form and press the Generate button themselves."
        });
      }
    },
    {
      name: "list_prompt_templates",
      description:
        "List DreamForge prompt templates. Without arguments it returns the categories; with a category id it returns " +
        "that category's templates (id, label, hint). Optional query narrows by keyword. Read-only.",
      inputSchema: {
        type: "object",
        properties: {
          category: { type: "string", description: "Category id from get_image_setup, e.g. ppt, portrait, infographic" },
          query: { type: "string", description: "Case-insensitive keyword matched against id, label and hint" }
        },
        additionalProperties: false
      },
      annotations: { readOnlyHint: true },
      async execute(args = {}) {
        const state = readyState();
        const presets = templates.presets || [];
        const category = typeof args.category === "string" ? args.category : "";
        const query = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";

        if (!category) {
          return JSON.stringify({
            categories: (templates.categoryOrder || []).map((id) => {
              const count = presets.filter((template) => template.category === id).length;
              return count ? { id, label: categoryLabel(id, state, templates.categoryLabels, templates.categoryEn), count } : null;
            }).filter(Boolean),
            hint: "Call again with a category id to list its templates."
          });
        }

        const known = (templates.categoryOrder || []).filter((id) => presets.some((template) => template.category === id));
        if (!known.includes(category)) fail(`Unknown category "${category}". Valid ids: ${known.join(", ")}`);

        const matches = presets.filter((template) => template.category === category).filter((template) => {
          if (!query) return true;
          return [template.id, template.label, template.hint, templates.enText?.[template.id]?.join(" ")]
            .some((value) => String(value || "").toLowerCase().includes(query));
        });
        const shown = matches.slice(0, maxListedTemplates);
        return JSON.stringify({
          category,
          total: matches.length,
          templates: shown.map((template) => ({
            id: template.id,
            label: templateLabel(template, state, templates.enText),
            hint: state.language === "en" ? templates.enText?.[template.id]?.[1] || template.hint : template.hint
          })),
          ...(matches.length > shown.length ? { truncated: true, hint: `Only the first ${shown.length} are shown. Narrow with query.` } : {})
        });
      }
    },
    {
      name: "apply_prompt_template",
      description:
        "Select a DreamForge prompt template (see list_prompt_templates). It sets the template, category and style, " +
        "and fills the prompt box with the template's prompt unless the user already typed their own prompt. " +
        "It never starts a generation.",
      inputSchema: {
        type: "object",
        properties: { template_id: { type: "string", description: "Template id from list_prompt_templates" } },
        required: ["template_id"],
        additionalProperties: false
      },
      async execute(args = {}) {
        const state = readyState();
        const id = typeof args.template_id === "string" ? args.template_id.trim() : "";
        const template = (templates.presets || []).find((item) => item.id === id);
        if (!template) fail(`Unknown template_id "${args.template_id}". Call list_prompt_templates to get valid ids.`);

        const presetPrompts = new Set((templates.presets || []).map((item) => item.prompt).filter(Boolean));
        const willFill = Boolean(template.prompt) && (!state.form.prompt || presetPrompts.has(state.form.prompt));
        setForm((current) => ({
          ...current,
          promptTemplate: template.id,
          category: template.category || current.category,
          style: template.style || current.style,
          prompt: willFill ? template.prompt : current.prompt
        }));
        const applied = await waitForForm((form) => form.promptTemplate === template.id);
        if (!applied) fail("The form did not update in time. Retry once.");

        return JSON.stringify({
          ok: true,
          template: { id: template.id, label: templateLabel(template, state, templates.enText) },
          promptFilled: willFill,
          ...(!willFill ? { promptKept: true, hint: "The user's own prompt was kept. Use set_image_prompt to replace it." } : {}),
          current: snapshot(readyState(), getEffectiveRatio),
          nextStep: "Tell the user to review the form and press the Generate button themselves."
        });
      }
    },
    {
      name: "set_image_prompt",
      description:
        "Fill the DreamForge image prompt box and optionally choose model, quality and aspect ratio. The prompt may be " +
        "written in Chinese or English, e.g. \"一只橘猫坐在窗边，水彩风格\". It only prepares the form; the user presses " +
        "the Generate button, so nothing is spent by this call.",
      inputSchema: {
        type: "object",
        properties: {
          prompt: { type: "string", description: `Complete image prompt, 1-${maxPromptLength} characters` },
          model: { type: "string", enum: modelIds, description: "Model id from get_image_setup. Omit to keep the current model" },
          quality: { type: "string", description: "Quality id for models that have qualities (1k, 2k, 4k). Omit to keep the current one" },
          ratio: { type: "string", enum: ratioIds, description: "Aspect ratio. Omit to let the app infer it from the prompt or keep the current one" }
        },
        required: ["prompt"],
        additionalProperties: false
      },
      async execute(args = {}) {
        const state = readyState();
        const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
        if (!prompt) fail("prompt is required and must be a non-empty string.");
        if (prompt.length > maxPromptLength) fail(`prompt is ${prompt.length} characters; the limit is ${maxPromptLength}. Shorten it.`);

        const model = args.model === undefined ? currentModel(state) : state.models.find((item) => item.id === args.model) || null;
        if (!model) fail(`Unknown model "${args.model}". Valid ids: ${state.models.map((item) => item.id).join(", ")}`);
        const choices = model.qualityOptions || [];
        const quality = args.quality === undefined
          ? (choices.some((item) => item.id === state.form.gptQuality) ? state.form.gptQuality : choices[0]?.id)
          : args.quality;
        if (args.quality !== undefined && !choices.some((item) => item.id === quality)) {
          fail(choices.length
            ? `Model "${model.id}" has no quality "${quality}". Valid: ${choices.map((item) => item.id).join(", ")}.`
            : `Model "${model.id}" has no quality options. Omit quality.`);
        }
        if (args.ratio !== undefined && !ratioIds.includes(args.ratio)) fail(`Unknown ratio "${args.ratio}". Valid: ${ratioIds.join(", ")}`);

        setForm((current) => ({
          ...current,
          prompt,
          model: model.id,
          ...(quality ? { gptQuality: quality } : {}),
          ...(args.ratio !== undefined ? { ratio: args.ratio, ratioLocked: true } : {})
        }));
        const applied = await waitForForm((form) => form.prompt === prompt && form.model === model.id);
        if (!applied) fail("The form did not update in time. Retry once.");
        options.revealPrompt?.();

        const latest = readyState();
        return JSON.stringify({
          ok: true,
          current: snapshot(latest, getEffectiveRatio),
          nextStep: text(
            latest,
            "让用户检查表单后自己点「立即生成」。",
            "Tell the user to review the form and press the Generate button themselves."
          )
        });
      }
    }
  ];

  try {
    Promise.all(tools.map((tool) => context.registerTool(tool, { signal }))).catch((error) => {
      controller.abort();
      console.warn("[webmcp] tool registration failed", error);
    });
  } catch (error) {
    controller.abort();
    console.warn("[webmcp] tool registration failed", error);
  }

  return () => controller.abort();
}

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  Clock3,
  Coins,
  Download,
  Film,
  ImagePlus,
  Loader2,
  Play,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  X
} from "lucide-react";
import { checkCopyrightPrompt } from "../server/video-guard.js";

const ACTIVE_STATUSES = new Set([
  "reserved",
  "submitting",
  "queued",
  "running",
  "saving",
  "uncertain",
  "needs_attention"
]);

const textByLanguage = {
  zh: {
    eyebrow: "DreamForge 视频工作室",
    title: "让一张图，动起来。",
    subtitle: "上传首帧，写下一个动作或镜头变化，生成一段 720P 短片。",
    rateLabel: "统一计费",
    perSecond: "积分 / 秒",
    cnyHint: "积分不足？前往会员中心充值",
    stepFrame: "上传首帧（必填）＋参考素材（可选）",
    stepFrameHint: "首帧必填；可加尾帧、参考图和参考视频，建议画面清晰、主体明确",
    dropTitle: "点击或拖拽上传首帧",
    dropHint: "支持 JPG、PNG、WebP，最大 12MB",
    replace: "更换",
    remove: "移除",
    ratioFollow: "比例跟随首帧",
    stepPrompt: "描述画面",
    stepPromptHint: "写清人物动作、镜头运动或环境变化，越具体越可控",
    promptPlaceholder: "例如：清晨薄雾中，女孩慢慢抬头看向镜头，头发被微风轻轻吹动，镜头缓慢向前推进。",
    promptCount: "字",
    tips: ["镜头缓慢推进", "微风吹动头发和衣角", "固定机位，光影自然流动"],
    stepSettings: "生成设置",
    model: "模型",
    modelFast: "更快出片",
    modelMini: "轻量生成",
    duration: "时长",
    seconds: "秒",
    resolution: "输出规格",
    resolutionValue: "720P · MP4",
    ratioValue: "画面比例跟随首帧",
    costLabel: "本次预计消耗",
    balance: "当前余额",
    submit: "开始生成视频",
    submitting: "正在提交…",
    disabled: "视频生成服务暂未开放",
    loginHint: "登录后即可生成并保存作品",
    needLogin: "请先登录",
    needFrame: "请先上传一张首帧图片",
    needPrompt: "请填写画面描述",
    promptTooLong: "画面描述超过字数限制",
    frameInvalid: "图片无法解析，请更换 JPG、PNG 或 WebP 图片",
    frameTooSmall: "图片尺寸过小，请上传宽度和高度都至少 64px 的图片",
    frameRatio: "首帧比例暂不支持，请使用常规横图或竖图",
    frameTooLarge: "图片过大，请换一张更小的图片",
    frameReady: "首帧已就绪",
    extraOptional: "可选素材",
    lastFrame: "尾帧",
    lastFrameHint: "可选，指定最后一帧落在哪里",
    addLastFrame: "上传尾帧",
    referenceImages: "参考图",
    referenceImagesHint: "可选，最多 {count} 张",
    addReferenceImages: "添加参考图",
    referenceVideos: "参考视频",
    referenceVideosHint: "可选，最多 {count} 段，MP4 / WebM / MOV",
    addReferenceVideos: "添加参考视频",
    imageLimit: "图片素材最多 {count} 张（首帧 + 尾帧 + 参考图）",
    referenceVideoLimit: "参考视频最多 {count} 段",
    referenceVideoInvalid: "请上传 MP4、WebM 或 MOV 格式的参考视频",
    referenceVideoTooLarge: "参考视频过大，请换一个小一点的文件",
    extraReady: "已添加",
    idleTitle: "你的短片会出现在这里",
    idleHint: "上传首帧并写下描述，生成结果会自动保存在历史记录。",
    idleTags: ["720P", "5 / 10 秒", "MP4 下载"],
    runningTitle: "正在生成你的短片",
    runningHint: "通常需要 1–2 分钟，可以留在本页等待",
    elapsed: "已用时",
    stepSubmitted: "已提交",
    stepGenerating: "视频生成中",
    stepSaving: "下载与校验",
    confirmingTitle: "正在确认任务状态",
    confirmingHint: "任务状态暂时待确认，积分已暂时保留；确认失败后会自动退回。",
    pendingNote: "任务已提交，正在等待结果。生成失败会自动全额退回积分。",
    runningNote: "已预扣 {cost} 积分。生成失败会自动全额退回，不会重复扣费。",
    successTitle: "短片已生成",
    successNote: "视频已保存到历史记录，本次消耗 {cost} 积分。",
    download: "下载 MP4",
    generateAnother: "再生成一条",
    errorTitle: "这次没有生成成功",
    refundedNote: "本次未完成，预扣的积分已全额退回。",
    pendingRefundNote: "本次未完成，积分退回正在核对中。",
    refundDetail: "{cost} 积分已退回余额。",
    errorDetail: "原因：{reason}",
    retry: "重新生成",
    policyTitle: "计费与退款说明",
    policies: [
      ["按秒计费", "5 积分 / 秒；5 秒 25 积分，10 秒 50 积分。"],
      ["失败全额退回", "提交时预扣积分，生成失败会自动全额退回，不会重复扣费。"],
      ["刷新不丢任务", "任务与成片保存在服务器，可在下方历史记录继续查看和下载。"]
    ],
    historyTitle: "最近生成",
    historyEmpty: "还没有视频记录，做出你的第一条短片吧。",
    historyLoading: "正在读取历史记录…",
    selectJob: "查看这条作品",
    noMoreJobs: "仅展示最近 {count} 条记录",
    statusSucceeded: "已完成",
    statusFailed: "已失败",
    statusRunning: "生成中",
    statusQueued: "排队中",
    statusConfirming: "确认中",
    modelLabel: "模型",
    durationLabel: "时长",
    creditsLabel: "积分",
    jobPromptEmpty: "未填写画面描述",
    serviceDisabled: "视频生成服务暂未开放，请稍后再来。",
    configFailed: "读取服务配置失败，请刷新页面重试。",
    loadJobsFailed: "读取历史记录失败，请稍后重试。",
    pollFailed: "任务状态查询暂时失败，正在重试…",
    unknownError: "请稍后重试",
    closeNotice: "关闭提示"
  },
  en: {
    eyebrow: "DreamForge Video Studio",
    title: "Bring an image to life.",
    subtitle: "Upload a first frame, describe an action or camera move, and generate a 720P short video.",
    rateLabel: "Simple pricing",
    perSecond: "credits / sec",
    cnyHint: "Need more credits? Top up in Member Center",
    stepFrame: "Upload first frame (required) + optional inputs",
    stepFrameHint: "First frame required; add a last frame, reference images and reference videos if you have them",
    dropTitle: "Click or drag to upload a first frame",
    dropHint: "JPG, PNG, WebP · up to 12MB",
    replace: "Replace",
    remove: "Remove",
    ratioFollow: "Aspect ratio follows frame",
    stepPrompt: "Describe the motion",
    stepPromptHint: "Mention actions, camera movement or environmental change for more control",
    promptPlaceholder: "For example: In morning mist, a girl slowly looks up at the camera, her hair moving in the breeze as the camera pushes in.",
    promptCount: "chars",
    tips: ["Slow camera push-in", "Wind moves hair and clothes", "Fixed camera, shifting light"],
    stepSettings: "Settings",
    model: "Model",
    modelFast: "Faster generation",
    modelMini: "Lightweight generation",
    duration: "Duration",
    seconds: "sec",
    resolution: "Output",
    resolutionValue: "720P · MP4",
    ratioValue: "Aspect ratio follows frame",
    costLabel: "Estimated cost",
    balance: "Balance",
    submit: "Generate video",
    submitting: "Submitting…",
    disabled: "Video generation is currently unavailable",
    loginHint: "Log in to generate and save videos",
    needLogin: "Please log in first",
    needFrame: "Upload a first-frame image first",
    needPrompt: "Add a motion description",
    promptTooLong: "Description exceeds the character limit",
    frameInvalid: "Could not read this image. Try JPG, PNG or WebP.",
    frameTooSmall: "Image is too small. Width and height must be at least 64px.",
    frameRatio: "Unsupported frame aspect ratio. Use a regular landscape or portrait image.",
    frameTooLarge: "Image is too large. Try a smaller file.",
    frameReady: "First frame ready",
    extraOptional: "Optional inputs",
    lastFrame: "Last frame",
    lastFrameHint: "Optional. Pin where the final frame lands.",
    addLastFrame: "Add last frame",
    referenceImages: "Reference images",
    referenceImagesHint: "Optional, up to {count} images",
    addReferenceImages: "Add reference images",
    referenceVideos: "Reference videos",
    referenceVideosHint: "Optional, up to {count} · MP4 / WebM / MOV",
    addReferenceVideos: "Add reference videos",
    imageLimit: "At most {count} images in total (first frame + last frame + reference images)",
    referenceVideoLimit: "At most {count} reference videos",
    referenceVideoInvalid: "Upload MP4, WebM or MOV reference videos",
    referenceVideoTooLarge: "Reference video is too large. Try a smaller file.",
    extraReady: "Added",
    idleTitle: "Your video will appear here",
    idleHint: "Upload a frame and write a prompt. Results are saved automatically in History.",
    idleTags: ["720P", "5 / 10 sec", "MP4 download"],
    runningTitle: "Generating your video",
    runningHint: "Usually takes 1–2 minutes. You can wait on this page.",
    elapsed: "Elapsed",
    stepSubmitted: "Submitted",
    stepGenerating: "Generating video",
    stepSaving: "Downloading & validating",
    confirmingTitle: "Checking task status",
    confirmingHint: "Task status is pending confirmation and credits are on hold. They will be refunded if it fails.",
    pendingNote: "Task submitted and waiting for a result. Failed generations are fully refunded automatically.",
    runningNote: "{cost} credits are on hold. If generation fails, they are fully refunded automatically with no duplicate charge.",
    successTitle: "Video ready",
    successNote: "Saved to History. {cost} credits used for this generation.",
    download: "Download MP4",
    generateAnother: "Generate another",
    errorTitle: "Generation did not complete",
    refundedNote: "This attempt did not complete. The credits on hold were fully refunded.",
    pendingRefundNote: "This attempt did not complete. The refund is being reconciled.",
    refundDetail: "{cost} credits returned to your balance.",
    errorDetail: "Reason: {reason}",
    retry: "Try again",
    policyTitle: "Billing & refunds",
    policies: [
      ["Per-second billing", "5 credits / sec; 5 seconds = 25 credits, 10 seconds = 50 credits."],
      ["Full refund on failure", "Credits are held on submit and fully refunded if generation fails. No duplicate charges."],
      ["Tasks survive refresh", "Tasks and results are stored on the server. Continue or download from History below."]
    ],
    historyTitle: "Recent generations",
    historyEmpty: "No videos yet. Create your first short video.",
    historyLoading: "Loading history…",
    selectJob: "View this result",
    noMoreJobs: "Showing the latest {count} records",
    statusSucceeded: "Completed",
    statusFailed: "Failed",
    statusRunning: "Generating",
    statusQueued: "Queued",
    statusConfirming: "Confirming",
    modelLabel: "Model",
    durationLabel: "Duration",
    creditsLabel: "Credits",
    jobPromptEmpty: "No prompt",
    serviceDisabled: "Video generation is currently unavailable. Please check back later.",
    configFailed: "Could not load service configuration. Refresh and try again.",
    loadJobsFailed: "Could not load history. Try again later.",
    pollFailed: "Status check failed temporarily. Retrying…",
    unknownError: "Please try again later",
    closeNotice: "Dismiss"
  }
};

const ERROR_MESSAGES_EN = {
  INVALID_FRAME: "The first-frame image could not be processed. Try another image.",
  FRAME_TOO_LARGE: "The image is too large. Try a smaller file.",
  PROMPT_TOO_LONG: "Description exceeds the character limit.",
  INSUFFICIENT_CREDITS: "Not enough credits.",
  ACTIVE_JOB_EXISTS: "You already have an active video task.",
  IDEMPOTENCY_CONFLICT: "The same request key was used with different inputs. Please try again.",
  SERVICE_DISABLED: "Video generation is currently unavailable.",
  PROMPT_REJECTED: "The description did not pass content review. Please revise it."
};

function makeIdempotencyKey() {
  if (typeof crypto?.randomUUID === "function") return crypto.randomUUID();
  return `video-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

function absoluteMedia(url, apiBase) {
  if (!url) return "";
  if (/^(https?:|data:|blob:)/i.test(url)) return url;
  if (!apiBase) return url;
  return `${apiBase.replace(/\/+$/, "")}${url.startsWith("/") ? "" : "/"}${url}`;
}

function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return "";
  if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  if (value >= 1024) return `${Math.round(value / 1024)} KB`;
  return `${value} B`;
}

function formatElapsed(seconds) {
  const safe = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(safe / 60);
  const rest = safe % 60;
  return `${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
}

function formatJobDate(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (part) => String(part).padStart(2, "0");
  return `${date.getMonth() + 1}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return {};
  }
}

function readVideoDuration(file) {
  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.preload = "metadata";
    video.onloadedmetadata = () => {
      const seconds = Number.isFinite(video.duration) ? video.duration : 0;
      URL.revokeObjectURL(objectUrl);
      resolve(seconds > 0 ? Math.round(seconds * 10) / 10 : 0);
    };
    video.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(0);
    };
    video.src = objectUrl;
  });
}

function estimateVideoCredits(config, modelId, duration, referenceDurationSec = 0) {
  const unitPrice = Number(config?.videoTokenPrices?.[modelId] || 0);
  if (!unitPrice) return { tokens: 0, credits: Math.ceil(Number(config?.creditPerSecond || 5) * Number(duration || 5)) };
  const seconds = Math.max(0, Number(duration) || 0) + Math.max(0, Number(referenceDurationSec) || 0);
  const tokens = Math.ceil(((seconds * 24) + 1) * 1280 * 720 / 1024);
  const credits = Math.ceil(
    (tokens * (1 + Number(config?.videoEstimateBufferRate || 0)) * unitPrice * (1 + Number(config?.videoMarkupRate || 0))) /
      Number(config?.creditCnyRate || 0.1)
  );
  return { tokens, credits };
}

function prepareFrame(file, maxFrameBytes) {
  return new Promise((resolve, reject) => {
    if (!file || !/^image\/(png|jpeg|jpg|webp)$/i.test(file.type || "")) {
      reject(new Error("INVALID_FRAME"));
      return;
    }
    const objectUrl = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(objectUrl);
      const width = image.naturalWidth || 0;
      const height = image.naturalHeight || 0;
      if (!width || !height) {
        reject(new Error("INVALID_FRAME"));
        return;
      }
      if (width < 64 || height < 64) {
        reject(new Error("FRAME_TOO_SMALL"));
        return;
      }
      const ratio = width / height;
      if (ratio < 0.25 || ratio > 4) {
        reject(new Error("FRAME_RATIO"));
        return;
      }
      const maxEdge = 1920;
      const scale = Math.min(1, maxEdge / Math.max(width, height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const context = canvas.getContext("2d");
      if (!context) {
        reject(new Error("INVALID_FRAME"));
        return;
      }
      context.fillStyle = "#0b1020";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const maxDataUrlLength = Math.ceil((maxFrameBytes * 4) / 3) - 64;
      let quality = 0.9;
      let dataUrl = canvas.toDataURL("image/jpeg", quality);
      while (dataUrl.length > maxDataUrlLength && quality > 0.55) {
        quality -= 0.08;
        dataUrl = canvas.toDataURL("image/jpeg", quality);
      }
      if (dataUrl.length > maxDataUrlLength) {
        reject(new Error("FRAME_TOO_LARGE"));
        return;
      }
      resolve({
        dataUrl,
        width: canvas.width,
        height: canvas.height,
        name: file.name || "first-frame.jpg"
      });
    };
    image.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error("INVALID_FRAME"));
    };
    image.src = objectUrl;
  });
}

function failureBriefForJob(job, language) {
  if (!job) return { brief: "生成未完成", advice: "" };
  const code = String(job.errorCode || "");
  const raw = String(job.error || "");
  const isZh = language !== "en";
  if (code === "create_rate_limited") {
    return {
      brief: isZh ? "通道繁忙，系统正在自动排队重试" : "Channel busy — auto-retrying",
      advice: isZh ? "请勿重复提交，排队超时未成功会自动全额退回积分。" : "Please do not resubmit; a timeout refunds automatically."
    };
  }
  if (code === "upstream_copyright" || /版权|copyright/i.test(raw)) {
    return {
      brief: isZh ? "因涉及受版权保护的作品元素未通过审核" : "Flagged for copyrighted characters or visual elements",
      advice: isZh
        ? "建议：换用原创参考图，或把作品名、角色名改为发色、服装、画风等外观描述后再试。"
        : "Tip: use an original reference image or describe hair color, outfit, and art style instead of character names."
    };
  }
  if (code === "upstream_portrait" || /真人肖像/.test(raw)) {
    return {
      brief: isZh ? "因参考素材涉及真人肖像限制未通过审核" : "Blocked by real-person portrait restrictions",
      advice: isZh ? "建议：换用插画、动漫类原创参考图后重试。" : "Tip: switch to an original illustration or anime-style reference image."
    };
  }
  if (code === "upstream_content_policy" || /内容安全|敏感|安全审核/.test(raw)) {
    return {
      brief: isZh ? "因提示词或参考图中的敏感元素未通过内容安全审核" : "Flagged by content safety review",
      advice: isZh ? "建议：调整画面描述、去掉敏感指向，或换一张更干净的参考图重试。" : "Tip: adjust the prompt or use a different reference image."
    };
  }
  if (code === "upstream_quota" || code === "upstream_rate_limit" || /通道繁忙|排队超时|触发限流/.test(raw)) {
    return {
      brief: isZh ? "通道繁忙或排队超时未完成出片" : "Generation channel busy or timed out in queue",
      advice: isZh ? "建议：稍等片刻重新提交，或切换另一档模型试试。" : "Tip: try again shortly or switch to another model."
    };
  }
  if (code === "upstream_rejected" || code === "INVALID_FRAME" || code === "FRAME_TOO_LARGE" || /参数或参考素材|尺寸、比例/.test(raw)) {
    return {
      brief: isZh ? "图片参数或素材规格与所选模型要求不符" : "Image parameters or specs not supported by this model",
      advice: isZh ? "建议：换用常规比例的清晰 JPG/PNG 图片，并适当减少参考图数量后重试。" : "Tip: use standard-aspect JPG/PNG images and fewer reference images."
    };
  }
  const clean = raw.replace(/[。\s]*本次预扣积分已全额退回。?$/g, "").replace(/\s+/g, " ").trim();
  return {
    brief: clean ? (clean.length > 56 ? `${clean.slice(0, 56)}…` : clean) : (isZh ? "本次生成未完成" : "Generation failed"),
    advice: isZh ? "可点击右侧「改提示词/素材」微调后重试，或直接重跑（重新计费）。" : "Edit your prompt or material, or rerun."
  };
}

function localizeJobError(job, language, copy) {
  if (!job) return "";
  if (language === "en") {
    if (job.errorCode && ERROR_MESSAGES_EN[job.errorCode]) return ERROR_MESSAGES_EN[job.errorCode];
    return job.error || copy.unknownError;
  }
  return job.error || copy.unknownError;
}

export default function VideoPage({
  apiBase = "",
  token = "",
  user = null,
  language = "zh",
  onNeedLogin,
  onCreditsChanged
}) {
  const copy = textByLanguage[language] || textByLanguage.zh;
  const [config, setConfig] = useState(null);
  const [configLoading, setConfigLoading] = useState(true);
  const [configError, setConfigError] = useState("");
  const [modelId, setModelId] = useState("fast");
  const [duration, setDuration] = useState(5);
  const [prompt, setPrompt] = useState("");
  const [frame, setFrame] = useState(null);
  const [lastFrame, setLastFrame] = useState(null);
  const [referenceImages, setReferenceImages] = useState([]);
  const [referenceVideos, setReferenceVideos] = useState([]);
  const [frameBusy, setFrameBusy] = useState(false);
  const [frameError, setFrameError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [repeatConfirm, setRepeatConfirm] = useState(null);
  const [repeatChecked, setRepeatChecked] = useState(false);
  const [cooldownUntil, setCooldownUntil] = useState(0);
  const [cooldownNow, setCooldownNow] = useState(() => Date.now());
  const [rerunModal, setRerunModal] = useState(null);
  const [rerunning, setRerunning] = useState(false);
  const [job, setJob] = useState(null);
  const [historyJobs, setHistoryJobs] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [pollError, setPollError] = useState("");
  const [elapsed, setElapsed] = useState(0);
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef(null);
  const lastFrameInputRef = useRef(null);
  const referenceImagesInputRef = useRef(null);
  const referenceVideosInputRef = useRef(null);
  const idempotencyRef = useRef({ key: "", signature: "" });
  const lastJobStatusRef = useRef("");

  const maxPromptLength = Number(config?.maxPromptLength || 500);
  const creditPerSecond = Number(config?.creditPerSecond || 5);
  const creditCnyRate = Number(config?.creditCnyRate || 0.1);
  const maxFrameBytes = Number(config?.maxFrameBytes || 12 * 1024 * 1024);
  const maxImages = Number(config?.maxImages || 9);
  const maxReferenceVideos = Number(config?.maxReferenceVideos || 3);
  const maxReferenceVideoBytes = Number(config?.maxReferenceVideoBytes || 100 * 1024 * 1024);
  const durations = Array.isArray(config?.durations) && config.durations.length ? config.durations : [5, 10];
  const models = useMemo(() => {
    const list = Array.isArray(config?.models) && config.models.length ? config.models : [
      { id: "fast", label: "Fast", description: copy.modelFast },
      { id: "mini", label: "Mini", description: copy.modelMini }
    ];
    return list;
  }, [config, copy]);
  const selectedModel = models.find((item) => item.id === modelId) || models[0];
  const modelLabel = selectedModel ? (language === "zh" ? `${selectedModel.label} · ${selectedModel.id === "fast" ? copy.modelFast : copy.modelMini}` : selectedModel.label) : "";
  const referenceDurationSec = referenceVideos.reduce((sum, item) => sum + Number(item.durationSec || 0), 0);
  const videoEstimate = estimateVideoCredits(config, modelId, duration, referenceDurationSec);
  const cost = videoEstimate.credits;
  const copyrightCheck = useMemo(() => checkCopyrightPrompt(prompt), [prompt]);
  const copyrightBlocked = Boolean(prompt.trim()) && !copyrightCheck.ok;
  const cooldownRemainingSec = Math.max(0, Math.ceil((cooldownUntil - cooldownNow) / 1000));

  useEffect(() => {
    if (!cooldownUntil || cooldownUntil <= Date.now()) return undefined;
    setCooldownNow(Date.now());
    const timer = window.setInterval(() => {
      const now = Date.now();
      setCooldownNow(now);
      if (now >= cooldownUntil) window.clearInterval(timer);
    }, 250);
    return () => window.clearInterval(timer);
  }, [cooldownUntil]);
  const estimatedCny = Number((cost * creditCnyRate).toFixed(2));
  const hasTokenPricing = Boolean(Number(config?.videoTokenPrices?.[modelId] || 0));
  const fiveSecCredits = estimateVideoCredits(config, modelId, 5, referenceDurationSec).credits;
  const tenSecCredits = estimateVideoCredits(config, modelId, 10, referenceDurationSec).credits;
  const settleNoteText = language === "zh"
    ? "实际以生成用量为准，多退少补"
    : "Charged by actual usage — excess refunded, shortfall topped up";
  const policies = hasTokenPricing
    ? (language === "zh"
      ? [
          ["按实际用量计费", `提交先按预估用量预扣（当前参考素材下 5 秒约 ${fiveSecCredits} 积分、10 秒约 ${tenSecCredits} 积分），实际以生成用量为准，多退少补。`],
          copy.policies[1],
          copy.policies[2]
        ]
      : [
          ["Usage-based billing", `Credits are held by estimate (about ${fiveSecCredits} for 5s, ${tenSecCredits} for 10s with current reference inputs), then ${settleNoteText.toLowerCase()}.`],
          copy.policies[1],
          copy.policies[2]
        ])
    : copy.policies;
  const isActive = Boolean(job && ACTIVE_STATUSES.has(job.status));
  const isSavingOrConfirming = job && ["saving", "uncertain", "needs_attention"].includes(job.status);
  const frameDataUrl = frame?.dataUrl || "";
  const promptLength = prompt.length;
  const promptTooLong = promptLength > maxPromptLength;

  function frameErrorMessage(code) {
    if (code === "FRAME_TOO_SMALL") return copy.frameTooSmall;
    if (code === "FRAME_RATIO") return copy.frameRatio;
    if (code === "FRAME_TOO_LARGE") return copy.frameTooLarge;
    return copy.frameInvalid;
  }

  useEffect(() => {
    let cancelled = false;
    fetch(`${apiBase}/api/video/config`, { cache: "no-store" })
      .then(async (response) => ({ response, data: await readJson(response) }))
      .then(({ response, data }) => {
        if (cancelled) return;
        if (!response.ok || !data.config) throw new Error(data.error || copy.configFailed);
        setConfig(data.config);
        setConfigError("");
        const first = data.config.models?.[0]?.id || "fast";
        setModelId((current) => (data.config.models?.some((item) => item.id === current) ? current : first));
        if (Array.isArray(data.config.durations) && data.config.durations.length && !data.config.durations.includes(duration)) {
          setDuration(data.config.durations[0]);
        }
      })
      .catch((error) => {
        if (!cancelled) setConfigError(error?.message || copy.configFailed);
      })
      .finally(() => {
        if (!cancelled) setConfigLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiBase]);

  useEffect(() => {
    if (!token) {
      setHistoryJobs([]);
      return undefined;
    }
    let cancelled = false;
    setHistoryLoading(true);
    fetch(`${apiBase}/api/video/jobs?limit=12`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store"
    })
      .then(async (response) => ({ response, data: await readJson(response) }))
      .then(({ response, data }) => {
        if (cancelled) return;
        if (!response.ok) throw new Error(data.error || copy.loadJobsFailed);
        const list = Array.isArray(data.jobs) ? data.jobs : [];
        setHistoryJobs(list);
        setHistoryError("");
        if (data.activeJob) {
          setJob((current) => (current && ACTIVE_STATUSES.has(current.status) ? current : data.activeJob));
        }
      })
      .catch((error) => {
        if (!cancelled) setHistoryError(error?.message || copy.loadJobsFailed);
      })
      .finally(() => {
        if (!cancelled) setHistoryLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiBase, token, language]);

  async function reloadJobs() {
    if (!token) return;
    try {
      const response = await fetch(`${apiBase}/api/video/jobs?limit=12`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store"
      });
      const data = await readJson(response);
      if (!response.ok) throw new Error(data.error || copy.loadJobsFailed);
      setHistoryJobs(Array.isArray(data.jobs) ? data.jobs : []);
      setHistoryError("");
    } catch (error) {
      setHistoryError(error?.message || copy.loadJobsFailed);
    }
  }

  useEffect(() => {
    if (!job?.id || !token || !ACTIVE_STATUSES.has(job.status)) {
      setPollError("");
      return undefined;
    }
    let cancelled = false;
    let timer = null;
    let failures = 0;
    const statusAtStart = job.status;
    const poll = async () => {
      try {
        const response = await fetch(`${apiBase}/api/video/jobs/${encodeURIComponent(job.id)}`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store"
        });
        const data = await readJson(response);
        if (cancelled) return;
        if (!response.ok) throw new Error(data.error || copy.pollFailed);
        failures = 0;
        setPollError("");
        const nextJob = data.job;
        if (nextJob) {
          setJob((current) => (current && current.id === nextJob.id ? nextJob : current));
          setHistoryJobs((current) => current.map((item) => (item.id === nextJob.id ? { ...item, ...nextJob } : item)));
          if (!ACTIVE_STATUSES.has(nextJob.status)) {
            onCreditsChanged?.();
            reloadJobs();
            return;
          }
        }
      } catch (error) {
        if (cancelled) return;
        failures += 1;
        if (failures >= 2) setPollError(copy.pollFailed);
      }
      if (!cancelled) timer = window.setTimeout(poll, statusAtStart === "needs_attention" ? 6000 : 3000);
    };
    timer = window.setTimeout(poll, 2500);
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiBase, token, job?.id, job?.status, language]);

  useEffect(() => {
    const status = job?.status || "";
    if (lastJobStatusRef.current && lastJobStatusRef.current !== status && !ACTIVE_STATUSES.has(status)) {
      onCreditsChanged?.();
    }
    lastJobStatusRef.current = status;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job?.status]);

  useEffect(() => {
    if (!job || !ACTIVE_STATUSES.has(job.status)) {
      setElapsed(0);
      return undefined;
    }
    const startedAt = (() => {
      const parsed = Date.parse(job.createdAt || "");
      return Number.isFinite(parsed) ? parsed : Date.now();
    })();
    const tick = () => {
      setElapsed(Math.max(0, Math.round((Date.now() - startedAt) / 1000)));
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [job?.id, job?.status, job?.createdAt]);

  async function handleFrameFile(file) {
    if (!file) return;
    setFrameError("");
    setFrameBusy(true);
    try {
      const prepared = await prepareFrame(file, maxFrameBytes);
      setFrame(prepared);
      idempotencyRef.current = { key: "", signature: "" };
    } catch (error) {
      setFrameError(frameErrorMessage(error?.message));
    } finally {
      setFrameBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  function removeFrame() {
    setFrame(null);
    setFrameError("");
    idempotencyRef.current = { key: "", signature: "" };
  }

  async function handleLastFrameFile(file) {
    if (!file) return;
    setFrameError("");
    setFrameBusy(true);
    try {
      setLastFrame(await prepareFrame(file, maxFrameBytes));
      idempotencyRef.current = { key: "", signature: "" };
    } catch (error) {
      setFrameError(frameErrorMessage(error?.message));
    } finally {
      setFrameBusy(false);
      if (lastFrameInputRef.current) lastFrameInputRef.current.value = "";
    }
  }

  function removeLastFrame() {
    setLastFrame(null);
    setFrameError("");
    idempotencyRef.current = { key: "", signature: "" };
  }

  async function handleReferenceImageFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    setFrameError("");
    setFrameBusy(true);
    try {
      const room = maxImages - 1 - (lastFrame ? 1 : 0) - referenceImages.length;
      if (files.length > room) throw new Error("IMAGE_LIMIT");
      const prepared = [];
      for (const file of files) prepared.push(await prepareFrame(file, maxFrameBytes));
      setReferenceImages((current) => [...current, ...prepared]);
      idempotencyRef.current = { key: "", signature: "" };
    } catch (error) {
      setFrameError(error?.message === "IMAGE_LIMIT" ? copy.imageLimit.replace("{count}", String(maxImages)) : frameErrorMessage(error?.message));
    } finally {
      setFrameBusy(false);
      if (referenceImagesInputRef.current) referenceImagesInputRef.current.value = "";
    }
  }

  function removeReferenceImage(index) {
    setReferenceImages((current) => current.filter((_, i) => i !== index));
    setFrameError("");
    idempotencyRef.current = { key: "", signature: "" };
  }

  async function handleReferenceVideoFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    setFrameError("");
    setFrameBusy(true);
    try {
      if (referenceVideos.length + files.length > maxReferenceVideos) throw new Error("REFERENCE_VIDEO_LIMIT");
      const prepared = [];
      for (const file of files) {
        if (!/^video\/(mp4|webm|quicktime)$/i.test(file.type || "")) throw new Error("INVALID_REFERENCE_VIDEO");
        if (file.size > maxReferenceVideoBytes) throw new Error("REFERENCE_VIDEO_TOO_LARGE");
        const dataUrl = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ""));
          reader.onerror = () => reject(new Error("INVALID_REFERENCE_VIDEO"));
          reader.readAsDataURL(file);
        });
        prepared.push({ name: file.name, size: file.size, dataUrl, durationSec: await readVideoDuration(file) });
      }
      setReferenceVideos((current) => [...current, ...prepared]);
      idempotencyRef.current = { key: "", signature: "" };
    } catch (error) {
      if (error?.message === "REFERENCE_VIDEO_LIMIT") setFrameError(copy.referenceVideoLimit.replace("{count}", String(maxReferenceVideos)));
      else if (error?.message === "REFERENCE_VIDEO_TOO_LARGE") setFrameError(copy.referenceVideoTooLarge);
      else setFrameError(copy.referenceVideoInvalid);
    } finally {
      setFrameBusy(false);
      if (referenceVideosInputRef.current) referenceVideosInputRef.current.value = "";
    }
  }

  function removeReferenceVideo(index) {
    setReferenceVideos((current) => current.filter((_, i) => i !== index));
    setFrameError("");
    idempotencyRef.current = { key: "", signature: "" };
  }

  function applyTip(tip) {
    if (isActive) return;
    setPrompt((current) => {
      const trimmed = current.trim();
      if (!trimmed) return tip;
      if (trimmed.includes(tip)) return current;
      const next = `${trimmed}${/[。.!?！？，,；;]$/.test(trimmed) ? "" : "，"}${tip}`;
      return next.slice(0, maxPromptLength);
    });
  }

  function resetForNewGeneration() {
    setJob(null);
    setSubmitError("");
    setPollError("");
    idempotencyRef.current = { key: "", signature: "" };
  }

  async function handleSubmit(event) {
    event?.preventDefault?.();
    await performSubmit({});
  }

  async function performSubmit({ confirmedBaseJobId = "", forceRepeat = false, freshIdempotency = false } = {}) {
    if (submitting || isActive) return;
    if (!token) {
      setSubmitError(copy.needLogin);
      onNeedLogin?.();
      return;
    }
    if (!config?.enabled) {
      setSubmitError(copy.disabled);
      return;
    }
    const cleanPrompt = prompt.trim();
    if (!frameDataUrl) {
      setSubmitError(copy.needFrame);
      return;
    }
    if (copyrightBlocked) {
      setSubmitError(copyrightCheck.message);
      return;
    }
    const imageInputs = [
      { dataUrl: frameDataUrl, role: "first_frame" },
      ...(lastFrame ? [{ dataUrl: lastFrame.dataUrl, role: "last_frame" }] : []),
      ...referenceImages.map((item) => ({ dataUrl: item.dataUrl, role: "reference_image" }))
    ];
    if (imageInputs.length > maxImages) {
      setSubmitError(copy.imageLimit.replace("{count}", String(maxImages)));
      return;
    }
    if (!cleanPrompt) {
      setSubmitError(copy.needPrompt);
      return;
    }
    if (cleanPrompt.length > maxPromptLength) {
      setSubmitError(copy.promptTooLong);
      return;
    }
    const signature = JSON.stringify([modelId, duration, cleanPrompt, imageInputs, referenceVideos]);
    if (freshIdempotency || !idempotencyRef.current.key || idempotencyRef.current.signature !== signature) {
      idempotencyRef.current = { key: makeIdempotencyKey(), signature };
    }
    setSubmitting(true);
    setSubmitError("");
    try {
      const response = await fetch(`${apiBase}/api/video/jobs`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "x-idempotency-key": idempotencyRef.current.key
        },
        body: JSON.stringify({
          modelId,
          duration: Number(duration),
          prompt: cleanPrompt,
          images: imageInputs,
          videos: referenceVideos.map((item) => ({ dataUrl: item.dataUrl })),
          frameDataUrl,
          confirmedBaseJobId: confirmedBaseJobId || undefined,
          forceRepeat: Boolean(forceRepeat) || undefined
        })
      });
      const data = await readJson(response);
      if (!response.ok) {
        if (data.code === "DUPLICATE_VIDEO_REQUEST" || data.code === "MATERIAL_CONFIRM_REQUIRED") {
          setRepeatChecked(false);
          setRepeatConfirm({
            code: data.code,
            message: data.error,
            previousJob: data.previousJob || null,
            similarity: Number(data.similarity || 0),
            imagesSame: data.imagesSame !== false
          });
          return;
        }
        if (data.activeJob) setJob(data.activeJob);
        if (data.code === "SUBMIT_COOLDOWN") {
          const ms = Number(data.retryAfterMs || (data.details?.retryAfterMs) || 8000);
          setCooldownUntil(Date.now() + Math.min(Math.max(ms, 1000), 15000));
          reloadJobs();
          onCreditsChanged?.();
        }
        if (data.code === "INSUFFICIENT_CREDITS") onCreditsChanged?.();
        let message = data.error || copy.unknownError;
        if (language === "en" && data.code && ERROR_MESSAGES_EN[data.code]) message = ERROR_MESSAGES_EN[data.code];
        throw new Error(message);
      }
      if (!data.job) throw new Error(copy.unknownError);
      setRepeatConfirm(null);
      setCooldownUntil(0);
      idempotencyRef.current = { key: "", signature: "" };
      setJob(data.job);
      onCreditsChanged?.();
      reloadJobs();
    } catch (error) {
      setSubmitError(error?.message || copy.unknownError);
    } finally {
      setSubmitting(false);
    }
  }

  async function confirmRepeatSubmit() {
    if (!repeatConfirm || !repeatChecked || submitting) return;
    const isDuplicate = repeatConfirm.code === "DUPLICATE_VIDEO_REQUEST";
    await performSubmit({
      confirmedBaseJobId: isDuplicate ? "" : String(repeatConfirm.previousJob?.id || ""),
      forceRepeat: isDuplicate,
      freshIdempotency: isDuplicate
    });
  }

  function openRerunModal(targetJob) {
    if (!targetJob || rerunning) return;
    setSubmitError("");
    const item = targetJob;
    const refSec = item.referenceDurationSec ? Number(item.referenceDurationSec) : 0;
    const estimated = item.creditCost && Number(item.creditCost) > 0
      ? Number(item.creditCost)
      : estimateVideoCredits(config, item.model || modelId, Number(item.duration) || 5, refSec).credits;
    setRerunModal({ job: item, estimated });
  }

  async function confirmRerunJob() {
    if (!rerunModal?.job?.id || rerunning || !token) return;
    setRerunning(true);
    setSubmitError("");
    try {
      const response = await fetch(`${apiBase}/api/video/jobs/${encodeURIComponent(rerunModal.job.id)}/rerun`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: "{}"
      });
      const data = await readJson(response);
      if (!response.ok) {
        if (data.activeJob) setJob(data.activeJob);
        throw new Error(data.error || copy.unknownError);
      }
      setRerunModal(null);
      if (data.job) setJob(data.job);
      onCreditsChanged?.();
      reloadJobs();
    } catch (error) {
      setSubmitError(error?.message || copy.unknownError);
      setRerunModal(null);
    } finally {
      setRerunning(false);
    }
  }

  function selectHistoryJob(item) {
    if (isActive) return;
    setJob(item);
    setSubmitError("");
    setPollError("");
  }

  const framePreviewSrc = job ? absoluteMedia(job.frameUrl, apiBase) : frameDataUrl;
  const videoSrc = job ? absoluteMedia(job.videoUrl, apiBase) : "";
  const posterSrc = job ? absoluteMedia(job.posterUrl || job.frameUrl, apiBase) : "";
  const jobDuration = Number(job?.duration || duration || 5);
  const jobCost = Number(job?.creditCost || cost);
  const jobActive = Boolean(job && ACTIVE_STATUSES.has(job.status));
  const jobConfirming = job && ["uncertain", "needs_attention"].includes(job.status);
  const progressStep = (() => {
    if (!job) return 0;
    if (job.status === "succeeded") return 3;
    if (job.status === "failed") return 1;
    if (job.status === "saving") return 2;
    if (job.status === "running" || job.status === "queued" || job.status === "uncertain" || job.status === "needs_attention") return 2;
    return 1;
  })();

  function statusLabel(status) {
    if (status === "succeeded") return copy.statusSucceeded;
    if (status === "failed") return copy.statusFailed;
    if (status === "queued" || status === "reserved" || status === "submitting") return copy.statusQueued;
    if (status === "uncertain" || status === "needs_attention") return copy.statusConfirming;
    return copy.statusRunning;
  }

  function statusClass(status) {
    if (status === "succeeded") return "is-success";
    if (status === "failed") return "is-failed";
    if (status === "uncertain" || status === "needs_attention") return "is-warning";
    return "is-running";
  }

  function handleDrop(event) {
    event.preventDefault();
    setDragOver(false);
    if (isActive) return;
    const file = event.dataTransfer?.files?.[0];
    if (file) handleFrameFile(file);
  }

  return (
    <div className="video-page">
      <section className="video-hero">
        <div className="video-hero-copy">
          <span className="video-eyebrow"><Sparkles size={14} /> {copy.eyebrow}</span>
          <h1>{copy.title}</h1>
          <p>{copy.subtitle}</p>
        </div>
        <div className="video-rate-card">
          <span>{copy.rateLabel}</span>
          <div><strong>{language === "zh" ? "按实际用量" : "Actual usage"}</strong> <b>{language === "zh" ? "结算" : "billed"}</b></div>
          <button type="button" onClick={() => onNeedLogin?.()}>{copy.cnyHint}</button>
        </div>
      </section>

      {configLoading ? (
        <div className="video-config-note"><Loader2 size={16} className="video-spin" /> {language === "zh" ? "正在读取视频生成配置…" : "Loading video configuration…"}</div>
      ) : configError ? (
        <div className="video-config-note is-error"><AlertTriangle size={16} /> {configError}</div>
      ) : config && !config.enabled ? (
        <div className="video-config-note is-error"><AlertTriangle size={16} /> {copy.serviceDisabled}</div>
      ) : null}

      <div className="video-studio-grid">
        <form className="video-form-card" onSubmit={handleSubmit}>
          <div className="video-step-head">
            <span className="video-step-no">01</span>
            <div>
              <h2>{copy.stepFrame}</h2>
              <p>{copy.stepFrameHint}</p>
            </div>
          </div>

          {frame ? (
            <div className="video-frame-preview">
              <img src={frame.dataUrl} alt={copy.stepFrame} />
              <span className="video-frame-badge"><ImagePlus size={13} /> {copy.frameReady}</span>
              <span className="video-frame-ratio">{frame.width} × {frame.height}</span>
              <div className="video-frame-foot">
                <span className="video-frame-name" title={frame.name}>{frame.name}</span>
                <div className="video-frame-actions">
                  <button type="button" onClick={() => fileInputRef.current?.click()} disabled={isActive || frameBusy}>
                    <RefreshCw size={14} /> {copy.replace}
                  </button>
                  <button type="button" onClick={removeFrame} disabled={isActive || frameBusy}>
                    <Trash2 size={14} /> {copy.remove}
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div
              className={`video-frame-drop${dragOver ? " is-drag" : ""}${frameBusy ? " is-busy" : ""}`}
              role="button"
              tabIndex={0}
              onClick={() => { if (!isActive && !frameBusy) fileInputRef.current?.click(); }}
              onKeyDown={(event) => { if ((event.key === "Enter" || event.key === " ") && !isActive) fileInputRef.current?.click(); }}
              onDragOver={(event) => { event.preventDefault(); if (!isActive) setDragOver(true); }}
              onDragLeave={() => setDragOver(false)}
              onDrop={handleDrop}
            >
              <span className="video-drop-orb">{frameBusy ? <Loader2 size={26} className="video-spin" /> : <Upload size={26} />}</span>
              <strong>{frameBusy ? (language === "zh" ? "正在处理图片…" : "Processing image…") : copy.dropTitle}</strong>
              <p>{copy.dropHint}</p>
              <span className="video-drop-ratio">{copy.ratioFollow}</span>
            </div>
          )}
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="video-file-input"
            onChange={(event) => handleFrameFile(event.target.files?.[0])}
          />
          {frameError && <p className="video-inline-error"><AlertTriangle size={14} /> {frameError}</p>}

          <div className="video-extra-inputs">
            <div className="video-extra-group">
              <div className="video-extra-head">
                <strong>{copy.extraOptional} · {copy.lastFrame}</strong>
                <small>{copy.lastFrameHint}</small>
              </div>
              {lastFrame ? (
                <div className="video-extra-item">
                  <img src={lastFrame.dataUrl} alt={copy.lastFrame} />
                  <span title={lastFrame.name}>{lastFrame.name}</span>
                  <button type="button" onClick={removeLastFrame} disabled={isActive || frameBusy} aria-label={copy.remove}><Trash2 size={12} /></button>
                </div>
              ) : (
                <button type="button" className="video-extra-add" onClick={() => lastFrameInputRef.current?.click()} disabled={isActive || frameBusy || submitting}>{copy.addLastFrame}</button>
              )}
              <input ref={lastFrameInputRef} type="file" accept="image/png,image/jpeg,image/webp" className="video-file-input" onChange={(event) => handleLastFrameFile(event.target.files?.[0])} />
            </div>

            <div className="video-extra-group">
              <div className="video-extra-head">
                <strong>{copy.extraOptional} · {copy.referenceImages}</strong>
                <small>{copy.referenceImagesHint.replace("{count}", String(maxImages - 1))}</small>
              </div>
              {referenceImages.length > 0 && (
                <div className="video-extra-list">
                  {referenceImages.map((item, index) => (
                    <div className="video-extra-item" key={`${item.name}-${index}`}>
                      <img src={item.dataUrl} alt={`${copy.referenceImages} ${index + 1}`} />
                      <span title={item.name}>{item.name}</span>
                      <button type="button" onClick={() => removeReferenceImage(index)} disabled={isActive || frameBusy} aria-label={copy.remove}><Trash2 size={12} /></button>
                    </div>
                  ))}
                </div>
              )}
              <button type="button" className="video-extra-add" onClick={() => referenceImagesInputRef.current?.click()} disabled={isActive || frameBusy || submitting || (1 + (lastFrame ? 1 : 0) + referenceImages.length >= maxImages)}>
                {copy.addReferenceImages}
              </button>
              <input ref={referenceImagesInputRef} type="file" accept="image/png,image/jpeg,image/webp" multiple className="video-file-input" onChange={(event) => handleReferenceImageFiles(event.target.files)} />
            </div>

            <div className="video-extra-group">
              <div className="video-extra-head">
                <strong>{copy.extraOptional} · {copy.referenceVideos}</strong>
                <small>{copy.referenceVideosHint.replace("{count}", String(maxReferenceVideos))}</small>
              </div>
              {referenceVideos.length > 0 && (
                <div className="video-extra-list">
                  {referenceVideos.map((item, index) => (
                    <div className="video-extra-item" key={`${item.name}-${index}`}>
                      <span title={item.name}>{item.name}</span>
                      <button type="button" onClick={() => removeReferenceVideo(index)} disabled={isActive || frameBusy} aria-label={copy.remove}><Trash2 size={12} /></button>
                    </div>
                  ))}
                </div>
              )}
              <button type="button" className="video-extra-add" onClick={() => referenceVideosInputRef.current?.click()} disabled={isActive || frameBusy || submitting || referenceVideos.length >= maxReferenceVideos}>
                {copy.addReferenceVideos}
              </button>
              <input ref={referenceVideosInputRef} type="file" accept="video/mp4,video/webm,video/quicktime" multiple className="video-file-input" onChange={(event) => handleReferenceVideoFiles(event.target.files)} />
            </div>
          </div>

          <div className="video-step-head is-compact">
            <span className="video-step-no">02</span>
            <div>
              <h2>{copy.stepPrompt}</h2>
              <p>{copy.stepPromptHint}</p>
            </div>
          </div>
          <div className="video-prompt-box">
            <textarea
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              placeholder={copy.promptPlaceholder}
              rows={4}
              maxLength={maxPromptLength + 50}
              disabled={isActive || submitting}
              aria-label={copy.stepPrompt}
            />
            <div className="video-prompt-foot">
              <span>{copy.tips[0]} · {copy.tips[1]}</span>
              <b className={promptTooLong ? "is-over" : ""}>{promptLength} / {maxPromptLength} {copy.promptCount}</b>
            </div>
          </div>
          {copyrightBlocked ? (
            <div className="video-copyright-warn" role="alert">
              <AlertTriangle size={16} />
              <div>
                <strong>提示词含高风险版权词，已暂停提交，避免被上游版权审核拦截</strong>
                <p>{copyrightCheck.message}</p>
              </div>
            </div>
          ) : null}

          <div className="video-tip-chips">
            {copy.tips.map((tip) => (
              <button type="button" key={tip} onClick={() => applyTip(tip)} disabled={isActive || submitting}>{tip}</button>
            ))}
          </div>

          <div className="video-step-head is-compact">
            <span className="video-step-no">03</span>
            <div>
              <h2>{copy.stepSettings}</h2>
              <p>{copy.resolution}: {config?.resolution ? String(config.resolution).toUpperCase() : "720P"}</p>
            </div>
          </div>

          <div className="video-settings-grid">
            <fieldset className="video-setting-group" disabled={isActive || submitting}>
              <legend>{copy.model}</legend>
              <div className="video-choice-grid">
                {models.map((item) => (
                  <button
                    type="button"
                    key={item.id}
                    className={`video-choice${modelId === item.id ? " is-selected" : ""}`}
                    onClick={() => setModelId(item.id)}
                    disabled={isActive || submitting}
                  >
                    <span className="video-choice-radio">{modelId === item.id ? <Check size={12} /> : null}</span>
                    <span>
                      <strong>{item.id === "fast" ? copy.modelFast : item.id === "mini" ? copy.modelMini : item.label}</strong>
                      <small>{item.label} · {item.description || ""}</small>
                    </span>
                  </button>
                ))}
              </div>
            </fieldset>
            <fieldset className="video-setting-group" disabled={isActive || submitting}>
              <legend>{copy.duration}</legend>
              <div className="video-choice-grid is-duration">
                {durations.map((seconds) => (
                  <button
                    type="button"
                    key={seconds}
                    className={`video-choice${Number(duration) === Number(seconds) ? " is-selected" : ""}`}
                    onClick={() => setDuration(Number(seconds))}
                    disabled={isActive || submitting}
                  >
                    <span className="video-choice-radio">{Number(duration) === Number(seconds) ? <Check size={12} /> : null}</span>
                    <span>
                      <strong>{seconds} {copy.seconds}</strong>
                      <small>{estimateVideoCredits(config, modelId, seconds, referenceDurationSec).credits} {copy.creditsLabel.toLowerCase()}</small>
                    </span>
                  </button>
                ))}
              </div>
            </fieldset>
          </div>

          <div className="video-spec-strip">
            <div><span><Film size={15} /> {copy.resolution}</span><strong>{copy.resolutionValue}</strong></div>
            <div><span><ImagePlus size={15} /> {copy.ratioFollow}</span><strong>{frame ? `${frame.width} × ${frame.height}` : "—"}</strong></div>
            <div><span><ShieldCheck size={15} /> {language === "zh" ? "失败退款" : "Failure refund"}</span><strong>{language === "zh" ? "自动全额退回" : "Automatic full refund"}</strong></div>
          </div>

          {(submitError || configError) && (
            <div className="video-submit-error" role="alert">
              <AlertTriangle size={16} />
              <span>{submitError || configError}</span>
              <button type="button" aria-label={copy.closeNotice} onClick={() => setSubmitError("")}><X size={14} /></button>
            </div>
          )}

          <div className="video-submit-bar">
            <div className="video-price">
              <span>{copy.costLabel}</span>
              <div><strong>{cost}</strong> <b>{language === "zh" ? "积分" : "credits"}</b> <em>≈ ¥{estimatedCny.toFixed(2)}</em></div>
              <small>{user ? `${copy.balance}: ${user.credits} ${language === "zh" ? "积分" : "credits"}` : copy.loginHint}</small>
              {hasTokenPricing ? <small>{settleNoteText}</small> : null}
            </div>
            <button
              type="submit"
              className="video-submit-button"
              disabled={submitting || isActive || !config?.enabled || frameBusy || copyrightBlocked || cooldownRemainingSec > 0}
            >
              {submitting ? <Loader2 size={18} className="video-spin" /> : <Sparkles size={18} />}
              {submitting
                ? copy.submitting
                : isActive
                  ? copy.runningTitle
                  : config && !config.enabled
                    ? copy.disabled
                    : copyrightBlocked
                      ? (language === "zh" ? "请先去掉版权风险词" : "Revise copyright terms")
                      : cooldownRemainingSec > 0
                        ? (language === "zh" ? `请 ${cooldownRemainingSec} 秒后重试` : `Retry in ${cooldownRemainingSec}s`)
                        : copy.submit}
              {!submitting && !isActive && config?.enabled ? <span className="video-button-cost"><Coins size={12} /> {cost}</span> : null}
            </button>
          </div>
        </form>

        <aside className="video-preview-card" aria-live="polite">
          <div className="video-preview-card-head">
            <div>
              <span>{language === "zh" ? "成片预览" : "Preview"}</span>
              <h2>{job ? statusLabel(job.status) : (language === "zh" ? "等待生成" : "Ready when you are")}</h2>
            </div>
            {job ? <span className={`video-status-pill ${statusClass(job.status)}`}>{statusLabel(job.status)}</span> : null}
          </div>

          <div className={`video-preview-stage ${job ? `state-${job.status}` : "state-idle"}`}>
            {job?.status === "succeeded" && videoSrc ? (
              <video
                key={job.id}
                className="video-result-player"
                src={videoSrc}
                poster={posterSrc || undefined}
                controls
                playsInline
                preload="metadata"
              />
            ) : framePreviewSrc ? (
              <img className="video-preview-frame" src={framePreviewSrc} alt={copy.stepFrame} />
            ) : (
              <div className="video-preview-empty-art" aria-hidden="true">
                <span><Film size={34} /></span>
                <i /><i /><i />
              </div>
            )}

            {(!job || jobActive) && (
              <div className={`video-preview-overlay${jobActive ? " is-running" : ""}`}>
                <span className="video-play-orb">
                  {jobActive ? <Loader2 size={28} className="video-spin" /> : <Play size={26} fill="currentColor" />}
                </span>
                <strong>{jobActive ? (jobConfirming ? copy.confirmingTitle : copy.runningTitle) : copy.idleTitle}</strong>
                <p>{jobActive ? (jobConfirming ? copy.confirmingHint : copy.runningHint) : copy.idleHint}</p>
                {jobActive ? (
                  <span className="video-elapsed"><Clock3 size={13} /> {copy.elapsed} {formatElapsed(elapsed)}</span>
                ) : (
                  <div className="video-idle-tags">{copy.idleTags.map((tag) => <span key={tag}>{tag}</span>)}</div>
                )}
              </div>
            )}

            {job?.status === "failed" && (
              <div className="video-preview-overlay is-error">
                <span className="video-play-orb"><AlertTriangle size={26} /></span>
                <strong>{job.refunded ? (language === "zh" ? "本次预扣积分已全额退回" : "Fully refunded") : copy.errorTitle}</strong>
                <p>{job.refunded ? `${jobCost} ${language === "zh" ? "积分已退回账户余额" : "credits returned to balance"}` : copy.pendingRefundNote}</p>
              </div>
            )}
          </div>

          {jobActive ? (
            <div className="video-progress-panel">
              <div className={`video-progress-step${progressStep >= 1 ? " is-done" : ""}${progressStep === 1 ? " is-current" : ""}`}>
                <span>{progressStep > 1 ? <Check size={12} /> : "1"}</span>
                <div><strong>{copy.stepSubmitted}</strong><small>{copy.statusQueued} · {copy.modelLabel} {job?.model ? (job.model === "fast" ? copy.modelFast : job.model === "mini" ? copy.modelMini : job.model) : modelLabel}</small></div>
              </div>
              <div className={`video-progress-step${progressStep >= 2 ? " is-done" : ""}${progressStep === 2 ? " is-current" : ""}`}>
                <span>{progressStep > 2 ? <Check size={12} /> : "2"}</span>
                <div><strong>{copy.stepGenerating}</strong><small>{job?.status === "running" || job?.status === "saving" ? copy.statusRunning : jobConfirming ? copy.statusConfirming : copy.statusQueued}</small></div>
              </div>
              <div className={`video-progress-step${progressStep >= 3 ? " is-done" : ""}${job?.status === "saving" ? " is-current" : ""}`}>
                <span>3</span>
                <div><strong>{copy.stepSaving}</strong><small>{job?.resolution ? String(job.resolution).toUpperCase() : "720P"} · {jobDuration} {copy.seconds} MP4</small></div>
              </div>
              <div className="video-progress-track"><i style={{ width: `${Math.min(100, Math.max(18, job?.status === "saving" ? 88 : job?.status === "running" ? 58 : jobConfirming ? 42 : 22))}%` }} /></div>
              {job?.errorCode === "create_rate_limited" ? (
                <p className="video-busy-queue-banner">{localizeJobError(job, language, copy)}</p>
              ) : null}
              <p className="video-preview-note">
                {jobConfirming ? copy.confirmingHint : copy.runningNote.replace("{cost}", String(jobCost))}
              </p>
            </div>
          ) : null}

          {job?.status === "succeeded" ? (
            <div className="video-success-panel">
              <div className="video-success-tags">
                <span>{job.model === "fast" ? copy.modelFast : job.model === "mini" ? copy.modelMini : job.model || modelLabel}</span>
                <span>{job.resolution ? String(job.resolution).toUpperCase() : "720P"}</span>
                <span>{jobDuration} {copy.seconds}</span>
                <span>MP4{job.fileSize ? ` · ${formatBytes(job.fileSize)}` : ""}</span>
              </div>
              <div className="video-success-actions">
                <a className="video-btn is-primary" href={videoSrc} download={`dreamforge-${job.id}.mp4`} target="_blank" rel="noreferrer">
                  <Download size={17} /> {copy.download}
                </a>
                <button type="button" className="video-btn" onClick={resetForNewGeneration}>
                  <RefreshCw size={16} /> {copy.generateAnother}
                </button>
              </div>
              <p className="video-preview-note">{copy.successNote.replace("{cost}", String(jobCost))}</p>
            </div>
          ) : null}

          {job?.status === "failed" ? (
            <div className="video-error-panel">
              <p className="video-refund-status-line">{job.refunded ? (language === "zh" ? "本次预扣积分已全额退回" : "The credits on hold for this attempt have been fully refunded") : copy.pendingRefundNote}</p>
              <p className="video-error-reason">{language === "zh" ? `失败原因：${failureBriefForJob(job, language).brief}` : `Reason: ${failureBriefForJob(job, language).brief}`}</p>
              {failureBriefForJob(job, language).advice ? <p className="video-error-advice">{failureBriefForJob(job, language).advice}</p> : null}
              <details className="video-error-full-details">
                <summary>{language === "zh" ? "查看详细说明" : "Full details"}</summary>
                <p>{localizeJobError(job, language, copy)}</p>
              </details>
              <div className="video-error-actions">
                <button type="button" className="video-btn is-primary" onClick={() => openRerunModal(job)} disabled={rerunning || !user}>
                  <RefreshCw size={16} /> {language === "zh" ? `一键重跑（按新任务计费）` : "Rerun task"}
                </button>
                <button type="button" className="video-btn" onClick={resetForNewGeneration} disabled={!frameDataUrl || !prompt.trim()}>
                  {language === "zh" ? "改提示词/素材" : "Edit prompt"}
                </button>
              </div>
            </div>
          ) : null}

          {job && ["needs_attention", "uncertain"].includes(job.status) ? (
            <div className="video-hang-panel">
              <p>{localizeJobError(job, language, copy)}</p>
              <p className="video-hang-note">{language === "zh" ? "后台正在每 30 秒自动重试查询，请无需反复刷新；若不想继续等待，可放弃原任务并重跑（原单预扣全额退回，新单重新计费）。如上游已出片则直接取回，不重复扣费。" : "We keep checking upstream every 30s. You can also abandon and rerun."}</p>
              <button type="button" className="video-btn is-primary" onClick={() => openRerunModal(job)} disabled={rerunning}>
                <RefreshCw size={16} /> {language === "zh" ? "不等了，取消原单并重跑" : "Cancel & rerun"}
              </button>
            </div>
          ) : null}

          {pollError ? <p className="video-inline-error"><AlertTriangle size={14} /> {pollError}</p> : null}
          <p className="video-preview-foot">{copy.costLabel}: {cost} {copy.creditsLabel.toLowerCase()} · {copy.policies[1][0]}</p>
        </aside>
      </div>

      <section className="video-history-section">
        <div className="video-section-head">
          <div>
            <span className="video-eyebrow">{language === "zh" ? "作品档案" : "Library"}</span>
            <h2>{copy.historyTitle}</h2>
          </div>
          {historyLoading ? <span className="video-history-loading"><Loader2 size={14} className="video-spin" /> {copy.historyLoading}</span> : null}
        </div>
        {historyError ? <p className="video-inline-error"><AlertTriangle size={14} /> {historyError}</p> : null}
        {historyJobs.length ? (
          <div className="video-history-grid">
            {historyJobs.map((item) => {
              const thumb = absoluteMedia(item.posterUrl || item.frameUrl, apiBase);
              const itemVideo = absoluteMedia(item.videoUrl, apiBase);
              const selected = job?.id === item.id;
              return (
                <article className={`video-history-card${selected ? " is-selected" : ""}`} key={item.id}>
                  <button
                    type="button"
                    className="video-history-thumb"
                    onClick={() => selectHistoryJob(item)}
                    disabled={isActive}
                    aria-label={copy.selectJob}
                  >
                    {thumb ? <img src={thumb} alt="" loading="lazy" /> : <span><Film size={24} /></span>}
                    <span className={`video-history-status ${statusClass(item.status)}`}>{statusLabel(item.status)}</span>
                    {item.status === "succeeded" ? <span className="video-history-play"><Play size={16} fill="currentColor" /></span> : null}
                  </button>
                  <div className="video-history-info">
                    <p title={item.prompt}>{item.prompt || copy.jobPromptEmpty}</p>
                    <div>
                      <span>{item.model === "fast" ? "Fast" : item.model === "mini" ? "Mini" : item.model} · {item.duration}s · {item.resolution ? String(item.resolution).toUpperCase() : "720P"}</span>
                      <time>{formatJobDate(item.createdAt)}</time>
                    </div>
                    {item.status === "succeeded" && itemVideo ? (
                      <a href={itemVideo} download={`dreamforge-${item.id}.mp4`} target="_blank" rel="noreferrer">
                        <Download size={13} /> {copy.download}
                      </a>
                    ) : null}
                    {item.status === "failed" ? (
                      <small className="video-history-error" title={item.error || failureBriefForJob(item, language).brief}>{item.refunded ? "已全额退款 · " : ""}{failureBriefForJob(item, language).brief}</small>
                    ) : null}
                  </div>
                </article>
              );
            })}
          </div>
        ) : !historyLoading && token ? (
          <p className="video-history-empty">{copy.historyEmpty}</p>
        ) : null}
      </section>

      {repeatConfirm ? (
        <div className="video-modal-backdrop" onClick={() => !submitting && setRepeatConfirm(null)}>
          <div className="video-modal-card" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <div className="video-modal-head">
              <h3>{repeatConfirm.code === "DUPLICATE_VIDEO_REQUEST" ? "重复提交确认" : "首帧/素材确认"}</h3>
              <button type="button" aria-label="关闭" onClick={() => setRepeatConfirm(null)} disabled={submitting}><X size={18} /></button>
            </div>
            <p className="video-modal-desc">{repeatConfirm.message}</p>
            <p className="video-modal-sim">提示词相似度：<strong>{Math.round((repeatConfirm.similarity || 0) * 100)}%</strong> · {repeatConfirm.imagesSame ? "首帧与参考素材与上一笔完全一致" : "首帧或参考图与上一笔不同，请核对是否换对素材"}</p>
            <div className="video-compare-grid">
              <div className="video-compare-box">
                <strong>上一笔提交（{formatJobDate(repeatConfirm.previousJob?.createdAt) || "刚刚"}）</strong>
                {repeatConfirm.previousJob?.frameUrl ? <img src={absoluteMedia(repeatConfirm.previousJob.frameUrl, apiBase)} alt="上一笔首帧" /> : null}
                <p>{repeatConfirm.previousJob?.prompt || ""}</p>
                <small>原任务编号：{repeatConfirm.previousJob?.id || "-"}</small>
              </div>
              <div className="video-compare-box">
                <strong>本次准备提交</strong>
                {frameDataUrl ? <img src={frameDataUrl} alt="本次首帧" /> : null}
                <p>{prompt.trim()}</p>
                <small>参考图：{referenceImages.length + (lastFrame ? 1 : 0)} 张（不含首帧） · 参考视频：{referenceVideos.length} 段</small>
              </div>
            </div>
            <label className="video-modal-check">
              <input type="checkbox" checked={repeatChecked} onChange={(e) => setRepeatChecked(e.target.checked)} disabled={submitting} />
              <span>
                {repeatConfirm.code === "DUPLICATE_VIDEO_REQUEST"
                  ? `我确认素材与提示词无误，愿意再付 ${cost} 积分重复生成一条`
                  : "我已核对上方对比图，确认本次使用的首帧/参考素材正确"}
              </span>
            </label>
            <div className="video-modal-actions">
              <button type="button" className="video-btn" onClick={() => setRepeatConfirm(null)} disabled={submitting}>返回修改</button>
              <button type="button" className="video-btn is-primary" onClick={confirmRepeatSubmit} disabled={!repeatChecked || submitting}>
                {submitting ? <Loader2 size={15} className="video-spin" /> : null} 确认提交（预扣 {cost} 积分）
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {rerunModal ? (
        <div className="video-modal-backdrop" onClick={() => !rerunning && setRerunModal(null)}>
          <div className="video-modal-card" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <div className="video-modal-head">
              <h3>一键重跑确认</h3>
              <button type="button" aria-label="关闭" onClick={() => setRerunModal(null)} disabled={rerunning}><X size={18} /></button>
            </div>
            {rerunModal.job.refunded ? (
              <p className="video-modal-refund-ok">原任务积分状态：{rerunModal.job.creditCost ? "预扣积分已退回，本次重跑将重新计费。" : "原单为 0 积分任务，本次重跑按重算后预估积分计费。"}</p>
            ) : (
              <p className="video-modal-refund-warn">原任务积分尚未退回：确认重跑时，系统会先取消原任务并全额退回原预扣积分，再按新任务重新预扣。若查询到上游其实已经出片，会直接为你取回成片，不再扣钱。</p>
            )}
            <div className="video-compare-grid">
              <div className="video-compare-box">
                <strong>将重跑的素材与提示词</strong>
                {rerunModal.job.frameUrl ? <img src={absoluteMedia(rerunModal.job.frameUrl, apiBase)} alt="首帧" /> : null}
                <p>{rerunModal.job.prompt}</p>
              </div>
              <div className="video-compare-box">
                <strong>新任务费用预估</strong>
                <p style={{ fontSize: 24, fontWeight: 800, marginTop: 16 }}>{rerunModal.estimated} 积分</p>
                <small>模型：{rerunModal.job.model === "mini" ? "Mini" : "Fast"} · {rerunModal.job.duration || 5} 秒 · 720P。按新任务标准预扣，生成失败仍全额退回。若余额不足将提示充值。</small>
              </div>
            </div>
            <div className="video-modal-actions">
              <button type="button" className="video-btn" onClick={() => setRerunModal(null)} disabled={rerunning}>再等等</button>
              <button type="button" className="video-btn is-primary" onClick={confirmRerunJob} disabled={rerunning}>
                {rerunning ? <Loader2 size={15} className="video-spin" /> : null} 确认重跑（预扣约 {rerunModal.estimated} 积分）
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <section className="video-policy-row" aria-label={copy.policyTitle}>
        {policies.map(([title, description], index) => (
          <article key={title}>
            <span className="video-policy-icon">{index === 0 ? <Coins size={17} /> : index === 1 ? <ShieldCheck size={17} /> : <Clock3 size={17} />}</span>
            <div>
              <strong>{title}</strong>
              <p>{description}</p>
            </div>
          </article>
        ))}
      </section>
    </div>
  );
}

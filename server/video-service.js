import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import sharp from "sharp";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { execFileSync } from "node:child_process";
import {
  attachVideoTask,
  createVideoJobWithHold,
  failVideoJobAndRefund,
  getActiveVideoJobForAccount,
  getVideoJobById,
  getVideoJobByIdempotency,
  getVideoJobsForPolling,
  markVideoJobUncertain,
  markVideoJobUncertainIfStale,
  markVideoSaving,
  markVideoSucceeded,
  markVideoSubmitting,
  settleVideoJobUsage,
  forceVideoJobRefund,
  updateVideoJobPoll,
  videoRowToPublic
} from "./video-db.js";

export class VideoServiceError extends Error {
  constructor(status, message, code = "VIDEO_ERROR") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function positiveNumber(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function buildVideoConfig(env = process.env) {
  const apiBaseUrl = String(env.VIDEO_API_BASE_URL || "https://sub.vcnovb.cn").trim().replace(/\/+$/, "");
  const apiKey = String(env.VIDEO_API_KEY || "").trim();
  return {
    apiBaseUrl,
    apiKey,
    enabled: Boolean(apiBaseUrl && apiKey),
    models: {
      fast: {
        id: "fast",
        label: "Fast",
        description: "更快出片",
        upstreamModel: String(env.VIDEO_MODEL_FAST || "doubao-seedance-2-0-fast-260128").trim()
      },
      mini: {
        id: "mini",
        label: "Mini",
        description: "轻量生成",
        upstreamModel: String(env.VIDEO_MODEL_MINI || "doubao-seedance-2-0-mini-260615").trim()
      }
    },
    creditPerSecond: positiveNumber(env.VIDEO_CREDIT_PER_SECOND, 5),
    creditCnyRate: positiveNumber(env.VIDEO_CREDIT_CNY_RATE, 0.1),
    videoMarkupRate: positiveNumber(env.VIDEO_MARKUP_RATE, 0.2),
    videoEstimateBufferRate: positiveNumber(env.VIDEO_ESTIMATE_BUFFER_RATE, 0.05),
    videoTokenPrices: {
      fast: positiveNumber(env.VIDEO_TOKEN_PRICE_FAST, 0.00001665),
      mini: positiveNumber(env.VIDEO_TOKEN_PRICE_MINI, 0.00001035)
    },
    durations: [5, 10],
    resolution: "720p",
    maxPromptLength: 500,
    maxFrameBytes: Math.trunc(positiveNumber(env.VIDEO_MAX_FRAME_BYTES, 12 * 1024 * 1024)),
    maxImages: Math.trunc(positiveNumber(env.VIDEO_MAX_IMAGES, 9)),
    maxReferenceVideos: Math.trunc(positiveNumber(env.VIDEO_MAX_REFERENCE_VIDEOS, 3)),
    maxReferenceVideoBytes: Math.trunc(positiveNumber(env.VIDEO_MAX_REFERENCE_VIDEO_BYTES, 100 * 1024 * 1024)),
    inputsV2Enabled: env.VIDEO_INPUTS_V2 !== "0",
    maxVideoBytes: Math.trunc(positiveNumber(env.VIDEO_MAX_VIDEO_BYTES, 300 * 1024 * 1024)),
    pollIntervalMs: Math.trunc(positiveNumber(env.VIDEO_POLL_INTERVAL_MS, 5000)),
    pollTimeoutMs: Math.trunc(positiveNumber(env.VIDEO_POLL_TIMEOUT_MS, 30 * 60 * 1000)),
    createTimeoutMs: Math.trunc(positiveNumber(env.VIDEO_CREATE_TIMEOUT_MS, 60 * 1000)),
    downloadTimeoutMs: Math.trunc(positiveNumber(env.VIDEO_DOWNLOAD_TIMEOUT_MS, 120 * 1000)),
    staleSubmitMs: Math.trunc(positiveNumber(env.VIDEO_STALE_SUBMIT_MS, 2 * 60 * 1000)),
    maxDownloadAttempts: Math.trunc(positiveNumber(env.VIDEO_MAX_DOWNLOAD_ATTEMPTS, 8)),
    maxPollErrors: Math.trunc(positiveNumber(env.VIDEO_MAX_POLL_ERRORS, 12)),
    allowPrivateMediaHosts: env.VIDEO_ALLOW_PRIVATE_MEDIA_HOSTS === "1"
  };
}

export function publicVideoConfig(config) {
  return {
    enabled: config.enabled,
    models: Object.values(config.models).map((item) => ({
      id: item.id,
      label: item.label,
      description: item.description
    })),
    durations: config.durations,
    resolution: config.resolution,
    creditPerSecond: config.creditPerSecond,
    creditCnyRate: config.creditCnyRate,
    videoMarkupRate: config.videoMarkupRate,
    videoEstimateBufferRate: config.videoEstimateBufferRate,
    videoTokenPrices: config.videoTokenPrices,
    maxPromptLength: config.maxPromptLength,
    maxFrameBytes: config.maxFrameBytes,
    maxImages: config.maxImages,
    maxReferenceVideos: config.maxReferenceVideos,
    maxReferenceVideoBytes: config.maxReferenceVideoBytes,
    inputsV2Enabled: config.inputsV2Enabled,
    refundPolicy: "提交时预扣积分，生成失败全额退回"
  };
}

export function estimateVideoPricing(config, { modelId = "fast", duration = 5, referenceDurationSec = 0 } = {}) {
  const unitPrice = Number(config.videoTokenPrices?.[modelId] || 0);
  const seconds = Math.max(0, Number(duration) || 0) + Math.max(0, Number(referenceDurationSec) || 0);
  const estimatedTokens = Math.ceil((seconds * 1280 * 720 * 24) / 1024);
  const estimatedCredits = Math.ceil(
    (estimatedTokens * (1 + Number(config.videoEstimateBufferRate || 0)) * unitPrice * (1 + Number(config.videoMarkupRate || 0))) /
      Number(config.creditCnyRate || 0.1)
  );
  return {
    modelId,
    unitPrice,
    markupRate: config.videoMarkupRate,
    estimateBufferRate: config.videoEstimateBufferRate,
    estimatedTokens,
    estimatedCredits
  };
}

export function calculateVideoCreditsFromUsage(config, modelId, usageTokens) {
  const unitPrice = Number(config.videoTokenPrices?.[modelId] || 0);
  return Math.ceil(
    (Number(usageTokens || 0) * unitPrice * (1 + Number(config.videoMarkupRate || 0))) / Number(config.creditCnyRate || 0.1)
  );
}

export function extractVideoUsageTokens(payload) {
  const value = payload?.usage?.completion_tokens ?? payload?.usage?.total_tokens ?? payload?.data?.usage?.completion_tokens ?? payload?.data?.usage?.total_tokens;
  const tokens = Number(value);
  return Number.isFinite(tokens) && tokens > 0 ? Math.trunc(tokens) : null;
}

function normalizeIdempotencyKey(value) {
  const key = String(value || "").trim();
  if (!key) return crypto.randomUUID();
  if (key.length < 8 || key.length > 100 || !/^[A-Za-z0-9._:-]+$/.test(key)) {
    throw new VideoServiceError(400, "请求标识格式不正确", "INVALID_IDEMPOTENCY_KEY");
  }
  return key;
}

function extractTaskId(payload) {
  const candidates = [
    payload?.id,
    payload?.task_id,
    payload?.taskId,
    payload?.data?.id,
    payload?.data?.task_id,
    payload?.task?.id
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
  }
  return "";
}

function extractStatus(payload) {
  return String(payload?.status || payload?.data?.status || payload?.task?.status || "").trim().toLowerCase();
}

function extractBillingStatus(payload) {
  return String(payload?.billing_status || payload?.data?.billing_status || payload?.task?.billing_status || "").trim().toLowerCase();
}

function extractVideoUrl(payload) {
  const candidates = [
    payload?.content?.video_url,
    payload?.content?.[0]?.video_url,
    payload?.video_url,
    payload?.video?.url,
    payload?.data?.content?.video_url,
    payload?.data?.video_url,
    payload?.output?.video_url,
    payload?.result?.video_url
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && /^https?:\/\//i.test(candidate.trim())) return candidate.trim();
  }
  return "";
}

function extractUpstreamError(payload) {
  const raw =
    payload?.error?.message ||
    (typeof payload?.error === "string" ? payload.error : "") ||
    payload?.fail_reason ||
    payload?.data?.error?.message ||
    payload?.message ||
    "";
  return String(raw).slice(0, 300);
}

const SUCCESS_STATUSES = new Set(["succeeded", "success", "completed", "complete", "done"]);
const FAILED_STATUSES = new Set(["failed", "failure", "error", "cancelled", "canceled", "expired"]);
const RUNNING_STATUSES = new Set(["running", "processing", "generating", "in_progress"]);

function isDefiniteNotSent(error) {
  const code = error?.cause?.code || error?.code || "";
  return ["ENOTFOUND", "ECONNREFUSED", "EAI_AGAIN", "ERR_INVALID_URL"].includes(code);
}

function backoffMs(base, attempts, cap = 60_000) {
  const exponent = Math.min(Math.max(Number(attempts) || 0, 0), 5);
  return Math.min(base * 2 ** exponent, cap);
}

function assertRemoteVideoUrl(rawUrl, { allowPrivate = false } = {}) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("invalid remote video url");
  }
  if (!["https:", "http:"].includes(parsed.protocol)) throw new Error("unsupported remote video protocol");
  const host = parsed.hostname.toLowerCase();
  const isPrivate =
    host === "localhost" ||
    host === "::1" ||
    host === "[::1]" ||
    host === "0.0.0.0" ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host);
  if (!allowPrivate && isPrivate) {
    throw new Error("remote video host is not allowed");
  }
  return parsed.toString();
}

export function createVideoService({ runtimeDir, env = process.env, fetchImpl = globalThis.fetch, logger = console, probeDurationSecImpl = null } = {}) {
  if (!runtimeDir) throw new Error("runtimeDir is required");
  const config = buildVideoConfig(env);
  const videoRoot = path.join(runtimeDir, "video-media");
  const framesDir = path.join(videoRoot, "frames");
  const videosDir = path.join(videoRoot, "videos");
  const tempDir = path.join(videoRoot, "temp");
  const inputsDir = path.join(videoRoot, "inputs");
  fs.mkdirSync(framesDir, { recursive: true });
  fs.mkdirSync(videosDir, { recursive: true });
  fs.mkdirSync(tempDir, { recursive: true });
  fs.mkdirSync(inputsDir, { recursive: true });

  let pollTimer = null;
  let polling = false;

  function publicJob(row) {
    if (!row) return null;
    const publicRow = videoRowToPublic(row);
    delete publicRow.account;
    return {
      ...publicRow,
      estimatedCny: Number(((Number(row.credit_cost || 0) * config.creditCnyRate).toFixed(2)))
    };
  }

  async function normalizeFrame(dataUrl, label = "首帧") {
    const raw = String(dataUrl || "").trim();
    const match = raw.match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/]+={0,2})$/);
    if (!match) throw new VideoServiceError(400, `请上传 JPG、PNG 或 WebP 格式的${label}图片`, "INVALID_FRAME");
    const base64 = match[2];
    if (!base64 || base64.length > Math.ceil((config.maxFrameBytes * 4) / 3) + 16) {
      throw new VideoServiceError(400, `${label}图片过大，请压缩后重试`, "FRAME_TOO_LARGE");
    }
    let buffer;
    try {
      buffer = Buffer.from(base64, "base64");
    } catch {
      throw new VideoServiceError(400, `${label}图片无法解析`, "INVALID_FRAME");
    }
    if (!buffer.length || buffer.length > config.maxFrameBytes) {
      throw new VideoServiceError(400, `${label}图片过大，请压缩后重试`, "FRAME_TOO_LARGE");
    }
    try {
      const meta = await sharp(buffer, { failOn: "error", limitInputPixels: 4096 * 4096 }).metadata();
      const width = Number(meta.width || 0);
      const height = Number(meta.height || 0);
      if (!width || !height || (meta.pages && meta.pages > 1)) throw new Error("unsupported image");
      if (width < 64 || height < 64 || width > 4096 || height > 4096) throw new Error("bad dimensions");
      const ratio = width / height;
      if (ratio < 0.25 || ratio > 4) throw new Error("bad aspect ratio");
      const normalized = await sharp(buffer, { failOn: "error", limitInputPixels: 4096 * 4096 })
        .rotate()
        .resize({ width: 1920, height: 1920, fit: "inside", withoutEnlargement: true })
        .flatten({ background: "#0b1020" })
        .jpeg({ quality: 90 })
        .toBuffer({ resolveWithObject: true });
      if (normalized.data.length > config.maxFrameBytes) throw new Error("normalized image too large");
      return {
        buffer: normalized.data,
        width: normalized.info.width,
        height: normalized.info.height,
        dataUrl: `data:image/jpeg;base64,${normalized.data.toString("base64")}`
      };
    } catch {
      throw new VideoServiceError(400, `${label}图片无法解析或比例不支持，请更换图片后重试`, "INVALID_FRAME");
    }
  }

  function normalizeImageRole(value) {
    return value === "first_frame" || value === "last_frame" || value === "reference_image" ? value : null;
  }

  function collectImageInputs(images, frameDataUrl) {
    if (Array.isArray(images) && images.length) {
      return images.map((item) => {
        const role = normalizeImageRole(item?.role);
        if (!role) throw new VideoServiceError(400, "图片用途不正确", "INVALID_IMAGE_ROLE");
        return { role, dataUrl: item?.dataUrl || "" };
      });
    }
    if (frameDataUrl) return [{ role: "first_frame", dataUrl: frameDataUrl }];
    return [];
  }

  function probeVideoDurationSec(buffer) {
    let probePath = "";
    try {
      probePath = path.join(tempDir, `probe-${crypto.randomUUID()}.mp4`);
      fs.writeFileSync(probePath, buffer);
      const output = execFileSync(
        "ffprobe",
        ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", probePath],
        { encoding: "utf8", timeout: 5000 }
      );
      const seconds = Number(String(output).trim());
      return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) / 1000 : 0;
    } catch {
      return 0;
    } finally {
      try { if (probePath) fs.rmSync(probePath, { force: true }); } catch { /* ignore */ }
    }
  }

  async function normalizeReferenceVideo(dataUrl) {
    const raw = String(dataUrl || "").trim();
    const match = raw.match(/^data:video\/(mp4|webm|quicktime);base64,([A-Za-z0-9+/]+={0,2})$/i);
    if (!match) throw new VideoServiceError(400, "请上传 MP4、WebM 或 MOV 格式的参考视频", "INVALID_REFERENCE_VIDEO");
    const buffer = Buffer.from(match[2], "base64");
    if (!buffer.length || buffer.length > config.maxReferenceVideoBytes) {
      throw new VideoServiceError(400, "参考视频过大，请压缩后重试", "REFERENCE_VIDEO_TOO_LARGE");
    }
    const durationSec = Number((probeDurationSecImpl || probeVideoDurationSec)(buffer)) || 0;
    if (durationSec <= 0) {
      throw new VideoServiceError(400, "无法读取参考视频时长，请换用标准 MP4 视频重试", "REFERENCE_VIDEO_DURATION_UNKNOWN");
    }
    return { buffer, bytes: buffer.length, dataUrl: raw, durationSec };
  }

  async function removeFileQuietly(filePath) {
    try {
      await fsp.rm(filePath, { force: true });
    } catch {
      // 忽略清理失败。
    }
  }

  async function upstreamCreate(job, inputs) {
    const model = Object.values(config.models).find((item) => item.id === job.model);
    if (!model) throw new Error("Unknown video model");
    const firstFrame = inputs.find((item) => item.role === "first_frame");
    const body = config.inputsV2Enabled
      ? {
          model: model.upstreamModel,
          prompt: job.prompt,
          duration: Number(job.duration),
          resolution: config.resolution,
          aspect_ratio: "adaptive",
          images: inputs.filter((item) => item.kind === "image").map((item) => ({ url: item.dataUrl, role: item.role })),
          ...(inputs.some((item) => item.kind === "video")
            ? { videos: inputs.filter((item) => item.kind === "video").map((item) => ({ url: item.dataUrl, role: "reference_video" })) }
            : {}),
          watermark: false,
          generate_audio: false
        }
      : {
          model: model.upstreamModel,
          content: [
            { type: "text", text: job.prompt },
            { type: "image_url", image_url: { url: firstFrame?.dataUrl } }
          ],
          duration: Number(job.duration),
          resolution: config.resolution,
          ratio: "adaptive",
          watermark: false,
          generate_audio: false
        };
    let response;
    try {
      const createUrl = config.inputsV2Enabled
        ? `${config.apiBaseUrl}/v1/videos`
        : `${config.apiBaseUrl}/contents/generations/tasks`;
      response = await fetchImpl(createUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${config.apiKey}`
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(config.createTimeoutMs)
      });
    } catch (error) {
      if (isDefiniteNotSent(error)) {
        logger.warn(`[video] create request definitely not sent for ${job.id}: ${error?.cause?.code || error?.message}`);
        const result = failVideoJobAndRefund(job.id, {
          code: "upstream_unreachable",
          message: "视频服务暂时不可用，预扣积分已全额退回"
        });
        return result.job;
      }
      logger.warn(`[video] create result uncertain for ${job.id}: ${error?.name || "Error"}`);
      return markVideoJobUncertain(job.id, {
        code: "submit_result_uncertain",
        message: "提交结果待核对，预扣积分暂时保留"
      });
    }

    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    if (!response.ok) {
      const status = Number(response.status || 0);
      if (status === 408 || status >= 500) {
        logger.warn(`[video] create uncertain HTTP ${status} for ${job.id}`);
        return markVideoJobUncertain(job.id, {
          code: `upstream_http_${status}`,
          message: "提交结果待核对，预扣积分暂时保留"
        });
      }
      logger.warn(`[video] create rejected HTTP ${status} for ${job.id}: ${extractUpstreamError(payload)}`);
      const result = failVideoJobAndRefund(job.id, {
        code: `upstream_http_${status}`,
        message: "请求未通过校验，预扣积分已全额退回"
      });
      return result.job;
    }

    const taskId = extractTaskId(payload);
    if (!taskId) {
      logger.warn(`[video] create response missing task id for ${job.id}`);
      return markVideoJobUncertain(job.id, {
        code: "missing_task_id",
        message: "提交结果待核对，预扣积分暂时保留"
      });
    }

    const upstreamStatus = extractStatus(payload) || "queued";
    if (FAILED_STATUSES.has(upstreamStatus)) {
      logger.warn(`[video] create returned failed status for ${job.id}: ${extractUpstreamError(payload)}`);
      return failVideoJobAndRefund(job.id, {
        code: "upstream_failed",
        message: "视频生成未完成，预扣积分已全额退回"
      }).job;
    }

    const videoUrl = extractVideoUrl(payload);
    const now = new Date().toISOString();
    if (videoUrl && SUCCESS_STATUSES.has(upstreamStatus)) {
      attachVideoTask(job.id, { upstreamTaskId: taskId, upstreamStatus, status: "queued", nextPollAt: now, now });
      const saving = markVideoSaving(job.id, videoUrl, now);
      return downloadAndFinalize(saving, { resetDownloadAttempts: true });
    }

    const localStatus = RUNNING_STATUSES.has(upstreamStatus) ? "running" : "queued";
    attachVideoTask(job.id, {
      upstreamTaskId: taskId,
      upstreamStatus,
      status: localStatus,
      nextPollAt: new Date(Date.now() + config.pollIntervalMs).toISOString(),
      now
    });
    return getVideoJobById(job.id);
  }

  async function createJob({ account, modelId, duration, prompt, images, referenceVideos, frameDataUrl, idempotencyKey, ip = "" } = {}) {
    if (!config.enabled) {
      throw new VideoServiceError(503, "视频生成服务暂未开放", "VIDEO_DISABLED");
    }
    if (!account) throw new VideoServiceError(401, "请先登录", "UNAUTHORIZED");
    const model = config.models[String(modelId || "")];
    if (!model) throw new VideoServiceError(400, "请选择视频模型", "INVALID_MODEL");
    const parsedDuration = Number(duration);
    if (!config.durations.includes(parsedDuration)) {
      throw new VideoServiceError(400, "请选择 5 秒或 10 秒时长", "INVALID_DURATION");
    }
    const cleanPrompt = String(prompt || "").trim();
    if (!cleanPrompt) throw new VideoServiceError(400, "请描述画面怎么动", "PROMPT_REQUIRED");
    if (cleanPrompt.length > config.maxPromptLength) {
      throw new VideoServiceError(400, `画面描述最多 ${config.maxPromptLength} 字`, "PROMPT_TOO_LONG");
    }
    const key = normalizeIdempotencyKey(idempotencyKey);
    const rawImageInputs = collectImageInputs(images, frameDataUrl);
    if (!rawImageInputs.length) throw new VideoServiceError(400, "请上传首帧图片", "FRAME_REQUIRED");
    if (rawImageInputs.length > config.maxImages) {
      throw new VideoServiceError(400, `参考图最多 ${config.maxImages} 张`, "TOO_MANY_IMAGES");
    }
    if (rawImageInputs.filter((item) => item.role === "first_frame").length !== 1) {
      throw new VideoServiceError(400, "请上传且只上传一张首帧图", "INVALID_FRAME");
    }
    if (rawImageInputs.filter((item) => item.role === "last_frame").length > 1) {
      throw new VideoServiceError(400, "尾帧图只能上传一张", "INVALID_FRAME");
    }
    const normalizedImages = [];
    for (const item of rawImageInputs) {
      const label = item.role === "first_frame" ? "首帧" : item.role === "last_frame" ? "尾帧" : "参考图";
      normalizedImages.push({ kind: "image", role: item.role, ...(await normalizeFrame(item.dataUrl, label)) });
    }
    const rawVideos = Array.isArray(referenceVideos) ? referenceVideos : [];
    if (rawVideos.length > config.maxReferenceVideos) {
      throw new VideoServiceError(400, `参考视频最多 ${config.maxReferenceVideos} 段`, "TOO_MANY_REFERENCE_VIDEOS");
    }
    const normalizedVideos = [];
    for (const item of rawVideos) {
      normalizedVideos.push({ kind: "video", role: "reference_video", ...(await normalizeReferenceVideo(item?.dataUrl ?? item)) });
    }
    const normalizedInputs = [...normalizedImages, ...normalizedVideos];
    const requestHash = crypto
      .createHash("sha256")
      .update(
        JSON.stringify({
          model: model.id,
          duration: parsedDuration,
          prompt: cleanPrompt,
          inputs: normalizedInputs.map((item) => ({
            role: item.role,
            hash: crypto.createHash("sha256").update(item.buffer).digest("hex")
          }))
        })
      )
      .digest("hex");

    const existing = getVideoJobByIdempotency(account, key);
    if (existing) {
      if (existing.request_hash !== requestHash) {
        throw new VideoServiceError(409, "请求标识已用于其他内容，请重新提交", "IDEMPOTENCY_CONFLICT");
      }
      return { job: existing, duplicate: true, credits: null };
    }

    const id = `vid_${crypto.randomUUID().replace(/-/g, "")}`;
    const firstFrame = normalizedImages.find((item) => item.role === "first_frame");
    const framePath = path.join(framesDir, `${id}.jpg`);
    await fsp.writeFile(framePath, firstFrame.buffer);
    const frameUrl = `/video-media/frames/${id}.jpg`;
    const inputRecords = [];
    const writtenFiles = [framePath];
    for (let i = 0; i < normalizedImages.length; i += 1) {
      const item = normalizedImages[i];
      if (item.role === "first_frame") {
        inputRecords.push({ type: "image", role: item.role, path: `frames/${id}.jpg`, url: frameUrl, width: item.width, height: item.height, bytes: item.buffer.length });
        continue;
      }
      const filePath = path.join(inputsDir, `${id}_${i}.jpg`);
      await fsp.writeFile(filePath, item.buffer);
      writtenFiles.push(filePath);
      inputRecords.push({ type: "image", role: item.role, path: `inputs/${id}_${i}.jpg`, url: `/video-media/inputs/${id}_${i}.jpg`, width: item.width, height: item.height, bytes: item.buffer.length });
    }
    for (let i = 0; i < normalizedVideos.length; i += 1) {
      const item = normalizedVideos[i];
      const filePath = path.join(inputsDir, `${id}_v${i}.mp4`);
      await fsp.writeFile(filePath, item.buffer);
      writtenFiles.push(filePath);
      inputRecords.push({ type: "video", role: "reference_video", path: `inputs/${id}_v${i}.mp4`, url: `/video-media/inputs/${id}_v${i}.mp4`, bytes: item.bytes });
    }
    const referenceDurationSec = normalizedVideos.reduce((sum, item) => sum + (Number(item.durationSec) || 0), 0);
    const pricing = estimateVideoPricing(config, { modelId: model.id, duration: parsedDuration, referenceDurationSec });
    const creditCost = pricing.estimatedCredits;
    const pricingJson = JSON.stringify(pricing);

    let hold;
    try {
      hold = createVideoJobWithHold({
        id,
        account,
        idempotencyKey: key,
        requestHash,
        modelId: model.id,
        upstreamModel: model.upstreamModel,
        duration: parsedDuration,
        resolution: config.resolution,
        prompt: cleanPrompt,
        framePath: `frames/${id}.jpg`,
        frameUrl,
        frameWidth: firstFrame.width,
        frameHeight: firstFrame.height,
        inputsJson: JSON.stringify(inputRecords),
        pricingJson,
        creditCost,
        ip
      });
    } catch (error) {
      for (const filePath of writtenFiles) await removeFileQuietly(filePath);
      if (error?.code === "INSUFFICIENT_CREDITS") throw new VideoServiceError(402, error.message, error.code);
      if (error?.code === "ACTIVE_VIDEO_JOB") {
        const wrapped = new VideoServiceError(409, error.message, error.code);
        wrapped.activeJob = publicJob(error.activeJob);
        throw wrapped;
      }
      if (error?.code === "USER_NOT_FOUND") throw new VideoServiceError(401, error.message, error.code);
      throw error;
    }

    if (hold.duplicate) {
      for (const filePath of writtenFiles) await removeFileQuietly(filePath);
      if (hold.job.request_hash !== requestHash) {
        throw new VideoServiceError(409, "请求标识已用于其他内容，请重新提交", "IDEMPOTENCY_CONFLICT");
      }
      return { job: hold.job, duplicate: true, credits: null };
    }

    markVideoSubmitting(id);
    const job = getVideoJobById(id);
    const finalJob = await upstreamCreate(job, normalizedInputs);
    return { job: finalJob, duplicate: false, credits: hold.credits };
  }

  async function recordDownloadFailure(job, reason) {
    const attempts = Number(job.download_attempts || 0) + 1;
    const now = new Date().toISOString();
    if (attempts >= config.maxDownloadAttempts) {
      logger.warn(`[video] download retries exhausted for ${job.id}: ${reason}`);
      return markVideoJobUncertain(job.id, {
        code: "download_failed",
        message: "视频已生成，保存结果待核对",
        now
      });
    }
    const nextPollAt = new Date(Date.now() + backoffMs(config.pollIntervalMs, attempts)).toISOString();
    const database = (await import("./db.js")).getDatabase();
    database
      .prepare(
        `UPDATE video_jobs
         SET download_attempts = ?, next_poll_at = ?, updated_at = ?
         WHERE id = ? AND status = 'saving'`
      )
      .run(attempts, nextPollAt, now, job.id);
    return getVideoJobById(job.id);
  }

  async function downloadAndFinalize(job, { resetDownloadAttempts = false } = {}) {
    if (!job) return null;
    if (job.status !== "saving") return job;
    if (!job.remote_video_url) {
      return markVideoJobUncertain(job.id, {
        code: "missing_video_url",
        message: "视频已生成，保存结果待核对"
      });
    }
    let remoteUrl;
    try {
      remoteUrl = assertRemoteVideoUrl(job.remote_video_url, {
        allowPrivate: config.allowPrivateMediaHosts
      });
    } catch (error) {
      logger.warn(`[video] invalid remote url for ${job.id}: ${error.message}`);
      return markVideoJobUncertain(job.id, {
        code: "invalid_video_url",
        message: "视频已生成，保存结果待核对"
      });
    }

    if (resetDownloadAttempts) {
      (await import("./db.js"))
        .getDatabase()
        .prepare("UPDATE video_jobs SET download_attempts = 0 WHERE id = ? AND status = 'saving'")
        .run(job.id);
    }

    const tempFile = path.join(tempDir, `${job.id}.mp4.part`);
    const finalFile = path.join(videosDir, `${job.id}.mp4`);
    let bytes = 0;
    try {
      let response;
      let targetUrl = remoteUrl;
      for (let hop = 0; hop <= 5; hop += 1) {
        const sameApiOrigin = (() => {
          try { return new URL(targetUrl).origin === new URL(config.apiBaseUrl).origin; } catch { return false; }
        })();
        response = await fetchImpl(targetUrl, {
          method: "GET",
          redirect: "manual",
          headers: config.inputsV2Enabled && sameApiOrigin
            ? { Authorization: `Bearer ${config.apiKey}` }
            : undefined,
          signal: AbortSignal.timeout(config.downloadTimeoutMs)
        });
        if (![301, 302, 303, 307, 308].includes(response.status)) break;
        const location = response.headers.get("location");
        if (!location) throw new Error(`download redirect HTTP ${response.status} without location`);
        if (hop === 5) throw new Error("too many download redirects");
        targetUrl = assertRemoteVideoUrl(new URL(location, targetUrl).toString(), {
          allowPrivate: config.allowPrivateMediaHosts
        });
      }
      if (!response.ok || !response.body) throw new Error(`download HTTP ${response.status}`);
      const contentType = String(response.headers.get("content-type") || "").toLowerCase();
      if (contentType && !contentType.startsWith("video/") && !contentType.includes("octet-stream") && !contentType.includes("binary")) {
        throw new Error(`unexpected content-type ${contentType}`);
      }
      const declared = Number(response.headers.get("content-length") || 0);
      if (declared > config.maxVideoBytes) throw new Error("video too large");
      const limiter = new Transform({
        transform(chunk, _encoding, callback) {
          bytes += chunk.length;
          if (bytes > config.maxVideoBytes) {
            callback(new Error("video too large"));
            return;
          }
          callback(null, chunk);
        }
      });
      await pipeline(Readable.fromWeb(response.body), limiter, fs.createWriteStream(tempFile));
      const handle = await fsp.open(tempFile, "r");
      try {
        const header = Buffer.alloc(16);
        await handle.read(header, 0, 16, 0);
        if (header.subarray(4, 8).toString("ascii") !== "ftyp") throw new Error("not an mp4 file");
      } finally {
        await handle.close();
      }
      await fsp.rename(tempFile, finalFile);
      const succeeded = markVideoSucceeded(job.id, {
        videoPath: `videos/${job.id}.mp4`,
        videoUrl: `/video-media/videos/${job.id}.mp4`,
        posterUrl: job.frame_url,
        fileSize: bytes
      });
      if (succeeded?.usage_tokens != null) {
        const actualCredits = calculateVideoCreditsFromUsage(config, succeeded.model, succeeded.usage_tokens);
        const pricingSnapshot = {
          ...(succeeded.pricing || {}),
          usageTokens: succeeded.usage_tokens,
          actualCredits
        };
        const settled = settleVideoJobUsage(succeeded.id, {
          usageTokens: succeeded.usage_tokens,
          settledCredits: actualCredits,
          pricingJson: JSON.stringify(pricingSnapshot)
        });
        return settled.job || succeeded;
      }
      return succeeded;
    } catch (error) {
      await removeFileQuietly(tempFile);
      return recordDownloadFailure(getVideoJobById(job.id) || job, error?.message || "download failed");
    }
  }

  async function pollJob(jobOrId, { manual = false, now = new Date() } = {}) {
    const job = typeof jobOrId === "string" ? getVideoJobById(jobOrId) : jobOrId;
    if (!job) return null;
    if (["succeeded", "failed", "uncertain", "needs_attention"].includes(job.status)) return job;

    if (["reserved", "submitting"].includes(job.status)) {
      if (manual) return job;
      const staleBefore = new Date(now.getTime() - config.staleSubmitMs).toISOString();
      return markVideoJobUncertainIfStale(job.id, staleBefore, now.toISOString());
    }

    if (job.status === "saving") {
      if (!manual && job.next_poll_at && job.next_poll_at > now.toISOString()) return job;
      return downloadAndFinalize(job);
    }

    if (!["queued", "running"].includes(job.status)) return job;
    if (!manual && job.next_poll_at && job.next_poll_at > now.toISOString()) return job;

    if (!manual && now.getTime() - Date.parse(job.created_at) > config.pollTimeoutMs) {
      return markVideoJobUncertain(job.id, {
        code: "poll_timeout",
        message: "任务处理时间较长，结果待核对，预扣积分暂时保留",
        now: now.toISOString()
      });
    }
    if (!job.upstream_task_id) {
      return markVideoJobUncertain(job.id, {
        code: "missing_task_id",
        message: "任务结果待核对，预扣积分暂时保留",
        now: now.toISOString()
      });
    }

    let response;
    try {
      const pollUrl = config.inputsV2Enabled
        ? `${config.apiBaseUrl}/v1/videos/${encodeURIComponent(job.upstream_task_id)}`
        : `${config.apiBaseUrl}/contents/generations/tasks/${encodeURIComponent(job.upstream_task_id)}`;
      response = await fetchImpl(pollUrl, {
        method: "GET",
        headers: { Authorization: `Bearer ${config.apiKey}` },
        signal: AbortSignal.timeout(Math.min(config.createTimeoutMs, 30_000))
      });
    } catch (error) {
      const attempts = Number(job.poll_attempts || 0) + 1;
      logger.warn(`[video] poll network error for ${job.id} (${attempts}): ${error?.name || "Error"}`);
      if (attempts >= config.maxPollErrors) {
        return markVideoJobUncertain(job.id, {
          code: "poll_network_error",
          message: "任务结果待核对，预扣积分暂时保留",
          now: now.toISOString()
        });
      }
      return updateVideoJobPoll(job.id, {
        pollAttempts: attempts,
        nextPollAt: new Date(now.getTime() + backoffMs(config.pollIntervalMs, attempts)).toISOString(),
        now: now.toISOString()
      });
    }

    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    if (!response.ok) {
      const attempts = Number(job.poll_attempts || 0) + 1;
      logger.warn(`[video] poll HTTP ${response.status} for ${job.id} (${attempts}): ${extractUpstreamError(payload)}`);
      if (attempts >= config.maxPollErrors) {
        return markVideoJobUncertain(job.id, {
          code: `poll_http_${response.status}`,
          message: "任务结果待核对，预扣积分暂时保留",
          now: now.toISOString()
        });
      }
      return updateVideoJobPoll(job.id, {
        pollAttempts: attempts,
        nextPollAt: new Date(now.getTime() + backoffMs(config.pollIntervalMs, attempts)).toISOString(),
        now: now.toISOString()
      });
    }

    const upstreamStatus = extractStatus(payload);
    const attempts = Number(job.poll_attempts || 0) + 1;
    if (SUCCESS_STATUSES.has(upstreamStatus)) {
      if (config.inputsV2Enabled) {
        const billingStatus = extractBillingStatus(payload);
        if (billingStatus !== "settled") {
          return updateVideoJobPoll(job.id, {
            status: "running",
            upstreamStatus,
            pollAttempts: attempts,
            nextPollAt: new Date(now.getTime() + config.pollIntervalMs).toISOString(),
            now: now.toISOString()
          });
        }
        const usageTokens = extractVideoUsageTokens(payload);
        if (!usageTokens) {
          return markVideoJobUncertain(job.id, {
            code: "missing_usage",
            message: "视频已生成，用量待核对，预扣积分暂时保留",
            now: now.toISOString()
          });
        }
        const contentUrl = `${config.apiBaseUrl}/v1/videos/${encodeURIComponent(job.upstream_task_id)}/content`;
        markVideoSaving(job.id, contentUrl, now.toISOString(), { usageTokens });
        return downloadAndFinalize(getVideoJobById(job.id), { resetDownloadAttempts: true });
      }
      const videoUrl = extractVideoUrl(payload);
      if (!videoUrl) {
        if (attempts >= 4) {
          return markVideoJobUncertain(job.id, {
            code: "missing_video_url",
            message: "视频已生成，保存结果待核对",
            now: now.toISOString()
          });
        }
        return updateVideoJobPoll(job.id, {
          upstreamStatus,
          pollAttempts: attempts,
          nextPollAt: new Date(now.getTime() + config.pollIntervalMs).toISOString(),
          now: now.toISOString()
        });
      }
      markVideoSaving(job.id, videoUrl, now.toISOString());
      return downloadAndFinalize(getVideoJobById(job.id), { resetDownloadAttempts: true });
    }
    if (FAILED_STATUSES.has(upstreamStatus)) {
      logger.warn(`[video] upstream failed for ${job.id}: ${extractUpstreamError(payload)}`);
      return failVideoJobAndRefund(job.id, {
        code: "upstream_failed",
        message: "视频生成未完成，预扣积分已全额退回",
        now: now.toISOString()
      }).job;
    }
    if (upstreamStatus === "queued" || upstreamStatus === "pending" || upstreamStatus === "submitted") {
      return updateVideoJobPoll(job.id, {
        status: "queued",
        upstreamStatus: upstreamStatus || "unknown",
        pollAttempts: attempts,
        nextPollAt: new Date(now.getTime() + config.pollIntervalMs).toISOString(),
        now: now.toISOString()
      });
    }
    return updateVideoJobPoll(job.id, {
      status: RUNNING_STATUSES.has(upstreamStatus) ? "running" : "running",
      upstreamStatus: upstreamStatus || "unknown",
      pollAttempts: attempts,
      nextPollAt: new Date(now.getTime() + config.pollIntervalMs).toISOString(),
      now: now.toISOString()
    });
  }

  async function pollDueJobs(now = new Date()) {
    if (polling) return;
    polling = true;
    try {
      const jobs = getVideoJobsForPolling(now.toISOString());
      for (const job of jobs) {
        try {
          await pollJob(job, { now });
        } catch (error) {
          logger.warn(`[video] poll job ${job.id} threw: ${error?.message || error}`);
        }
      }
    } finally {
      polling = false;
    }
  }

  function startPoller() {
    if (pollTimer || !config.enabled) return;
    pollTimer = setInterval(() => {
      pollDueJobs().catch((error) => logger.warn(`[video] poller tick failed: ${error?.message || error}`));
    }, config.pollIntervalMs);
    pollTimer.unref?.();
    pollDueJobs().catch((error) => logger.warn(`[video] initial poll failed: ${error?.message || error}`));
  }

  function stopPoller() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  async function listJobs(account, limit) {
    const { listVideoJobs } = await import("./video-db.js");
    return listVideoJobs(account, limit);
  }

  async function getJobForAccount(id, account) {
    const { getVideoJobForAccount } = await import("./video-db.js");
    return getVideoJobForAccount(id, account);
  }

  async function adminSyncJob(id) {
    let job = getVideoJobById(id);
    if (!job) throw new VideoServiceError(404, "任务不存在", "VIDEO_NOT_FOUND");
    if (["succeeded", "failed"].includes(job.status)) return job;
    if (["reserved", "submitting"].includes(job.status)) {
      return markVideoJobUncertain(job.id, {
        code: "submit_result_uncertain",
        message: "提交结果待核对，预扣积分暂时保留"
      });
    }
    if (job.status === "needs_attention") {
      if (!job.upstream_task_id) {
        throw new VideoServiceError(409, "任务没有上游编号，请到上游后台核对后手动退款", "NO_UPSTREAM_TASK");
      }
      const database = (await import("./db.js")).getDatabase();
      const now = new Date().toISOString();
      database
        .prepare(
          `UPDATE video_jobs
           SET status = 'running', error = '', error_code = '', next_poll_at = ?, updated_at = ?
           WHERE id = ? AND status = 'needs_attention'`
        )
        .run(now, now, id);
      job = getVideoJobById(id);
    }
    return pollJob(job, { manual: true });
  }

  async function adminRefundJob(id, reason = "") {
    const job = getVideoJobById(id);
    if (!job) throw new VideoServiceError(404, "任务不存在", "VIDEO_NOT_FOUND");
    if (job.status === "succeeded") {
      throw new VideoServiceError(409, "已成功的任务不能按失败退款", "ALREADY_SUCCEEDED");
    }
    const result = forceVideoJobRefund(id, {
      code: "admin_refund",
      message: "任务已取消，预扣积分已全额退回"
    });
    if (reason) logger.warn(`[video] admin refund ${id}: ${String(reason).slice(0, 200)}`);
    return result;
  }

  async function getActiveForAccount(account) {
    return getActiveVideoJobForAccount(account);
  }

  return {
    config,
    directories: { videoRoot, framesDir, videosDir, tempDir, inputsDir },
    publicConfig: () => publicVideoConfig(config),
    publicJob,
    normalizeFrame,
    createJob,
    pollJob,
    pollDueJobs,
    startPoller,
    stopPoller,
    listJobs,
    getJobForAccount,
    getActiveForAccount,
    adminSyncJob,
    adminRefundJob
  };
}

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
  scheduleVideoJobCreateRetry,
  listLegacyFailedVideoJobsMissingReason,
  updateFailedJobErrorDetail,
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
  updateVideoJobUpstreamMeta,
  getVideoJobByUpstreamTaskId,
  getLatestVideoJobForAccount,
  getPendingSettlementVideoJobs,
  reopenVideoJob,
  videoRowToPublic
} from "./video-db.js";
import { checkCopyrightPrompt, promptBigramSimilarity, classifyUpstreamFailure } from "./video-guard.js";

export class VideoServiceError extends Error {
  constructor(status, message, code = "VIDEO_ERROR", details = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details || {};
    Object.assign(this, details);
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
    pollIntervalMs: Math.trunc(positiveNumber(env.VIDEO_POLL_INTERVAL_MS, 1000)),
    pollTimeoutMs: Math.trunc(positiveNumber(env.VIDEO_POLL_TIMEOUT_MS, 60 * 60 * 1000)),
    createTimeoutMs: Math.trunc(positiveNumber(env.VIDEO_CREATE_TIMEOUT_MS, 60 * 1000)),
    downloadTimeoutMs: Math.trunc(positiveNumber(env.VIDEO_DOWNLOAD_TIMEOUT_MS, 120 * 1000)),
    staleSubmitMs: Math.trunc(positiveNumber(env.VIDEO_STALE_SUBMIT_MS, 2 * 60 * 1000)),
    maxDownloadAttempts: Math.trunc(positiveNumber(env.VIDEO_MAX_DOWNLOAD_ATTEMPTS, 20)),
    maxPollErrors: Math.trunc(positiveNumber(env.VIDEO_MAX_POLL_ERRORS, 40)),
    transientRetryMs: Math.trunc(positiveNumber(env.VIDEO_TRANSIENT_RETRY_MS, 30_000)),
    downloadRetryMs: Math.trunc(positiveNumber(env.VIDEO_DOWNLOAD_RETRY_MS, 30_000)),
    billingGraceMs: Math.trunc(positiveNumber(env.VIDEO_BILLING_GRACE_MS, 120_000)),
    submitCooldownMs: Math.trunc(positiveNumber(env.VIDEO_SUBMIT_COOLDOWN_MS, 10_000)),
    createBusyRetryMs: Math.trunc(positiveNumber(env.VIDEO_CREATE_BUSY_RETRY_MS, 30_000)),
    createBusyMaxWaitMs: Math.trunc(positiveNumber(env.VIDEO_CREATE_BUSY_MAX_WAIT_MS, 10 * 60 * 1000)),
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
    pollIntervalMs: config.pollIntervalMs,
    submitCooldownMs: config.submitCooldownMs,
    createBusyRetryMs: config.createBusyRetryMs,
    createBusyMaxWaitMs: config.createBusyMaxWaitMs,
    refundPolicy: "提交时预扣积分，生成失败全额退回"
  };
}

export function estimateVideoPricing(config, { modelId = "fast", duration = 5, referenceDurationSec = 0 } = {}) {
  const unitPrice = Number(config.videoTokenPrices?.[modelId] || 0);
  const seconds = Math.max(0, Number(duration) || 0) + Math.max(0, Number(referenceDurationSec) || 0);
  const estimatedTokens = Math.ceil(((seconds * 24) + 1) * 1280 * 720 / 1024);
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

function extractRequestIdFromHeaders(headers) {
  try {
    return String(headers?.get?.("x-request-id") || headers?.get?.("x-tt-logid") || headers?.get?.("request-id") || "").trim();
  } catch {
    return "";
  }
}

function extractPayloadRequestId(payload) {
  return String(payload?.request_id || payload?.data?.request_id || payload?.task?.request_id || "").trim();
}

async function runPool(items, concurrency, worker) {
  const list = Array.from(items || []);
  const results = new Array(list.length);
  let cursor = 0;
  const size = Math.min(Math.max(1, Number(concurrency) || 1), list.length || 1);
  await Promise.all(
    Array.from({ length: size }, async () => {
      while (cursor < list.length) {
        const index = cursor++;
        try {
          results[index] = { status: "fulfilled", value: await worker(list[index], index) };
        } catch (reason) {
          results[index] = { status: "rejected", reason };
        }
      }
    })
  );
  return results;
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
  let backfillTimer = null;
  let backfillStarted = false;
  const backfillSkippedIds = new Set();
  let lastSettleRetryAt = 0;
  const inFlightPolls = new Map();

  function summarizeJobForConfirm(row) {
    if (!row) return null;
    let records = [];
    try { records = JSON.parse(row.inputs_json || "[]"); } catch { records = []; }
    return {
      id: row.id,
      status: row.status,
      prompt: row.prompt || "",
      frameUrl: row.frame_url || "",
      images: records.filter((item) => item.type !== "video").map((item) => item.url).filter(Boolean),
      createdAt: row.created_at,
      creditCost: row.credit_cost
    };
  }

  function readStoredInputsForJob(row) {
    let records = [];
    try { records = JSON.parse(row.inputs_json || "[]"); } catch { records = []; }
    const rootResolved = path.resolve(videoRoot);
    const out = [];
    for (const rec of records) {
      if (!rec?.path) continue;
      const abs = path.resolve(videoRoot, String(rec.path));
      if (!abs.startsWith(rootResolved + path.sep)) {
        throw new VideoServiceError(400, "原任务素材路径无效，无法重跑", "INVALID_STORED_PATH");
      }
      if (!fs.existsSync(abs)) {
        throw new VideoServiceError(410, "原任务的本地参考素材文件已不存在，无法直接重跑，请重新上传素材后提交", "SOURCE_MATERIAL_MISSING");
      }
      const buffer = fs.readFileSync(abs);
      const isVideo = rec.type === "video" || rec.role === "reference_video";
      out.push({
        kind: isVideo ? "video" : "image",
        role: rec.role || (isVideo ? "reference_video" : "reference_image"),
        buffer,
        width: Number(rec.width || 0) || undefined,
        height: Number(rec.height || 0) || undefined,
        durationSec: Number(rec.durationSec || 0) || undefined,
        dataUrl: isVideo ? `data:video/mp4;base64,${buffer.toString("base64")}` : `data:image/jpeg;base64,${buffer.toString("base64")}`
      });
    }
    return out;
  }

  function publicJob(row) {
    if (!row) return null;
    const publicRow = videoRowToPublic(row);
    delete publicRow.account;
    return {
      ...publicRow,
      rerunOf: row.rerun_of || "",
      settledCredits: row.settled_credits ?? null,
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

  function busyWaitMinutesLabel() {
    return Math.max(1, Math.round(Number(config.createBusyMaxWaitMs || 600000) / 60000));
  }

  function scheduleBusyRetry(currentJob, { upstreamError = "", now = new Date() } = {}) {
    const row = getVideoJobById(currentJob.id) || currentJob;
    if (!row || row.upstream_task_id || row.status === "failed" || row.status === "succeeded") return row || currentJob;
    const createdMs = Date.parse(row.created_at || "") || now.getTime();
    const elapsedMs = Math.max(0, now.getTime() - createdMs);
    if (elapsedMs >= config.createBusyMaxWaitMs) {
      const mins = busyWaitMinutesLabel();
      const result = failVideoJobAndRefund(row.id, {
        code: "upstream_rate_limit",
        message: `生成通道持续繁忙，排队等待超过 ${mins} 分钟仍未排上（未提交上游、未产生上游费用）。本次预扣积分已全额退回。您也可以切换另一档模型重试。`
      });
      return result.job;
    }
    const attempt = Math.max(1, Number(row.poll_attempts || 0) + 1);
    const mins = busyWaitMinutesLabel();
    const nextPollAt = new Date(now.getTime() + config.createBusyRetryMs).toISOString();
    const message = `当前生成通道繁忙，系统正在自动为您排队重试（第 ${attempt} 次尝试，最长自动排队 ${mins} 分钟）。请勿重复提交，若超时仍未成功将自动全额退回预扣积分。`;
    return scheduleVideoJobCreateRetry(row.id, {
      message,
      nextPollAt,
      pollAttempts: attempt,
      now: now.toISOString()
    });
  }

  async function retryBusyQueuedJob(sourceJob, { now = new Date() } = {}) {
    const fresh = getVideoJobById(sourceJob.id);
    if (!fresh || fresh.status !== "queued" || fresh.upstream_task_id) return fresh || sourceJob;
    if (fresh.error_code !== "create_rate_limited") return fresh;
    const createdMs = Date.parse(fresh.created_at || "") || now.getTime();
    if (now.getTime() - createdMs >= config.createBusyMaxWaitMs) {
      return scheduleBusyRetry(fresh, { now });
    }
    let normalizedInputs = [];
    try {
      normalizedInputs = readStoredInputsForJob(fresh);
    } catch (error) {
      logger.warn(`[video] busy retry read stored inputs failed for ${fresh.id}: ${error?.message || error}`);
    }
    if (!normalizedInputs.length) {
      const result = failVideoJobAndRefund(fresh.id, {
        code: "source_material_missing",
        message: "自动重试时本地素材已失效，未能提交生成任务。本次预扣积分已全额退回。请重新上传素材后提交。"
      });
      return result.job;
    }
    return upstreamCreate(fresh, normalizedInputs);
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
          message: "视频服务网络不可达，未提交到上游，预扣积分已全额退回"
        });
        updateVideoJobUpstreamMeta(job.id, { upstreamError: `connect failed: ${error?.cause?.code || error?.message || "ENOTFOUND"}` });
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

    const createReqId = extractRequestIdFromHeaders(response.headers) || extractPayloadRequestId(payload);
    if (!response.ok) {
      const status = Number(response.status || 0);
      const rawErr = extractUpstreamError(payload);
      if (status === 429) {
        logger.warn(`[video] create HTTP 429 for ${job.id}, auto-queue retry: ${rawErr} reqId=${createReqId || "-"}`);
        updateVideoJobUpstreamMeta(job.id, { requestId: createReqId, upstreamError: rawErr || "HTTP 429" });
        return scheduleBusyRetry(getVideoJobById(job.id) || job, { upstreamError: rawErr || "HTTP 429", now: new Date() });
      }
      if (status === 408 || status >= 500) {
        logger.warn(`[video] create uncertain HTTP ${status} for ${job.id}: ${rawErr} reqId=${createReqId || "-"}`);
        updateVideoJobUpstreamMeta(job.id, { requestId: createReqId, upstreamError: rawErr || `HTTP ${status}` });
        return markVideoJobUncertain(job.id, {
          code: `upstream_http_${status}`,
          message: `提交请求超时或服务繁忙（HTTP ${status}），需核对是否已建单，预扣积分暂时保留`
        });
      }
      logger.warn(`[video] create rejected HTTP ${status} for ${job.id}: ${rawErr} reqId=${createReqId || "-"}`);
      let info = classifyUpstreamFailure(rawErr, status, createReqId);
      let userMessage = info.userMessage;
      if (status === 401 || status === 403) {
        info = { ...info, code: "upstream_auth", categoryLabel: "通道鉴权失败" };
        userMessage = "视频生成通道正在进行临时维护，本次未创建任务、未产生上游费用。本次预扣积分已全额退回。请稍后再试或联系客服。";
      } else if (status === 404) {
        info = { ...info, code: "upstream_not_found", categoryLabel: "接口或模型不存在" };
        userMessage = "视频接口或模型在上游不存在，未创建任务，预扣积分已全额退回";
      }
      const result = failVideoJobAndRefund(job.id, { code: info.code, message: userMessage });
      updateVideoJobUpstreamMeta(job.id, { requestId: info.upstreamRequestId || createReqId, upstreamError: info.upstreamError || `HTTP ${status}` });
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
      const info = classifyUpstreamFailure(extractUpstreamError(payload), 0, createReqId || extractPayloadRequestId(payload));
      logger.warn(`[video] create returned failed status for ${job.id} (${info.code}): ${info.upstreamError} reqId=${info.upstreamRequestId || "-"}`);
      const result = failVideoJobAndRefund(job.id, { code: info.code, message: info.userMessage });
      updateVideoJobUpstreamMeta(job.id, { requestId: info.upstreamRequestId, upstreamError: info.upstreamError, upstreamStatus });
      return result.job;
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
      requestId: createReqId || extractPayloadRequestId(payload),
      now
    });
    return getVideoJobById(job.id);
  }

  async function createJob({ account, modelId, duration, prompt, images, referenceVideos, frameDataUrl, idempotencyKey, ip = "", confirmedBaseJobId = "", forceRepeat = false, bypassGuards = false } = {}) {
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
    if (!bypassGuards) {
      const ipCheck = checkCopyrightPrompt(cleanPrompt);
      if (!ipCheck.ok) throw new VideoServiceError(400, ipCheck.message, "PROMPT_COPYRIGHT", { matchedWords: ipCheck.hits });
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
    const requestHash = computeRequestHash({ modelId: model.id, duration: parsedDuration, prompt: cleanPrompt, normalizedInputs });

    const existing = getVideoJobByIdempotency(account, key);
    if (existing) {
      if (existing.request_hash !== requestHash) {
        throw new VideoServiceError(409, "请求标识已用于其他内容，请重新提交", "IDEMPOTENCY_CONFLICT");
      }
      return { job: existing, duplicate: true, credits: null };
    }

    if (!bypassGuards) {
      const nowMs = Date.now();
      const prev = getLatestVideoJobForAccount(account);
      if (prev) {
        const prevCreatedMs = Date.parse(prev.created_at || "") || 0;
        const elapsedMs = nowMs - prevCreatedMs;
        if (elapsedMs >= 0 && elapsedMs < config.submitCooldownMs) {
          const retryAfterMs = Math.max(500, config.submitCooldownMs - elapsedMs);
          throw new VideoServiceError(
            429,
            `距离上次提交不到 ${Math.ceil(config.submitCooldownMs / 1000)} 秒，请核对首帧与提示词后再提交（约 ${Math.ceil(retryAfterMs / 1000)} 秒后可再试）`,
            "SUBMIT_COOLDOWN",
            { retryAfterMs }
          );
        }
        if (prevCreatedMs && elapsedMs < 10 * 60 * 1000) {
          const similarity = promptBigramSimilarity(cleanPrompt, prev.prompt);
          if (similarity >= 0.85) {
            const currentHashes = normalizedInputs.map((item) => crypto.createHash("sha256").update(item.buffer).digest("hex"));
            let prevRecords = [];
            try { prevRecords = JSON.parse(prev.inputs_json || "[]"); } catch { prevRecords = []; }
            const prevHashes = prevRecords
              .map((rec) => rec.sha256 || (rec.bytes ? `bytes:${rec.bytes}` : ""))
              .filter(Boolean)
              .sort();
            const curSig = [...currentHashes].sort();
            const prevSigResolved = prevHashes.some((h) => h.startsWith("bytes:"))
              ? prevRecords.map((rec) => `bytes:${rec.bytes || (rec.path && fs.existsSync(path.resolve(videoRoot, rec.path)) ? fs.statSync(path.resolve(videoRoot, rec.path)).size : 0)}`).sort()
              : prevHashes;
            const curSigResolved = curSig.map((h, idx) => (prevSigResolved[idx]?.startsWith("bytes:") ? `bytes:${normalizedInputs[idx].buffer.length}` : h));
            const sameMaterial =
              prevSigResolved.length === curSigResolved.length &&
              prevSigResolved.every((item, index) => item === curSigResolved[index]);

            if (sameMaterial && !forceRepeat) {
              throw new VideoServiceError(
                409,
                "这条提示词和首帧/参考图与刚才提交的任务几乎相同，已拦截重复扣费。如确认要再生成一条，请勾选「确认重复生成」。",
                "DUPLICATE_VIDEO_REQUEST",
                { previousJob: summarizeJobForConfirm(prev), similarity, imagesSame: true }
              );
            }
            if (!sameMaterial && confirmedBaseJobId !== prev.id) {
              throw new VideoServiceError(
                409,
                "提示词与上一笔几乎相同（相似度 ≥85%），但首帧或参考图不同。请核对下方新旧素材对比，确认不是素材贴错后再提交。",
                "MATERIAL_CONFIRM_REQUIRED",
                { previousJob: summarizeJobForConfirm(prev), similarity, imagesSame: false }
              );
            }
          }
        }
      }
    }

    return submitPreparedJob({
      account,
      modelId: model.id,
      parsedDuration,
      cleanPrompt,
      key,
      requestHash,
      normalizedInputs,
      normalizedImages,
      normalizedVideos,
      ip
    });
  }

  function computeRequestHash({ modelId, duration, prompt, normalizedInputs }) {
    return crypto
      .createHash("sha256")
      .update(
        JSON.stringify({
          model: modelId,
          duration: Number(duration),
          prompt,
          inputs: normalizedInputs.map((item) => ({
            role: item.role,
            hash: crypto.createHash("sha256").update(item.buffer).digest("hex")
          }))
        })
      )
      .digest("hex");
  }

  async function submitPreparedJob({
    account,
    modelId,
    parsedDuration,
    cleanPrompt,
    key,
    requestHash,
    normalizedInputs,
    normalizedImages,
    normalizedVideos,
    creditCostOverride = null,
    rerunOf = "",
    ip = ""
  }) {
    const model = config.models[String(modelId || "")];
    const id = `vid_${crypto.randomUUID().replace(/-/g, "")}`;
    const firstFrame = normalizedImages.find((item) => item.role === "first_frame") || normalizedInputs.find((item) => item.kind === "image");
    if (!firstFrame) throw new VideoServiceError(400, "请上传首帧图片", "FRAME_REQUIRED");
    const framePath = path.join(framesDir, `${id}.jpg`);
    await fsp.writeFile(framePath, firstFrame.buffer);
    const frameUrl = `/video-media/frames/${id}.jpg`;
    const inputRecords = [];
    const writtenFiles = [framePath];
    let frameAssigned = false;
    let inputImageIdx = 0;
    let videoIdx = 0;
    for (const item of normalizedInputs) {
      const sha256 = crypto.createHash("sha256").update(item.buffer).digest("hex");
      if (item.kind !== "video") {
        if (!frameAssigned && item === firstFrame) {
          frameAssigned = true;
          inputRecords.push({ type: "image", role: "first_frame", path: `frames/${id}.jpg`, url: frameUrl, width: item.width, height: item.height, bytes: item.buffer.length, sha256 });
          continue;
        }
        inputImageIdx += 1;
        const relName = `inputs/${id}_${inputImageIdx}.jpg`;
        const filePath = path.join(inputsDir, `${id}_${inputImageIdx}.jpg`);
        await fsp.writeFile(filePath, item.buffer);
        writtenFiles.push(filePath);
        inputRecords.push({ type: "image", role: item.role || "reference_image", path: relName, url: `/video-media/${relName}`, width: item.width, height: item.height, bytes: item.buffer.length, sha256 });
      } else {
        const relName = `inputs/${id}_v${videoIdx}.mp4`;
        const filePath = path.join(inputsDir, `${id}_v${videoIdx}.mp4`);
        videoIdx += 1;
        await fsp.writeFile(filePath, item.buffer);
        writtenFiles.push(filePath);
        inputRecords.push({ type: "video", role: "reference_video", path: relName, url: `/video-media/${relName}`, bytes: item.buffer.length, durationSec: Number(item.durationSec || 0), sha256 });
      }
    }
    const referenceDurationSec = normalizedVideos.reduce((sum, item) => sum + (Number(item.durationSec) || 0), 0);
    const pricing = estimateVideoPricing(config, { modelId: model.id, duration: parsedDuration, referenceDurationSec });
    const creditCost = creditCostOverride !== null ? Number(creditCostOverride) : pricing.estimatedCredits;
    const pricingJson = JSON.stringify({ ...pricing, estimatedCredits: creditCost, ...(creditCostOverride !== null && creditCost === 0 ? { billedBy: "platform_free_rerun" } : {}) });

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
        rerunOf,
        ip
      });
    } catch (error) {
      for (const filePath of writtenFiles) await removeFileQuietly(filePath);
      if (error?.code === "INSUFFICIENT_CREDITS") throw new VideoServiceError(402, error.message, error.code);
      if (error?.code === "ACTIVE_VIDEO_JOB") {
        throw new VideoServiceError(409, error.message, error.code, { activeJob: publicJob(error.activeJob) });
      }
      if (error?.code === "USER_NOT_FOUND") throw new VideoServiceError(401, error.message, error.code);
      throw error;
    }

    if (hold.duplicate) {
      for (const filePath of writtenFiles) await removeFileQuietly(filePath);
      return { job: hold.job, duplicate: true, credits: null };
    }

    markVideoSubmitting(id);
    const job = getVideoJobById(id);
    const finalJob = await upstreamCreate(job, normalizedInputs);
    return { job: finalJob, duplicate: false, credits: hold.credits };
  }

  async function rerunJobInternal(id, { chargeUser = false, expectedAccount = "" } = {}) {
    if (!config.enabled) throw new VideoServiceError(503, "视频生成服务暂未开放", "VIDEO_DISABLED");
    const source = getVideoJobById(id);
    if (!source) throw new VideoServiceError(404, "原任务不存在", "VIDEO_NOT_FOUND");
    if (expectedAccount && source.account !== expectedAccount) throw new VideoServiceError(403, "无权操作该任务", "FORBIDDEN");
    if (source.status === "succeeded") throw new VideoServiceError(409, "已成功的任务无需重跑，请直接下载成片", "ALREADY_SUCCEEDED");
    if (["reserved", "submitting", "queued", "running", "saving"].includes(source.status)) {
      throw new VideoServiceError(409, "该任务仍在进行中，请等待结束后再重跑", "JOB_STILL_ACTIVE");
    }
    // 用户主动放弃挂起（待核对）任务并一键重跑：先核上游——若上游已成功直接取回成片（不再扣钱）；否则原单全额退预扣，再按新单正常预扣
    if (chargeUser && ["needs_attention", "uncertain"].includes(source.status)) {
      if (source.upstream_task_id) {
        try {
          const { response, payload } = await fetchUpstreamTask(source.upstream_task_id);
          if (response.ok && SUCCESS_STATUSES.has(extractStatus(payload))) {
            const recovered = await recoverVideoJob(source.id);
            return { job: recovered, duplicate: false, credits: null, recoveredInstead: true, charged: false };
          }
        } catch {
          // 查询失败不阻塞用户放弃重跑
        }
      }
      if (!source.refunded) {
        forceVideoJobRefund(source.id, {
          code: "user_abandon_rerun",
          message: "原任务已取消并重新提交，原预扣积分已全额退回"
        });
      }
    }
    const active = getActiveVideoJobForAccount(source.account);
    if (active) {
      throw new VideoServiceError(409, `该账号当前有进行中的任务（${active.id}），请等待结束或处理后再重跑`, "ACTIVE_VIDEO_JOB", { activeJob: publicJob(active) });
    }
    const nowMs = Date.now();
    const lastJob = getLatestVideoJobForAccount(source.account);
    if (lastJob && nowMs - (Date.parse(lastJob.created_at) || 0) >= 0 && nowMs - (Date.parse(lastJob.created_at) || 0) < config.submitCooldownMs) {
      const retryAfterMs = Math.max(500, config.submitCooldownMs - (nowMs - Date.parse(lastJob.created_at)));
      throw new VideoServiceError(429, "距离上次提交不足 10 秒，请稍候再重跑", "SUBMIT_COOLDOWN", { retryAfterMs });
    }

    const normalizedInputs = readStoredInputsForJob(source);
    if (!normalizedInputs.length) throw new VideoServiceError(410, "原任务没有可读取的素材记录，无法重跑", "SOURCE_MATERIAL_MISSING");
    const normalizedImages = normalizedInputs.filter((item) => item.kind === "image");
    const normalizedVideos = normalizedInputs.filter((item) => item.kind === "video");
    const modelId = config.models[source.model] ? source.model : "fast";
    const parsedDuration = config.durations.includes(Number(source.duration)) ? Number(source.duration) : 5;
    const cleanPrompt = String(source.prompt || "").trim();
    const referenceDurationSec = normalizedVideos.reduce((sum, item) => sum + (Number(item.durationSec) || 0), 0);
    const estimate = estimateVideoPricing(config, { modelId, duration: parsedDuration, referenceDurationSec });
    const creditCost = chargeUser ? estimate.estimatedCredits : 0;
    const key = `rerun:${source.id}:${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const requestHash = computeRequestHash({ modelId, duration: parsedDuration, prompt: cleanPrompt, normalizedInputs });

    const result = await submitPreparedJob({
      account: source.account,
      modelId,
      parsedDuration,
      cleanPrompt,
      key,
      requestHash,
      normalizedInputs,
      normalizedImages,
      normalizedVideos,
      creditCostOverride: creditCost,
      rerunOf: source.id,
      ip: chargeUser ? "user-rerun" : "admin-rerun"
    });
    return { ...result, charged: chargeUser };
  }

  async function recordDownloadFailure(job, reason) {
    const attempts = Number(job.download_attempts || 0) + 1;
    const now = new Date().toISOString();
    const nextPollAt = new Date(Date.now() + config.downloadRetryMs).toISOString();
    if (attempts >= config.maxDownloadAttempts) {
      logger.warn(`[video] download retries slow-retrying every ${config.downloadRetryMs}ms for ${job.id}: ${reason}`);
      return markVideoJobUncertain(job.id, {
        code: "download_failed",
        message: "视频已生成，正在每 30 秒自动重试保存，预扣积分暂时保留",
        nextPollAt,
        now
      });
    }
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
      markVideoSucceeded(job.id, {
        videoPath: `videos/${job.id}.mp4`,
        videoUrl: `/video-media/videos/${job.id}.mp4`,
        posterUrl: job.frame_url,
        fileSize: bytes
      });
      await settleJobIfNeeded(job.id);
      return getVideoJobById(job.id);
    } catch (error) {
      await removeFileQuietly(tempFile);
      return recordDownloadFailure(getVideoJobById(job.id) || job, error?.message || "download failed");
    }
  }

  function pollDelayForJob(job, now) {
    const baseTime = Date.parse(job.submitted_at || job.created_at || "") || now.getTime();
    const overdue = now.getTime() - baseTime > config.pollTimeoutMs;
    return overdue ? config.transientRetryMs : config.pollIntervalMs;
  }

  async function settleJobIfNeeded(id) {
    const job = getVideoJobById(id);
    if (!job || job.status !== "succeeded" || job.refunded || Number(job.credit_cost || 0) <= 0) return job;
    if (job.settled_credits !== null && job.settled_credits !== undefined) return job;
    const fallbackTokens =
      Number(job.pricing?.estimatedTokens || 0) ||
      estimateVideoPricing(config, { modelId: job.model, duration: job.duration }).estimatedTokens;
    const usageTokens = Number(job.usage_tokens || 0) > 0 ? Number(job.usage_tokens) : fallbackTokens;
    if (!usageTokens) return job;
    const actualCredits = calculateVideoCreditsFromUsage(config, job.model, usageTokens);
    const pricingSnapshot = {
      ...(job.pricing || {}),
      usageTokens,
      actualCredits,
      ...(Number(job.usage_tokens || 0) > 0 ? {} : { billingFallback: "estimated_tokens" })
    };
    try {
      const settled = settleVideoJobUsage(job.id, {
        usageTokens,
        settledCredits: actualCredits,
        pricingJson: JSON.stringify(pricingSnapshot)
      });
      return settled.job || getVideoJobById(id);
    } catch (error) {
      logger.warn(`[video] settle failed for ${id}, will retry in background: ${error?.message || error}`);
      return job;
    }
  }

  async function fetchUpstreamTask(upstreamTaskId) {
    const pollUrl = config.inputsV2Enabled
      ? `${config.apiBaseUrl}/v1/videos/${encodeURIComponent(upstreamTaskId)}`
      : `${config.apiBaseUrl}/contents/generations/tasks/${encodeURIComponent(upstreamTaskId)}`;
    const response = await fetchImpl(pollUrl, {
      method: "GET",
      headers: { Authorization: `Bearer ${config.apiKey}` },
      signal: AbortSignal.timeout(Math.min(config.createTimeoutMs, 30_000))
    });
    let payload = null;
    try { payload = await response.json(); } catch { payload = null; }
    return { response, payload };
  }

  async function pollJob(jobOrId, { manual = false, now = new Date() } = {}) {
    const id = typeof jobOrId === "string" ? jobOrId : jobOrId?.id;
    if (!id) return null;
    const key = `${id}:${now.getTime()}`;
    const inflightKey = id;
    if (inFlightPolls.has(inflightKey)) return inFlightPolls.get(inflightKey);
    const task = runPollJob(id, { manual, now }).finally(() => {
      if (inFlightPolls.get(inflightKey) === task) inFlightPolls.delete(inflightKey);
    });
    void key;
    inFlightPolls.set(inflightKey, task);
    return task;
  }

  async function runPollJob(id, { manual = false, now = new Date() } = {}) {
    const job = getVideoJobById(id);
    if (!job) return null;
    if (["succeeded", "failed"].includes(job.status)) return job;

    if (["reserved", "submitting"].includes(job.status)) {
      if (manual) return job;
      const staleBefore = new Date(now.getTime() - config.staleSubmitMs).toISOString();
      return markVideoJobUncertainIfStale(job.id, staleBefore, now.toISOString());
    }

    if (job.status === "saving" || (["needs_attention", "uncertain"].includes(job.status) && job.error_code === "download_failed" && job.remote_video_url)) {
      if (!manual && job.next_poll_at && job.next_poll_at > now.toISOString()) return job;
      if (job.status !== "saving") {
        reopenVideoJob(job.id, { status: "saving", upstreamStatus: "succeeded", nextPollAt: now.toISOString(), now: now.toISOString() });
      }
      return downloadAndFinalize(getVideoJobById(job.id));
    }

    if (["needs_attention", "uncertain"].includes(job.status) && !job.upstream_task_id) return job;
    if (!manual && job.next_poll_at && job.next_poll_at > now.toISOString()) return job;
    if (job.status === "queued" && !job.upstream_task_id && job.error_code === "create_rate_limited") {
      return retryBusyQueuedJob(job, { now });
    }
    if (!job.upstream_task_id) {
      return markVideoJobUncertain(job.id, {
        code: "missing_task_id",
        message: "任务缺少上游编号，无法查询进度，预扣积分暂时保留",
        now: now.toISOString()
      });
    }

    const slowDelayMs = pollDelayForJob(job, now);
    let response;
    let payload = null;
    try {
      ({ response, payload } = await fetchUpstreamTask(job.upstream_task_id));
    } catch (error) {
      const attempts = Number(job.poll_attempts || 0) + 1;
      logger.warn(`[video] poll network error for ${job.id} (${attempts}): ${error?.name || "Error"}`);
      const nextPollAt = new Date(now.getTime() + Math.max(slowDelayMs, config.transientRetryMs)).toISOString();
      if (attempts >= config.maxPollErrors && !["needs_attention", "uncertain"].includes(job.status)) {
        return markVideoJobUncertain(job.id, {
          code: "poll_network_error",
          message: "上游查询网络波动，正在每 30 秒持续重试，预扣积分暂时保留",
          nextPollAt,
          now: now.toISOString()
        });
      }
      return updateVideoJobPoll(job.id, {
        pollAttempts: attempts,
        nextPollAt,
        now: now.toISOString()
      });
    }

    if (!response.ok) {
      const attempts = Number(job.poll_attempts || 0) + 1;
      logger.warn(`[video] poll HTTP ${response.status} for ${job.id} (${attempts}): ${extractUpstreamError(payload)}`);
      const nextPollAt = new Date(now.getTime() + Math.max(slowDelayMs, config.transientRetryMs)).toISOString();
      // 关键：查询进度接口报错（429额度/5xx/网关抖动）绝不代表视频生成失败，绝不触发退款或判死
      if (attempts >= config.maxPollErrors && !["needs_attention", "uncertain"].includes(job.status)) {
        return markVideoJobUncertain(job.id, {
          code: `poll_http_${response.status}`,
          message: `查询进度遇到通道限流或繁忙（HTTP ${response.status}），正按 30 秒间隔自动重试，预扣积分保留`,
          nextPollAt,
          now: now.toISOString()
        });
      }
      return updateVideoJobPoll(job.id, {
        status: ["needs_attention", "uncertain"].includes(job.status) ? "running" : null,
        pollAttempts: attempts,
        nextPollAt,
        now: now.toISOString()
      });
    }

    const upstreamStatus = extractStatus(payload);
    const attempts = Number(job.poll_attempts || 0) + 1;
    if (SUCCESS_STATUSES.has(upstreamStatus)) {
      if (config.inputsV2Enabled) {
        const billingStatus = extractBillingStatus(payload);
        const baseTime = Date.parse(job.submitted_at || job.created_at || "") || now.getTime();
        if (billingStatus !== "settled" && now.getTime() - baseTime < config.billingGraceMs) {
          return updateVideoJobPoll(job.id, {
            status: job.status === "needs_attention" || job.status === "uncertain" ? "running" : job.status,
            upstreamStatus,
            pollAttempts: attempts,
            nextPollAt: new Date(now.getTime() + config.pollIntervalMs).toISOString(),
            now: now.toISOString()
          });
        }
        const usageTokens = extractVideoUsageTokens(payload);
        const fallbackTokens = usageTokens || estimateVideoPricing(config, { modelId: job.model, duration: job.duration }).estimatedTokens;
        const pricingSnapshot = {
          ...(job.pricing || {}),
          ...(billingStatus !== "settled" ? { billingFallback: usageTokens ? "unconfirmed_billing_status" : "estimated_tokens_and_unconfirmed_billing" } : {})
        };
        const contentUrl = `${config.apiBaseUrl}/v1/videos/${encodeURIComponent(job.upstream_task_id)}/content`;
        markVideoSaving(job.id, contentUrl, now.toISOString(), { usageTokens: fallbackTokens, pricingJson: JSON.stringify(pricingSnapshot) });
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
    const rawPollErr = extractUpstreamError(payload);
    const terminalLikeFailure = FAILED_STATUSES.has(upstreamStatus) || (Boolean(rawPollErr) && !upstreamStatus && !SUCCESS_STATUSES.has(upstreamStatus));
    if (terminalLikeFailure) {
      const info = classifyUpstreamFailure(rawPollErr, 0, extractRequestIdFromHeaders(response.headers) || extractPayloadRequestId(payload));
      logger.warn(`[video] upstream failed for ${job.id} (${info.code}/${info.categoryLabel}) reqId=${info.upstreamRequestId || "-"} task=${job.upstream_task_id}: ${info.upstreamError}`);
      const result = failVideoJobAndRefund(job.id, {
        code: info.code,
        message: info.userMessage,
        now: now.toISOString()
      });
      updateVideoJobUpstreamMeta(job.id, {
        requestId: info.upstreamRequestId,
        upstreamError: info.upstreamError,
        upstreamStatus: upstreamStatus || "failed",
        now: now.toISOString()
      });
      return getVideoJobById(job.id);
    }
    if (upstreamStatus === "queued" || upstreamStatus === "pending" || upstreamStatus === "submitted") {
      return updateVideoJobPoll(job.id, {
        status: "queued",
        upstreamStatus: upstreamStatus || "queued",
        pollAttempts: attempts,
        nextPollAt: new Date(now.getTime() + slowDelayMs).toISOString(),
        now: now.toISOString()
      });
    }
    return updateVideoJobPoll(job.id, {
      status: "running",
      upstreamStatus: upstreamStatus || "in_progress",
      pollAttempts: attempts,
      nextPollAt: new Date(now.getTime() + slowDelayMs).toISOString(),
      now: now.toISOString()
    });
  }

  async function retryPendingSettlements(now = new Date()) {
    if (now.getTime() - lastSettleRetryAt < 30_000) return;
    lastSettleRetryAt = now.getTime();
    let rows = [];
    try {
      rows = getPendingSettlementVideoJobs(10);
    } catch (error) {
      logger.warn(`[video] load pending settlements failed: ${error?.message || error}`);
      return;
    }
    for (const row of rows) {
      const hasUsage = Number(row.usage_tokens || 0) > 0;
      const completedMs = Date.parse(row.completed_at || row.updated_at || "") || now.getTime();
      const staleEnough = now.getTime() - completedMs > 10 * 60 * 1000;
      if (!hasUsage && !staleEnough) continue;
      await settleJobIfNeeded(row.id);
    }
  }

  async function pollDueJobs(now = new Date()) {
    if (polling) return;
    polling = true;
    try {
      await retryPendingSettlements(now);
      const jobs = getVideoJobsForPolling(now.toISOString()).filter(
        (job) => !job.next_poll_at || job.next_poll_at <= now.toISOString()
      );
      await runPool(jobs, 8, async (job) => {
        try {
          await pollJob(job, { now });
        } catch (error) {
          logger.warn(`[video] poll job ${job.id} threw: ${error?.message || error}`);
        }
      });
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
    if (!backfillStarted) {
      backfillStarted = true;
      const runBackfill = () => backfillLegacyFailedReasons({ limit: 5 }).catch((error) => logger.warn(`[video] backfill tick failed: ${error?.message || error}`));
      backfillTimer = setInterval(runBackfill, 60_000);
      backfillTimer.unref?.();
      const initialBackfill = setTimeout(runBackfill, 3000);
      initialBackfill.unref?.();
    }
  }

  function stopPoller() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (backfillTimer) {
      clearInterval(backfillTimer);
      backfillTimer = null;
    }
    backfillStarted = false;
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
    const job = getVideoJobById(id);
    if (!job) throw new VideoServiceError(404, "任务不存在", "VIDEO_NOT_FOUND");
    if (job.status === "succeeded") {
      return settleJobIfNeeded(job.id);
    }
    if (job.status === "failed") {
      // 失败单点「刷新/核对」：直接查上游，若上游其实成功/仍在跑，自动恢复跟踪或补拉成片
      if (!job.upstream_task_id) return job;
      try {
        return await recoverVideoJob(job.id);
      } catch (error) {
        if (error instanceof VideoServiceError && error.code === "UPSTREAM_FAILED") return getVideoJobById(id);
        throw error;
      }
    }
    if (["reserved", "submitting"].includes(job.status)) {
      if (job.upstream_task_id) return pollJob(job.id, { manual: true });
      return markVideoJobUncertain(job.id, {
        code: "submit_result_uncertain",
        message: "提交结果待核对（尚未取得上游任务编号），预扣积分暂时保留"
      });
    }
    if (!job.upstream_task_id && job.status === "queued" && job.error_code === "create_rate_limited") {
      return retryBusyQueuedJob(job, { now: new Date() });
    }
    if (!job.upstream_task_id && !job.remote_video_url) {
      throw new VideoServiceError(409, "该任务还没有上游任务编号，可在上方「查上游」输入上游编号核对，或点「退款」退回预扣积分", "NO_UPSTREAM_TASK");
    }
    return pollJob(job.id, { manual: true });
  }

  async function lookupVideoJobUpstream({ jobId = "", upstreamTaskId = "" } = {}) {
    if (!config.enabled) throw new VideoServiceError(503, "视频生成服务暂未开放", "VIDEO_DISABLED");
    let localRow = jobId ? getVideoJobById(jobId) : null;
    let taskId = String(upstreamTaskId || "").trim();
    if (!taskId && localRow) taskId = String(localRow.upstream_task_id || "").trim();
    if (taskId && !/^[A-Za-z0-9._:-]{4,120}$/.test(taskId)) {
      throw new VideoServiceError(400, "上游任务编号格式不正确", "INVALID_UPSTREAM_TASK_ID");
    }
    if (!localRow && taskId) localRow = getVideoJobByUpstreamTaskId(taskId);
    if (!taskId) {
      throw new VideoServiceError(400, localRow ? "该记录没有上游任务编号，请手动粘贴 vrt_ 编号对上游" : "请提供本地任务 ID 或上游任务编号", "NO_UPSTREAM_TASK");
    }

    const { response, payload } = await fetchUpstreamTask(taskId);
    const httpStatus = Number(response?.status || 0);
    const st = extractStatus(payload);
    const billingStatus = extractBillingStatus(payload);
    const usageTokens = extractVideoUsageTokens(payload);
    const rawErr = extractUpstreamError(payload);
    const reqId = extractRequestIdFromHeaders(response.headers) || extractPayloadRequestId(payload);
    const info = rawErr ? classifyUpstreamFailure(rawErr, response.ok ? 0 : httpStatus, reqId) : null;

    let discrepancy = "";
    let suggestedAction = "";
    const localStatus = localRow?.status || "";
    if (!response.ok) {
      discrepancy = `上游查询返回 HTTP ${httpStatus}：${rawErr || "未返回原因"}（若提示 404 说明上游无此任务或已过期，可据此决定是否退款）`;
      suggestedAction = "none";
    } else if (SUCCESS_STATUSES.has(st)) {
      if (localRow && localStatus === "succeeded") {
        discrepancy = "本地与上游一致：都已完成出片";
        suggestedAction = "none";
      } else if (localRow && localStatus === "failed") {
        discrepancy = `上游已生成成功（billing=${billingStatus || "未知"}），但本地被标为失败${localRow.refunded ? "（已退用户积分，未重复扣用户钱）" : ""} — 属于「上游扣费成功、本地误标失败」`;
        suggestedAction = "recover";
      } else if (localRow) {
        discrepancy = "上游已完成出片，本地尚未保存完成 — 可立即点「取回成片」落地";
        suggestedAction = "recover";
      } else {
        discrepancy = "上游已完成出片（本地未关联此任务编号）";
        suggestedAction = "none";
      }
    } else if (FAILED_STATUSES.has(st)) {
      const reasonLabel = info?.categoryLabel || "上游失败";
      if (localRow && localStatus === "succeeded") {
        discrepancy = "异常：上游查询为失败，但本地记录为成功（请人工核实）";
        suggestedAction = "none";
      } else if (localRow && localStatus !== "failed") {
        discrepancy = `上游已失败（${reasonLabel}），本地仍在挂起未退款 — 点「同步进度」会立即全额退积分`;
        suggestedAction = "poll";
      } else if (localRow) {
        discrepancy = `上游确实失败（${reasonLabel}），本地已退款；上游是否退费请凭 Request ID 找上游客服核对`;
        suggestedAction = "none";
      } else {
        discrepancy = `上游确实失败（${reasonLabel}）`;
        suggestedAction = "none";
      }
    } else {
      if (localRow && localStatus === "failed") {
        discrepancy = `上游仍在生成中（${st || "queued"}），本地却已标失败退款 — 可点「取回/恢复跟踪」重新跟随上游`;
        suggestedAction = "recover";
      } else if (localRow) {
        discrepancy = `上游仍在生成中（${st || "running"}，billing=${billingStatus || "处理中"}）`;
        suggestedAction = "poll";
      } else {
        discrepancy = `上游任务状态：${st || "unknown"}`;
        suggestedAction = "none";
      }
    }

    return {
      ok: response.ok,
      httpStatus,
      upstreamTaskId: taskId,
      checkedAt: new Date().toISOString(),
      upstream: {
        status: st || "",
        billingStatus: billingStatus || "",
        progress: payload?.progress ?? payload?.data?.progress ?? null,
        usageTokens: usageTokens ?? null,
        videoUrl: extractVideoUrl(payload) || "",
        error: info?.upstreamError || rawErr || "",
        categoryLabel: info?.categoryLabel || "",
        categoryCode: info?.code || "",
        requestId: info?.upstreamRequestId || reqId || ""
      },
      local: localRow
        ? {
            id: localRow.id,
            account: localRow.account,
            status: localRow.status,
            error: localRow.error || "",
            errorCode: localRow.error_code || "",
            creditCost: Number(localRow.credit_cost || 0),
            refunded: Boolean(localRow.refunded),
            settledCredits: localRow.settled_credits ?? null,
            usageTokens: localRow.usage_tokens ?? null,
            videoUrl: localRow.video_url || "",
            createdAt: localRow.created_at,
            upstreamTaskId: localRow.upstream_task_id || ""
          }
        : null,
      discrepancy,
      suggestedAction
    };
  }

  async function recoverVideoJob(id) {
    const job = getVideoJobById(id);
    if (!job) throw new VideoServiceError(404, "任务不存在", "VIDEO_NOT_FOUND");
    if (job.status === "succeeded") return job;
    if (!job.upstream_task_id) {
      throw new VideoServiceError(409, "该任务没有上游任务编号，无法向上游取回，请先点「退款」退回预扣积分", "NO_UPSTREAM_TASK");
    }
    const { response, payload } = await fetchUpstreamTask(job.upstream_task_id);
    if (!response.ok) {
      const rawErr = extractUpstreamError(payload);
      throw new VideoServiceError(502, `查询上游失败（HTTP ${response.status}）：${rawErr || "无上游详情"}`, "UPSTREAM_LOOKUP_FAILED");
    }
    const st = extractStatus(payload);
    const now = new Date().toISOString();
    if (SUCCESS_STATUSES.has(st)) {
      const usageTokens = extractVideoUsageTokens(payload) || estimateVideoPricing(config, { modelId: job.model, duration: job.duration }).estimatedTokens;
      const contentUrl = config.inputsV2Enabled
        ? `${config.apiBaseUrl}/v1/videos/${encodeURIComponent(job.upstream_task_id)}/content`
        : extractVideoUrl(payload);
      if (!contentUrl) throw new VideoServiceError(502, "上游标记成功但未返回成片地址", "MISSING_VIDEO_URL");
      reopenVideoJob(job.id, { status: "saving", upstreamStatus: "succeeded", remoteVideoUrl: contentUrl, nextPollAt: now, now });
      logger.warn(`[video] admin recover succeeded job ${job.id} (was status=${job.status}, refunded=${job.refunded})`);
      return downloadAndFinalize(getVideoJobById(job.id), { resetDownloadAttempts: true });
    }
    if (FAILED_STATUSES.has(st)) {
      const info = classifyUpstreamFailure(extractUpstreamError(payload));
      // 如果本地还没退，顺手全额退款并写明真实原因
      const current = getVideoJobById(job.id);
      if (current && current.status !== "failed" && !current.refunded) {
        failVideoJobAndRefund(job.id, { code: info.code, message: info.userMessage });
        updateVideoJobUpstreamMeta(job.id, { requestId: info.upstreamRequestId, upstreamError: info.upstreamError });
      }
      throw new VideoServiceError(409, `上游该任务确实已失败（${info.categoryLabel}）：${info.upstreamError}，无法取回成片。可重跑或确认退款。`, "UPSTREAM_FAILED", { upstreamError: info.upstreamError, requestId: info.upstreamRequestId });
    }
    reopenVideoJob(job.id, {
      status: RUNNING_STATUSES.has(st) ? "running" : "queued",
      upstreamStatus: st || "in_progress",
      nextPollAt: now,
      now
    });
    logger.warn(`[video] admin reopened job ${job.id} to track upstream status=${st}`);
    return getVideoJobById(job.id);
  }

  async function adminRerunJob(id, { chargeUser = false } = {}) {
    return rerunJobInternal(id, { chargeUser: Boolean(chargeUser) });
  }

  async function userRerunJob(id, account) {
    return rerunJobInternal(id, { chargeUser: true, expectedAccount: String(account || "") });
  }

  function isLocalAlignedWithUpstream(localStatus, upstreamSt) {
    const local = String(localStatus || "");
    const upstream = String(upstreamSt || "");
    if (SUCCESS_STATUSES.has(upstream)) return local === "succeeded";
    if (FAILED_STATUSES.has(upstream)) return local === "failed";
    if (RUNNING_STATUSES.has(upstream) || upstream === "queued") return ["queued", "running", "submitting"].includes(local);
    return true;
  }

  async function adminBatchJobs(ids, { mode = "sync" } = {}) {
    const list = Array.isArray(ids) ? [...new Set(ids.map((item) => String(item || "").trim()).filter(Boolean))].slice(0, 100) : [];
    if (!list.length) throw new VideoServiceError(400, "请先提供要批量处理的本地任务 ID 列表", "EMPTY_BATCH");
    const summary = { total: list.length, changed: 0, recoveredToSucceeded: 0, refunded: 0, failedCount: 0, errors: 0, mismatches: 0 };
    const settledResults = await runPool(list, mode === "lookup" ? 4 : 5, async (id) => {
      const before = getVideoJobById(id);
      if (!before) throw new VideoServiceError(404, "任务不存在", "VIDEO_NOT_FOUND");
      if (mode === "lookup") {
        if (!before.upstream_task_id) {
          return { id, localId: id, mode, message: "无上游任务编号，跳过对上游", local: { id, status: before.status, refunded: Boolean(before.refunded) } };
        }
        const r = await lookupVideoJobUpstream({ jobId: id });
        if (r.suggestedAction === "recover" || (r.local && !isLocalAlignedWithUpstream(r.local.status, r.upstream.status))) summary.mismatches += 1;
        return { id, localId: id, mode, lookup: r, message: r.discrepancy };
      }
      const after = await adminSyncJob(id);
      const afterStatus = after?.status || before.status;
      const refundedNow = Boolean(after?.refunded);
      if (afterStatus !== before.status || refundedNow !== Boolean(before.refunded)) summary.changed += 1;
      if (before.status !== "succeeded" && afterStatus === "succeeded") summary.recoveredToSucceeded += 1;
      if (!before.refunded && refundedNow) summary.refunded += 1;
      if (afterStatus === "failed") summary.failedCount += 1;
      return {
        id,
        localId: id,
        mode,
        beforeStatus: before.status,
        afterStatus,
        refunded: refundedNow,
        message:
          before.status !== "succeeded" && afterStatus === "succeeded"
            ? "已补拉/完成成片"
            : refundedNow && !before.refunded
              ? "已确认失败并全额退回积分"
              : afterStatus === "succeeded"
                ? "已完成"
                : afterStatus === "failed"
                  ? "已失败（预扣积分已退）"
                  : "已刷新最新进度"
      };
    });
    const results = settledResults.map((item, index) => {
      if (item.status === "fulfilled") return item.value;
      summary.errors += 1;
      return { id: list[index], localId: list[index], error: item.reason?.message || "处理失败" };
    });
    return { summary, results };
  }

  async function adminRefundJob(id, reason = "") {
    const job = getVideoJobById(id);
    if (!job) throw new VideoServiceError(404, "任务不存在", "VIDEO_NOT_FOUND");
    if (job.status === "succeeded") {
      throw new VideoServiceError(409, "已成功的任务不能按失败退款", "ALREADY_SUCCEEDED");
    }
    const result = forceVideoJobRefund(id, {
      code: "admin_refund",
      message: "任务已核对处理、未生成成片，本次预扣积分已全额退回"
    });
    if (reason) logger.warn(`[video] admin refund ${id}: ${String(reason).slice(0, 200)}`);
    return result;
  }

  async function getActiveForAccount(account) {
    return getActiveVideoJobForAccount(account);
  }

  async function backfillLegacyFailedReasons({ limit = 5 } = {}) {
    if (!config.enabled) return { checked: 0, updated: 0 };
    const candidates = listLegacyFailedVideoJobsMissingReason(limit).filter((row) => !backfillSkippedIds.has(row.id));
    let updated = 0;
    for (const row of candidates) {
      try {
        const { response, payload } = await fetchUpstreamTask(row.upstream_task_id);
        const st = extractStatus(payload);
        const rawErr = extractUpstreamError(payload);
        const reqId = extractRequestIdFromHeaders(response.headers) || extractPayloadRequestId(payload) || row.upstream_request_id || "";
        const httpStatus = response.ok ? 0 : Number(response?.status || 0);
        if (!response.ok && !rawErr) {
          backfillSkippedIds.add(row.id);
          continue;
        }
        const isFailed = !response.ok || FAILED_STATUSES.has(st) || Boolean(rawErr);
        if (isFailed) {
          const info = classifyUpstreamFailure(rawErr || "上游任务未成功完成", httpStatus, reqId);
          updateFailedJobErrorDetail(row.id, {
            code: info.code,
            message: info.userMessage,
            upstreamError: info.upstreamError || rawErr || "上游任务未成功完成",
            upstreamStatus: st || row.upstream_status || "",
            requestId: info.upstreamRequestId || reqId
          });
          updated += 1;
        } else {
          backfillSkippedIds.add(row.id);
          logger.warn(`[video] backfill found legacy failed job ${row.id} upstream status=${st || "unknown"} (not failed), left untouched for admin review`);
        }
      } catch (error) {
        logger.warn(`[video] backfill lookup failed for ${row.id}: ${error?.message || error}`);
      }
    }
    return { checked: candidates.length, updated };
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
    adminRefundJob,
    adminRerunJob,
    userRerunJob,
    adminLookupUpstream: lookupVideoJobUpstream,
    recoverVideoJob,
    adminBatchJobs,
    backfillLegacyFailedReasons
  };
}

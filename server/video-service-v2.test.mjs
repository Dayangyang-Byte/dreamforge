import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { getDatabase, initDatabase } from "./db.js";
import { initVideoTables } from "./video-db.js";
import { createVideoService, estimateVideoPricing, calculateVideoCreditsFromUsage } from "./video-service.js";

const TEST_ENV = {
  VIDEO_API_BASE_URL: "https://upstream.test",
  VIDEO_API_KEY: "test-key",
  VIDEO_POLL_INTERVAL_MS: "1",
  VIDEO_POLL_TIMEOUT_MS: "600000",
  VIDEO_CREDIT_PER_SECOND: "5"
};

let imageDataUrl;
let videoDataUrl;

test.before(async () => {
  const buffer = await sharp({
    create: { width: 128, height: 72, channels: 3, background: { r: 200, g: 80, b: 20 } }
  }).jpeg().toBuffer();
  imageDataUrl = `data:image/jpeg;base64,${buffer.toString("base64")}`;
  videoDataUrl = `data:video/mp4;base64,${Buffer.from("fake video bytes for validation").toString("base64")}`;
});

function setup({ probeDurationSecImpl = () => 5 } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "df-video-v2-test-"));
  const runtimeDir = path.join(root, "runtime");
  fs.mkdirSync(runtimeDir, { recursive: true });
  initDatabase(path.join(runtimeDir, "app.db"));
  initVideoTables();
  const now = new Date().toISOString();
  getDatabase()
    .prepare("INSERT INTO users (account, password_hash, credits, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
    .run("u@test.com", "x", 100, now, now);
  const service = createVideoService({
    runtimeDir,
    env: TEST_ENV,
    logger: { warn() {} },
    probeDurationSecImpl,
    fetchImpl: async (url, options = {}) => service.__fetchHandler(String(url), options)
  });
  return { service };
}

function input(extra = {}) {
  return {
    account: "u@test.com",
    modelId: "fast",
    duration: 5,
    prompt: "镜头缓慢推近，微风吹动发丝",
    images: [{ dataUrl: imageDataUrl, role: "first_frame" }],
    idempotencyKey: "idem-v2-key-0001",
    ...extra
  };
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
}

function mp4Response() {
  const bytes = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypmp42"), Buffer.alloc(64, 3)]);
  return new Response(bytes, { status: 200, headers: { "content-type": "video/mp4", "content-length": String(bytes.length) } });
}

test("v2 config exposes limits and is on by default", () => {
  const { service } = setup();
  const config = service.publicConfig();
  assert.equal(config.inputsV2Enabled, true);
  assert.equal(config.maxImages, 9);
  assert.equal(config.maxReferenceVideos, 3);
});

test("v2 sends images with roles, polls /v1/videos, waits for settled, downloads content with bearer", async () => {
  const { service } = setup();
  let polls = 0;
  service.__fetchHandler = async (url, options) => {
    if (url === "https://upstream.test/v1/videos" && options.method === "POST") {
      const body = JSON.parse(options.body);
      assert.equal(body.model, "doubao-seedance-2-0-fast-260128");
      assert.equal(body.prompt, "镜头缓慢推近，微风吹动发丝");
      assert.equal(body.aspect_ratio, "adaptive");
      assert.deepEqual(body.images.map((item) => item.role), ["first_frame", "last_frame", "reference_image"]);
      assert.equal(body.images.length, 3);
      assert.equal(body.videos.length, 1);
      assert.equal(body.videos[0].role, "reference_video");
      assert.equal("content" in body, false);
      return jsonResponse({ id: "task-v2-1", status: "queued", billing_status: "reserved" });
    }
    if (url === "https://upstream.test/v1/videos/task-v2-1" && options.method === "GET") {
      polls += 1;
      if (polls === 1) return jsonResponse({ id: "task-v2-1", status: "completed", billing_status: "reserved" });
      return jsonResponse({ id: "task-v2-1", status: "completed", billing_status: "settled", usage: { completion_tokens: 216900, total_tokens: 216900 } });
    }
    if (url === "https://upstream.test/v1/videos/task-v2-1/content" && options.method === "GET") {
      assert.equal(options.headers.Authorization, "Bearer test-key");
      return mp4Response();
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  const created = await service.createJob(input({
    images: [
      { dataUrl: imageDataUrl, role: "first_frame" },
      { dataUrl: imageDataUrl, role: "last_frame" },
      { dataUrl: imageDataUrl, role: "reference_image" }
    ],
    referenceVideos: [{ dataUrl: videoDataUrl }]
  }));
  assert.equal(created.job.status, "queued");
  const first = await service.pollJob(created.job.id, { now: new Date(Date.now() + 1000) });
  assert.equal(first.status, "running");
  const second = await service.pollJob(created.job.id, { now: new Date(Date.now() + 2000) });
  assert.equal(second.status, "succeeded");
  assert.equal(second.usage_tokens, 216900);
  assert.equal(second.settled_credits, 44);
  assert.equal(polls, 2);
  // Hold for 5s output + 5s reference video = 46 credits; actual usage costs 44 -> 2 credits refunded.
  assert.equal(getDatabase().prepare("SELECT credits FROM users WHERE account = ?").get("u@test.com").credits, 56);
});

test("v2 rejects reference video when duration probe fails and never overdraws balance on settle", async () => {
  const noProbe = setup({ probeDurationSecImpl: () => 0 });
  await assert.rejects(
    () => noProbe.service.createJob(input({ referenceVideos: [{ dataUrl: videoDataUrl }] })),
    (error) => error.code === "REFERENCE_VIDEO_DURATION_UNKNOWN"
  );
  assert.equal(getDatabase().prepare("SELECT credits FROM users WHERE account = ?").get("u@test.com").credits, 100);

  const highUsage = setup({ probeDurationSecImpl: () => 5 });
  highUsage.service.__fetchHandler = async (url, options) => {
    if (url === "https://upstream.test/v1/videos" && options.method === "POST") {
      return jsonResponse({ id: "task-overdraw-1", status: "queued", billing_status: "reserved" });
    }
    if (url === "https://upstream.test/v1/videos/task-overdraw-1" && options.method === "GET") {
      return jsonResponse({ id: "task-overdraw-1", status: "completed", billing_status: "settled", usage: { completion_tokens: 867600 } });
    }
    if (url === "https://upstream.test/v1/videos/task-overdraw-1/content" && options.method === "GET") {
      return mp4Response();
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  const created = await highUsage.service.createJob(input({ idempotencyKey: "idem-overdraw-0001", referenceVideos: [{ dataUrl: videoDataUrl }] }));
  assert.equal(created.job.credit_cost, 46);
  const done = await highUsage.service.pollJob(created.job.id, { now: new Date(Date.now() + 2000) });
  assert.equal(done.status, "succeeded");
  assert.equal(done.settled_credits, 174);
  assert.equal(getDatabase().prepare("SELECT credits FROM users WHERE account = ?").get("u@test.com").credits, 0);
});

test("v2 rejects missing first frame and over-limit reference inputs", async () => {
  const { service } = setup();
  await assert.rejects(() => service.createJob(input({ images: [] })), (error) => error.code === "FRAME_REQUIRED");
  const ten = Array.from({ length: 10 }, () => ({ dataUrl: imageDataUrl, role: "reference_image" }));
  await assert.rejects(
    () => service.createJob(input({ images: [{ dataUrl: imageDataUrl, role: "first_frame" }, ...ten] })),
    (error) => error.code === "TOO_MANY_IMAGES"
  );
  await assert.rejects(
    () => service.createJob(input({ referenceVideos: Array.from({ length: 4 }, () => ({ dataUrl: videoDataUrl })) })),
    (error) => error.code === "TOO_MANY_REFERENCE_VIDEOS"
  );
  await assert.rejects(
    () => service.createJob(input({ images: [{ dataUrl: imageDataUrl, role: "reference_image" }] })),
    (error) => error.code === "INVALID_FRAME"
  );
});

test("video pricing uses VC token price with 20% markup and 5% estimate buffer", () => {
  const { service } = setup();
  const config = service.publicConfig();
  assert.equal(config.videoTokenPrices.fast, 0.00001665);
  assert.equal(config.videoTokenPrices.mini, 0.00001035);
  assert.equal(config.videoMarkupRate, 0.2);

  const plain = estimateVideoPricing(config, { modelId: "fast", duration: 5, referenceDurationSec: 0 });
  assert.equal(plain.estimatedTokens, 108000);
  assert.equal(plain.estimatedCredits, 23);
  const withRef = estimateVideoPricing(config, { modelId: "fast", duration: 5, referenceDurationSec: 5 });
  assert.equal(withRef.estimatedTokens, 216000);
  assert.equal(withRef.estimatedCredits, 46);

  assert.equal(calculateVideoCreditsFromUsage(config, "fast", 216900), 44);
  assert.equal(calculateVideoCreditsFromUsage(config, "mini", 216900), 27);
});

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { getDatabase, getUserCreditTrace, initDatabase } from "./db.js";
import {
  countAdminVideoJobs,
  getVideoStats,
  getVideoJobById,
  getUserVideoStats,
  initVideoTables,
  listAdminVideoJobs,
  markVideoJobUncertain
} from "./video-db.js";
import { createVideoService, VideoServiceError } from "./video-service.js";

const TEST_ENV = {
  VIDEO_API_BASE_URL: "https://upstream.test",
  VIDEO_API_KEY: "test-key",
  VIDEO_POLL_INTERVAL_MS: "1",
  VIDEO_POLL_TIMEOUT_MS: "600000",
  VIDEO_CREDIT_PER_SECOND: "5",
  VIDEO_INPUTS_V2: "0"
};

let frameDataUrl;

test.before(async () => {
  const buffer = await sharp({
    create: { width: 128, height: 72, channels: 3, background: { r: 20, g: 40, b: 80 } }
  }).jpeg().toBuffer();
  frameDataUrl = `data:image/jpeg;base64,${buffer.toString("base64")}`;
});

function setup({ credits = 100, env = {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "df-video-test-"));
  const runtimeDir = path.join(root, "runtime");
  fs.mkdirSync(runtimeDir, { recursive: true });
  initDatabase(path.join(runtimeDir, "app.db"));
  initVideoTables();
  const now = new Date().toISOString();
  getDatabase()
    .prepare("INSERT INTO users (account, password_hash, credits, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
    .run("u@test.com", "x", credits, now, now);
  const calls = [];
  const service = createVideoService({
    runtimeDir,
    env: { ...TEST_ENV, ...env },
    logger: { warn() {} },
    fetchImpl: async (url, options = {}) => {
      calls.push({ url: String(url), options });
      const handler = service.__fetchHandler;
      if (!handler) throw new Error("no fetch handler");
      return handler(String(url), options);
    }
  });
  return { root, runtimeDir, service, calls, account: "u@test.com" };
}

function createInput(extra = {}) {
  return {
    account: "u@test.com",
    modelId: "fast",
    duration: 5,
    prompt: "镜头缓慢推近，微风吹动发丝",
    frameDataUrl,
    idempotencyKey: "idem-key-0001",
    ...extra
  };
}

function mp4Response() {
  const bytes = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypmp42"), Buffer.alloc(128, 7)]);
  return new Response(bytes, { status: 200, headers: { "content-type": "video/mp4", "content-length": String(bytes.length) } });
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
}

function creditsOf(account = "u@test.com") {
  return Number(getDatabase().prepare("SELECT credits FROM users WHERE account = ?").get(account).credits);
}

test("disabled service rejects new jobs", async () => {
  const { service } = setup({ env: { VIDEO_API_KEY: "" } });
  assert.equal(service.publicConfig().enabled, false);
  await assert.rejects(() => service.createJob(createInput()), (error) => error.status === 503 && error.code === "VIDEO_DISABLED");
  assert.equal(creditsOf(), 100);
});

test("create -> poll -> download -> idempotent retry keeps one charge", async () => {
  const { service, calls } = setup({ env: { VIDEO_CREDIT_PER_SECOND: "5" } });
  let phase = "create";
  service.__fetchHandler = async (url, options) => {
    if (url.endsWith("/contents/generations/tasks") && options.method === "POST") {
      const body = JSON.parse(options.body);
      assert.equal(body.model, "doubao-seedance-2-0-fast-260128");
      assert.equal(body.duration, 5);
      assert.equal(body.resolution, "720p");
      assert.equal(body.ratio, "adaptive");
      assert.equal(body.generate_audio, false);
      assert.match(body.content[1].image_url.url, /^data:image\/jpeg;base64,/);
      assert.equal(options.headers.Authorization, "Bearer test-key");
      return jsonResponse({ id: "task-1", status: "queued" });
    }
    if (url.endsWith("/contents/generations/tasks/task-1") && options.method === "GET") {
      if (phase === "running") {
        phase = "done";
        return jsonResponse({ id: "task-1", status: "running" });
      }
      return jsonResponse({ id: "task-1", status: "succeeded", content: { video_url: "https://cdn.test/v.mp4" } });
    }
    if (url === "https://cdn.test/v.mp4") return mp4Response();
    throw new Error(`unexpected fetch ${url}`);
  };

  const created = await service.createJob(createInput());
  assert.equal(created.duplicate, false);
  assert.equal(created.job.status, "queued");
  assert.equal(created.job.upstream_task_id, "task-1");
  assert.equal(created.credits, 77);
  assert.equal(creditsOf(), 77);
  const logs = getDatabase().prepare("SELECT * FROM credit_logs WHERE account = ? ORDER BY id").all("u@test.com");
  assert.equal(logs.length, 1);
  assert.equal(logs[0].type, "generate");
  assert.equal(Number(logs[0].cost), 23);
  assert.equal(logs[0].code, `video:${created.job.id}`);

  phase = "running";
  const running = await service.pollJob(created.job.id, { now: new Date(Date.now() + 1000) });
  assert.equal(running.status, "running");
  assert.equal(creditsOf(), 77);

  const succeeded = await service.pollJob(created.job.id, { now: new Date(Date.now() + 2000) });
  assert.equal(succeeded.status, "succeeded");
  assert.equal(succeeded.video_url, `/video-media/videos/${created.job.id}.mp4`);
  assert.equal(succeeded.refunded, 0);
  assert.equal(creditsOf(), 77);
  const videoPath = path.join(service.directories.videosDir, `${created.job.id}.mp4`);
  assert.equal(fs.existsSync(videoPath), true);

  const duplicate = await service.createJob(createInput());
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.job.id, created.job.id);
  assert.equal(creditsOf(), 77);

  let conflict;
  await assert.rejects(
    () => service.createJob(createInput({ prompt: "换一个完全不同的动作描述" })),
    (error) => {
      conflict = error;
      return error instanceof VideoServiceError && error.status === 409;
    }
  );
  assert.equal(conflict.code, "IDEMPOTENCY_CONFLICT");
  assert.ok(calls.length >= 4);
});

test("upstream 4xx refunds once and allows a new job", async () => {
  const { service } = setup();
  let status = 400;
  service.__fetchHandler = async () =>
    status >= 400 ? jsonResponse({ error: { message: "bad request" } }, status) : jsonResponse({ id: "task-next", status: "queued" });

  const rejected = await service.createJob(createInput());
  assert.equal(rejected.job.status, "failed");
  assert.equal(rejected.job.refunded, 1);
  assert.equal(creditsOf(), 100);
  const firstLogs = getDatabase().prepare("SELECT * FROM credit_logs WHERE account = ? ORDER BY id").all("u@test.com");
  assert.deepEqual(firstLogs.map((item) => item.type), ["generate", "refund"]);
  assert.equal(Number(firstLogs[1].credits), 23);
  assert.equal(firstLogs[1].code, `video_refund:${rejected.job.id}`);

  const again = await service.adminRefundJob(rejected.job.id);
  assert.equal(again.refunded, false);
  assert.equal(creditsOf(), 100);
  assert.equal(getDatabase().prepare("SELECT COUNT(*) AS count FROM credit_logs WHERE type = 'refund'").get().count, 1);

  status = 200;
  const next = await service.createJob(createInput({ idempotencyKey: "idem-key-0002" }));
  assert.equal(next.job.status, "queued");
  assert.equal(creditsOf(), 77);
});

test("5xx, timeout, missing task id and ambiguous network failures keep hold as needs_attention", async () => {
  const cases = [
    async () => jsonResponse({ error: "gateway" }, 502),
    async () => jsonResponse({ status: "queued" }),
    async () => {
      const error = new Error("aborted");
      error.name = "TimeoutError";
      throw error;
    }
  ];
  for (let index = 0; index < cases.length; index += 1) {
    const { service } = setup();
    service.__fetchHandler = cases[index];
    const result = await service.createJob(createInput({ idempotencyKey: `idem-uncertain-${index}` }));
    assert.equal(result.job.status, "needs_attention", `case ${index}`);
    assert.equal(result.job.refunded, 0, `case ${index}`);
    assert.equal(creditsOf(), 77, `case ${index}`);
  }
});

test("definite connection refusal refunds", async () => {
  const { service } = setup();
  service.__fetchHandler = async () => {
    const error = new TypeError("fetch failed");
    error.cause = { code: "ECONNREFUSED" };
    throw error;
  };
  const result = await service.createJob(createInput());
  assert.equal(result.job.status, "failed");
  assert.equal(result.job.refunded, 1);
  assert.equal(creditsOf(), 100);
});

test("poll failure refunds; poll network errors never refund", async () => {
  const { service } = setup();
  let mode = "create";
  service.__fetchHandler = async (url, options) => {
    if (options.method === "POST") return jsonResponse({ id: "task-fail", status: "queued" });
    if (mode === "network") throw new TypeError("fetch failed");
    return jsonResponse({ id: "task-fail", status: "failed", error: { message: "content rejected" } }, 200);
  };
  const created = await service.createJob(createInput());
  assert.equal(creditsOf(), 77);
  mode = "network";
  const afterNetwork = await service.pollJob(created.job.id, { now: new Date(Date.now() + 1000) });
  assert.equal(afterNetwork.status, "queued");
  assert.equal(creditsOf(), 77);
  assert.equal(afterNetwork.poll_attempts, 1);

  mode = "failed";
  const failed = await service.pollJob(created.job.id, { now: new Date(Date.now() + 60000) });
  assert.equal(failed.status, "failed");
  assert.equal(failed.refunded, 1);
  assert.equal(creditsOf(), 100);
});

test("active job blocks a differently keyed submission until it settles", async () => {
  const { service } = setup();
  service.__fetchHandler = async () => jsonResponse({ id: "task-active", status: "queued" });
  await service.createJob(createInput());
  await assert.rejects(
    () => service.createJob(createInput({ idempotencyKey: "idem-key-0002" })),
    (error) => error.status === 409 && error.code === "ACTIVE_VIDEO_JOB"
  );
  assert.equal(creditsOf(), 77);
});

test("download retry succeeds without another charge", async () => {
  const { service } = setup();
  let downloadCount = 0;
  service.__fetchHandler = async (url, options) => {
    if (options.method === "POST") return jsonResponse({ id: "task-dl", status: "queued" });
    if (url.includes("/contents/generations/tasks/")) {
      return jsonResponse({ id: "task-dl", status: "succeeded", content: { video_url: "https://cdn.test/d.mp4" } });
    }
    downloadCount += 1;
    if (downloadCount === 1) return jsonResponse({ error: "temporary" }, 500);
    return mp4Response();
  };
  const created = await service.createJob(createInput());
  await service.pollDueJobs(new Date(Date.now() + 1000));
  const saving = getVideoJobById(created.job.id);
  assert.equal(saving.status, "saving");
  assert.equal(creditsOf(), 77);
  await service.pollDueJobs(new Date(Date.now() + 120000));
  const done = getVideoJobById(created.job.id);
  assert.equal(done.status, "succeeded");
  assert.equal(creditsOf(), 77);
  assert.equal(downloadCount, 2);
});

test("admin sync recovers a held upstream task and finish saves video", async () => {
  const { service } = setup();
  let status = "queued";
  service.__fetchHandler = async (url, options) => {
    if (options.method === "POST") return jsonResponse({ id: "task-sync", status: "queued" });
    if (url.includes("/contents/generations/tasks/")) {
      return jsonResponse(
        status === "succeeded"
          ? { id: "task-sync", status: "succeeded", content: { video_url: "https://cdn.test/s.mp4" } }
          : { id: "task-sync", status: "queued" }
      );
    }
    return mp4Response();
  };
  const created = await service.createJob(createInput());
  markVideoJobUncertain(created.job.id, { code: "poll_timeout", message: "任务结果待核对，预扣积分暂时保留" });
  status = "succeeded";
  const synced = await service.adminSyncJob(created.job.id);
  assert.equal(synced.status, "succeeded");
  assert.equal(creditsOf(), 77);
});

test("private video hosts are blocked by default", async () => {
  const { service } = setup();
  service.__fetchHandler = async (url, options) => {
    if (options.method === "POST") return jsonResponse({ id: "task-private", status: "queued" });
    if (url.includes("/contents/generations/tasks/")) {
      return jsonResponse({
        id: "task-private",
        status: "succeeded",
        content: { video_url: "http://127.0.0.1:3132/video.mp4" }
      });
    }
    throw new Error("download to a private host must not be attempted");
  };
  const created = await service.createJob(createInput());
  await service.pollDueJobs(new Date(Date.now() + 1000));
  const done = getVideoJobById(created.job.id);
  assert.equal(done.status, "needs_attention");
  assert.equal(done.error_code, "invalid_video_url");
  assert.equal(creditsOf(), 77);
});

test("download redirects to a private host are blocked", async () => {
  const { service, calls } = setup();
  service.__fetchHandler = async (url, options) => {
    if (options.method === "POST") return jsonResponse({ id: "task-redirect", status: "queued" });
    if (url.includes("/contents/generations/tasks/")) {
      return jsonResponse({
        id: "task-redirect",
        status: "succeeded",
        content: { video_url: "https://cdn.test/r.mp4" }
      });
    }
    if (url === "https://cdn.test/r.mp4") {
      return new Response(null, { status: 302, headers: { location: "http://127.0.0.1:3132/private.mp4" } });
    }
    throw new Error("redirect target must not be fetched");
  };
  const created = await service.createJob(createInput());
  await service.pollDueJobs(new Date(Date.now() + 1000));
  const saving = getVideoJobById(created.job.id);
  assert.equal(saving.status, "saving");
  assert.equal(saving.download_attempts, 1);
  assert.equal(calls.some((call) => call.url.includes("127.0.0.1")), false);
  assert.equal(creditsOf(), 77);
});

test("admin video stats, filters and credit trace link to the video task", async () => {
  const { service, account } = setup();
  service.__fetchHandler = async () => jsonResponse({ id: "task-admin", status: "queued" });

  const created = await service.createJob(createInput({ idempotencyKey: "idem-admin-0001" }));
  let stats = getVideoStats();
  assert.equal(stats.jobs, 1);
  assert.equal(stats.todayJobs, 1);
  assert.equal(stats.active, 1);
  assert.equal(stats.attention, 0);
  assert.equal(stats.succeeded, 0);
  assert.deepEqual(getUserVideoStats()[account], { videoTaskCount: 1, videoSucceededCount: 0 });

  markVideoJobUncertain(created.job.id, { code: "poll_timeout", message: "任务结果待核对，预扣积分暂时保留" });
  stats = getVideoStats();
  assert.equal(stats.active, 0);
  assert.equal(stats.attention, 1);

  assert.equal(listAdminVideoJobs({ status: "attention" }).length, 1);
  assert.equal(listAdminVideoJobs({ search: created.job.id }).length, 1);
  assert.equal(listAdminVideoJobs({ search: "no-such-video" }).length, 0);
  assert.equal(countAdminVideoJobs({ status: "attention" }), 1);
  assert.equal(countAdminVideoJobs({ search: "no-such-video" }), 0);

  let trace = getUserCreditTrace(account);
  let charge = trace.creditLogs.find((item) => item.type === "generate");
  assert.equal(charge.isVideo, true);
  assert.equal(charge.videoJobId, created.job.id);

  await service.adminRefundJob(created.job.id, "管理员核对后退款");
  stats = getVideoStats();
  assert.equal(stats.attention, 0);
  assert.equal(stats.active, 0);
  trace = getUserCreditTrace(account);
  const refund = trace.creditLogs.find((item) => item.type === "refund");
  assert.equal(refund.isVideo, true);
  assert.equal(refund.videoJobId, created.job.id);
});

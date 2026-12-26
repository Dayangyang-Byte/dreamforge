import { getChinaDayRange, getDatabase } from "./db.js";

export const VIDEO_ACTIVE_STATUSES = [
  "reserved",
  "submitting",
  "queued",
  "running",
  "saving",
  "uncertain",
  "needs_attention"
];

export const VIDEO_IN_FLIGHT_STATUSES = ["reserved", "submitting", "queued", "running", "saving"];
const TERMINAL_STATUSES = ["succeeded", "failed"];
const ACTIVE_SQL = VIDEO_ACTIVE_STATUSES.map((item) => `'${item}'`).join(", ");
const IN_FLIGHT_SQL = VIDEO_IN_FLIGHT_STATUSES.map((item) => `'${item}'`).join(", ");

export function initVideoTables(db = getDatabase()) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS video_jobs (
      id TEXT PRIMARY KEY,
      account TEXT NOT NULL,
      idempotency_key TEXT NOT NULL,
      request_hash TEXT NOT NULL,
      model TEXT NOT NULL,
      upstream_model TEXT NOT NULL,
      duration INTEGER NOT NULL,
      resolution TEXT NOT NULL DEFAULT '720p',
      prompt TEXT NOT NULL,
      frame_path TEXT,
      frame_url TEXT,
      frame_width INTEGER,
      frame_height INTEGER,
      inputs_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL,
      upstream_status TEXT,
      upstream_task_id TEXT,
      remote_video_url TEXT,
      video_path TEXT,
      video_url TEXT,
      poster_url TEXT,
      file_size INTEGER,
      error TEXT,
      error_code TEXT,
      credit_cost INTEGER NOT NULL,
      usage_tokens INTEGER,
      pricing_json TEXT,
      settled_credits INTEGER,
      refunded INTEGER NOT NULL DEFAULT 0,
      poll_attempts INTEGER NOT NULL DEFAULT 0,
      download_attempts INTEGER NOT NULL DEFAULT 0,
      next_poll_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      submitted_at TEXT,
      completed_at TEXT,
      refunded_at TEXT,
      UNIQUE(account, idempotency_key)
    );

    CREATE INDEX IF NOT EXISTS idx_video_jobs_account_created
      ON video_jobs(account, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_video_jobs_status_next_poll
      ON video_jobs(status, next_poll_at);
  `);
  const columns = db.prepare("PRAGMA table_info(video_jobs)").all();
  if (!columns.some((column) => column.name === "inputs_json")) {
    db.exec("ALTER TABLE video_jobs ADD COLUMN inputs_json TEXT NOT NULL DEFAULT '[]'");
  }
  for (const [name, definition] of [
    ["usage_tokens", "INTEGER"],
    ["pricing_json", "TEXT"],
    ["settled_credits", "INTEGER"]
  ]) {
    if (!columns.some((column) => column.name === name)) {
      db.exec(`ALTER TABLE video_jobs ADD COLUMN ${name} ${definition}`);
    }
  }
}

function toPublicStatusRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    account: row.account,
    model: row.model,
    duration: row.duration,
    resolution: row.resolution,
    prompt: row.prompt,
    frameUrl: row.frame_url,
    frameWidth: row.frame_width,
    frameHeight: row.frame_height,
    inputs: (() => {
      try { return JSON.parse(row.inputs_json || "[]"); } catch { return []; }
    })(),
    status: row.status,
    upstreamStatus: row.upstream_status || "",
    videoUrl: row.video_url || "",
    posterUrl: row.poster_url || "",
    fileSize: row.file_size ?? null,
    error: row.error || "",
    errorCode: row.error_code || "",
    creditCost: row.credit_cost,
    usageTokens: row.usage_tokens ?? null,
    pricing: (() => {
      try { return row.pricing_json ? JSON.parse(row.pricing_json) : null; } catch { return null; }
    })(),
    settledCredits: row.settled_credits ?? null,
    refunded: Boolean(row.refunded),
    pollAttempts: row.poll_attempts,
    downloadAttempts: row.download_attempts,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    submittedAt: row.submitted_at || "",
    completedAt: row.completed_at || "",
    refundedAt: row.refunded_at || ""
  };
}

export function videoRowToPublic(row) {
  return toPublicStatusRow(row);
}

export function getVideoJobById(id) {
  return getDatabase().prepare("SELECT * FROM video_jobs WHERE id = ?").get(String(id || ""));
}

export function getVideoJobForAccount(id, account) {
  return getDatabase()
    .prepare("SELECT * FROM video_jobs WHERE id = ? AND account = ?")
    .get(String(id || ""), String(account || ""));
}

export function getVideoJobByIdempotency(account, idempotencyKey) {
  return getDatabase()
    .prepare("SELECT * FROM video_jobs WHERE account = ? AND idempotency_key = ?")
    .get(String(account || ""), String(idempotencyKey || ""));
}

export function getActiveVideoJobForAccount(account) {
  return getDatabase()
    .prepare(`SELECT * FROM video_jobs WHERE account = ? AND status IN (${ACTIVE_SQL}) ORDER BY created_at DESC LIMIT 1`)
    .get(String(account || ""));
}

export function listVideoJobs(account, limit = 12) {
  const safeLimit = Math.min(Math.max(Math.trunc(Number(limit) || 12), 1), 50);
  return getDatabase()
    .prepare("SELECT * FROM video_jobs WHERE account = ? ORDER BY created_at DESC LIMIT ?")
    .all(String(account || ""), safeLimit)
    .map(toPublicStatusRow);
}

function buildAdminVideoJobFilter({ status = "", search = "" } = {}) {
  const clauses = [];
  const params = [];
  const safeStatus = String(status || "").trim();
  if (safeStatus) {
    if (safeStatus === "active") {
      clauses.push(`status IN (${IN_FLIGHT_SQL})`);
    } else if (safeStatus === "attention") {
      clauses.push("status IN ('needs_attention', 'uncertain')");
    } else {
      clauses.push("status = ?");
      params.push(safeStatus);
    }
  }
  const term = String(search || "").trim();
  if (term) {
    const like = `%${term}%`;
    clauses.push("(account LIKE ? OR id LIKE ? OR prompt LIKE ? OR model LIKE ? OR upstream_task_id LIKE ?)");
    params.push(like, like, like, like, like);
  }
  return {
    where: clauses.length ? `WHERE ${clauses.join(" AND ")}` : "",
    params
  };
}

export function countAdminVideoJobs(filter = {}) {
  const { where, params } = buildAdminVideoJobFilter(filter);
  const row = getDatabase().prepare(`SELECT COUNT(*) AS count FROM video_jobs ${where}`).get(...params);
  return Number(row?.count || 0);
}

export function listAdminVideoJobs({ status = "", limit = 30, offset = 0, search = "" } = {}) {
  const safeLimit = Math.min(Math.max(Math.trunc(Number(limit) || 30), 1), 100);
  const safeOffset = Math.max(Math.trunc(Number(offset) || 0), 0);
  const { where, params } = buildAdminVideoJobFilter({ status, search });
  const rows = getDatabase()
    .prepare(`SELECT * FROM video_jobs ${where} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`)
    .all(...params, safeLimit, safeOffset);
  return rows.map((row) => ({
    ...toPublicStatusRow(row),
    idempotencyKey: row.idempotency_key,
    requestHash: row.request_hash,
    upstreamModel: row.upstream_model,
    upstreamTaskId: row.upstream_task_id || "",
    remoteVideoUrl: row.remote_video_url ? "[stored]" : "",
    framePath: row.frame_path || "",
    videoPath: row.video_path || "",
    nextPollAt: row.next_poll_at || "",
    refundedAt: row.refunded_at || ""
  }));
}

export function getVideoStats() {
  const database = getDatabase();
  const { startUtc, endUtc } = getChinaDayRange();
  const totals = database
    .prepare(
      `SELECT
        COUNT(*) AS jobs,
        COALESCE(SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END), 0) AS succeeded,
        COALESCE(SUM(CASE WHEN status IN (${IN_FLIGHT_SQL}) THEN 1 ELSE 0 END), 0) AS active,
        COALESCE(SUM(CASE WHEN status IN ('needs_attention', 'uncertain') THEN 1 ELSE 0 END), 0) AS attention
       FROM video_jobs`
    )
    .get();
  const today = database
    .prepare("SELECT COUNT(*) AS count FROM video_jobs WHERE created_at >= ? AND created_at < ?")
    .get(startUtc, endUtc);
  return {
    jobs: Number(totals.jobs || 0),
    todayJobs: Number(today.count || 0),
    active: Number(totals.active || 0),
    attention: Number(totals.attention || 0),
    succeeded: Number(totals.succeeded || 0),
    todayStartUtc: startUtc,
    todayEndUtc: endUtc
  };
}

export function getUserVideoStats() {
  const rows = getDatabase()
    .prepare(
      `SELECT
        account,
        COUNT(*) AS job_count,
        COALESCE(SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END), 0) AS succeeded_count
       FROM video_jobs
       GROUP BY account`
    )
    .all();
  const stats = {};
  for (const row of rows) {
    stats[row.account] = {
      videoTaskCount: Number(row.job_count || 0),
      videoSucceededCount: Number(row.succeeded_count || 0)
    };
  }
  return stats;
}

export function getVideoJobsForPolling(nowIso = new Date().toISOString()) {
  return getDatabase()
    .prepare(
      `SELECT * FROM video_jobs
       WHERE (status IN ('queued', 'running', 'saving'))
          OR (status IN ('reserved', 'submitting'))
       ORDER BY created_at ASC LIMIT 50`
    )
    .all();
}

export function createVideoJobWithHold(input) {
  const database = getDatabase();
  const now = input.now || new Date().toISOString();
  database.exec("BEGIN IMMEDIATE");
  let result;
  try {
    const existing = getVideoJobByIdempotency(input.account, input.idempotencyKey);
    if (existing) {
      database.exec("COMMIT");
      return { job: existing, duplicate: true, credits: null };
    }

    const active = getActiveVideoJobForAccount(input.account);
    if (active) {
      const error = new Error("已有视频任务正在进行或待核对，请等待当前任务结束后再提交");
      error.code = "ACTIVE_VIDEO_JOB";
      error.activeJob = toPublicStatusRow(active);
      throw error;
    }

    const user = database.prepare("SELECT credits FROM users WHERE account = ?").get(input.account);
    if (!user) {
      const error = new Error("请先登录");
      error.code = "USER_NOT_FOUND";
      throw error;
    }
    const currentCredits = Number(user.credits || 0);
    const cost = Number(input.creditCost || 0);
    if (currentCredits < cost) {
      const error = new Error("积分不足，请先充值或兑换积分");
      error.code = "INSUFFICIENT_CREDITS";
      error.required = cost;
      error.credits = currentCredits;
      throw error;
    }

    database
      .prepare(
        `INSERT INTO video_jobs (
          id, account, idempotency_key, request_hash, model, upstream_model, duration, resolution, prompt,
          frame_path, frame_url, frame_width, frame_height, inputs_json, status, credit_cost, pricing_json, next_poll_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'reserved', ?, ?, ?, ?, ?)`
      )
      .run(
        input.id,
        input.account,
        input.idempotencyKey,
        input.requestHash,
        input.modelId,
        input.upstreamModel,
        input.duration,
        input.resolution || "720p",
        input.prompt,
        input.framePath,
        input.frameUrl,
        input.frameWidth ?? null,
        input.frameHeight ?? null,
        input.inputsJson || "[]",
        cost,
        input.pricingJson || null,
        now,
        now,
        now
      );

    const deduct = database
      .prepare("UPDATE users SET credits = credits - ?, updated_at = ? WHERE account = ? AND credits >= ?")
      .run(cost, now, input.account, cost);
    if (!deduct.changes) {
      const error = new Error("积分不足，请先充值或兑换积分");
      error.code = "INSUFFICIENT_CREDITS";
      throw error;
    }

    database
      .prepare(
        `INSERT INTO credit_logs (account, type, credits, cost, code, model, quality, prompt, ip, created_at)
         VALUES (?, 'generate', NULL, ?, ?, ?, 'video', ?, ?, ?)`
      )
      .run(input.account, cost, `video:${input.id}`, input.modelId, input.prompt.slice(0, 500), input.ip || "", now);

    database.exec("COMMIT");
    const job = getVideoJobById(input.id);
    const updated = database.prepare("SELECT credits FROM users WHERE account = ?").get(input.account);
    result = { job, duplicate: false, credits: Number(updated?.credits || 0) };
  } catch (error) {
    try {
      database.exec("ROLLBACK");
    } catch {
      // 事务可能已在提交后结束。
    }
    throw error;
  }
  return result;
}

export function markVideoSubmitting(id, now = new Date().toISOString()) {
  const result = getDatabase()
    .prepare(
      `UPDATE video_jobs
       SET status = 'submitting', submitted_at = ?, updated_at = ?, next_poll_at = ?
       WHERE id = ? AND status = 'reserved'`
    )
    .run(now, now, now, id);
  return result.changes > 0;
}

export function attachVideoTask(id, { upstreamTaskId, upstreamStatus = "queued", status = "queued", nextPollAt, now = new Date().toISOString() }) {
  getDatabase()
    .prepare(
      `UPDATE video_jobs
       SET upstream_task_id = ?, upstream_status = ?, status = ?, next_poll_at = ?, updated_at = ?, error = '', error_code = ''
       WHERE id = ? AND status IN ('submitting', 'queued', 'running')`
    )
    .run(upstreamTaskId, upstreamStatus, status, nextPollAt || now, now, id);
  return getVideoJobById(id);
}

export function updateVideoJobPoll(id, { status, upstreamStatus, nextPollAt, pollAttempts, now = new Date().toISOString() }) {
  getDatabase()
    .prepare(
      `UPDATE video_jobs
       SET status = COALESCE(?, status), upstream_status = COALESCE(?, upstream_status),
           next_poll_at = COALESCE(?, next_poll_at), poll_attempts = COALESCE(?, poll_attempts), updated_at = ?
       WHERE id = ? AND status IN ('queued', 'running', 'saving')`
    )
    .run(status || null, upstreamStatus ?? null, nextPollAt || null, pollAttempts ?? null, now, id);
  return getVideoJobById(id);
}

export function markVideoSaving(id, remoteVideoUrl, now = new Date().toISOString(), usage = {}) {
  getDatabase()
    .prepare(
      `UPDATE video_jobs
       SET status = 'saving', upstream_status = 'succeeded', remote_video_url = ?, next_poll_at = ?, updated_at = ?,
           usage_tokens = COALESCE(?, usage_tokens), pricing_json = COALESCE(?, pricing_json)
       WHERE id = ? AND status IN ('queued', 'running', 'saving')`
    )
    .run(remoteVideoUrl, now, now, usage.usageTokens ?? null, usage.pricingJson ?? null, id);
  return getVideoJobById(id);
}

export function markVideoJobUncertain(id, { code = "result_uncertain", message = "任务结果待核对，预扣积分暂时保留", now = new Date().toISOString() } = {}) {
  getDatabase()
    .prepare(
      `UPDATE video_jobs
       SET status = 'needs_attention', error = ?, error_code = ?, next_poll_at = NULL, updated_at = ?
       WHERE id = ? AND status IN ('reserved', 'submitting', 'queued', 'running', 'saving')`
    )
    .run(message, code, now, id);
  return getVideoJobById(id);
}

export function markVideoJobUncertainIfStale(id, staleBeforeIso, now = new Date().toISOString()) {
  const job = getVideoJobById(id);
  if (!job) return null;
  if (!["reserved", "submitting"].includes(job.status)) return job;
  if (job.updated_at && job.updated_at > staleBeforeIso) return job;
  return markVideoJobUncertain(id, {
    code: job.status === "reserved" ? "not_submitted" : "submit_result_uncertain",
    message: "提交结果待核对，预扣积分暂时保留",
    now
  });
}

export function markVideoSucceeded(id, { videoPath, videoUrl, posterUrl, fileSize, completedAt = new Date().toISOString() }) {
  getDatabase()
    .prepare(
      `UPDATE video_jobs
       SET status = 'succeeded', video_path = ?, video_url = ?, poster_url = ?, file_size = ?,
           error = '', error_code = '', next_poll_at = NULL, completed_at = ?, updated_at = ?
       WHERE id = ? AND status IN ('queued', 'running', 'saving')`
    )
    .run(videoPath, videoUrl, posterUrl, fileSize ?? null, completedAt, completedAt, id);
  return getVideoJobById(id);
}

export function settleVideoJobUsage(id, { usageTokens = null, settledCredits = null, pricingJson = null, now = new Date().toISOString() } = {}) {
  const database = getDatabase();
  database.exec("BEGIN IMMEDIATE");
  try {
    const job = getVideoJobById(id);
    if (!job || job.settled_credits !== null && job.settled_credits !== undefined) {
      database.exec("COMMIT");
      return { job: job || null, changed: false };
    }
    const held = Number(job.credit_cost || 0);
    const actual = Number.isFinite(Number(settledCredits)) ? Math.max(0, Math.ceil(Number(settledCredits))) : held;
    const delta = held - actual;
    if (delta > 0) {
      database.prepare("UPDATE users SET credits = credits + ?, updated_at = ? WHERE account = ?").run(delta, now, job.account);
      database.prepare(
        `INSERT INTO credit_logs (account, type, credits, cost, code, model, quality, prompt, ip, created_at)
         VALUES (?, 'refund', ?, NULL, ?, ?, 'video', ?, '', ?)`
      ).run(job.account, delta, `video_usage_refund:${id}`, job.model, job.prompt.slice(0, 500), now);
    } else if (delta < 0) {
      const userRow = database.prepare("SELECT credits FROM users WHERE account = ?").get(job.account);
      const available = Math.max(0, Number(userRow?.credits || 0));
      const deduction = Math.min(available, -delta);
      if (deduction > 0) {
        database.prepare("UPDATE users SET credits = credits - ?, updated_at = ? WHERE account = ?").run(deduction, now, job.account);
        database.prepare(
          `INSERT INTO credit_logs (account, type, credits, cost, code, model, quality, prompt, ip, created_at)
           VALUES (?, 'generate', NULL, ?, ?, ?, 'video', ?, '', ?)`
        ).run(job.account, deduction, `video_usage_settle:${id}`, job.model, job.prompt.slice(0, 500), now);
      }
    }
    const result = database
      .prepare(
        `UPDATE video_jobs SET settled_credits = ?, usage_tokens = COALESCE(?, usage_tokens), pricing_json = COALESCE(?, pricing_json), updated_at = ?
         WHERE id = ? AND settled_credits IS NULL`
      )
      .run(actual, usageTokens, pricingJson, now, id);
    database.exec("COMMIT");
    return { job: getVideoJobById(id), changed: result.changes > 0 };
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

function refundJobInTransaction(database, id, { code, message, allowAnyNonSucceeded = false, now = new Date().toISOString() }) {
  const job = getVideoJobById(id);
  if (!job) return { job: null, refunded: false };
  if (TERMINAL_STATUSES.includes(job.status) || job.refunded) {
    return { job, refunded: false };
  }
  const allowed = allowAnyNonSucceeded || VIDEO_IN_FLIGHT_STATUSES.includes(job.status);
  if (!allowed) return { job, refunded: false };

  const cost = Number(job.credit_cost || 0);
  const nowIso = now;
  const update = database
    .prepare(
      `UPDATE video_jobs
       SET status = 'failed', error = ?, error_code = ?, refunded = 1, refunded_at = ?,
           next_poll_at = NULL, remote_video_url = NULL, updated_at = ?
       WHERE id = ? AND status NOT IN ('succeeded', 'failed') AND refunded = 0`
    )
    .run(message, code, nowIso, nowIso, id);
  if (!update.changes) return { job: getVideoJobById(id), refunded: false };

  database
    .prepare("UPDATE users SET credits = credits + ?, updated_at = ? WHERE account = ?")
    .run(cost, nowIso, job.account);

  const refundCode = `video_refund:${id}`;
  const existingRefund = database
    .prepare("SELECT id FROM credit_logs WHERE account = ? AND type = 'refund' AND code = ? LIMIT 1")
    .get(job.account, refundCode);
  if (!existingRefund) {
    database
      .prepare(
        `INSERT INTO credit_logs (account, type, credits, cost, code, model, quality, prompt, ip, created_at)
         VALUES (?, 'refund', ?, NULL, ?, ?, 'video', ?, '', ?)`
      )
      .run(job.account, cost, refundCode, job.model, job.prompt.slice(0, 500), nowIso);
  }
  return { job: getVideoJobById(id), refunded: true };
}

export function failVideoJobAndRefund(id, { code = "generation_failed", message = "视频生成未完成，预扣积分已全额退回", now = new Date().toISOString() } = {}) {
  const database = getDatabase();
  database.exec("BEGIN IMMEDIATE");
  try {
    const result = refundJobInTransaction(database, id, { code, message, now });
    database.exec("COMMIT");
    return result;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

export function forceVideoJobRefund(id, { code = "admin_refund", message = "任务已取消，预扣积分已全额退回", now = new Date().toISOString() } = {}) {
  const database = getDatabase();
  database.exec("BEGIN IMMEDIATE");
  try {
    const result = refundJobInTransaction(database, id, { code, message, allowAnyNonSucceeded: true, now });
    database.exec("COMMIT");
    return result;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

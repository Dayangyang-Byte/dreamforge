# DreamForge 视频生成（图生视频）

入口：`/video`（前端）与 `/api/video/*`（后端）。用户上传一张首帧图片并填写动作/镜头描述，后端调用上游异步视频任务、轮询结果并保存 MP4 到本地运行时目录。

## 计费与规则

- 时长固定为 5 秒或 10 秒，输出规格 720P。
- 默认 5 积分/秒：5 秒 25 积分，10 秒 50 积分；1 积分按 0.1 元展示估算。
- 提交时预扣积分；上游明确失败、轮询失败或提交前明确未发出时自动全额退回。
- 上游可能已经生成但本地无法确认/下载时进入 `needs_attention`，积分暂时保留，由管理员查询上游任务后同步或退款。
- 同一账号同时只允许一个进行中的视频任务；同一幂等键重复提交不会重复扣费。

## 环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `VIDEO_API_BASE_URL` | `https://sub.vcnovb.cn` | 上游 API 基地址 |
| `VIDEO_API_KEY` | 空 | 上游 API Key；未配置时 `/video` 显示服务不可用 |
| `VIDEO_MODEL_FAST` | `doubao-seedance-2-0-fast-260128` | Fast 模型的实际上游模型名 |
| `VIDEO_MODEL_MINI` | `doubao-seedance-2-0-mini-260615` | Mini 模型的实际上游模型名 |
| `VIDEO_CREDIT_PER_SECOND` | `5` | 每秒积分 |
| `VIDEO_CREDIT_CNY_RATE` | `0.1` | 1 积分对应的人民币展示值 |
| `VIDEO_MAX_FRAME_BYTES` | `12582912` | 首帧请求体字节上限（12MB） |
| `VIDEO_MAX_VIDEO_BYTES` | `314572800` | 下载成片字节上限（300MB） |
| `VIDEO_POLL_INTERVAL_MS` | `5000` | 上游轮询间隔 |
| `VIDEO_POLL_TIMEOUT_MS` | `1800000` | 单任务轮询超时（30 分钟） |
| `VIDEO_CREATE_TIMEOUT_MS` | `60000` | 创建任务请求超时 |
| `VIDEO_DOWNLOAD_TIMEOUT_MS` | `120000` | 下载成片请求超时 |
| `VIDEO_STALE_SUBMIT_MS` | `120000` | 提交状态超过该时间仍未完成时标记为待核对 |
| `VIDEO_MAX_DOWNLOAD_ATTEMPTS` | `8` | 成片下载最大重试次数 |
| `VIDEO_MAX_POLL_ERRORS` | `12` | 轮询连续网络/解析错误上限 |
| `VIDEO_ALLOW_PRIVATE_MEDIA_HOSTS` | 未设置 | **仅供本地测试**：设为 `1` 才允许下载 `localhost/127.0.0.1` 等私网成片地址。生产环境不要设置 |

运行目录由 `APP_RUNTIME_DIR` 指定（未指定时为仓库上一级的 `_runtime/image-gen-studio`）。视频文件保存到：

- 首帧：`<runtime>/video-media/frames/`
- 成片：`<runtime>/video-media/videos/`
- 临时下载：`<runtime>/video-media/temp/`

`app.db` 中新增 `video_jobs` 表及所需列（首次启动自动创建/迁移）。

## 上游接口约定

上游使用 Token 鉴权（`Authorization: Bearer <VIDEO_API_KEY>`）：

- 创建：`POST {base}/contents/generations/tasks`，请求体包含 `model`、`content`（首帧图片 data URL 与文本提示）以及模型参数（时长、分辨率等）。
- 查询：`GET {base}/contents/generations/tasks/{taskId}`，识别 `queued/running/succeeded/failed/expired` 等状态，成功时从 `content.video_url` 等字段取成片地址。

上传前会压缩并校验首帧（仅 JPG/PNG/WebP，像素与比例限制），不把原始大图直接转发给上游。成片下载有 SSRF 防护：默认拒绝私网/环回地址；重定向逐跳校验目标地址，不自动跟随未校验跳转。

## 运维接口

以下接口沿用现有管理后台鉴权（`requireAdmin`）：

- `GET /api/admin/video-jobs?status=needs_attention&limit=30`：查看视频任务（含待核对任务）。
- `POST /api/admin/video-jobs/:id/resolve`：请求体 `{"action":"sync"}` 向上游核对并保存结果；`{"action":"refund","reason":"..."}` 手动退款并释放预扣积分。两种操作都记录操作日志。

说明：当前管理后台前端尚未提供视频任务面板，待核对任务需通过上述接口处理；如后续需要一键按钮，可在管理后台增加任务列表。

## 本地验证记录（2026-12-21）

- 单测：`node --test server/video-service.test.mjs`，11/11 通过（创建→轮询→下载、幂等、失败退款、待核对保留、下载重试、管理同步、私网/重定向拦截）。
- 隔离联调：本地 mock 上游 + 隔离 `APP_RUNTIME_DIR` 跑通创建、扣费、轮询、成片保存与下载；未调用真实付费上游。
- 浏览器联调：无头 Chrome 完成 `/video` 页面加载、首帧上传、提示词输入、提交、成功播放与历史记录；桌面 1440px 与手机 390px 均无横向溢出。

**上线前仍需**：用真实上游做一次最短时长（5 秒）生成核对扣费与接口兼容性，需另行授权；本次未部署到 VPS。

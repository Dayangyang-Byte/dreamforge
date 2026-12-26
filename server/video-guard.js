// 视频生成前置红线与上游失败归因（前后端共用纯函数，无 Node 原生依赖）

// 高确定性知名 IP / 角色 / 厂牌专有名词（宁缺毋滥，避免误伤“龙猫(动物)”等日常词）
export const COPYRIGHT_IP_TERMS = [
  // 日系动漫
  "奥特曼", "ultraman", "假面骑士", "kamen rider", "宝可梦", "pokemon", "口袋妖怪", "皮卡丘", "pikachu", "小智",
  "哆啦a梦", "doraemon", "机器猫", "蜡笔小新", "樱桃小丸子", "名侦探柯南", "柯南", "one piece", "海贼王",
  "漩涡鸣人", "火影忍者", "宇智波", "鬼灭之刃", "炭治郎", "咒术回战", "五条悟", "千与千寻", "灌篮高手",
  "美少女战士", "水冰月", "龙珠", "卡卡罗特", "赛亚人", "新世纪福音战士", "初号机", "初音未来",
  "进击的巨人", "三丽鸥", "hellokitty", "hello kitty", "凯蒂猫", "库洛米", "玉桂狗", "美乐蒂公主",
  // 美系影视/动画/潮玩
  "迪士尼", "disney", "米老鼠", "米奇", "mickey mouse", "唐老鸭", "冰雪奇缘", "小熊维尼", "玩具总动员",
  "巴斯光年", "蜘蛛侠", "spider-man", "spiderman", "钢铁侠", "iron man", "美国队长", "captain america",
  "蝙蝠侠", "batman", "superman", "漫威", "marvel", "复仇者联盟", "哈利波特", "harry potter", "霍格沃茨",
  "星球大战", "star wars", "曼达洛人", "海绵宝宝", "spongebob", "派大星", "变形金刚", "transformers",
  "芭比娃娃", "史努比", "snoopy", "加菲猫", "吉卜力工作室角色", "labubu", "拉布布",
  // 游戏
  "马里奥", "超级玛丽", "super mario", "塞尔达", "zelda", "林克", "索尼克", "sonic", "我的世界苦力怕",
  "宝可梦卡牌"
];
// 注意：刻意不把「原神 / genshin / 二次元 / 动漫角色 / 孙悟空（西游神话公域）」等放进名单，避免误伤正常创作。

const TERM_LABEL_OVERRIDES = {
  "hello kitty": "Hello Kitty",
  "spider-man": "Spider-Man",
  "super mario": "Super Mario",
  "harry potter": "Harry Potter",
  "star wars": "Star Wars",
  "one piece": "ONE PIECE",
  "iron man": "Iron Man",
  "captain america": "Captain America",
  "kamen rider": "假面骑士"
};

export function checkCopyrightPrompt(prompt) {
  const raw = String(prompt || "");
  const lower = raw.toLowerCase();
  if (!lower) return { ok: true, hits: [] };
  const hits = [];
  for (const term of COPYRIGHT_IP_TERMS) {
    const t = term.toLowerCase();
    let matched = false;
    if (/[a-z]/.test(t)) {
      const escaped = t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      matched = new RegExp(`(^|[^a-z0-9])${escaped}(?![a-z0-9])`, "i").test(raw);
    } else {
      matched = lower.includes(t);
    }
    if (matched) {
      const label = TERM_LABEL_OVERRIDES[term] || term;
      if (!hits.includes(label)) hits.push(label);
    }
  }
  if (!hits.length) return { ok: true, hits: [] };
  const shown = hits.slice(0, 5).join("、");
  return {
    ok: false,
    hits,
    reason: shown,
    message: `提示词包含高风险版权词（${shown}），这类内容极易触发上游版权审核导致生成失败。本次已提前拦截：未提交上游、未扣除积分。请去掉作品名或角色名，改用原创外观或画风描述（如「原创银发红瞳少女」「日系动画质感」「幻想国风场景」）后重试。`
  };
}

// 字符 bigram Dice 相似度（中文提示词无需分词，抗语序微调）
export function promptBigramSimilarity(a, b) {
  const normalize = (value) => String(value || "").toLowerCase().replace(/\s+/g, "");
  const s1 = normalize(a);
  const s2 = normalize(b);
  if (!s1 || !s2) return 0;
  if (s1 === s2) return 1;
  if (s1.length < 2 || s2.length < 2) return s1 === s2 ? 1 : 0;
  const counts = new Map();
  for (let i = 0; i < s1.length - 1; i += 1) {
    const gram = s1.slice(i, i + 2);
    counts.set(gram, (counts.get(gram) || 0) + 1);
  }
  let overlap = 0;
  for (let i = 0; i < s2.length - 1; i += 1) {
    const gram = s2.slice(i, i + 2);
    const count = counts.get(gram) || 0;
    if (count > 0) {
      overlap += 1;
      counts.set(gram, count - 1);
    }
  }
  return (2 * overlap) / ((s1.length - 1) + (s2.length - 1));
}

const COPYRIGHT_RE = /copyright|版权|著作权|related to copyright|intellectual property|ip\s*restriction|ip\s*risk/i;
const CONTENT_POLICY_RE = /敏感|涉政|色情|低俗|违规|审核未通过|安全审核|sensitive|nsfw|explicit|inappropriate|content\s*policy|safety\s*(system|filter|policy)|violat\w*\s+(?:policy|guidelines)|content_filter|flagged|blocked\s+by/i;
const QUOTA_RE = /额度已用完|额度不足|余额不足|余额耗尽|欠费|quota\s*(?:exceeded|exhausted|insufficient)|insufficient\s*(?:quota|balance|credits)|account\s*overdue|arrearage/i;
const RATE_LIMIT_RE = /rate\s*limit|too\s*many\s*requests|并发超限|限流|请求过于频繁|rpm\s*limit|tpm\s*limit|qps/i;
const PORTRAIT_RE = /真人肖像|真实人物|real\s*person|realistic\s*human\s*face|肖像权|celebrity\s*face|face\s*recognition/i;

export function cleanUpstreamErrorText(raw) {
  return String(raw || "")
    .replace(/sk-[A-Za-z0-9_-]{12,}/g, "[redacted-key]")
    .replace(/\s*Request\s*id[:：]\s*[A-Za-z0-9_-]+\s*/gi, " ")
    .replace(/\s{2,}/g, " ")
    .trim()
    .slice(0, 260);
}

export function classifyUpstreamFailure(rawMessage = "", httpStatus = 0, requestId = "") {
  const rawText = String(rawMessage || "").trim();
  const status = Number(httpStatus || 0);
  const cleaned = cleanUpstreamErrorText(rawText);
  const matchedId = String(requestId || "").trim() || (rawText.match(/request[\s_-]?id[:：]\s*([A-Za-z0-9_-]{8,})/i)?.[1] || "");
  const categoryLabelBase = { label: "", hint: "" };

  let code = "upstream_failed";
  let category = "other";
  let categoryLabel = "上游生成失败";
  let reasonText = cleaned;
  let userReasonText = "";

  if (status === 429 || QUOTA_RE.test(rawText)) {
    if (RATE_LIMIT_RE.test(rawText) && !/额度|余额|欠费|quota|balance/i.test(rawText)) {
      code = "upstream_rate_limit";
      category = "quota";
      categoryLabel = "通道限流";
      reasonText = "当前生成通道并发/频率限流，请 30 秒后重试";
    } else {
      code = "upstream_quota";
      category = "quota";
      categoryLabel = "服务额度不足";
      reasonText = "生成通道额度暂时不足（后台排查项，原始原因见 upstream_error）";
    }
    userReasonText = "当前生成通道繁忙、排队人数较多，本次未能及时出片（不是您的操作问题）。建议稍等片刻重新提交，或切换另一档模型试试";
  } else if (COPYRIGHT_RE.test(rawText)) {
    code = "upstream_copyright";
    category = "copyright";
    categoryLabel = "版权拦截";
    reasonText = "生成内容触发版权限制（画面或角色可能涉及受版权保护的作品元素），建议更换原创素材或调整描述中的角色、画风指向";
    userReasonText = "画面或参考素材涉及受版权保护的作品元素，触发了上游版权审核限制（属于版权规则，不是网站故障）。建议换一张原创参考图，或把作品名/角色名换成发色、服装、画风等外观描述后再试";
  } else if (CONTENT_POLICY_RE.test(rawText)) {
    code = "upstream_content_policy";
    category = "policy";
    categoryLabel = "内容审核未过";
    reasonText = "生成内容未通过上游安全审核（提示词或参考图可能涉及敏感元素），请调整画面描述或更换参考图";
    userReasonText = "提示词或参考图中的部分元素未通过上游内容安全审核。建议调整画面描述、去掉敏感指向，或换一张更干净的参考图再试";
  } else if (PORTRAIT_RE.test(rawText)) {
    code = "upstream_portrait";
    category = "policy";
    categoryLabel = "肖像限制";
    reasonText = "参考素材或画面涉及真人肖像限制，请换用插画/动漫类原创素材";
    userReasonText = "参考素材涉及真人肖像，上游要求使用非真人或已获授权的素材。建议换用插画、动漫类原创参考图后重试";
  } else if (status === 400 || status === 422) {
    code = "upstream_rejected";
    category = "param";
    categoryLabel = "参数被拒";
    reasonText = cleaned ? `请求参数或素材不符合上游要求（${cleaned}）` : "请求参数或素材不符合上游要求";
    userReasonText = "图片参数或参考素材不符合当前模型的要求（如尺寸、比例或规格不匹配）。建议换用清晰的 JPG/PNG 图片（常规横版或竖版比例），并适当减少参考图数量后重试";
  } else if (RATE_LIMIT_RE.test(rawText)) {
    code = "upstream_rate_limit";
    category = "quota";
    categoryLabel = "通道限流";
    reasonText = "当前生成通道触发限流，请稍后重试";
    userReasonText = "当前生成通道触发限流，排队人数较多。稍等片刻重新提交即可";
  }

  const shortDetail = String(reasonText || "上游生成失败，未返回具体原因").replace(/[。.!！]+$/g, "").trim();
  const userDetail = String(userReasonText || shortDetail || "上游生成服务本次未能完成出片，可稍后重试或更换素材后再试").replace(/[。.!！]+$/g, "").trim();
  const userMessage = `${userDetail}。本次预扣积分已全额退回。`;
  return {
    code,
    category,
    categoryLabel: categoryLabel || categoryLabelBase.label,
    upstreamError: cleaned || `upstream_http_${status}`,
    upstreamRequestId: matchedId,
    userMessage
  };
}

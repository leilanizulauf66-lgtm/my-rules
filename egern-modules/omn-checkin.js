// OmniAI 每日签到（Egern 定时/手动脚本）
// 流程：读已抓取的登录令牌（没有就提示用户先打开一次站点）→
// 定时任务先看共享随机时间，到点才签（手动“立即签到”不受影响，直接签）→
// 先 GET /api/checkin/status 查今天签过没有，签过了直接退出不重复签 →
// 没签就 POST /api/checkin 领取，再回查一次状态确认到账，成功记 done_date 防重复，失败一天只通知一次。
// 只做纯签到，不碰站内其它功能。签到奖励是站内调用额度（美元计）。

const PANEL = 'https://sub.omniai.cc';
const TIME_URL = 'https://raw.githubusercontent.com/leilanizulauf66-lgtm/my-rules/main/egern-modules/checkin-time.json';
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

// 上海日期（YYYY-MM-DD），不用 Intl，手动按 UTC+8 算。
function shanghaiToday() {
  const now = new Date(Date.now() + 8 * 3600 * 1000);
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  return y + '-' + m + '-' + d;
}

// 上海现在几点几分（HH:MM）。
function shanghaiHM() {
  const now = new Date(Date.now() + 8 * 3600 * 1000);
  return String(now.getUTCHours()).padStart(2, '0') + ':' + String(now.getUTCMinutes()).padStart(2, '0');
}

// 解信封：{data: {...}} 或平铺 {...} 都认。
function unwrap(body) {
  if (!body || typeof body !== 'object') return null;
  if (body.data && typeof body.data === 'object') return body.data;
  return body;
}

function money(v) {
  const n = Number(v);
  if (v === undefined || v === null || isNaN(n)) return '';
  return '$' + (Math.round(n * 100) / 100);
}

// 发 HTTP 请求：优先用 Egern 原生客户端（$httpClient / $task.fetch，走 Egern 代理/MITM 网络栈）；
// 没有才用全局 fetch（Node 模拟测试用）。Egern 里全局 fetch 不走 Egern 代理，对开 MITM 的站会直接失败，绝不能先用它。
async function httpRequest(method, url, headers, bodyText) {
  if (typeof $httpClient !== 'undefined' && $httpClient) {
    return await new Promise((resolve, reject) => {
      const fn = method === 'POST' ? $httpClient.post : $httpClient.get;
      fn({ url: url, headers: headers || {}, body: bodyText }, (err, resp, data) => {
        if (err) return reject(new Error(String(err)));
        let json = null;
        try { json = JSON.parse(data); } catch (e) { /* 非 JSON */ }
        resolve({ status: (resp && resp.status) || 0, text: data || '', json: json });
      });
    });
  }
  if (typeof $task !== 'undefined' && $task && typeof $task.fetch === 'function') {
    const res = await $task.fetch(url, {
      method: method,
      headers: headers || {},
      body: bodyText === undefined ? undefined : bodyText,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (e) { /* 非 JSON */ }
    return { status: res.status, text: text, json: json };
  }
  if (typeof fetch === 'function') {
    const ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch (e) { /* ignore */ } }, 15000) : null;
    try {
      const res = await fetch(url, {
        method: method,
        headers: headers || {},
        body: bodyText === undefined ? undefined : bodyText,
        signal: ctrl ? ctrl.signal : undefined,
      });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch (e) { /* 非 JSON */ }
      return { status: res.status, text: text, json: json };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  throw new Error('no http client');
}

export default async function (ctx) {
  const notifyOn = String(ctx.env.NOTIFY || 'true').toLowerCase() !== 'false';
  const notify = (title, body) => {
    if (!notifyOn) return;
    try { ctx.notify({ title: title, body: body }); } catch (e) { /* ignore */ }
  };

  let stored = {};
  try {
    stored = ctx.storage.getJSON('omn_session') || {};
  } catch (e) {
    stored = {};
  }

  // 令牌：优先用抓到的，抓不到就用模块设置里手动填的。
  let token = String(stored.token || '').trim();
  if (!token && ctx.env.TOKEN) token = String(ctx.env.TOKEN).trim().replace(/^Bearer\s+/i, '');
  if (!token) {
    notify('OmniAI 签到', '还没抓到登录令牌：请用 Egern 打开一次 OmniAI 站点（sub.omniai.cc，保持登录），会自动抓取令牌，之后每天自动签到。');
    return;
  }

  const today = shanghaiToday();

  // 今天已经签过（done_date 防重复），直接退出。
  if (stored.done_date === today) return;

  const isScheduled = !!ctx.cron;

  // 定时任务：看共享随机时间，到点才签；手动“立即签到”跳过这一步直接签。
  if (isScheduled) {
    let target = null;
    try {
      const t = await httpRequest('GET', TIME_URL, { 'User-Agent': UA });
      const tj = t.json;
      if (tj && tj.date === today && tj.when) target = new Date(tj.when);
    } catch (e) {
      target = null; // 取不到时间，走 11:30 兜底
    }
    if (target && !isNaN(target.getTime())) {
      if (Date.now() < target.getTime()) return; // 还没到点，等下一轮
    } else {
      // 取不到时间且 11:30 前就等，11:30 后直接签兜底。
      if (shanghaiHM() < '11:30') return;
    }
  }

  const headers = {
    'User-Agent': UA,
    'Authorization': 'Bearer ' + token,
    'Accept': 'application/json',
    'Referer': PANEL + '/checkin/',
  };

  // 先查状态：今天签过没有。
  let st;
  try {
    st = await httpRequest('GET', PANEL + '/api/checkin/status', headers);
  } catch (e) {
    failOnce(ctx, stored, today, notify, '查签到状态失败：' + e.message);
    return;
  }
  if (st.status === 401 || st.status === 403) {
    failOnce(ctx, stored, today, notify, 'OmniAI 令牌已过期：请用 Egern 打开一次 OmniAI 站点重新抓取令牌，之后每天自动签到。');
    return;
  }
  const stData = unwrap(st.json);
  if (!stData || typeof stData.checked_in === 'undefined') {
    failOnce(ctx, stored, today, notify, '查签到状态返回格式不对：' + String(st.text).slice(0, 200));
    return;
  }
  if (stData.enabled === false) {
    failOnce(ctx, stored, today, notify, 'OmniAI 签到暂时关闭（站点侧暂停），明天再看。');
    return;
  }
  if (stData.checked_in) {
    stored.done_date = today;
    try { ctx.storage.setJSON('omn_session', stored); } catch (e) { /* ignore */ }
    return; // 今天已签过，不重复签
  }
  if (stData.can_checkin === false) {
    failOnce(ctx, stored, today, notify, 'OmniAI 今天暂时不能签到：' + String(stData.message || '站点未给出原因'));
    return;
  }

  // 没签就领取。
  let claim;
  try {
    claim = await httpRequest('POST', PANEL + '/api/checkin', headers, '');
  } catch (e) {
    failOnce(ctx, stored, today, notify, '签到请求失败：' + e.message);
    return;
  }
  if (claim.status === 401 || claim.status === 403) {
    failOnce(ctx, stored, today, notify, 'OmniAI 令牌已过期：请用 Egern 打开一次 OmniAI 站点重新抓取令牌，之后每天自动签到。');
    return;
  }
  const claimData = unwrap(claim.json);

  // 回查一次状态确认到账（以状态接口为准，不只信领取响应）。
  let after = null;
  try {
    const st2 = await httpRequest('GET', PANEL + '/api/checkin/status', headers);
    after = unwrap(st2.json);
  } catch (e) { /* 回查失败就用领取响应判断 */ }
  const confirmed = (after && after.checked_in) || (claimData && claimData.checked_in === true);
  if (claim.status !== 200 || !confirmed) {
    failOnce(ctx, stored, today, notify, '签到未确认到账：' + String(claim.text).slice(0, 200));
    return;
  }

  stored.done_date = today;
  try { ctx.storage.setJSON('omn_session', stored); } catch (e) { /* ignore */ }
  const src = after || claimData || stData;
  const got = money(src.amount !== undefined ? src.amount : stData.amount);
  const streak = (typeof src.streak !== 'undefined') ? src.streak : stData.streak;
  const monthTotal = money(src.month_total !== undefined ? src.month_total : stData.month_total);
  const tomorrow = money(src.tomorrow_amount !== undefined ? src.tomorrow_amount : stData.tomorrow_amount);
  notify('OmniAI 签到', '签到成功' +
    (got ? '，领取 ' + got + ' 额度' : '') +
    (typeof streak !== 'undefined' && streak !== null ? '，连签 ' + streak + ' 天' : '') +
    (monthTotal ? '，本月累计 ' + monthTotal : '') +
    (tomorrow ? '；明日可领 ' + tomorrow : '') + '。');
}

// 失败一天只通知一次（按日期记）。
function failOnce(ctx, stored, today, notify, body) {
  if (stored.fail_date === today) return;
  stored.fail_date = today;
  try { ctx.storage.setJSON('omn_session', stored); } catch (e) { /* ignore */ }
  notify('OmniAI 签到', body);
}

// 星驰 API 每日签到（Egern 定时脚本）
// 接口（来自 xingchiapi.com 前端代码）：
//   POST /api/v1/auth/login     {email, password, turnstile_token} -> {access_token, refresh_token, expires_in, user}
//   POST /api/v1/auth/refresh  {refresh_token} -> {access_token, refresh_token, expires_in}
//   GET  /api/v1/user/checkin  -> {claimed_today, enabled, amount, total_count, total_amount}
//   POST /api/v1/user/checkin  -> {status, amount}；已签到时错误 reason = CHECKIN_ALREADY_CLAIMED
// 注意：登录接口需要 Turnstile 人机验证（2026-12-07 实测：不带 turnstile_token
// 直接登录返回 TURNSTILE_VERIFICATION_FAILED），脚本过不了这道验证。
// 2026-12-07 起模块设置里可填 USERNAME/PASSWORD：完全没 token 时脚本会试一次
// 账号密码登录，站点若哪天取消验证就能直接登进去；目前会被 Turnstile 拦下，
// 通知里会说明。日常还是靠抓取/填写的 access_token + refresh_token 自动续期签到。
//
// 响应信封：所有接口成功时原始 body 都是 {code: 0, data: {...}, message}，
// 前端 axios 拦截器会在 code===0 时把 data 解出来再交给页面；
// 脚本直接读原始 body，必须自己解一层（2026-12-02 08:05 首次自动签到
// “成功但不显示数据”就是因为没解这层：amount/total_count/total_amount
// 全读成了空）。失败时 code 非 0（未登录时 code 是字符串 "UNAUTHORIZED"），
// 错误 body 是平铺的 {code, message, reason?, metadata?}。
// 另外浏览器 GET 请求会带 ?timezone=<设备时区>，签到状态里的“今天”
// 按这个时区算，脚本也照样带上。
//
// 签到前先刷新 token（2026-12-02 James 要求）：每次运行先用 refresh_token
// 换一对最新的 token（access + refresh 都轮换）再去签到，不再等 401 了
// 才换。换失败不直接报错，先用旧 access_token 试签（旧 token 还有效就
// 能签上）；只有旧 token 也过期（401）时才报换 token 失败。

const BASE = 'https://xingchiapi.com/api/v1';
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

function fmt(n) {
  const v = Number(n);
  if (!isFinite(v)) return String(n);
  return v.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

// 解一层 {code: 0, data} 信封（成功时）；失败或没信封时原样返回。
function unwrap(body) {
  if (body && typeof body === 'object' && body.code === 0 && body.data != null) return body.data;
  return body;
}

// 设备时区（浏览器 GET 请求带的 ?timezone 参数就取这个值）。
function deviceTimeZone() {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz) return tz;
  } catch (e) { /* ignore */ }
  return 'Asia/Shanghai';
}

async function api(ctx, method, path, token, body) {
  const headers = {
    'Accept': 'application/json',
    'Content-Type': 'application/json',
    'User-Agent': UA
  };
  if (token) headers['Authorization'] = 'Bearer ' + token;
  const opts = { headers: headers, timeout: 15000 };
  if (body !== undefined) opts.body = body;
  const url = BASE + path;
  if (method === 'GET') return ctx.http.get(url, opts);
  return ctx.http.post(url, opts);
}

async function refreshAccessToken(ctx, refreshToken) {
  const resp = await api(ctx, 'POST', '/auth/refresh', null, { refresh_token: refreshToken });
  if (resp.status !== 200) {
    const t = await resp.text().catch(() => '');
    throw new Error('换 token 失败（HTTP ' + resp.status + '）' + (t ? '：' + t.slice(0, 120) : ''));
  }
  const body = await resp.json();
  const data = unwrap(body);
  if (!data || !data.access_token) {
    const detail = (body && body.message) || '返回里没有 access_token';
    throw new Error('换 token 失败：' + String(detail).slice(0, 120));
  }
  return data;
}

// 账号密码登录：POST /auth/login {email, password}。
// 成功返回 token 对；失败抛 Error。站点登录带 Turnstile 人机验证，
// 脚本请求会被拦（reason=TURNSTILE_VERIFICATION_FAILED），调用方据此给专门提示。
async function loginWithPassword(ctx, email, password) {
  const resp = await api(ctx, 'POST', '/auth/login', null, { email: email, password: password });
  let body = null;
  try { body = await resp.json(); } catch (e) { body = null; }
  const data = unwrap(body);
  if (resp.status === 200 && data && data.access_token) return data;
  const reason = (body && body.reason) || '';
  const msg = (body && body.message) || '';
  if (/turnstile/i.test(reason) || /turnstile/i.test(msg)) {
    throw new Error('TURNSTILE：站点登录需要人机验证（Turnstile），脚本无法自动登录');
  }
  throw new Error('登录失败（HTTP ' + resp.status + '）' + (msg ? '：' + String(msg).slice(0, 120) : ''));
}

// ---- 共享签到时间门（2026-12-02：和机器人签到同一个时间） ----
// 机器人每天 08:00-12:00 随机一个共享时间（VPS 上生成），发布在：
//   https://raw.githubusercontent.com/leilanizulauf66-lgtm/my-rules/main/egern-modules/checkin-time.json
// 定时任务（schedule，ctx.cron 有值）每 5 分钟轮询一次，到点才签；
// 手动点“立即签到”（generic，ctx.cron 是 undefined）直接签，不等时间。
const CHECKIN_TIME_URL = 'https://raw.githubusercontent.com/leilanizulauf66-lgtm/my-rules/main/egern-modules/checkin-time.json';

function shanghaiTodayStr() {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  } catch (e) {
    return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  }
}
function shanghaiHM() {
  try {
    return new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());
  } catch (e) {
    const d = new Date(Date.now() + 8 * 3600 * 1000);
    return String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0');
  }
}
// 定时任务的共享时间门。返回 true = 现在可以签；false = 还没到点/今天已签，静默等下一次轮询。
async function sharedTimeGate(ctx, SCHED_KEY) {
  const today = shanghaiTodayStr();
  let st = {};
  try { st = ctx.storage.getJSON(SCHED_KEY) || {}; } catch (e) { st = {}; }
  if (st.done_date === today) return false;
  let when = null;
  if (st.date === today && st.when) {
    when = st.when;
  } else {
    try {
      const r = await ctx.http.get(CHECKIN_TIME_URL, { timeout: 10000 });
      if (r && r.status === 200) {
        const j = await r.json();
        if (j && j.date === today && j.when) {
          when = j.when;
          st.date = today; st.when = when;
          try { ctx.storage.setJSON(SCHED_KEY, st); } catch (e) { /* ignore */ }
        }
      }
    } catch (e) { /* ignore */ }
  }
  if (!when) return shanghaiHM() >= '11:30';
  const whenMs = Date.parse(when);
  if (!isFinite(whenMs)) return shanghaiHM() >= '11:30';
  return Date.now() >= whenMs;
}
function markSchedDone(ctx, SCHED_KEY) {
  try {
    const st = ctx.storage.getJSON(SCHED_KEY) || {};
    st.done_date = shanghaiTodayStr();
    ctx.storage.setJSON(SCHED_KEY, st);
  } catch (e) { /* ignore */ }
}
function schedFailNotifiedToday(ctx, SCHED_KEY) {
  try {
    const st = ctx.storage.getJSON(SCHED_KEY) || {};
    return st.fail_date === shanghaiTodayStr();
  } catch (e) { return false; }
}
function markSchedFailNotified(ctx, SCHED_KEY) {
  try {
    const st = ctx.storage.getJSON(SCHED_KEY) || {};
    st.fail_date = shanghaiTodayStr();
    ctx.storage.setJSON(SCHED_KEY, st);
  } catch (e) { /* ignore */ }
}

export default async function (ctx) {
  const notifyOn = String(ctx.env.NOTIFY || 'true').toLowerCase() !== 'false';
  const notify = (title, body) => {
    if (notifyOn) ctx.notify({ title: title, body: body });
  };

  const SCHED_KEY = 'xingchi_sched';
  const isScheduled = typeof ctx.cron === 'string' && !!ctx.cron;
  const notifyFail = (title, body) => {
    if (!isScheduled) { notify(title, body); return; }
    if (schedFailNotifiedToday(ctx, SCHED_KEY)) return;
    markSchedFailNotified(ctx, SCHED_KEY);
    notify(title, body);
  };
  if (isScheduled) {
    let go = false;
    try { go = await sharedTimeGate(ctx, SCHED_KEY); } catch (e) { go = false; }
    if (!go) return;
  }

  try {
    // 取 token：优先用模块 Env 里填的（用户更新后以 Env 为准），否则用上次存的
    let stored = ctx.storage.getJSON('xingchi_tokens') || {};
    let accessToken = stored.access_token || '';
    let refreshToken = stored.refresh_token || '';
    const envAccess = (ctx.env.ACCESS_TOKEN || '').trim();
    const envRefresh = (ctx.env.REFRESH_TOKEN || '').trim();
    if (envAccess && envAccess !== accessToken) {
      accessToken = envAccess;
      refreshToken = envRefresh || refreshToken;
      ctx.storage.setJSON('xingchi_tokens', { access_token: accessToken, refresh_token: refreshToken });
    } else if (envRefresh && envRefresh !== refreshToken) {
      refreshToken = envRefresh;
      ctx.storage.setJSON('xingchi_tokens', { access_token: accessToken, refresh_token: refreshToken });
    }
    if (!accessToken) {
      const credUser = (ctx.env.USERNAME || '').trim();
      const credPass = String(ctx.env.PASSWORD || '');
      if (credUser && credPass) {
        // 填了账号密码就先试一次登录（目前会被站点的 Turnstile 拦下，通知里说明）。
        try {
          const nt = await loginWithPassword(ctx, credUser, credPass);
          accessToken = nt.access_token;
          if (nt.refresh_token) refreshToken = nt.refresh_token;
          ctx.storage.setJSON('xingchi_tokens', { access_token: accessToken, refresh_token: refreshToken });
        } catch (e) {
          const em = (e && e.message) || String(e);
          if (em.indexOf('TURNSTILE') === 0) {
            notifyFail('星驰签到失败', '已试账号密码登录，但站点登录有人机验证（Turnstile），脚本过不了。星驰这家只能用 token：打开一次星驰网站（保持登录）自动抓取，或把浏览器 localStorage 里的 auth_token / refresh_token 填进模块设置。');
          } else {
            notifyFail('星驰签到失败', '账号密码登录失败：' + em.slice(0, 150) + '。也可以打开一次星驰网站自动抓取 token。');
          }
          return;
        }
      } else {
        notifyFail('星驰签到失败', '没填 Access Token：去模块设置里填上浏览器 localStorage 里的 auth_token（和 refresh_token）。');
        return;
      }
    }

    // 签到前先刷新 token：有 refresh_token 就先换一对最新的再签到。
    // 换失败不直接报错，先用旧 access_token 试签（旧 token 还有效就能签上）；
    // 只有旧 token 也过期（401）时才按换 token 失败报。
    let refreshError = null;
    let didRefresh = false;
    if (refreshToken) {
      try {
        const nt = await refreshAccessToken(ctx, refreshToken);
        accessToken = nt.access_token;
        if (nt.refresh_token) refreshToken = nt.refresh_token;
        ctx.storage.setJSON('xingchi_tokens', { access_token: accessToken, refresh_token: refreshToken });
        didRefresh = true;
      } catch (e) {
        refreshError = e;
      }
    }

    // 401 时的报错文案（按有没有 refresh_token / 换 token 报过什么错区分）
    const tokenExpiredMessage = () => {
      if (!refreshToken) return 'Token 已过期，且没抓到过 Refresh Token。打开一次星驰网站（保持登录）自动抓取，或从浏览器复制 refresh_token 填进设置。';
      if (refreshError) return 'Token 已过期，签到前换 token 失败（' + (refreshError.message || String(refreshError)).slice(0, 100) + '）。打开一次星驰网站重新抓取，或从浏览器复制新的 token 填进设置。';
      if (didRefresh) return 'Token 已过期，换完新 token 仍无效。打开一次星驰网站重新抓取，或从浏览器复制新的 token 填进设置。';
      return 'Token 已过期。打开一次星驰网站重新抓取，或从浏览器复制新的 token 填进设置。';
    };

    // 查签到状态（带 ?timezone，和浏览器一样按设备时区算“今天”）
    let resp = await api(ctx, 'GET', '/user/checkin?timezone=' + encodeURIComponent(deviceTimeZone()), accessToken);
    if (resp.status === 401) {
      notifyFail('星驰签到失败', tokenExpiredMessage());
      return;
    }
    if (resp.status !== 200) {
      const t = await resp.text().catch(() => '');
      notifyFail('星驰签到失败', '查状态失败（HTTP ' + resp.status + '）' + (t ? '：' + t.slice(0, 120) : ''));
      return;
    }
    const st = unwrap(await resp.json());
    if (!st) {
      notifyFail('星驰签到失败', '查状态返回为空。');
      return;
    }
    if (st.enabled === false) {
      markSchedDone(ctx, SCHED_KEY);
      notify('星驰签到', '站里签到功能已关闭，今天不用签。');
      return;
    }
    const total = '累计签到 ' + (st.total_count != null ? st.total_count : '-') + ' 次，共领 ' + fmt(st.total_amount != null ? st.total_amount : 0) + ' 额度';
    if (st.claimed_today === true) {
      markSchedDone(ctx, SCHED_KEY);
      notify('星驰签到', '今日已签到。' + total);
      return;
    }

    // 没签就签
    let claim = await api(ctx, 'POST', '/user/checkin', accessToken);
    if (claim.status === 401) {
      notifyFail('星驰签到失败', tokenExpiredMessage());
      return;
    }
    if (claim.status === 200) {
      const data = unwrap(await claim.json());
      const got = data && data.amount != null ? fmt(data.amount) : (st.amount != null ? fmt(st.amount) : '');
      const s2 = (data && data.status) || st;
      markSchedDone(ctx, SCHED_KEY);
      notify('星驰签到成功', '今日 +' + got + ' 额度。累计签到 ' + (s2.total_count != null ? s2.total_count : '-') + ' 次，共领 ' + fmt(s2.total_amount != null ? s2.total_amount : 0) + ' 额度');
      return;
    }
    let errText = '';
    try {
      const ej = await claim.json();
      errText = (ej && (ej.message || ej.reason)) || '';
      if (ej && ej.reason === 'CHECKIN_ALREADY_CLAIMED') {
        markSchedDone(ctx, SCHED_KEY);
        notify('星驰签到', '今日已签到。' + total);
        return;
      }
    } catch (e) {
      errText = await claim.text().catch(() => '');
    }
    notifyFail('星驰签到失败', '签到失败（HTTP ' + claim.status + '）' + (errText ? '：' + String(errText).slice(0, 120) : ''));
  } catch (e) {
    notifyFail('星驰签到失败', '脚本出错：' + (e && e.message ? e.message : String(e)).slice(0, 200));
  }
}

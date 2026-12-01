// 星驰 API 每日签到（Egern 定时脚本）
// 接口（来自 xingchiapi.com 前端代码）：
//   POST /api/v1/auth/login     {email, password, turnstile_token} -> {access_token, refresh_token, expires_in, user}
//   POST /api/v1/auth/refresh  {refresh_token} -> {access_token, refresh_token, expires_in}
//   GET  /api/v1/user/checkin  -> {claimed_today, enabled, amount, total_count, total_amount}
//   POST /api/v1/user/checkin  -> {status, amount}；已签到时错误 reason = CHECKIN_ALREADY_CLAIMED
// 注意：登录接口需要 Turnstile 人机验证，脚本无法自动登录，
// 所以用已登录浏览器里 localStorage 的 access_token / refresh_token 填进模块 Env，
// access_token 过期时脚本会用 refresh_token 自动换新的。

const BASE = 'https://xingchiapi.com/api/v1';
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

function fmt(n) {
  const v = Number(n);
  if (!isFinite(v)) return String(n);
  return v.toLocaleString('en-US', { maximumFractionDigits: 2 });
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
  const data = await resp.json();
  if (!data || !data.access_token) throw new Error('换 token 失败：返回里没有 access_token');
  return data;
}

export default async function (ctx) {
  const notifyOn = String(ctx.env.NOTIFY || 'true').toLowerCase() !== 'false';
  const notify = (title, body) => {
    if (notifyOn) ctx.notify({ title: title, body: body });
  };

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
      notify('星驰签到失败', '没填 Access Token：去模块设置里填上浏览器 localStorage 里的 auth_token（和 refresh_token）。');
      return;
    }

    // 查签到状态
    let resp = await api(ctx, 'GET', '/user/checkin', accessToken);
    if (resp.status === 401 && refreshToken) {
      // access_token 过期，自动换一个再试一次；换失败就提示重新填 token
      try {
        const nt = await refreshAccessToken(ctx, refreshToken);
        accessToken = nt.access_token;
        if (nt.refresh_token) refreshToken = nt.refresh_token;
        ctx.storage.setJSON('xingchi_tokens', { access_token: accessToken, refresh_token: refreshToken });
        resp = await api(ctx, 'GET', '/user/checkin', accessToken);
      } catch (e) {
        notify('星驰签到失败', 'Token 已过期且无法刷新，请重新从浏览器复制 auth_token / refresh_token 填进模块设置。');
        return;
      }
    }
    if (resp.status === 401) {
      notify('星驰签到失败', 'Token 已过期且无法刷新，请重新从浏览器复制 auth_token / refresh_token 填进模块设置。');
      return;
    }
    if (resp.status !== 200) {
      const t = await resp.text().catch(() => '');
      notify('星驰签到失败', '查状态失败（HTTP ' + resp.status + '）' + (t ? '：' + t.slice(0, 120) : ''));
      return;
    }
    const st = await resp.json();
    if (!st) {
      notify('星驰签到失败', '查状态返回为空。');
      return;
    }
    if (st.enabled === false) {
      notify('星驰签到', '站里签到功能已关闭，今天不用签。');
      return;
    }
    const total = '累计签到 ' + (st.total_count != null ? st.total_count : '-') + ' 次，共领 ' + fmt(st.total_amount != null ? st.total_amount : 0) + ' 额度';
    if (st.claimed_today === true) {
      notify('星驰签到', '今日已签到。' + total);
      return;
    }

    // 没签就签
    let claim = await api(ctx, 'POST', '/user/checkin', accessToken);
    if (claim.status === 401 && refreshToken) {
      try {
        const nt = await refreshAccessToken(ctx, refreshToken);
        accessToken = nt.access_token;
        if (nt.refresh_token) refreshToken = nt.refresh_token;
        ctx.storage.setJSON('xingchi_tokens', { access_token: accessToken, refresh_token: refreshToken });
        claim = await api(ctx, 'POST', '/user/checkin', accessToken);
      } catch (e) {
        notify('星驰签到失败', 'Token 已过期且无法刷新，请重新从浏览器复制 auth_token / refresh_token 填进模块设置。');
        return;
      }
    }
    if (claim.status === 200) {
      const data = await claim.json();
      const got = data && data.amount != null ? fmt(data.amount) : (st.amount != null ? fmt(st.amount) : '');
      const s2 = (data && data.status) || st;
      notify('星驰签到成功', '今日 +' + got + ' 额度。累计签到 ' + (s2.total_count != null ? s2.total_count : '-') + ' 次，共领 ' + fmt(s2.total_amount != null ? s2.total_amount : 0) + ' 额度');
      return;
    }
    let errText = '';
    try {
      const ej = await claim.json();
      errText = (ej && (ej.message || ej.reason)) || '';
      if (ej && ej.reason === 'CHECKIN_ALREADY_CLAIMED') {
        notify('星驰签到', '今日已签到。' + total);
        return;
      }
    } catch (e) {
      errText = await claim.text().catch(() => '');
    }
    notify('星驰签到失败', '签到失败（HTTP ' + claim.status + '）' + (errText ? '：' + String(errText).slice(0, 120) : ''));
  } catch (e) {
    notify('星驰签到失败', '脚本出错：' + (e && e.message ? e.message : String(e)).slice(0, 200));
  }
}

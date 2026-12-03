// Kotomi 面板登录会话自动抓取（Egern 请求/响应脚本）
// 同一个文件挂两个入口：
//   http_request  匹配 ^https://embymb\.ichinosekotomi\.com/api/v1/ ：抓请求头里的 Cookie
//   http_response 匹配 ^https://embymb\.ichinosekotomi\.com/ ：抓响应头里的 Set-Cookie，
//                 服务端轮换会话时立刻合进已存的会话里（不用等下一次请求才带上）
// 只抓 twilight_session 这一个 Cookie，别的不碰，不抓密码。
// 抓到的会话存在 ctx.storage 的 kotomi_session 里，定时签到脚本直接用。
// 注意：要看到请求头/响应头，需要对 embymb.ichinosekotomi.com 开 MITM（模块里已配），且手机上已信任 Egern 证书。
// 会话只有 7 天固定有效期，过期后要重新打开一次面板重新抓取。

// 从响应头里取 Set-Cookie（可能是多个值）。
function setCookieValues(resp) {
  try {
    const h = resp && resp.headers;
    if (!h) return [];
    let vals = [];
    try {
      if (typeof h.getAll === 'function') vals = h.getAll('set-cookie') || [];
    } catch (e) { /* ignore */ }
    if (!vals || vals.length === 0) {
      try {
        const v = h['set-cookie'];
        if (Array.isArray(v)) vals = v;
        else if (typeof v === 'string' && v) vals = [v];
      } catch (e) { /* ignore */ }
    }
    if ((!vals || vals.length === 0) && typeof h.get === 'function') {
      try {
        const v = h.get('set-cookie');
        if (v) vals = [v];
      } catch (e) { /* ignore */ }
    }
    return vals || [];
  } catch (e) {
    return [];
  }
}

// 从 Cookie 字符串里取 twilight_session 的值。
function twilightFromCookie(cookie) {
  const m = String(cookie || '').match(/(?:^|;\s*)twilight_session=([^;]+)/i);
  if (!m) return '';
  let v = '';
  try { v = decodeURIComponent(m[1].trim()); } catch (e) { v = m[1].trim(); }
  return v ? v : '';
}

// 从 Set-Cookie 值列表里取 twilight_session 的值。
// 返回 undefined 表示没出现，null 表示被删除（Max-Age=0 或空值），字符串表示新值。
function twilightFromSetCookie(vals) {
  for (const sc of vals || []) {
    const s = String(sc);
    const semi = s.indexOf(';');
    const nv = (semi === -1 ? s : s.slice(0, semi)).trim();
    const eq = nv.indexOf('=');
    if (eq <= 0) continue;
    const name = nv.slice(0, eq).trim();
    if (name.toLowerCase() !== 'twilight_session') continue;
    const value = nv.slice(eq + 1).trim();
    if (value === '' || /(?:^|;\s*)Max-Age=0(?:;|$)/i.test(s)) return null;
    return value;
  }
  return undefined;
}

export default async function (ctx) {
  // 抓取开关：模块设置里的“自动抓取会话”，默认开；关掉就什么都不抓，原样放行
  const captureOn = String(ctx.env.CAPTURE_ENABLED || 'true').toLowerCase() !== 'false';
  if (!captureOn) return;

  let stored = {};
  try {
    stored = ctx.storage.getJSON('kotomi_session') || {};
  } catch (e) {
    stored = {};
  }
  let changed = false;

  // 响应分支：Set-Cookie 里有新的 twilight_session 就更新进已存的 Cookie 里（按名字覆盖）。
  if (ctx.response) {
    const tw = twilightFromSetCookie(setCookieValues(ctx.response));
    if (tw === null) {
      if (stored.cookie) {
        stored.cookie = '';
        changed = true;
      }
    } else if (tw && stored.cookie !== 'twilight_session=' + tw) {
      stored.cookie = 'twilight_session=' + tw;
      changed = true;
    }
  }

  // 请求分支：抓请求头里的 Cookie，只取其中的 twilight_session。
  if (ctx.request) {
    try {
      const cookie = ctx.request.headers.get('cookie');
      const tw = twilightFromCookie(cookie);
      if (tw && stored.cookie !== 'twilight_session=' + tw) {
        stored.cookie = 'twilight_session=' + tw;
        changed = true;
      }
    } catch (e) {
      // 读不到 Cookie，忽略
    }
  }

  if (changed && stored.cookie) {
    ctx.storage.setJSON('kotomi_session', stored);
    ctx.notify({ title: 'Kotomi 签到', body: '已自动抓取到 Kotomi 登录会话，之后每天自动签到。会话 7 天过期，过期后重新打开一次面板即可重新抓取。' });
  } else if (changed) {
    ctx.storage.setJSON('kotomi_session', stored);
  }
  // 不返回任何东西，原样放行
}

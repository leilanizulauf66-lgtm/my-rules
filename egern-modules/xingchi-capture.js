// 星驰 token 自动抓取（Egern 请求/响应脚本）
// 同一个文件挂三个入口：
//   http_request  匹配 ^https://xingchiapi\.com/api/v1/ ：抓请求头里的 Authorization: Bearer <access_token>
//   http_request  匹配 ^https://xingchiapi\.com/api/v1/auth/refresh（body_required）：
//                 抓刷新请求体里的 refresh_token（兜底——响应那路万一没触发，
//                 至少把正在用的 refresh_token 存下来）
//   http_response 匹配 ^https://xingchiapi\.com/api/v1/auth/(login|refresh)：抓响应 JSON 里的 access_token / refresh_token
// 抓到的 token 存在 ctx.storage 的 xingchi_tokens 里，定时签到脚本直接用，不用手动填。
// 注意：要看到请求头/响应体，需要对 xingchiapi.com 开 MITM（模块里已配），且手机上已信任 Egern 证书。

function loadTokens(ctx) {
  try {
    return ctx.storage.getJSON('xingchi_tokens') || {};
  } catch (e) {
    return {};
  }
}

export default async function (ctx) {
  // 抓取开关：模块设置里的“自动抓取 Token”，默认开；关掉就什么都不抓，原样放行
  const captureOn = String(ctx.env.CAPTURE_ENABLED || 'true').toLowerCase() !== 'false';
  if (!captureOn) return;

  const tokens = loadTokens(ctx);
  let changed = false;
  let responseSetAccess = false;
  let responseSetRefresh = false;

  // 响应分支：登录/刷新接口的响应体里有成对的 token（响应里的 token 总是最新的）。
  // 注意：原始响应包一层信封 {code: 0, data: {...}}，前端拦截器会解开，
  // 脚本直接读原始 body，必须自己解一层再取 token（2026-12-02 之前这里
  // 直接读 data.access_token，永远读不到，refresh_token 从没抓到过，
  // 导致 access_token 一过期就“无法刷新”）。
  if (ctx.response) {
    try {
      const body = await ctx.response.json();
      const data = (body && body.code === 0 && body.data) ? body.data : body;
      if (data && data.access_token && data.access_token !== tokens.access_token) {
        tokens.access_token = data.access_token;
        responseSetAccess = true;
        changed = true;
      }
      if (data && data.refresh_token && data.refresh_token !== tokens.refresh_token) {
        tokens.refresh_token = data.refresh_token;
        responseSetRefresh = true;
        changed = true;
      }
    } catch (e) {
      // 响应不是 JSON 或读不到，忽略
    }
  }

  // 请求分支：所有 API 请求都带 Bearer access_token。
  // 同一次调用里响应已给了更新的 token 时，不用请求头里的旧 token 覆盖它。
  if (ctx.request && !responseSetAccess) {
    try {
      const auth = ctx.request.headers.get('authorization');
      if (auth && auth.toLowerCase().startsWith('bearer ')) {
        const t = auth.slice(7).trim();
        if (t && t !== tokens.access_token) {
          tokens.access_token = t;
          changed = true;
        }
      }
    } catch (e) {
      // 读不到请求头，忽略
    }
  }

  // 刷新请求体分支：POST /auth/refresh 的请求体里有正在用的 refresh_token。
  // 响应抓取是拿新 token 的主路；请求体是兜底——响应那路万一没触发，
  // 至少把正在用的 refresh_token 存下来（服务端不强制单次用时它仍可用）。
  // 同一次调用里响应已给了新的 refresh_token 时，不用请求体里的旧 token 覆盖它。
  if (ctx.request && !responseSetRefresh) {
    try {
      const url = String(ctx.request.url || '');
      if (url.indexOf('/auth/refresh') !== -1) {
        let b = ctx.request.body;
        if (typeof b === 'string' && b) {
          try { b = JSON.parse(b); } catch (e) { b = null; }
        }
        if (b && b.refresh_token && b.refresh_token !== tokens.refresh_token) {
          tokens.refresh_token = b.refresh_token;
          changed = true;
        }
      }
    } catch (e) {
      // 读不到请求体，忽略
    }
  }

  if (changed) {
    ctx.storage.setJSON('xingchi_tokens', tokens);
    ctx.notify({ title: '星驰签到', body: '已自动抓取到星驰 token，之后每天 08:05 自动签到。' });
  }
  // 不返回任何东西，原样放行
}

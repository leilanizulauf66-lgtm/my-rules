// OmniAI 登录令牌自动抓取（Egern 请求脚本）
// 挂 http_request，匹配 ^https://sub\.omniai\.cc/api/ ：从请求头里抓 Authorization: Bearer <JWT>，
// 存进 ctx.storage 的 omn_session，签到脚本直接用。只抓这一个令牌，不碰密码。
// 需要对 sub.omniai.cc 开 MITM（模块里已配），且手机上已信任 Egern 证书。
// 令牌过期后，用 Egern 打开一次 OmniAI 站点（保持登录）就会自动重新抓取。

export default async function (ctx) {
  // 抓取开关：模块设置里的“自动抓取会话”，默认开；关掉就什么都不抓，原样放行
  const captureOn = String(ctx.env.CAPTURE_ENABLED || 'true').toLowerCase() !== 'false';
  if (!captureOn) return;
  if (!ctx.request) return;

  let auth = '';
  try {
    auth = ctx.request.headers.get('authorization') || '';
  } catch (e) {
    return;
  }
  const m = String(auth).match(/Bearer\s+([A-Za-z0-9._\-]+)/i);
  if (!m) return;
  const token = m[1];

  let stored = {};
  try {
    stored = ctx.storage.getJSON('omn_session') || {};
  } catch (e) {
    stored = {};
  }
  if (stored.token === token) return;
  stored.token = token;
  try {
    ctx.storage.setJSON('omn_session', stored);
    ctx.notify({ title: 'OmniAI 签到', body: '已自动抓取到 OmniAI 登录令牌，之后每天自动签到。令牌过期后重新打开一次站点即可重新抓取。' });
  } catch (e) { /* ignore */ }
  // 不返回任何东西，原样放行
}

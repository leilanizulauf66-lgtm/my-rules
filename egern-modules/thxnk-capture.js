// thxnk.cc 登录会话自动抓取（Egern 请求脚本）
// 匹配 ^https://thxnk\.cc/api/v1/ ：抓请求头里的 Cookie（登录会话，含 next_csrf）
// 和 X-CSRF-Token（POST 请求带的 CSRF token），存进 ctx.storage 的 thxnk_session 里，
// 定时签到脚本直接用，不用手动填。
// 注意：要看到请求头，需要对 thxnk.cc 开 MITM（模块里已配），且手机上已信任 Egern 证书。
// 只抓 thxnk.cc 这一个站，别的不碰。

export default async function (ctx) {
  // 抓取开关：模块设置里的“自动抓取会话”，默认开；关掉就什么都不抓，原样放行
  const captureOn = String(ctx.env.CAPTURE_ENABLED || 'true').toLowerCase() !== 'false';
  if (!captureOn) return;
  if (!ctx.request) return;

  let stored = {};
  try {
    stored = ctx.storage.getJSON('thxnk_session') || {};
  } catch (e) {
    stored = {};
  }
  let changed = false;

  try {
    const cookie = ctx.request.headers.get('cookie');
    if (cookie && cookie !== stored.cookie) {
      stored.cookie = cookie;
      changed = true;
    }
  } catch (e) {
    // 读不到 Cookie，忽略
  }

  try {
    const csrf = ctx.request.headers.get('x-csrf-token');
    if (csrf && csrf !== stored.csrf) {
      stored.csrf = csrf;
      changed = true;
    }
  } catch (e) {
    // 读不到 CSRF token，忽略
  }

  if (changed) {
    ctx.storage.setJSON('thxnk_session', stored);
    ctx.notify({ title: 'thxnk 签到', body: '已自动抓取到 thxnk 登录会话，之后每天 08:05 自动签到。' });
  }
  // 不返回任何东西，原样放行
}

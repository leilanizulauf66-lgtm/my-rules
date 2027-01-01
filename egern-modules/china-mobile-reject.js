// Egern native request script: return empty text / transparent GIF bytes.
export default async function (ctx) {
  const name = ctx.script?.name || '';
  if (/chinaMobile-2$/.test(name)) {
    return ctx.respond({
      status: 200,
      headers: { 'Content-Type': 'image/gif' },
      body: new Uint8Array([
        71,73,70,56,57,97,1,0,1,0,128,0,0,
        0,0,0,255,255,255,33,249,4,1,0,0,0,0,
        44,0,0,0,0,1,0,1,0,0,2,1,68,0,59
      ])
    });
  }
  if (/chinaMobile-3$/.test(name)) {
    return ctx.respond({ status: 200, headers: { 'Content-Type': 'text/plain' }, body: '' });
  }
  if (/chinaMobile-4$/.test(name)) return ctx.abort();
  return;
}

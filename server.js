// 에이전트 테스터 Drive 폴더 연동 웹 화면 서버 (의존성 없음, Node 18+)
// - 127.0.0.1 에서만 열림
// - OAuth(데스크톱 클라이언트 + PKCE, 루프백 리디렉션)로 사용자 본인 계정에 연결
// - 지정한 루트 폴더와 그 하위에서만 동작 (영구 삭제·공유 변경 기능 없음)
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = '1eaZtbarT3jzlWwGsMOWoTDyPGTueiGBA';   // 에이전트 테스터 폴더
const PORT = 3000;
const HOST = '127.0.0.1';
const SCOPE = 'https://www.googleapis.com/auth/drive';
const REDIRECT = `http://${HOST}:${PORT}/oauth/callback`;
const MAX_UPLOAD = 100 * 1024 * 1024;

const cred = require('../.auth/oauth-client.json').installed;
const TOKEN_FILE = path.join(__dirname, '..', '.auth', 'token.json');
let tokens = null;
try { tokens = JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf8')); } catch {}
let pending = null; // { state, verifier }

const b64url = b => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const send = (res, code, body, type = 'application/json; charset=utf-8') => {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
};

async function tokenRequest(params) {
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: cred.client_id, client_secret: cred.client_secret, ...params }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error_description || j.error || '토큰 요청 실패');
  return j;
}
function saveTokens(t) {
  tokens = { ...(tokens || {}), ...t, expiry_date: Date.now() + (t.expires_in || 3600) * 1000 };
  fs.mkdirSync(path.dirname(TOKEN_FILE), { recursive: true });
  fs.writeFileSync(TOKEN_FILE, JSON.stringify(tokens, null, 2));
}
async function accessToken() {
  if (!tokens) throw Object.assign(new Error('로그인이 필요합니다'), { status: 401 });
  if (tokens.expiry_date > Date.now() + 60000) return tokens.access_token;
  if (!tokens.refresh_token) throw Object.assign(new Error('다시 로그인해 주세요'), { status: 401 });
  try { saveTokens(await tokenRequest({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token })); }
  catch (e) { tokens = null; try { fs.unlinkSync(TOKEN_FILE); } catch {} throw Object.assign(new Error('로그인이 만료되었습니다'), { status: 401 }); }
  return tokens.access_token;
}
async function gapi(url, opt = {}) {
  const r = await fetch(url, { ...opt, headers: { Authorization: `Bearer ${await accessToken()}`, ...(opt.headers || {}) } });
  if (!r.ok) {
    let msg = r.statusText; try { msg = (await r.json()).error.message; } catch {}
    throw Object.assign(new Error(msg), { status: r.status });
  }
  return r.status === 204 ? null : r.json();
}
const D = 'https://www.googleapis.com/drive/v3';

// 루트 폴더 하위인지 확인 (그 외 폴더는 거부)
const okCache = new Set([ROOT]);
async function assertInRoot(id) {
  if (!/^[\w-]{10,}$/.test(id || '')) throw Object.assign(new Error('잘못된 폴더입니다'), { status: 400 });
  if (okCache.has(id)) return;
  let cur = id;
  for (let i = 0; i < 25; i++) {
    const f = await gapi(`${D}/files/${cur}?fields=parents&supportsAllDrives=true`);
    const p = (f.parents || [])[0];
    if (!p) break;
    if (p === ROOT || okCache.has(p)) { okCache.add(id); return; }
    cur = p;
  }
  throw Object.assign(new Error('이 폴더는 접근할 수 없습니다'), { status: 403 });
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', c => { n += c.length; if (n > limit) { reject(Object.assign(new Error('파일이 너무 큽니다 (최대 100MB)'), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, `http://${HOST}:${PORT}`);
    // 호스트 검증 (DNS 리바인딩 방지)
    const host = req.headers.host;
    if (host !== `${HOST}:${PORT}` && host !== `localhost:${PORT}`) return send(res, 403, { error: 'forbidden' });

    if (u.pathname === '/' || u.pathname === '/index.html')
      return send(res, 200, fs.readFileSync(path.join(__dirname, 'docs', 'index.html')), 'text/html; charset=utf-8');

    // OAuth
    if (u.pathname === '/auth/login') {
      const verifier = b64url(crypto.randomBytes(32));
      pending = { state: b64url(crypto.randomBytes(16)), verifier };
      const q = new URLSearchParams({
        client_id: cred.client_id, redirect_uri: REDIRECT, response_type: 'code', scope: SCOPE,
        access_type: 'offline', prompt: 'consent', state: pending.state,
        code_challenge: b64url(crypto.createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256',
      });
      res.writeHead(302, { Location: `https://accounts.google.com/o/oauth2/v2/auth?${q}` }); return res.end();
    }
    if (u.pathname === '/oauth/callback') {
      const ok = pending && u.searchParams.get('state') === pending.state && u.searchParams.get('code');
      if (!ok) { res.writeHead(302, { Location: '/?login=failed' }); return res.end(); }
      const v = pending.verifier; pending = null;
      try { saveTokens(await tokenRequest({ grant_type: 'authorization_code', code: u.searchParams.get('code'), redirect_uri: REDIRECT, code_verifier: v })); }
      catch { res.writeHead(302, { Location: '/?login=failed' }); return res.end(); }
      res.writeHead(302, { Location: '/' }); return res.end();
    }

    // API (사용자 화면에서만 호출: 커스텀 헤더 필요)
    if (u.pathname.startsWith('/api/') || u.pathname === '/auth/logout') {
      if (req.headers['x-requested-with'] !== 'agent-tester') return send(res, 403, { error: 'forbidden' });

      if (u.pathname === '/auth/logout' && req.method === 'POST') {
        if (tokens && tokens.access_token) fetch('https://oauth2.googleapis.com/revoke', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: tokens.access_token }) }).catch(() => {});
        tokens = null; try { fs.unlinkSync(TOKEN_FILE); } catch {}
        return send(res, 200, { ok: true });
      }
      if (u.pathname === '/api/status') {
        if (!tokens) return send(res, 200, { authed: false, rootId: ROOT });
        try {
          const a = await gapi(`${D}/about?fields=user(displayName,emailAddress)`);
          return send(res, 200, { authed: true, user: a.user, rootId: ROOT });
        } catch (e) { return send(res, 200, { authed: false, rootId: ROOT }); }
      }
      if (u.pathname === '/api/path') {
        const id = u.searchParams.get('id') || ROOT; await assertInRoot(id);
        const trail = []; let cur = id;
        for (let i = 0; i < 25; i++) {
          const f = await gapi(`${D}/files/${cur}?fields=id,name,parents&supportsAllDrives=true`);
          trail.unshift({ id: f.id, name: f.name });
          if (f.id === ROOT) break; cur = (f.parents || [])[0]; if (!cur) break;
        }
        return send(res, 200, { trail });
      }
      if (u.pathname === '/api/files') {
        const id = u.searchParams.get('folder') || ROOT; await assertInRoot(id);
        const term = (u.searchParams.get('q') || '').replace(/[\\']/g, ' ').slice(0, 80);
        let q = `'${id}' in parents and trashed=false`; if (term) q += ` and name contains '${term}'`;
        const j = await gapi(`${D}/files?` + new URLSearchParams({
          q, pageSize: '200', orderBy: 'folder,name', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true',
          fields: 'files(id,name,mimeType,size,modifiedTime,webViewLink)',
        }));
        return send(res, 200, j);
      }
      if (u.pathname === '/api/folder' && req.method === 'POST') {
        const b = JSON.parse((await readBody(req, 10000)).toString() || '{}');
        const name = String(b.name || '').trim().slice(0, 200); if (!name) return send(res, 400, { error: '폴더 이름을 입력해 주세요' });
        await assertInRoot(b.parent || ROOT);
        const j = await gapi(`${D}/files?supportsAllDrives=true&fields=id,name`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, mimeType: 'application/vnd.google-apps.folder', parents: [b.parent || ROOT] }) });
        return send(res, 200, j);
      }
      if (u.pathname === '/api/upload' && req.method === 'POST') {
        const parent = u.searchParams.get('parent') || ROOT; await assertInRoot(parent);
        const name = (u.searchParams.get('name') || '').slice(0, 200); if (!name) return send(res, 400, { error: '파일 이름이 없습니다' });
        const mime = (req.headers['content-type'] || 'application/octet-stream').split(';')[0];
        const buf = await readBody(req, MAX_UPLOAD);
        const bd = 'b' + crypto.randomBytes(8).toString('hex');
        const body = Buffer.concat([
          Buffer.from(`--${bd}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name, parents: [parent] })}\r\n--${bd}\r\nContent-Type: ${mime}\r\n\r\n`),
          buf, Buffer.from(`\r\n--${bd}--`)]);
        const j = await gapi('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,name', { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${bd}` }, body });
        return send(res, 200, j);
      }
      if (u.pathname === '/api/trash' && req.method === 'POST') {
        const b = JSON.parse((await readBody(req, 10000)).toString() || '{}');
        if (b.id === ROOT) return send(res, 400, { error: '루트 폴더는 지울 수 없습니다' });
        const f = await gapi(`${D}/files/${encodeURIComponent(b.id)}?fields=parents&supportsAllDrives=true`);
        await assertInRoot((f.parents || [])[0]);   // 루트 하위 항목만 허용
        await gapi(`${D}/files/${encodeURIComponent(b.id)}?supportsAllDrives=true`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }) });
        return send(res, 200, { ok: true });   // 휴지통으로 이동 (복구 가능)
      }
      return send(res, 404, { error: 'not found' });
    }
    return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
  } catch (e) {
    send(res, e.status || 500, { error: e.message || '오류가 발생했습니다' });
  }
});
server.listen(PORT, HOST, () => console.log(`에이전트 테스터 화면: http://${HOST}:${PORT}`));

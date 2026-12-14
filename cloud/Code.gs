/**
 * ระบบจัดหน้าหนังสือราชการ — ที่เก็บเอกสารบน cloud (R-105)
 * Google Apps Script Web App + Google Sheet
 * ติดตั้ง: ดู cloud/README.md (โปรเจกต์ Apps Script แบบแยก — setup() สร้าง Google Sheet ให้เอง)
 *   - ชีต users : ผู้ใช้ (รหัสผ่านเก็บเป็นค่าแฮช SHA-256 + salt ไม่เก็บรหัสผ่านจริง)
 *   - ชีต docs  : เอกสารของแต่ละคน (ข้อมูลฟอร์ม JSON แบ่งเก็บหลายช่องถ้ายาว)
 *   - ชีต sess  : การเข้าสู่ระบบ (token หมดอายุ 30 วัน)
 *   - ชีต log   : บันทึกการทำงาน (สมัคร อนุมัติ รีเซ็ตรหัส แก้สิทธิ์ ลบผู้ใช้ ฯลฯ)
 * หน้าเว็บไม่เคยได้รับรายชื่อผู้ใช้ทั้งหมด — ผู้ดูแลค้นหาทีละชื่อ (ได้ไม่เกิน 20 รายการ)
 */
var SESSION_DAYS = 30, MAX_FAIL = 5, LOCK_MIN = 10, CHUNK = 45000, NCHUNK = 8;
var HDR = {
  users: ['user', 'name', 'salt', 'hash', 'role', 'active', 'created', 'lastLogin', 'note', 'prefix', 'first', 'last', 'pos', 'org', 'tel', 'email', 'mustChange', 'resetReq'],  // user = อีเมล (R-112; บัญชีเดิมอาจเป็นชื่ออื่น)  // mustChange=1 ต้องเปลี่ยนรหัส  resetReq=เวลาขอรีเซ็ตรหัส  // active: 1=ใช้งาน 0=ปิด p=รออนุมัติ
  docs:  ['id', 'user', 'type', 'title', 'status', 'updated', 'created'].concat(chunkCols()),
  sess:  ['token', 'user', 'expires'],
  log:   ['time', 'by', 'action', 'target', 'detail']   // R-116 บันทึกการทำงานของผู้ดูแล/ระบบ
};
function chunkCols() { var a = []; for (var i = 1; i <= NCHUNK; i++) a.push('data' + i); return a; }

/** เรียกครั้งเดียวหลังวางโค้ด: สร้างชีต + ผู้ดูแลคนแรก (ชื่อผู้ใช้ admin) */
function setup() {
  var P = PropertiesService.getScriptProperties();
  if (!P.getProperty('SHEET_ID')) {
    var nss = SpreadsheetApp.create('letter-cloud (ระบบจัดหน้าหนังสือราชการ)');
    P.setProperty('SHEET_ID', nss.getId());
    Logger.log('สร้าง Google Sheet: ' + nss.getUrl());
  }
  Object.keys(HDR).forEach(sh);
  var pw = Utilities.getUuid().slice(0, 10);
  if (!findUser('admin')) {
    addUser_('admin', 'ผู้ดูแลระบบ', pw, 'admin');
    Logger.log('สร้างผู้ดูแลระบบแล้ว  ชื่อผู้ใช้: admin   รหัสผ่านชั่วคราว: ' + pw + '   (เข้าสู่ระบบแล้วเปลี่ยนรหัสผ่านทันที)');
  } else Logger.log('มีผู้ใช้ admin อยู่แล้ว');
}

function doGet() { return out({ ok: true, app: 'thdoc-cloud' }); }

var READ_OPS = ['me', 'list', 'get', 'ufind', 'upending', 'ustats', 'ulog'];
function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    var q = JSON.parse(e.postData.contents || '{}');
    // อ่านอย่างเดียวไม่ต้องรอคิว — ล็อกเฉพาะคำสั่งที่เขียนข้อมูล (กันข้อความ "หมดเวลาการล็อก")
    if (READ_OPS.indexOf(q.op) < 0 && !lock.tryLock(30000)) return out({ ok: false, err: 'ระบบกำลังทำงานอื่นอยู่ กรุณาลองใหม่อีกครั้ง' });
    return out(route(q));
  } catch (err) {
    return out({ ok: false, err: String(err && err.message || err) });
  } finally { try { lock.releaseLock(); } catch (x) {} }
}

function route(q) {
  switch (q.op) {
    case 'login': return login(q);
    case 'logout': return logout(q);
    case 'register': return register(q);
    case 'forgot': return forgot(q);
  }
  var me = auth(q.t);
  if (!me) return { ok: false, err: 'auth' };
  switch (q.op) {
    case 'me': return myInfo(me);
    case 'chpw': return chpw(me, q);
  }
  if (me.mustChange) return { ok: false, err: 'mustchange' };   // R-116 รหัสชั่วคราวต้องเปลี่ยนก่อนใช้งาน
  switch (q.op) {
    case 'profset': return profset(me, q);
    case 'list': return listDocs(me, q);
    case 'get': return getDoc(me, q);
    case 'save': return saveDoc(me, q);
    case 'del': return delDoc(me, q);
  }
  if (me.role !== 'admin') return { ok: false, err: 'ไม่มีสิทธิ์' };
  switch (q.op) {
    case 'ufind': return ufind(q);
    case 'uadd': q._by = me.user; return uadd(q);
    case 'uset': return uset(me, q);
    case 'upending': return upending();
    case 'uapprove': return uapprove(me, q);
    case 'ureset': return ureset(me, q);
    case 'uunlock': return uunlock(me, q);
    case 'udel': return udel(me, q);
    case 'ustats': return ustats();
    case 'ulog': return ulog();
  }
  return { ok: false, err: 'คำสั่งไม่ถูกต้อง' };
}

/* ---------- ผู้ใช้ / เข้าสู่ระบบ ---------- */
function login(q) {
  var u = norm(q.u), c = CacheService.getScriptCache(), k = 'fail_' + u;
  var fails = +(c.get(k) || 0);
  if (fails >= MAX_FAIL) return { ok: false, err: 'ใส่รหัสผิดหลายครั้ง บัญชีถูกล็อกชั่วคราว ' + LOCK_MIN + ' นาที (หรือให้ผู้ดูแลปลดล็อก)' };
  var r = findLogin(u), good = r && hash(r.v.salt, q.p || '') === r.v.hash;
  if (good && String(r.v.active) === 'p') return { ok: false, err: 'บัญชีนี้รอผู้ดูแลระบบอนุมัติ' };
  if (good && String(r.v.active) === '0') return { ok: false, err: 'บัญชีนี้ถูกปิดใช้งาน กรุณาติดต่อผู้ดูแลระบบ' };
  if (!good) {
    c.put(k, String(fails + 1), LOCK_MIN * 60);
    var left = MAX_FAIL - fails - 1;
    return { ok: false, err: 'อีเมลหรือรหัสผ่านไม่ถูกต้อง' + (left > 0 ? ' (ใส่ผิดได้อีก ' + left + ' ครั้งก่อนถูกล็อก)' : ' — บัญชีถูกล็อกชั่วคราว ' + LOCK_MIN + ' นาที') };
  }
  c.remove(k);
  var t = Utilities.getUuid() + Utilities.getUuid().replace(/-/g, '');
  sh('sess').appendRow([t, r.v.user, String(Date.now() + SESSION_DAYS * 864e5)]);
  setCell('users', r.row, 'lastLogin', String(Date.now()));
  cleanSess();
  return { ok: true, t: t, user: r.v.user, name: r.v.name, role: r.v.role, mustChange: String(r.v.mustChange) === '1' };
}
function logout(q) {
  var s = sh('sess'), v = s.getDataRange().getValues();
  for (var i = v.length - 1; i >= 1; i--) if (v[i][0] === q.t) s.deleteRow(i + 1);
  return { ok: true };
}
function auth(t) {
  if (!t) return null;
  var c = CacheService.getScriptCache(), hit = c.get('s_' + t);
  var user = hit;
  if (!user) {
    var v = sh('sess').getDataRange().getValues();
    for (var i = 1; i < v.length; i++) if (v[i][0] === t && +v[i][2] > Date.now()) { user = v[i][1]; break; }
    if (!user) return null;
    c.put('s_' + t, user, 600);
  }
  var r = findUser(user);
  if (!r || String(r.v.active) !== '1') { c.remove('s_' + t); return null; }
  return { user: user, name: r.v.name, role: r.v.role, mustChange: String(r.v.mustChange) === '1', row: r.row, v: r.v };
}
function cleanSess() {
  var s = sh('sess'), v = s.getDataRange().getValues(), now = Date.now();
  for (var i = v.length - 1; i >= 1; i--) if (+v[i][2] < now) s.deleteRow(i + 1);
}
function chpw(me, q) {
  var r = findUser(me.user);
  if (hash(r.v.salt, q.old || '') !== r.v.hash) return { ok: false, err: 'รหัสผ่านเดิมไม่ถูกต้อง' };
  if (String(q.pw || '').length < 6) return { ok: false, err: 'รหัสผ่านใหม่ต้องมีอย่างน้อย 6 ตัว' };
  if (q.pw === q.old) return { ok: false, err: 'รหัสผ่านใหม่ต้องไม่ซ้ำกับรหัสเดิม' };
  setPw(r.row, q.pw); setCell('users', r.row, 'mustChange', '');
  logA(me.user, 'เปลี่ยนรหัสผ่านตัวเอง', me.user, '');
  return { ok: true };
}
function ufind(q) {   // ค้นหา (ไม่ส่งรายชื่อทั้งหมด ได้ไม่เกิน 20) + กรองสถานะ
  var s = norm(q.q), f = q.f || 'all', v = sh('users').getDataRange().getValues(), out = [], dc = docCount();
  if (s.length < 1) return { ok: true, users: [] };
  for (var i = 1; i < v.length && out.length < 20; i++) {
    if (String(v[i][0]).toLowerCase().indexOf(s) < 0 && String(v[i][1]).toLowerCase().indexOf(s) < 0 && String(v[i][15]).toLowerCase().indexOf(s) < 0) continue;
    var u = info(v[i], dc);
    if (f === 'active' && !u.active || f === 'off' && (u.active || u.pending) || f === 'pending' && !u.pending || f === 'admin' && u.role !== 'admin') continue;
    out.push(u);
  }
  return { ok: true, users: out };
}
function uadd(q) {
  var u = norm(q.u);
  var e = checkProfile(u, q); if (e) return { ok: false, err: e };
  if (findLogin(u)) return { ok: false, err: 'มีอีเมลนี้ในระบบแล้ว' };
  addUser_(u, fullName(q), q.pw, q.role === 'admin' ? 'admin' : 'user', '1', profile(q));
  logA(q._by, 'เพิ่มผู้ใช้', u, q.role === 'admin' ? 'ผู้ดูแล' : 'ผู้ใช้');
  return { ok: true };
}
function uset(me, q) {
  var r = findUser(norm(q.u));
  if (!r) return { ok: false, err: 'ไม่พบผู้ใช้' };
  var self = r.v.user === me.user, isAdm = r.v.role === 'admin' && String(r.v.active) === '1';
  if (self && (q.active === false || q.role === 'user')) return { ok: false, err: 'ห้ามปิดหรือลดสิทธิ์บัญชีของตัวเอง' };
  if (isAdm && (q.active === false || q.role === 'user') && adminCount() <= 1) return { ok: false, err: 'ต้องมีผู้ดูแลที่ใช้งานได้อย่างน้อย 1 คน' };
  var did = [];
  if (q.prof) { var e = checkEdit(q.prof); if (e) return { ok: false, err: e }; setProfile(r.row, q.prof); did.push('แก้ข้อมูล'); }
  if (q.role) { setCell('users', r.row, 'role', q.role === 'admin' ? 'admin' : 'user'); did.push(q.role === 'admin' ? 'ตั้งเป็นผู้ดูแล' : 'ตั้งเป็นผู้ใช้'); }
  if (q.active != null) { setCell('users', r.row, 'active', q.active ? '1' : '0'); did.push(q.active ? 'เปิดใช้งาน' : 'ปิดใช้งาน'); if (!q.active) killSess(r.v.user); }
  logA(me.user, did.join(', ') || 'แก้ไข', r.v.user, '');
  return { ok: true };
}
/* ---------- R-116 จัดการผู้ใช้ (ผู้ดูแล) ---------- */
function ureset(me, q) {
  var r = findUser(norm(q.u)); if (!r) return { ok: false, err: 'ไม่พบผู้ใช้' };
  if (String(q.pw || '').length < 6) return { ok: false, err: 'รหัสผ่านต้องมีอย่างน้อย 6 ตัว' };   // R-117 ผู้ดูแลตั้งรหัสใหม่ให้ตามที่พิมพ์ ไม่บังคับเปลี่ยน
  setPw(r.row, q.pw); setCell('users', r.row, 'mustChange', ''); setCell('users', r.row, 'resetReq', '');
  clearFail(r.v);
  logA(me.user, 'ตั้งรหัสผ่านใหม่', r.v.user, '');
  return { ok: true };
}
function uunlock(me, q) { var r = findUser(norm(q.u)); if (!r) return { ok: false, err: 'ไม่พบผู้ใช้' }; clearFail(r.v); logA(me.user, 'ปลดล็อก', r.v.user, ''); return { ok: true }; }
function udel(me, q) {
  var r = findUser(norm(q.u)); if (!r) return { ok: false, err: 'ไม่พบผู้ใช้' };
  if (r.v.user === me.user) return { ok: false, err: 'ห้ามลบบัญชีของตัวเอง' };
  if (r.v.role === 'admin' && String(r.v.active) === '1' && adminCount() <= 1) return { ok: false, err: 'ต้องมีผู้ดูแลที่ใช้งานได้อย่างน้อย 1 คน' };
  var n = docCount()[r.v.user] || 0;
  if (n && !q.withDocs) return { ok: false, err: 'ผู้ใช้นี้มีงานบน cloud ' + n + ' รายการ — ยืนยันลบพร้อมงาน หรือใช้ "ปิดใช้งาน" แทน', docs: n };
  if (n) { var d = sh('docs'), v = d.getDataRange().getValues(); for (var i = v.length - 1; i >= 1; i--) if (v[i][1] === r.v.user) d.deleteRow(i + 1); }
  killSess(r.v.user); sh('users').deleteRow(r.row);
  logA(me.user, 'ลบผู้ใช้', r.v.user, n ? 'ลบงาน ' + n + ' รายการ' : '');
  return { ok: true };
}
function ustats() {
  var v = sh('users').getDataRange().getValues(), o = { total: 0, active: 0, off: 0, pending: 0, admin: 0, resets: 0, docs: Math.max(0, sh('docs').getDataRange().getValues().length - 1) };
  for (var i = 1; i < v.length; i++) { var a = String(v[i][5]); o.total++; if (a === '1') o.active++; else if (a === 'p') o.pending++; else o.off++; if (v[i][4] === 'admin' && a === '1') o.admin++; if (v[i][17]) o.resets++; }
  return { ok: true, stats: o };
}
function ulog() { var v = sh('log').getDataRange().getValues(), out = []; for (var i = v.length - 1; i >= 1 && out.length < 100; i--) out.push({ time: +v[i][0], by: v[i][1], action: v[i][2], target: v[i][3], detail: v[i][4] }); return { ok: true, log: out }; }
function logA(by, action, target, detail) { try { sh('log').appendRow([String(Date.now()), by || '', action, target || '', detail || '']); } catch (e) {} }
function adminCount() { var v = sh('users').getDataRange().getValues(), n = 0; for (var i = 1; i < v.length; i++) if (v[i][4] === 'admin' && String(v[i][5]) === '1') n++; return n; }
function docCount() { var v = sh('docs').getDataRange().getValues(), m = {}; for (var i = 1; i < v.length; i++) m[v[i][1]] = (m[v[i][1]] || 0) + 1; return m; }
function clearFail(v) { CacheService.getScriptCache().removeAll(['fail_' + String(v.user).toLowerCase(), 'fail_' + String(v.email || '').toLowerCase()]); }
function isLocked(v) { var c = CacheService.getScriptCache(); return +(c.get('fail_' + String(v.user).toLowerCase()) || 0) >= MAX_FAIL || (v.email && +(c.get('fail_' + String(v.email).toLowerCase()) || 0) >= MAX_FAIL); }
function killSess(u) { var s = sh('sess'), v = s.getDataRange().getValues(), c = CacheService.getScriptCache(); for (var i = v.length - 1; i >= 1; i--) if (v[i][1] === u) { c.remove('s_' + v[i][0]); s.deleteRow(i + 1); } }
function checkEdit(p) { p = profile(p); if (!p.prefix) return 'เลือกคำนำหน้า'; if (!p.first || !p.last) return 'กรอกชื่อและนามสกุล'; if (!p.pos) return 'กรอกตำแหน่ง'; if (!p.org) return 'กรอกหน่วยงาน/สังกัด'; if (p.tel.length < 9) return 'กรอกเบอร์โทรศัพท์ให้ถูกต้อง'; return ''; }
function setProfile(row, q) { var p = profile(q); ['prefix', 'first', 'last', 'pos', 'org', 'tel'].forEach(function (k) { setCell('users', row, k, p[k]); }); setCell('users', row, 'name', (p.prefix + p.first + ' ' + p.last).trim()); }
function myInfo(me) { var i = info(obj2arr(me.v)); return { ok: true, user: me.user, name: me.name, role: me.role, mustChange: me.mustChange, prof: i }; }
function obj2arr(o) { return HDR.users.map(function (k) { return o[k]; }); }
function profset(me, q) { var e = checkEdit(q); if (e) return { ok: false, err: e }; setProfile(me.row, q); var r = findUser(me.user); logA(me.user, 'แก้ข้อมูลตัวเอง', me.user, ''); return { ok: true, name: r.v.name }; }
/* ลืมรหัสผ่าน: ส่งคำขอถึงผู้ดูแล (ตอบเหมือนกันทุกกรณี ไม่บอกว่ามีอีเมลนี้หรือไม่) */
function forgot(q) {
  var u = norm(q.u), c = CacheService.getScriptCache();
  if (!u || c.get('forgot_' + u)) return { ok: true };
  c.put('forgot_' + u, '1', 3600);
  var r = findLogin(u);
  if (r && String(r.v.active) === '1') { setCell('users', r.row, 'resetReq', String(Date.now())); logA(r.v.user, 'ขอรีเซ็ตรหัสผ่าน', r.v.user, ''); }
  return { ok: true };
}
function addUser_(u, name, pw, role, active, p) {
  var salt = Utilities.getUuid(); p = p || {};
  sh('users').appendRow([u, name, salt, hash(salt, pw), role, active || '1', String(Date.now()), '', '', p.prefix || '', p.first || '', p.last || '', p.pos || '', p.org || '', p.tel || '', p.email || '', '', '']);
}
/* ---------- ข้อมูลผู้ใช้ (R-112): ชื่อผู้ใช้ = อีเมล ---------- */
function validEmail(e) { return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) && e.length <= 100; }
function clean(x, n) { return String(x || '').replace(/\s+/g, ' ').trim().slice(0, n || 100); }
function profile(q) { return { prefix: clean(q.prefix, 30), first: clean(q.first, 60), last: clean(q.last, 60), pos: clean(q.pos), org: clean(q.org, 150), tel: String(q.tel || '').replace(/\D/g, '').slice(0, 10), email: norm(q.u) }; }  // อีเมล = ชื่อผู้ใช้
function fullName(q) { var p = profile(q); return (p.prefix + p.first + ' ' + p.last).trim(); }
function checkProfile(u, q) {
  if (!validEmail(u)) return 'อีเมลไม่ถูกต้อง';
  var e = checkEdit(q); if (e) return e;
  if (String(q.pw || '').length < 6) return 'รหัสผ่านต้องมีอย่างน้อย 6 ตัว';
  return '';
}
function info(r, dc) {
  return { locked: isLocked({ user: r[0], email: r[15] }), mustChange: String(r[16]) === '1', resetReq: +r[17] || 0, docs: dc ? (dc[r[0]] || 0) : undefined, user: r[0], name: r[1], role: r[4], active: String(r[5]) === '1', pending: String(r[5]) === 'p', created: +r[6] || 0, lastLogin: +r[7] || 0,
    prefix: r[9] || '', first: r[10] || '', last: r[11] || '', pos: r[12] || '', org: r[13] || '', tel: r[14] || '', email: r[15] || '' };
}
/* ---------- สมัครใช้งาน (รอผู้ดูแลอนุมัติ) ---------- */
function register(q) {
  var u = norm(q.u), c = CacheService.getScriptCache(), n = +(c.get('reg_count') || 0);
  if (n >= 30) return { ok: false, err: 'มีผู้สมัครจำนวนมาก กรุณาลองใหม่ภายหลัง' };
  var e = checkProfile(u, q); if (e) return { ok: false, err: e };
  if (findLogin(u)) return { ok: false, err: 'อีเมลนี้สมัครไว้แล้ว' };
  var v = sh('users').getDataRange().getValues(), pend = 0;
  for (var i = 1; i < v.length; i++) if (String(v[i][5]) === 'p') pend++;
  if (pend >= 50) return { ok: false, err: 'มีคำขอรออนุมัติจำนวนมาก กรุณาติดต่อผู้ดูแลระบบ' };
  addUser_(u, fullName(q), q.pw, 'user', 'p', profile(q));
  c.put('reg_count', String(n + 1), 3600);
  logA(u, 'สมัครใช้งาน', u, 'รออนุมัติ');
  return { ok: true };
}
function upending() {
  var v = sh('users').getDataRange().getValues(), out = [], rs = [];
  for (var i = 1; i < v.length; i++) { if (String(v[i][5]) === 'p') out.push(info(v[i])); else if (v[i][17]) rs.push(info(v[i])); }
  return { ok: true, users: out, resets: rs };
}
function uapprove(me, q) {
  var r = findUser(norm(q.u));
  if (!r || String(r.v.active) !== 'p') return { ok: false, err: 'ไม่พบคำขอนี้' };
  if (q.ok) { setCell('users', r.row, 'active', '1'); if (q.role === 'admin') setCell('users', r.row, 'role', 'admin'); } else sh('users').deleteRow(r.row);
  logA(me.user, q.ok ? 'อนุมัติสมัคร' : 'ไม่อนุมัติสมัคร', r.v.user, q.ok && q.role === 'admin' ? 'เป็นผู้ดูแล' : '');
  return { ok: true };
}
function setPw(row, pw) { var salt = Utilities.getUuid(); setCell('users', row, 'salt', salt); setCell('users', row, 'hash', hash(salt, pw)); }
function findLogin(u) {   // เข้าสู่ระบบด้วยอีเมล (บัญชีเดิมที่ใช้ชื่อผู้ใช้อื่นยังเข้าได้)
  u = norm(u); if (!u) return null;
  var r = findUser(u); if (r) return r;
  var v = sh('users').getDataRange().getValues();
  for (var i = 1; i < v.length; i++) if (String(v[i][15]).toLowerCase() === u) return { row: i + 1, v: obj(HDR.users, v[i]) };
  return null;
}
function findUser(u) {
  u = norm(u); if (!u) return null;
  var v = sh('users').getDataRange().getValues();
  for (var i = 1; i < v.length; i++) if (String(v[i][0]).toLowerCase() === u) return { row: i + 1, v: obj(HDR.users, v[i]) };
  return null;
}

/* ---------- เอกสาร (เห็นเฉพาะของตัวเอง) ---------- */
function listDocs(me, q) {
  var all = !!(q && q.all) && me.role === 'admin';   // R-111 ผู้ดูแลดูงานของทุกคนได้ ผู้ใช้ทั่วไปเห็นเฉพาะของตัวเอง
  var v = sh('docs').getDataRange().getValues(), out = [], names = {};
  if (all) { var u = sh('users').getDataRange().getValues(); for (var k = 1; k < u.length; k++) names[u[k][0]] = u[k][1]; }
  for (var i = 1; i < v.length; i++) if (all || v[i][1] === me.user)
    out.push({ id: v[i][0], type: v[i][2], title: v[i][3], status: v[i][4], updated: +v[i][5], owner: v[i][1], ownerName: names[v[i][1]] || v[i][1] });
  out.sort(function (a, b) { return b.updated - a.updated; });
  return { ok: true, docs: out };
}
function findDoc(me, id) {
  var v = sh('docs').getDataRange().getValues();
  for (var i = 1; i < v.length; i++) if (v[i][0] === id && (v[i][1] === me.user || me.role === 'admin')) return { row: i + 1, v: v[i] };  // ผู้ดูแลเปิด/แก้/ลบงานของทุกคนได้ (เจ้าของเดิมไม่เปลี่ยน)
  return null;
}
function getDoc(me, q) {
  var d = findDoc(me, q.id); if (!d) return { ok: false, err: 'ไม่พบเอกสาร' };
  var s = d.v.slice(7, 7 + NCHUNK).join('');
  return { ok: true, id: d.v[0], owner: d.v[1], type: d.v[2], title: d.v[3], status: d.v[4], updated: +d.v[5], data: JSON.parse(s || '{}') };
}
function saveDoc(me, q) {
  var json = JSON.stringify(q.data || {});
  if (json.length > CHUNK * NCHUNK) return { ok: false, err: 'เอกสารใหญ่เกินไป' };
  var parts = []; for (var i = 0; i < NCHUNK; i++) parts.push(json.slice(i * CHUNK, (i + 1) * CHUNK));
  var now = Date.now(), s = sh('docs'), title = String(q.title || '').slice(0, 200), status = ({ final: 1, template: 1 })[q.status] ? q.status : 'draft';  // draft=ยังไม่เสร็จ final=เสร็จแล้ว template=ต้นแบบ (R-109)
  var d = q.id ? findDoc(me, q.id) : null;
  if (q.id && !d) return { ok: false, err: 'ไม่พบเอกสาร' };
  if (d) {
    if (q.base && +d.v[5] > q.base) return { ok: false, err: 'conflict', updated: +d.v[5] };
    s.getRange(d.row, 3, 1, 4).setValues([[String(q.type || ''), title, status, String(now)]]);
    s.getRange(d.row, 8, 1, NCHUNK).setValues([parts]);
    return { ok: true, id: d.v[0], updated: now };
  }
  var id = Utilities.getUuid();
  s.appendRow([id, me.user, String(q.type || ''), title, status, String(now), String(now)].concat(parts));
  return { ok: true, id: id, updated: now };
}
function delDoc(me, q) {
  var d = findDoc(me, q.id); if (!d) return { ok: false, err: 'ไม่พบเอกสาร' };
  sh('docs').deleteRow(d.row);
  return { ok: true };
}

/* ---------- ทั่วไป ---------- */
function sh(name) {
  var ss = SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('SHEET_ID')), s = ss.getSheetByName(name);
  if (!s) { s = ss.insertSheet(name); s.getRange(1, 1, 1, HDR[name].length).setValues([HDR[name]]); s.setFrozenRows(1); s.getRange('A:Z').setNumberFormat('@'); }
  else if (s.getRange(1, HDR[name].length).getValue() === '') s.getRange(1, 1, 1, HDR[name].length).setValues([HDR[name]]);  // เพิ่มหัวคอลัมน์ใหม่ให้ชีตเดิม
  return s;
}
function setCell(name, row, col, val) { sh(name).getRange(row, HDR[name].indexOf(col) + 1).setValue(val); }
function obj(h, r) { var o = {}; h.forEach(function (k, i) { o[k] = r[i]; }); return o; }
function norm(u) { u = String(u || '').trim().toLowerCase(); return /^[\d\s-]+$/.test(u) ? u.replace(/\D/g, '') : u; }  // เลขบัตรประชาชนพิมพ์มีขีด/เว้นวรรคได้
function hash(salt, pw) {
  var b = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + '|' + pw, Utilities.Charset.UTF_8);
  for (var i = 0; i < 999; i++) b = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, b.concat(Utilities.newBlob(salt).getBytes()));
  return Utilities.base64Encode(b);
}
function out(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

/** ปลดล็อกบัญชีที่ใส่รหัสผิดหลายครั้ง (เรียกใช้จากหน้าแก้ไข Apps Script ได้ทันที ไม่ต้องรอ) */
function unlockAll() {
  var v = sh('users').getDataRange().getValues(), k = [];
  for (var i = 1; i < v.length; i++) k.push('fail_' + String(v[i][0]).toLowerCase(), 'fail_' + String(v[i][15]).toLowerCase());
  CacheService.getScriptCache().removeAll(k);
  Logger.log('ปลดล็อกแล้ว ' + (v.length - 1) + ' บัญชี');
}

/** รีเซ็ตรหัส admin เป็นรหัสชั่วคราว (เรียกใช้จากหน้าแก้ไข Apps Script เมื่อลืมรหัส) — แล้วเปลี่ยนรหัสเองในหน้าเว็บทันที */
function resetAdmin() {
  var r = findUser('admin'); if (!r) { Logger.log('ไม่พบบัญชี admin'); return; }
  var pw = Utilities.getUuid().slice(0, 10);
  setPw(r.row, pw); setCell('users', r.row, 'active', '1'); setCell('users', r.row, 'mustChange', '');
  clearFail(r.v); logA('ระบบ', 'รีเซ็ตรหัส admin (Apps Script)', 'admin', '');
  Logger.log('รหัสชั่วคราวของ admin: ' + pw + '  (เข้าสู่ระบบแล้วเปลี่ยนรหัสทันที)');
}

/** ตรวจสภาพข้อมูลผู้ใช้ (ไม่แสดงรหัสผ่าน) — เรียกใช้จากหน้าแก้ไข Apps Script */
function checkUsers() {
  var s = sh('users'), v = s.getDataRange().getValues(), f = s.getDataRange().getFormulas();
  for (var i = 1; i < v.length; i++) {
    var h = String(v[i][3]);
    Logger.log([v[i][0], 'active=' + v[i][5], 'role=' + v[i][4], 'hashLen=' + h.length, 'hash0=' + h.charAt(0), 'formula=' + (f[i][3] ? 'YES' : 'no'), 'saltLen=' + String(v[i][2]).length].join(' | '));
  }
}

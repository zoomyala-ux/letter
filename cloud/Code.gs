/**
 * ระบบจัดหน้าหนังสือราชการ — ที่เก็บเอกสารบน cloud (R-105)
 * Google Apps Script Web App + Google Sheet
 * ติดตั้ง: ดู cloud/README.md (โปรเจกต์ Apps Script แบบแยก — setup() สร้าง Google Sheet ให้เอง)
 *   - ชีต users : ผู้ใช้ (รหัสผ่านเก็บเป็นค่าแฮช SHA-256 + salt ไม่เก็บรหัสผ่านจริง)
 *   - ชีต docs  : เอกสารของแต่ละคน (ข้อมูลฟอร์ม JSON แบ่งเก็บหลายช่องถ้ายาว)
 *   - ชีต sess  : การเข้าสู่ระบบ (token หมดอายุ 30 วัน)
 * หน้าเว็บไม่เคยได้รับรายชื่อผู้ใช้ทั้งหมด — ผู้ดูแลค้นหาทีละชื่อ (ได้ไม่เกิน 20 รายการ)
 */
var SESSION_DAYS = 30, MAX_FAIL = 5, LOCK_MIN = 10, CHUNK = 45000, NCHUNK = 8;
var HDR = {
  users: ['user', 'name', 'salt', 'hash', 'role', 'active', 'created', 'lastLogin', 'note'],  // active: 1=ใช้งาน 0=ปิด p=รออนุมัติ
  docs:  ['id', 'user', 'type', 'title', 'status', 'updated', 'created'].concat(chunkCols()),
  sess:  ['token', 'user', 'expires']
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

function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    var q = JSON.parse(e.postData.contents || '{}');
    lock.waitLock(20000);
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
  }
  var me = auth(q.t);
  if (!me) return { ok: false, err: 'auth' };
  switch (q.op) {
    case 'me': return { ok: true, user: me.user, name: me.name, role: me.role };
    case 'chpw': return chpw(me, q);
    case 'list': return listDocs(me);
    case 'get': return getDoc(me, q);
    case 'save': return saveDoc(me, q);
    case 'del': return delDoc(me, q);
  }
  if (me.role !== 'admin') return { ok: false, err: 'ไม่มีสิทธิ์' };
  switch (q.op) {
    case 'ufind': return ufind(q);
    case 'uadd': return uadd(q);
    case 'uset': return uset(me, q);
    case 'upending': return upending();
    case 'uapprove': return uapprove(q);
  }
  return { ok: false, err: 'คำสั่งไม่ถูกต้อง' };
}

/* ---------- ผู้ใช้ / เข้าสู่ระบบ ---------- */
function login(q) {
  var u = norm(q.u), c = CacheService.getScriptCache(), k = 'fail_' + u;
  var fails = +(c.get(k) || 0);
  if (fails >= MAX_FAIL) return { ok: false, err: 'ใส่รหัสผิดหลายครั้ง กรุณารอ ' + LOCK_MIN + ' นาที' };
  var r = findUser(u);
  if (r && String(r.v.active) === 'p' && hash(r.v.salt, q.p || '') === r.v.hash) return { ok: false, err: 'บัญชีนี้รอผู้ดูแลระบบอนุมัติ' };
  if (!r || String(r.v.active) !== '1' || hash(r.v.salt, q.p || '') !== r.v.hash) {
    c.put(k, String(fails + 1), LOCK_MIN * 60);
    return { ok: false, err: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' };
  }
  c.remove(k);
  var t = Utilities.getUuid() + Utilities.getUuid().replace(/-/g, '');
  sh('sess').appendRow([t, u, String(Date.now() + SESSION_DAYS * 864e5)]);
  setCell('users', r.row, 'lastLogin', String(Date.now()));
  cleanSess();
  return { ok: true, t: t, user: u, name: r.v.name, role: r.v.role };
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
  return { user: user, name: r.v.name, role: r.v.role };
}
function cleanSess() {
  var s = sh('sess'), v = s.getDataRange().getValues(), now = Date.now();
  for (var i = v.length - 1; i >= 1; i--) if (+v[i][2] < now) s.deleteRow(i + 1);
}
function chpw(me, q) {
  var r = findUser(me.user);
  if (hash(r.v.salt, q.old || '') !== r.v.hash) return { ok: false, err: 'รหัสผ่านเดิมไม่ถูกต้อง' };
  if (String(q.pw || '').length < 6) return { ok: false, err: 'รหัสผ่านใหม่ต้องมีอย่างน้อย 6 ตัว' };
  setPw(r.row, q.pw);
  return { ok: true };
}
function ufind(q) {
  var s = norm(q.q), v = sh('users').getDataRange().getValues(), out = [];
  if (s.length < 1) return { ok: true, users: [] };
  for (var i = 1; i < v.length && out.length < 20; i++) {
    if (String(v[i][0]).toLowerCase().indexOf(s) >= 0 || String(v[i][1]).toLowerCase().indexOf(s) >= 0)
      out.push({ user: v[i][0], name: v[i][1], role: v[i][4], active: String(v[i][5]) === '1', pending: String(v[i][5]) === 'p', note: v[i][8] || '', lastLogin: +v[i][7] || 0 });
  }
  return { ok: true, users: out };
}
function uadd(q) {
  var u = norm(q.u);
  if (!/^[a-z0-9._-]{3,30}$/.test(u)) return { ok: false, err: 'ชื่อผู้ใช้ใช้ a-z 0-9 . _ - ยาว 3-30 ตัว' };
  if (findUser(u)) return { ok: false, err: 'มีชื่อผู้ใช้นี้แล้ว' };
  if (String(q.pw || '').length < 6) return { ok: false, err: 'รหัสผ่านต้องมีอย่างน้อย 6 ตัว' };
  addUser_(u, String(q.name || u).slice(0, 100), q.pw, q.role === 'admin' ? 'admin' : 'user');
  return { ok: true };
}
function uset(me, q) {
  var r = findUser(norm(q.u));
  if (!r) return { ok: false, err: 'ไม่พบผู้ใช้' };
  if (r.v.user === me.user && (q.active === false || q.role === 'user')) return { ok: false, err: 'ห้ามปิดหรือลดสิทธิ์บัญชีของตัวเอง' };
  if (q.name != null) setCell('users', r.row, 'name', String(q.name).slice(0, 100));
  if (q.role) setCell('users', r.row, 'role', q.role === 'admin' ? 'admin' : 'user');
  if (q.active != null) setCell('users', r.row, 'active', q.active ? '1' : '0');
  if (q.pw) { if (String(q.pw).length < 6) return { ok: false, err: 'รหัสผ่านต้องมีอย่างน้อย 6 ตัว' }; setPw(r.row, q.pw); }
  CacheService.getScriptCache().remove('fail_' + r.v.user);
  return { ok: true };
}
function addUser_(u, name, pw, role, active, note) {
  var salt = Utilities.getUuid();
  sh('users').appendRow([u, name, salt, hash(salt, pw), role, active || '1', String(Date.now()), '', note || '']);
}
/* ---------- สมัครใช้งาน (รอผู้ดูแลอนุมัติ) ---------- */
function register(q) {
  var u = norm(q.u), c = CacheService.getScriptCache(), n = +(c.get('reg_count') || 0);
  if (n >= 30) return { ok: false, err: 'มีผู้สมัครจำนวนมาก กรุณาลองใหม่ภายหลัง' };
  if (!/^[a-z0-9._-]{3,30}$/.test(u)) return { ok: false, err: 'ชื่อผู้ใช้ใช้ a-z 0-9 . _ - ยาว 3-30 ตัว' };
  if (String(q.name || '').trim().length < 2) return { ok: false, err: 'กรอกชื่อ-สกุล' };
  if (String(q.pw || '').length < 6) return { ok: false, err: 'รหัสผ่านต้องมีอย่างน้อย 6 ตัว' };
  if (findUser(u)) return { ok: false, err: 'มีชื่อผู้ใช้นี้แล้ว กรุณาเลือกชื่ออื่น' };
  var v = sh('users').getDataRange().getValues(), pend = 0;
  for (var i = 1; i < v.length; i++) if (String(v[i][5]) === 'p') pend++;
  if (pend >= 50) return { ok: false, err: 'มีคำขอรออนุมัติจำนวนมาก กรุณาติดต่อผู้ดูแลระบบ' };
  addUser_(u, String(q.name).trim().slice(0, 100), q.pw, 'user', 'p', String(q.note || '').trim().slice(0, 200));
  c.put('reg_count', String(n + 1), 3600);
  return { ok: true };
}
function upending() {
  var v = sh('users').getDataRange().getValues(), out = [];
  for (var i = 1; i < v.length; i++) if (String(v[i][5]) === 'p') out.push({ user: v[i][0], name: v[i][1], note: v[i][8] || '', created: +v[i][6] || 0 });
  return { ok: true, users: out };
}
function uapprove(q) {
  var r = findUser(norm(q.u));
  if (!r || String(r.v.active) !== 'p') return { ok: false, err: 'ไม่พบคำขอนี้' };
  if (q.ok) setCell('users', r.row, 'active', '1'); else sh('users').deleteRow(r.row);
  return { ok: true };
}
function setPw(row, pw) { var salt = Utilities.getUuid(); setCell('users', row, 'salt', salt); setCell('users', row, 'hash', hash(salt, pw)); }
function findUser(u) {
  u = norm(u); if (!u) return null;
  var v = sh('users').getDataRange().getValues();
  for (var i = 1; i < v.length; i++) if (String(v[i][0]).toLowerCase() === u) return { row: i + 1, v: obj(HDR.users, v[i]) };
  return null;
}

/* ---------- เอกสาร (เห็นเฉพาะของตัวเอง) ---------- */
function listDocs(me) {
  var v = sh('docs').getDataRange().getValues(), out = [];
  for (var i = 1; i < v.length; i++) if (v[i][1] === me.user)
    out.push({ id: v[i][0], type: v[i][2], title: v[i][3], status: v[i][4], updated: +v[i][5] });
  out.sort(function (a, b) { return b.updated - a.updated; });
  return { ok: true, docs: out };
}
function findDoc(me, id) {
  var v = sh('docs').getDataRange().getValues();
  for (var i = 1; i < v.length; i++) if (v[i][0] === id && v[i][1] === me.user) return { row: i + 1, v: v[i] };
  return null;
}
function getDoc(me, q) {
  var d = findDoc(me, q.id); if (!d) return { ok: false, err: 'ไม่พบเอกสาร' };
  var s = d.v.slice(7, 7 + NCHUNK).join('');
  return { ok: true, id: d.v[0], type: d.v[2], title: d.v[3], status: d.v[4], updated: +d.v[5], data: JSON.parse(s || '{}') };
}
function saveDoc(me, q) {
  var json = JSON.stringify(q.data || {});
  if (json.length > CHUNK * NCHUNK) return { ok: false, err: 'เอกสารใหญ่เกินไป' };
  var parts = []; for (var i = 0; i < NCHUNK; i++) parts.push(json.slice(i * CHUNK, (i + 1) * CHUNK));
  var now = Date.now(), s = sh('docs'), title = String(q.title || '').slice(0, 200), status = q.status === 'final' ? 'final' : 'draft';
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
function norm(u) { return String(u || '').trim().toLowerCase(); }
function hash(salt, pw) {
  var b = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + '|' + pw, Utilities.Charset.UTF_8);
  for (var i = 0; i < 999; i++) b = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, b.concat(Utilities.newBlob(salt).getBytes()));
  return Utilities.base64Encode(b);
}
function out(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

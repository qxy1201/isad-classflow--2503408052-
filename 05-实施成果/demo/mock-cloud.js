/* ===========================================================
   ClassFlow 本地模拟云端（Week16 演示用）· 零外网写入
   目的：在不触碰课程组线上云端生产数据（任务书 1.2 第 3 条红线）
         的前提下，提供与 classflow-cloud.js 完全一致的 API，
         让 05-实施成果/classflow.js 原封不动运行并接受现场演示。
   数据：仅保存在本页内存与 localStorage（前缀 cf_mock_），
         不发起任何 fetch / XHR 请求。
   A3：课堂码明文不入库、不落盘；由演示者现场设定，仅保留哈希。
   =========================================================== */
(function(){
  "use strict";

  var ID_KEY = "isad_classflow_live_identity_v1";
  var DATA_KEY = "cf_mock_data_v1";
  var CODE_KEY = "cf_mock_code_hash_v1";
  var LAST_CODE_KEY = "cf_mock_last_code_hash_v1";
  var LAST_REPORT_KEY = "cf_mock_last_report_v1";

  var CFG = {
    endpoint: "local-mock://classflow-demo",
    publishableKey: "local-mock-only",
    defaultRoom: "ISAD-2026",
    pollMs: 2000,
    mode: "local-mock"
  };

  var state = {
    identity: null,
    usedTeacherCodes: [],
    presence: {},
    data: {danmaku: [], questions: [], answers: [], attendance: {}, deviceNames: {}, attendanceLog: [], attWindow: null, reports: {}, reportHistory: [], reportShares: [], classActive: false, room: CFG.defaultRoom, seq: {danmaku: 0, questions: 0, answers: 0, attendance: 0}}
  };

  function trim(v){ return String(v == null ? "" : v).trim(); }
  function load(key, fallback){
    try { var raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : fallback; }
    catch(e){ return fallback; }
  }
  function save(key, val){
    try { localStorage.setItem(key, JSON.stringify(val)); } catch(e){}
  }

  function fnv1a(str){
    var h = 0x811c9dc5;
    for(var i = 0; i < str.length; i++){
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return ("00000000" + (h >>> 0).toString(16)).slice(-8);
  }
  function sha256Hex(str){
    try {
      var subtle = (window.crypto && window.crypto.subtle) ||
                   (typeof globalThis !== "undefined" && globalThis.crypto && globalThis.crypto.subtle);
      if(!subtle || typeof TextEncoder === "undefined") return Promise.resolve(null);
      return subtle.digest("SHA-256", new TextEncoder().encode(str)).then(function(buf){
        var bytes = new Uint8Array(buf), hex = "";
        for(var i = 0; i < bytes.length; i++) hex += ("0" + bytes[i].toString(16)).slice(-2);
        return hex;
      }).catch(function(){ return null; });
    } catch(e){ return Promise.resolve(null); }
  }

  /* 演示者现场设定课堂码：只存哈希，不存明文；课堂码可沿用（结束课堂后自动恢复，可用原码开下一节课） */
  function setDemoCode(raw){
    var code = trim(raw);
    if(!code) return Promise.resolve(false);
    return sha256Hex(code).then(function(hash){
      var record = hash !== null
        ? {algo: "sha256", hash: hash}
        : {algo: "fnv1a", hash: fnv1a(code)};
      save(CODE_KEY, record);
      save(LAST_CODE_KEY, record);
      clearLastReport();
      /* 非课堂期间设新码视为准备新课堂：清理上一节课结束后的固化报告 */
      if(!state.data.classActive && state.data.reports){ state.data.reports = {}; persist(); }
      return true;
    });
  }
  /* 上节课报告记录：结束课堂后写入（仅课堂号 + 归档 id + 结束时间），供教师回到首页后
     仍能查看详细报告、导出 CSV 与生成只读分享；新课堂开始或重置时清空 */
  function getLastReportInfo(){
    var lr = load(LAST_REPORT_KEY, null);
    return (lr && lr.room && lr.reportId) ? lr : null;
  }
  function setLastReport(info){
    try { localStorage.setItem(LAST_REPORT_KEY, JSON.stringify(info)); } catch(e){}
  }
  function clearLastReport(){
    try { localStorage.removeItem(LAST_REPORT_KEY); } catch(e){}
  }
  function fetchLastReport(){
    var lr = getLastReportInfo();
    if(!lr) return Promise.resolve({ok: false, error: "暂无上节课课堂报告"});
    var hit = (state.data.reportHistory || []).filter(function(x){ return x.id === lr.reportId && x.room === lr.room; })[0];
    if(!hit || !hit.report) return Promise.resolve({ok: false, error: "上节课报告不存在或已过期"});
    return Promise.resolve({ok: true, id: hit.id, room: hit.room, endedAt: hit.ended_at || "", report: hit.report});
  }
  /* 课堂是否进行中：教师验证课堂码即开课，结束课堂即下课；非课堂期间学生端不能进入与互动 */
  function classOpen(room){
    var r = trim(room) || CFG.defaultRoom;
    if(!state.data.classActive) return false;
    if(state.data.reports && state.data.reports[r]) return false;
    return true;
  }
  /* 当前开课课堂号：以教师端进入课堂时选择的课堂号为准（与局域网服务端同口径） */
  function activeRoom(){ return trim(state.data.room) || CFG.defaultRoom; }
  function normName(v){ return trim(v).replace(/\s+/g, ""); }
  /* 学生端准入门槛（与 server/lan-server.js studentGate 同口径）：
     教师开课中 → 课堂号等于教师当前开课课堂号（否则提示没有老师开课，不让独自进入）→ 姓名在学生名单内 */
  function studentGate(room, name, label){
    label = label || "进入学生端";
    var r = trim(room) || CFG.defaultRoom;
    if(!classOpen(r)){
      return {code: "closed", inClass: false,
        error: (state.data.reports && state.data.reports[r])
          ? "本节课已结束，当前不在课堂时间内，暂不能" + label
          : "课堂号「" + r + "」当前没有老师开课，不在课堂时间内，暂不能" + label};
    }
    if(r !== activeRoom()){
      return {code: "room", inClass: false, error: "课堂号「" + r + "」当前没有老师开课，请核对教师端显示的课堂号后再" + label};
    }
    var list = mockRoster(), names = {}, n = 0;
    list.forEach(function(st){ var nm = normName(st && st["姓名"]); if(nm && !names[nm]){ names[nm] = true; n++; } });
    if(!n) return {code: "noRoster", inClass: false, error: "教师尚未导入本节课学生名单，暂不能" + label + "，请联系教师"};
    if(!names[normName(name)]) return {code: "notInRoster", inClass: false, error: "姓名「" + trim(name) + "」不在本节课学生名单内，请核对姓名或联系教师"};
    return null;
  }
  function hasDemoCode(){ return !!load(CODE_KEY, null); }
  function checkTeacherCode(code){
    var raw = trim(code);
    var expected = load(CODE_KEY, null);
    if(!raw || !expected) return Promise.resolve(false);
    var verify = expected.algo === "sha256" ? sha256Hex(raw) : Promise.resolve(fnv1a(raw));
    return verify.then(function(got){
      if(got === null || got !== expected.hash) return false;
      var consumed = expected.algo + ":" + got;
      if(state.usedTeacherCodes.indexOf(consumed) > -1) return false;
      state.usedTeacherCodes.push(consumed);
      /* 记住本次课堂码：结束课堂后恢复，供下一节课继续沿用 */
      save(LAST_CODE_KEY, expected);
      /* 一次性消费：验证成功后清除待验证的码，页面切回可重设状态 */
      try { localStorage.removeItem(CODE_KEY); } catch(e){}
      /* 教师验证课堂码即开课：学生端允许进入；上一节课固化报告随新课堂开始清理 */
      state.data.classActive = true;
      if(state.data.reports) state.data.reports = {};
      clearLastReport();
      persist();
      return true;
    });
  }

  var ROSTER_KEY = "isad_classflow_roster_v1";
  function getTeacherToken(){ return "local-teacher-session"; }
  function hasTeacherSession(){ return Promise.resolve(false); }
  function canResumeTeacher(){ return Promise.resolve(false); }
  function resumeTeacher(){ return Promise.resolve(true); }
  function saveRoster(json){
    try { localStorage.setItem(ROSTER_KEY, String(json == null ? "" : json)); } catch(e){}
    return Promise.resolve(true);
  }
  function loadRoster(){
    try { return Promise.resolve(localStorage.getItem(ROSTER_KEY) || null); }
    catch(e){ return Promise.resolve(null); }
  }

  function roomOf(){ return (state.identity && state.identity.room) || CFG.defaultRoom; }
  function loadIdentity(){
    try {
      var obj = JSON.parse(localStorage.getItem(ID_KEY) || "null");
      return obj && obj.role && obj.nickname ? obj : null;
    } catch(e){ return null; }
  }
  function setIdentity(role, room, nickname){
    state.identity = {role: role, room: trim(room) || CFG.defaultRoom, nickname: trim(nickname) || "同学"};
    save(ID_KEY, state.identity);
    return state.identity;
  }
  function clearIdentity(){
    state.identity = null;
    try { localStorage.removeItem(ID_KEY); } catch(e){}
  }
  function persist(){ save(DATA_KEY, state.data); }

  function sendDanmaku(text){
    var id = state.identity;
    if(!id) return Promise.reject(new Error("请先进入课堂"));
    if(id.role === "student"){
      var dmGate = studentGate(id.room, id.nickname, "发送弹幕");
      if(dmGate) return Promise.reject(new Error(dmGate.error));
    }
    var content = trim(text).slice(0, 200);
    if(!content) return Promise.reject(new Error("弹幕内容不能为空"));
    var row = {id: ++state.data.seq.danmaku, room: id.room, content: content, nickname: id.nickname, visible: true, created_at: new Date().toISOString()};
    state.data.danmaku.push(row);
    persist();
    return Promise.resolve([row]);
  }
  function fetchDanmaku(sinceId, limit){
    var n = parseInt(sinceId, 10) || 0;
    var cap = Math.min(parseInt(limit, 10) || 50, 100);
    var rows = state.data.danmaku
      .filter(function(r){ return r.room === roomOf() && r.id > n; })
      .sort(function(a, b){ return a.id - b.id; })
      .slice(0, cap)
      .map(function(r){ return {id: r.id, room: r.room, content: r.content, nickname: r.nickname, visible: r.visible, created_at: r.created_at}; });
    return Promise.resolve(rows);
  }
  function hideDanmaku(id){
    if(!state.identity || state.identity.role !== "teacher") return Promise.reject(new Error("仅教师可隐藏弹幕"));
    var row = state.data.danmaku.filter(function(r){ return r.id === Number(id); })[0];
    if(row){ row.visible = false; persist(); return Promise.resolve([{id: row.id, visible: false}]); }
    return Promise.resolve([]);
  }

  function publishQuestion(q){
    if(!state.identity || state.identity.role !== "teacher") return Promise.reject(new Error("仅教师可发布题目"));
    var stem = trim(q.stem).slice(0, 500);
    if(!stem) return Promise.reject(new Error("题干不能为空"));
    var qtype = ["choice", "judge", "subjective"].indexOf(q.type) > -1 ? q.type : "choice";
    var opts = qtype === "judge" ? ["正确", "错误"]
      : qtype === "subjective" ? []
      : (q.options || []).map(function(o){ return trim(o).slice(0, 120); }).filter(Boolean).slice(0, 5);
    if(qtype === "choice" && opts.length < 2) return Promise.reject(new Error("选择题至少填写两个选项"));
    var ansIdx = parseInt(q.answer_index, 10);
    if(ansIdx < 0 || ansIdx >= opts.length) ansIdx = 0;
    var row = {
      id: ++state.data.seq.questions,
      room: roomOf(),
      type: qtype,
      stem: stem,
      options: JSON.stringify(opts),
      answer_index: ansIdx,
      explanation: trim(q.explanation || "").slice(0, 500),
      published: true,
      updated_at: new Date().toISOString(),
      created_at: new Date().toISOString()
    };
    state.data.questions.push(row);
    persist();
    return Promise.resolve([{id: row.id, stem: row.stem, options: row.options, published: true, created_at: row.created_at}]);
  }
  function fetchQuestions(sinceId){
    /* 投影不含 answer_index / explanation，与线上列级权限一致 */
    var n = parseInt(sinceId, 10) || 0;
    var rows = state.data.questions
      .filter(function(r){ return r.room === roomOf() && r.published && r.id > n; })
      .sort(function(a, b){ return a.id - b.id; })
      .slice(0, 100)
      .map(function(r){ return {id: r.id, room: r.room, type: r.type || "choice", stem: r.stem, options: r.options, published: r.published, created_at: r.created_at}; });
    return Promise.resolve(rows);
  }
  function withdrawQuestion(id){
    if(!state.identity || state.identity.role !== "teacher") return Promise.reject(new Error("仅教师可撤回题目"));
    var row = state.data.questions.filter(function(r){ return r.id === Number(id); })[0];
    if(row){ row.published = false; row.updated_at = new Date().toISOString(); persist(); return Promise.resolve([{id: row.id, published: false}]); }
    return Promise.resolve([]);
  }

  function submitAnswer(questionId, choice, text){
    if(!state.identity) return Promise.reject(new Error("请先进入课堂"));
    if(state.identity.role === "student"){
      var ansGate = studentGate(state.identity.room, state.identity.nickname, "作答");
      if(ansGate) return Promise.reject(new Error(ansGate.error));
    }
    var qid = parseInt(questionId, 10), idx = parseInt(choice, 10);
    var answerText = trim(text).slice(0, 1000);
    if(isNaN(idx)) idx = -1;
    if(!qid || (idx < 0 && !answerText)) return Promise.reject(new Error("作答无效"));
    var row = {id: ++state.data.seq.answers, question_id: qid, room: roomOf(), display_name: state.identity.nickname, choice: idx, text: answerText, created_at: new Date().toISOString()};
    state.data.answers.push(row);
    persist();
    return Promise.resolve([row]);
  }
  function fetchAnswers(questionId){
    var rows = state.data.answers
      .filter(function(r){ return r.room === roomOf() && r.question_id === parseInt(questionId, 10); })
      .sort(function(a, b){ return a.id - b.id; })
      .slice(0, 500)
      .map(function(r){ return {id: r.id, question_id: r.question_id, display_name: r.display_name, choice: r.choice, text: r.text || "", created_at: r.created_at}; });
    return Promise.resolve(rows);
  }

  function enterRoom(role, room, nickname){
    if(role === "teacher"){
      /* 教师进入课堂：把所选课堂号记为「正在开课的课堂号」 */
      var tr = trim(room) || CFG.defaultRoom;
      if(state.data.room !== tr){ state.data.room = tr; persist(); }
    }
    if(role === "student"){
      /* 准入三道门槛：教师开课中 → 课堂号与当前开课课堂号一致 → 姓名在学生名单内 */
      var gate = studentGate(room, nickname, "进入学生端");
      if(gate){
        return Promise.resolve({ok: false, inClass: false, code: gate.code, error: gate.error});
      }
      /* 姓名不与设备绑定：同一姓名换设备（电脑→手机）也可直接进入，在线记录更新为最新设备 */
      var key = (trim(room) || CFG.defaultRoom) + "::" + trim(nickname);
      state.presence[key] = {deviceId: getDeviceId(), lastSeen: Date.now()};
    }
    return Promise.resolve({ok: true});
  }
  function leaveRoom(){
    var id = state.identity;
    if(id && id.role === "student"){
      var key = (id.room || CFG.defaultRoom) + "::" + id.nickname;
      if(state.presence[key] && state.presence[key].deviceId === getDeviceId()) delete state.presence[key];
    }
    return Promise.resolve(true);
  }
  var DEVICE_KEY = "isad_classflow_device_id_v1";
  function getDeviceId(){
    try {
      var id = localStorage.getItem(DEVICE_KEY);
      if(id && id.length >= 8) return id;
      id = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
      localStorage.setItem(DEVICE_KEY, id);
      return id;
    } catch(e){ return "dev-" + Date.now().toString(36) + Math.random().toString(36).slice(2); }
  }
  function attendanceSnapshot(){
    var d = state.data;
    var signedIn = Object.keys(d.attendance || {}).map(function(k){ return d.attendance[k]; })
      .filter(function(x){ return x.room === roomOf(); }).sort(function(a, b){ return a.ts - b.ts; });
    var inIds = {};
    signedIn.forEach(function(x){ inIds[x.deviceId] = true; });
    var lastOut = {};
    (d.attendanceLog || []).forEach(function(x){ if(x.room === roomOf() && x.action === "out") lastOut[x.deviceId] = x; });
    var signedOut = Object.keys(lastOut).filter(function(k){ return !inIds[k]; }).map(function(k){
      var out = lastOut[k];
      var ins = (d.attendanceLog || []).filter(function(y){ return y.deviceId === k && y.action === "in"; });
      return {deviceId: k, nickname: out.nickname, room: roomOf(), inTime: ins.length ? ins[ins.length - 1].time : "", outTime: out.time};
    });
    return {
      signedIn: signedIn, signedOut: signedOut,
      count: {in: signedIn.length, out: signedOut.length, total: signedIn.length + signedOut.length},
      log: (d.attendanceLog || []).filter(function(x){ return x.room === roomOf(); }).slice(-200).reverse(),
      seq: d.seq.attendance || 0
    };
  }
  function hhmmNow(){ var d = new Date(); return ("0" + d.getHours()).slice(-2) + ":" + ("0" + d.getMinutes()).slice(-2); }
  function validHHMM(v){ return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(v || "").trim()); }
  function toMinOfDay(t){ var p = String(t || "").split(":"); return (parseInt(p[0], 10) || 0) * 60 + (parseInt(p[1], 10) || 0); }
  function attWindowError(w){
    w = w || {};
    var iS = trim(w.inStart), iE = trim(w.inEnd), oS = trim(w.outStart), oE = trim(w.outEnd);
    if(iS && !validHHMM(iS)) return "签到开始时间格式应为 HH:MM";
    if(iE && !validHHMM(iE)) return "签到结束时间格式应为 HH:MM";
    if(oS && !validHHMM(oS)) return "签退开始时间格式应为 HH:MM";
    if(oE && !validHHMM(oE)) return "签退结束时间格式应为 HH:MM";
    if((iS && !iE) || (!iS && iE)) return "签到时段的开始与结束时间需同时填写";
    if((oS && !oE) || (!oS && oE)) return "签退时段的开始与结束时间需同时填写";
    if(!iS && !oS) return "请至少设置签到或签退时段";
    if(iS && iS === iE) return "签到时段的开始时间与结束时间不能相同";
    if(oS && oS === oE) return "签退时段的开始时间与结束时间不能相同";
    if(iS && oS){
      var dist = function(a, b){ return (b - a + 1440) % 1440; };
      var im = toMinOfDay(iS);
      var dInEnd = dist(im, toMinOfDay(iE));
      var dOutStart = dist(im, toMinOfDay(oS));
      var dOutDur = dist(toMinOfDay(oS), toMinOfDay(oE));
      if(dOutStart <= dInEnd) return "签到时段与签退时段冲突：两段时间不能重叠，签退须在签到结束之后开始";
      if(dOutStart + dOutDur >= 1440) return "签到时段与签退时段冲突：签退时段不能跨越次日签到开始时间";
    }
    return "";
  }
  /* 默认开启时间限制：只要存在已发布时段就强制校验 */
  function inWindow(action){
    var w = state.data.attWindow;
    if(!w) return {ok: true};
    var s = action === "out" ? w.outStart : w.inStart;
    var e = action === "out" ? w.outEnd : w.inEnd;
    if(!s || !e){
      if(action === "in") return {ok: false, missing: true, error: "教师尚未设置签到时段，暂不能签到"};
      return {ok: true};
    }
    var now = hhmmNow();
    var pass = s <= e ? (now >= s && now <= e) : (now >= s || now <= e);
    return pass ? {ok: true} : {ok: false, start: s, end: e, now: now,
      error: "当前不在教师开放的" + (action === "out" ? "签退" : "签到") + "时段（" + s + "–" + e + "），现在是 " + now};
  }
  function fetchAttendanceWindow(){ return Promise.resolve(state.data.attWindow || null); }
  function saveAttendanceWindow(win){
    if(win && win.clear){ state.data.attWindow = null; persist(); return Promise.resolve({ok: true, window: null}); }
    var w = {
      enabled: true, /* 默认开启时间限制 */
      inStart: trim(win.inStart), inEnd: trim(win.inEnd),
      outStart: trim(win.outStart), outEnd: trim(win.outEnd),
      updated_at: new Date().toISOString()
    };
    var err = attWindowError(w);
    if(err) return Promise.reject(new Error(err));
    state.data.attWindow = w; persist();
    return Promise.resolve({ok: true, window: w});
  }
  function fetchMyAnswers(room, name){
    return Promise.resolve(state.data.answers
      .filter(function(r){ return r.room === (room || roomOf()) && r.display_name === name; })
      .sort(function(a, b){ return a.id - b.id; }).slice(0, 500)
      .map(function(r){ return {id: r.id, question_id: r.question_id, display_name: r.display_name, choice: r.choice, text: r.text || "", created_at: r.created_at}; }));
  }
  function checkIn(nickname){
    if(!state.identity || state.identity.role !== "student") return Promise.resolve({ok: false, error: "仅学生端可签到"});
    var inGate = studentGate(state.identity.room, state.identity.nickname, "签到");
    if(inGate) return Promise.resolve({ok: false, code: inGate.code, error: inGate.error});
    var w = inWindow("in");
    if(!w.ok) return Promise.resolve({ok: false, error: w.error || "当前不在教师开放的签到时段"});
    var dev = getDeviceId(), name = trim(nickname || state.identity.nickname);
    var d = state.data;
    if(!d.attendance) d.attendance = {};
    if(!d.deviceNames) d.deviceNames = {};
    if(!d.attendanceLog) d.attendanceLog = [];
    var bound = d.deviceNames[dev];
    if(bound && bound !== name) return Promise.resolve({ok: false, error: "本设备已以「" + bound + "」签到，不能换姓名重复签到", boundName: bound});
    if(d.attendance[dev]) return Promise.resolve({ok: true, already: true, record: d.attendance[dev], count: attendanceSnapshot().count});
    if(d.attendanceLog.some(function(x){ return x.deviceId === dev && x.action === "out"; })){
      return Promise.resolve({ok: false, error: "本设备已完成签到与签退，本节课不能重复签到", repeated: true});
    }
    var rec = {deviceId: dev, nickname: name, room: roomOf(), inTime: new Date().toISOString(), ts: Date.now()};
    d.deviceNames[dev] = name;
    d.attendance[dev] = rec;
    d.attendanceLog.push({id: ++d.seq.attendance, deviceId: dev, nickname: name, room: roomOf(), action: "in", time: rec.inTime, ts: rec.ts});
    d.attendanceLog = d.attendanceLog.slice(-500);
    persist();
    return Promise.resolve({ok: true, already: false, record: rec, count: attendanceSnapshot().count});
  }
  function checkOut(){
    if(!state.identity || state.identity.role !== "student") return Promise.resolve({ok: false, error: "仅学生端可签退"});
    var outGate = studentGate(state.identity.room, state.identity.nickname, "签退");
    if(outGate) return Promise.resolve({ok: false, code: outGate.code, error: outGate.error});
    var w = inWindow("out");
    if(!w.ok) return Promise.resolve({ok: false, error: w.error || "当前不在教师开放的签退时段"});
    var dev = getDeviceId(), d = state.data;
    var existing = (d.attendance || {})[dev];
    if(!existing) return Promise.resolve({ok: false, error: "本设备尚未签到"});
    delete d.attendance[dev];
    var outTime = new Date().toISOString();
    d.attendanceLog.push({id: ++d.seq.attendance, deviceId: dev, nickname: existing.nickname, room: roomOf(), action: "out", time: outTime, ts: Date.now()});
    d.attendanceLog = d.attendanceLog.slice(-500);
    persist();
    return Promise.resolve({ok: true, record: {deviceId: dev, nickname: existing.nickname, inTime: existing.inTime, outTime: outTime}, count: attendanceSnapshot().count});
  }
  function fetchAttendance(){ return Promise.resolve(attendanceSnapshot()); }
  function sync(since){
    var s = since || {}, dm = parseInt(s.dm, 10) || 0, q = parseInt(s.q, 10) || 0, att = parseInt(s.att, 10) || 0;
    var me = state.identity;
    /* 学生端：未开课 / 课堂号无老师开课 / 姓名不在名单，一律不下发课堂数据，只告知原因 */
    if(me && me.role === "student"){
      var syncGate = studentGate(me.room, me.nickname, "参与课堂互动");
      if(syncGate){
        var mr = trim(me.room) || CFG.defaultRoom;
        return Promise.resolve({ok: true, classActive: false, code: syncGate.code, error: syncGate.error,
          ended: !!(state.data.reports && state.data.reports[mr]),
          danmaku: [], questions: [], dmMax: 0, attSeq: state.data.seq.attendance || 0, attendance: null});
      }
    }
    var snap = attendanceSnapshot();
    return Promise.resolve({
      ok: true, classActive: !!state.data.classActive,
      danmaku: state.data.danmaku.filter(function(r){ return r.room === roomOf() && r.id > dm; }).sort(function(a,b){return a.id-b.id;}).slice(0, 100),
      questions: state.data.questions.filter(function(r){ return r.room === roomOf() && r.published && r.id > q; }).sort(function(a,b){return a.id-b.id;}).slice(0, 100)
        .map(function(r){ return {id: r.id, room: r.room, type: r.type || "choice", stem: r.stem, options: r.options, published: r.published, created_at: r.created_at}; }),
      dmMax: state.data.danmaku.filter(function(r){ return r.room === roomOf(); }).reduce(function(m, r){ return Math.max(m, r.id); }, 0),
      ended: !!(state.data.reports && state.data.reports[roomOf()]),
      attSeq: snap.seq,
      attendance: att < snap.seq ? snap : null
    });
  }

  /* ---------- 课堂报告（单机模式本地统计，与局域网服务端口径一致） ---------- */
  function roundPct(n, d){ return d > 0 ? Math.round(n * 100 / d) : null; }
  function mockRoster(){
    try {
      var o = JSON.parse(localStorage.getItem(ROSTER_KEY) || "null");
      return o && Array.isArray(o["学生"]) ? o["学生"] : [];
    } catch(e){ return []; }
  }
  function mockOpts(q){
    if((q.type || "choice") === "judge") return ["正确", "错误"];
    if(q.type === "subjective") return [];
    try { var a = typeof q.options === "string" ? JSON.parse(q.options || "[]") : q.options; return Array.isArray(a) ? a : []; } catch(e){ return []; }
  }
  function mockChoiceLabel(q, opts, choice){
    var t = q.type || "choice";
    if(t === "subjective") return "";
    if(t === "judge") return opts[choice] || (choice === 0 ? "正确" : "错误");
    return ("ABCDE"[choice] || "?") + ". " + (opts[choice] || "");
  }
  function buildMockReport(room){
    var r = trim(room) || CFG.defaultRoom;
    var roster = mockRoster();
    var qs = state.data.questions.filter(function(q){ return q.room === r && q.published !== false; })
      .sort(function(a, b){ return a.id - b.id; });
    var latest = {};
    state.data.answers.filter(function(a){ return a.room === r; }).sort(function(a, b){ return a.id - b.id; }).forEach(function(a){
      var k = String(a.question_id);
      if(!latest[k]) latest[k] = {};
      latest[k][a.display_name] = a;
    });
    var sm = {};
    function ensure(name, info){
      name = trim(name); if(!name) return null;
      if(!sm[name]) sm[name] = {name: name, studentNo: "", major: "", rosterStatus: "", answered: 0, objectiveAnswered: 0, correct: 0, accuracy: null, subjective: 0, danmaku: 0, attendance: "未签到", inTime: "", outTime: ""};
      if(info){ if(info["学号"]) sm[name].studentNo = trim(info["学号"]); if(info["专业"]) sm[name].major = trim(info["专业"]); if(info["状态"]) sm[name].rosterStatus = trim(info["状态"]); }
      return sm[name];
    }
    roster.forEach(function(st){ ensure(st["姓名"], st); });
    var snap = attendanceSnapshot();
    snap.signedIn.forEach(function(a){ var st = ensure(a.nickname); if(st){ st.attendance = "已签到"; st.inTime = a.inTime || ""; } });
    snap.signedOut.forEach(function(a){ var st = ensure(a.nickname); if(st){ st.attendance = "已签退"; st.outTime = a.outTime || ""; } });
    var dm = state.data.danmaku.filter(function(x){ return x.room === r; });
    dm.forEach(function(x){ var st = ensure(x.nickname); if(st) st.danmaku++; });
    var questions = qs.map(function(q){
      var type = q.type || "choice", opts = mockOpts(q), objective = type !== "subjective";
      var rowsMap = latest[String(q.id)] || {};
      var rows = Object.keys(rowsMap).map(function(nm){
        var a = rowsMap[nm];
        return {name: nm, choice: a.choice, choiceLabel: mockChoiceLabel(q, opts, a.choice), correct: objective ? (Number(a.choice) === Number(q.answer_index)) : null, text: a.text || "", created_at: a.created_at || ""};
      }).sort(function(a, b){ return a.name.localeCompare(b.name, "zh-CN"); });
      var correctCount = objective ? rows.filter(function(x){ return x.correct; }).length : null;
      var counts = objective ? opts.map(function(){ return 0; }) : [];
      if(objective) rows.forEach(function(x){ if(x.choice >= 0 && x.choice < counts.length) counts[x.choice]++; });
      var answeredNames = {};
      rows.forEach(function(x){
        answeredNames[x.name] = true;
        var st = ensure(x.name);
        if(st){ st.answered++; if(objective){ st.objectiveAnswered++; if(x.correct) st.correct++; } else st.subjective++; }
      });
      var unanswered = roster.map(function(st){ return trim(st["姓名"]); }).filter(function(n){ return n && !answeredNames[n]; });
      return {
        id: q.id, type: type, stem: q.stem, options: opts, answerIndex: q.answer_index,
        answerLabel: objective ? mockChoiceLabel(q, opts, q.answer_index) : "",
        explanation: q.explanation || "", published: !!q.published,
        answered: rows.length, correct: correctCount,
        accuracy: objective ? roundPct(correctCount, rows.length) : null,
        distribution: objective ? opts.map(function(o, i){ return {label: type === "judge" ? o : ("ABCDE"[i] || String(i + 1)), text: o, count: counts[i], ratio: roundPct(counts[i], rows.length)}; }) : [],
        wrongNames: objective ? rows.filter(function(x){ return !x.correct; }).map(function(x){ return x.name; }) : [],
        unansweredNames: unanswered, answers: rows
      };
    });
    var students = Object.keys(sm).map(function(k){ var st = sm[k]; st.accuracy = st.objectiveAnswered ? roundPct(st.correct, st.objectiveAnswered) : null; return st; })
      .sort(function(a, b){ if(b.correct !== a.correct) return b.correct - a.correct; return a.name.localeCompare(b.name, "zh-CN"); });
    var objQs = questions.filter(function(q){ return q.type !== "subjective"; });
    var objResp = 0, corrResp = 0, accList = [];
    questions.forEach(function(q){ if(q.type !== "subjective"){ objResp += q.answered; corrResp += q.correct; if(q.accuracy !== null) accList.push(q.accuracy); } });
    var parts = {}, dmNicks = {};
    questions.forEach(function(q){ (q.answers || []).forEach(function(a){ parts[a.name] = true; }); });
    dm.forEach(function(x){ dmNicks[x.nickname] = true; });
    return {
      room: r, generatedAt: new Date().toISOString(),
      summary: {
        totalQuestions: questions.length, objectiveQuestions: objQs.length, subjectiveQuestions: questions.length - objQs.length,
        answeredQuestions: questions.filter(function(q){ return q.answered > 0; }).length,
        objectiveResponses: objResp, correctResponses: corrResp,
        overallAccuracy: roundPct(corrResp, objResp),
        avgQuestionAccuracy: accList.length ? Math.round(accList.reduce(function(a, b){ return a + b; }, 0) / accList.length) : null,
        rosterCount: roster.length, participantsAnswered: Object.keys(parts).length,
        participantsDanmaku: Object.keys(dmNicks).length, totalDanmaku: dm.length,
        visibleDanmaku: dm.filter(function(x){ return x.visible !== false; }).length,
        attendanceIn: snap.count.in, attendanceOut: snap.count.out
      },
      questions: questions, students: students,
      participation: buildMockParticipation(questions, students),
      danmaku: {total: dm.length, visible: dm.filter(function(x){ return x.visible !== false; }).length, participants: Object.keys(dmNicks).length}
    };
  }
  /* 课堂参与画像（与局域网服务端口径一致，仅教师详细报告返回，不进学生投影） */
  function buildMockParticipation(questions, students){
    var totalQ = (questions || []).length;
    var profiles = (students || []).map(function(st){
      var attScore = st.attendance === "已签退" ? 25 : st.attendance === "已签到" ? 15 : 0;
      var ansScore = totalQ ? Math.min(1, (st.answered || 0) / totalQ) * 30 : 0;
      var accScore = (st.objectiveAnswered && st.accuracy != null) ? st.accuracy / 100 * 25 : 0;
      var dmScore = Math.min(st.danmaku || 0, 4) / 4 * 20;
      var score = Math.round(attScore + ansScore + accScore + dmScore);
      var level = score >= 60 ? "活跃" : score >= 30 ? "一般" : "待关注";
      return {name: st.name, score: score, level: level, attendance: st.attendance, answered: st.answered || 0, accuracy: st.accuracy, danmaku: st.danmaku || 0};
    }).sort(function(a, b){ if(b.score !== a.score) return b.score - a.score; return a.name.localeCompare(b.name, "zh-CN"); });
    var silentNames = profiles.filter(function(p){ return p.answered === 0 && p.danmaku === 0; }).map(function(p){ return p.name; });
    var countLevel = function(lv){ return profiles.filter(function(p){ return p.level === lv; }).length; };
    return {
      formula: "考勤25（已签到15/已签退25）+ 作答30（作答题目占比）+ 正确率25（客观题正确率）+ 互动20（弹幕最多4条计满）",
      total: profiles.length,
      activeCount: countLevel("活跃"), normalCount: countLevel("一般"), quietCount: countLevel("待关注"),
      silentCount: silentNames.length, silentNames: silentNames,
      top: profiles.slice(0, 5),
      students: profiles
    };
  }
  function projectStudentReport(full, name){
    var nm = trim(name);
    var mine = (full.students || []).filter(function(st){ return st.name === nm; })[0] || null;
    var qs = (full.questions || []).map(function(q){
      var my = null;
      (q.answers || []).forEach(function(a){ if(a.name === nm) my = a; });
      return {id: q.id, type: q.type, stem: q.stem, options: q.options, answerIndex: q.answerIndex, answerLabel: q.answerLabel, explanation: q.explanation,
        answered: q.answered, accuracy: q.accuracy, distribution: q.distribution,
        myAnswer: my ? {choice: my.choice, choiceLabel: my.choiceLabel, correct: my.correct, text: my.text, created_at: my.created_at} : null};
    });
    var me = mine ? {name: mine.name, answered: mine.answered, objectiveAnswered: mine.objectiveAnswered, correct: mine.correct, accuracy: mine.accuracy, subjective: mine.subjective, danmaku: mine.danmaku, attendance: mine.attendance, inTime: mine.inTime, outTime: mine.outTime}
      : {name: nm, answered: 0, objectiveAnswered: 0, correct: 0, accuracy: null, subjective: 0, danmaku: 0, attendance: "未签到", inTime: "", outTime: ""};
    return {room: full.room, generatedAt: full.generatedAt, endedAt: full.endedAt || "", summary: full.summary, questions: qs, me: me};
  }
  function fetchReport(room, name){
    var r = trim(room) || roomOf();
    var saved = state.data.reports && state.data.reports[r];
    var lr = getLastReportInfo();
    var isTeacherReq = !!(state.identity && state.identity.role === "teacher") ||
      (!trim(name) && !!(saved && lr && lr.room === r));
    if(isTeacherReq){
      if(saved) return Promise.resolve({ok: true, ended: true, endedAt: saved.ended_at, report: saved.report});
      return Promise.resolve({ok: true, ended: false, endedAt: "", report: buildMockReport(r)});
    }
    if(saved) return Promise.resolve({ok: true, ended: true, endedAt: saved.ended_at, report: projectStudentReport(saved.report, name)});
    return Promise.resolve({ok: true, ended: false});
  }
  function endClass(room){
    if(!state.identity || state.identity.role !== "teacher") return Promise.reject(new Error("仅教师端可结束课堂并生成报告"));
    var r = trim(room) || roomOf();
    var report = buildMockReport(r);
    report.endedAt = new Date().toISOString();
    if(!state.data.reports) state.data.reports = {};
    state.data.reports[r] = {ended_at: report.endedAt, report: report};
    /* 往期报告归档：跨课堂保留（仅 clearAll 清空），供非开课时间学生回看 */
    if(!Array.isArray(state.data.reportHistory)) state.data.reportHistory = [];
    var histId = "R" + Date.now().toString(36) + "-" + (state.data.reportHistory.length + 1);
    state.data.reportHistory.push({id: histId, room: r, ended_at: report.endedAt, ended_by: "", report: JSON.parse(JSON.stringify(report))});
    if(state.data.reportHistory.length > 30) state.data.reportHistory = state.data.reportHistory.slice(-30);
    setLastReport({room: r, reportId: histId, endedAt: report.endedAt});
    /* 结束课堂：清空本节课互动数据，报告保留供课后查看 */
    state.data.danmaku = [];
    state.data.questions = [];
    state.data.answers = [];
    state.data.attendance = {};
    state.data.deviceNames = {};
    state.data.attendanceLog = [];
    state.data.attWindow = null;
    state.data.classActive = false;
    /* 课堂码沿用：恢复本次所用课堂码，下一节课可直接用原码进入；结束期间学生端不能进入 */
    state.usedTeacherCodes = [];
    try { localStorage.removeItem(CODE_KEY); } catch(e){}
    var lastCode = load(LAST_CODE_KEY, null);
    if(lastCode) save(CODE_KEY, lastCode);
    persist();
    return Promise.resolve({ok: true, ended: true, endedAt: report.endedAt, report: report, codeReused: true, classActive: false,
      reportId: histId, reportToken: "mock-" + histId});
  }
  function reopenClass(room){
    if(!state.identity || state.identity.role !== "teacher") return Promise.reject(new Error("仅教师端可重新开放课堂"));
    var r = trim(room) || roomOf();
    if(state.data.reports) delete state.data.reports[r];
    /* 重新开放课堂：课堂恢复进行中，学生端可重新进入 */
    state.data.classActive = true;
    persist();
    return Promise.resolve({ok: true, ended: false, classActive: true});
  }

  /* 往期课堂报告（非开课时间学生可回看，但不能进入上课页面）：
     列表只给摘要；回看走 projectStudentReport 投影，不含他人姓名与答卷 */
  function listPastReports(room, name){
    var r = trim(room) || CFG.defaultRoom;
    var nm = trim(name);
    var hist = Array.isArray(state.data.reportHistory) ? state.data.reportHistory : [];
    return Promise.resolve(hist.filter(function(x){ return x.room === r && x.report; }).slice().reverse().map(function(x){
      var hs = (x.report && x.report.summary) || {};
      var item = {id: x.id, room: x.room, endedAt: x.ended_at || "", generatedAt: (x.report && x.report.generatedAt) || "",
        summary: {totalQuestions: hs.totalQuestions || 0, participantsAnswered: hs.participantsAnswered || 0,
          overallAccuracy: (hs.overallAccuracy == null ? null : hs.overallAccuracy),
          attendanceIn: hs.attendanceIn || 0, totalDanmaku: hs.totalDanmaku || 0}};
      if(nm){
        var st = ((x.report && x.report.students) || []).filter(function(s){ return s.name === nm; })[0];
        item.mine = st ? {answered: st.answered || 0, accuracy: (st.accuracy == null ? null : st.accuracy), danmaku: st.danmaku || 0, attendance: st.attendance || "未签到"} : null;
      }
      return item;
    }));
  }
  function fetchPastReport(id, name, room){
    var r = trim(room) || CFG.defaultRoom;
    var hit = (state.data.reportHistory || []).filter(function(x){ return x.id === id && x.room === r && x.report; })[0];
    if(!hit) return Promise.resolve({ok: false, error: "往期报告不存在或已过期"});
    var sr = projectStudentReport(hit.report, name || "");
    sr.endedAt = hit.ended_at || sr.endedAt || "";
    return Promise.resolve({ok: true, id: hit.id, room: hit.room, endedAt: hit.ended_at || "", report: sr});
  }
  /* 只读报告分享（单机模式同口径）：教师生成冻结快照 + 有效期，持链接者只能只读查看；
     快照存本浏览器 localStorage（同一浏览器多标签可打开），过期即失效 */
  function createReportShare(room, reportId){
    var r = trim(room) || roomOf();
    var lr = getLastReportInfo();
    var isTeacher = !!(state.identity && state.identity.role === "teacher");
    if(!isTeacher && !(reportId && lr && lr.reportId === reportId && lr.room === r)) return Promise.reject(new Error("仅教师端可生成只读分享链接"));
    var snap = null, endedAt = "";
    if(reportId){
      var hit = (state.data.reportHistory || []).filter(function(x){ return x.id === reportId && x.room === r && x.report; })[0];
      if(hit){ snap = hit.report; endedAt = hit.ended_at || snap.endedAt || ""; }
    } else {
      var rec = state.data.reports && state.data.reports[r];
      if(rec && rec.report){ snap = rec.report; endedAt = rec.ended_at || snap.endedAt || ""; }
    }
    if(!snap) return Promise.reject(new Error("暂无已固化报告可分享，请先结束课堂生成报告"));
    if(!Array.isArray(state.data.reportShares)) state.data.reportShares = [];
    var nowMs = Date.now();
    state.data.reportShares = state.data.reportShares.filter(function(x){ return !(Date.parse(x.expiresAt) < nowMs); });
    var token = "ms" + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
    var expiresAt = new Date(nowMs + 7 * 24 * 3600 * 1000).toISOString();
    state.data.reportShares.push({
      token: token, room: r, createdAt: new Date(nowMs).toISOString(), expiresAt: expiresAt,
      endedAt: endedAt, createdBy: (state.identity && state.identity.nickname) || "",
      report: JSON.parse(JSON.stringify(snap))
    });
    if(state.data.reportShares.length > 50) state.data.reportShares = state.data.reportShares.slice(-50);
    persist();
    return Promise.resolve({ok: true, readOnly: true, token: token, expiresAt: expiresAt, room: r});
  }
  function fetchSharedReport(token){
    var tk = trim(token);
    var hit = (state.data.reportShares || []).filter(function(x){ return x.token === tk; })[0];
    if(!hit) return Promise.resolve({ok: false, error: "只读分享链接不存在或已过期"});
    if(Date.parse(hit.expiresAt) < Date.now()) return Promise.resolve({ok: false, error: "只读分享链接已过期"});
    return Promise.resolve({ok: true, readOnly: true, room: hit.room, createdAt: hit.createdAt, expiresAt: hit.expiresAt, endedAt: hit.endedAt, report: hit.report});
  }
  function poll(task, ms){
    var timer = null, stopped = false;
    function run(){
      if(stopped) return;
      Promise.resolve().then(task).catch(function(){});
    }
    run();
    timer = setInterval(run, ms || CFG.pollMs);
    return function(){ stopped = true; clearInterval(timer); };
  }

  function clearAll(){
    state.data = {danmaku: [], questions: [], answers: [], attendance: {}, deviceNames: {}, attendanceLog: [], attWindow: null, reports: {}, reportHistory: [], reportShares: [], classActive: false, room: CFG.defaultRoom, seq: {danmaku: 0, questions: 0, answers: 0, attendance: 0}};
    state.usedTeacherCodes = [];
    try {
      localStorage.removeItem(DATA_KEY);
      localStorage.removeItem(CODE_KEY);
      localStorage.removeItem(LAST_CODE_KEY);
      localStorage.removeItem(LAST_REPORT_KEY);
      localStorage.removeItem(ID_KEY);
      localStorage.removeItem("isad_classflow_roster_v1");
    } catch(e){}
    clearIdentity();
  }

  state.identity = loadIdentity();
  state.data = load(DATA_KEY, state.data);
  if(typeof state.data.classActive !== "boolean") state.data.classActive = false;
  if(!trim(state.data.room)) state.data.room = CFG.defaultRoom;
  if(!state.data.reports) state.data.reports = {};
  if(!Array.isArray(state.data.reportHistory)) state.data.reportHistory = [];
  if(!Array.isArray(state.data.reportShares)) state.data.reportShares = [];

  window.ClassFlowCloud = {
    config: CFG,
    ready: function(){ return Promise.resolve(true); },
    getIdentity: function(){ return state.identity; },
    setIdentity: setIdentity,
    clearIdentity: clearIdentity,
    enterRoom: enterRoom,
    leaveRoom: leaveRoom,
    setDemoCode: setDemoCode,
    hasDemoCode: hasDemoCode,
    hasTeacherSession: hasTeacherSession,
    canResumeTeacher: canResumeTeacher,
    resumeTeacher: resumeTeacher,
    checkTeacherCode: checkTeacherCode,
    getTeacherToken: getTeacherToken,
    getDeviceId: getDeviceId,
    checkIn: checkIn,
    checkOut: checkOut,
    fetchAttendance: fetchAttendance,
    fetchAttendanceWindow: fetchAttendanceWindow,
    saveAttendanceWindow: saveAttendanceWindow,
    fetchMyAnswers: fetchMyAnswers,
    fetchReport: fetchReport,
    getLastReportInfo: getLastReportInfo,
    fetchLastReport: fetchLastReport,
    getReportToken: function(){ var lr = getLastReportInfo(); return lr ? ("mock-" + lr.reportId) : null; },
    listPastReports: listPastReports,
    fetchPastReport: fetchPastReport,
    createReportShare: createReportShare,
    fetchSharedReport: fetchSharedReport,
    endClass: endClass,
    reopenClass: reopenClass,
    sync: sync,
    saveRoster: saveRoster,
    loadRoster: loadRoster,
    sendDanmaku: sendDanmaku,
    fetchDanmaku: fetchDanmaku,
    hideDanmaku: hideDanmaku,
    publishQuestion: publishQuestion,
    fetchQuestions: fetchQuestions,
    withdrawQuestion: withdrawQuestion,
    submitAnswer: submitAnswer,
    fetchAnswers: fetchAnswers,
    poll: poll,
    clearAll: clearAll
  };
})();

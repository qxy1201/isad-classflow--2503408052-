/* ===========================================================
   ClassFlow 局域网共享云端适配层（Week16 增补）
   由 server/lan-server.js 在返回 index.html 时自动替换 mock-cloud.js 注入；
   接口与 classflow-cloud.js / mock-cloud.js 完全一致（15 个方法），
   使 05-实施成果/classflow.js 在局域网模式下同样无需改动。
   数据由教师机服务端共享，身份仍存本浏览器 localStorage；
   A3 课堂码只发服务端校验，服务端仅存 SHA-256 哈希并一次性消费。
   =========================================================== */
(function(){
  "use strict";

  var ID_KEY = "isad_classflow_live_identity_v1";
  var TOKEN_KEY = "isad_classflow_teacher_token_v1";
  var DEVICE_KEY = "isad_classflow_device_id_v1";
  var REPORT_KEY = "isad_classflow_last_report_v1";
  var CFG = {
    endpoint: "lan://classroom-server",
    publishableKey: "lan-classroom-only",
    defaultRoom: "ISAD-2026",
    pollMs: 2000,
    mode: "lan"
  };

  var state = {identity: null, token: null};

  function trim(v){ return String(v == null ? "" : v).trim(); }
  function loadIdentity(){
    try {
      var obj = JSON.parse(localStorage.getItem(ID_KEY) || "null");
      return obj && obj.role && obj.nickname ? obj : null;
    } catch(e){ return null; }
  }
  function setIdentity(role, room, nickname){
    state.identity = {role: role, room: trim(room) || CFG.defaultRoom, nickname: trim(nickname) || "同学"};
    try { localStorage.setItem(ID_KEY, JSON.stringify(state.identity)); } catch(e){}
    syncHeartbeat();
    return state.identity;
  }
  function clearIdentity(){
    state.identity = null;
    try { localStorage.removeItem(ID_KEY); } catch(e){}
    syncHeartbeat();
  }
  /* 同课堂同姓名只允许一台设备在线：进入时占用、心跳续期、切换身份释放 */
  function enterRoom(role, room, nickname){
    var id = {role: role, room: trim(room) || CFG.defaultRoom, nickname: trim(nickname)};
    var payload = {identity: id, deviceId: getDeviceId()};
    /* 教师端进入时附上会话令牌：服务端据此把该课堂号记为「正在开课的课堂号」，学生须填对才能进 */
    if(role === "teacher"){
      var tok = getTeacherToken();
      if(tok) payload.token = tok;
    }
    return api("/api/enter", "POST", payload)
      .then(function(d){ return {ok: !!(d && d.ok)}; })
      .catch(function(e){ return {ok: false, error: (e && e.message) || "进入课堂失败"}; });
  }
  function leaveRoom(){
    var id = state.identity;
    if(!id) return Promise.resolve(true);
    if(id.role === "teacher"){
      /* 教师切换身份：主动上报离线，不再占用「教师在线」，本设备令牌仍可恢复 */
      var tok = getTeacherToken();
      if(tok) return api("/api/teacher/offline", "POST", {token: tok}).then(function(){ return true; }).catch(function(){ return true; });
      return Promise.resolve(true);
    }
    return api("/api/leave", "POST", {identity: id, deviceId: getDeviceId()})
      .then(function(){ return true; }).catch(function(){ return false; });
  }
  function roomOf(){ return (state.identity && state.identity.room) || CFG.defaultRoom; }

  /* 上节课报告记录：结束课堂时服务端返回一次性「报告令牌 + 归档 id」，存本机；
     仅用于查看该节详细报告与生成只读分享（服务端报告令牌不授予任何设码/恢复会话权限），
     新课堂开始、重设课堂码或重置数据时清空 */
  function getLastReportInfo(){
    try {
      var o = JSON.parse(localStorage.getItem(REPORT_KEY) || "null");
      return (o && o.token && o.room && o.reportId) ? o : null;
    } catch(e){ return null; }
  }
  function saveLastReport(info){
    try { localStorage.setItem(REPORT_KEY, JSON.stringify(info)); } catch(e){}
  }
  function clearLastReport(){
    try { localStorage.removeItem(REPORT_KEY); } catch(e){}
  }
  function fetchLastReport(){
    var lr = getLastReportInfo();
    if(!lr) return Promise.reject(new Error("暂无上节课课堂报告"));
    return api("/api/reports?room=" + encodeURIComponent(lr.room) +
      "&id=" + encodeURIComponent(lr.reportId) +
      "&reportToken=" + encodeURIComponent(lr.token), "GET");
  }

  /* 设备唯一标识：同一浏览器持久保存，用于防止同一设备以多个姓名签到 */
  function getDeviceId(){
    try {
      var id = localStorage.getItem(DEVICE_KEY);
      if(id && id.length >= 8) return id;
      id = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
      localStorage.setItem(DEVICE_KEY, id);
      return id;
    } catch(e){
      if(!state.deviceId) state.deviceId = "dev-" + Date.now().toString(36) + Math.random().toString(36).slice(2);
      return state.deviceId;
    }
  }

  function withShare(path){
    var suf = window.__CF_SUF || "";
    if(!suf) return path;
    return path + (path.indexOf("?") > -1 ? "&" : "?") + suf.replace(/^\?/, "");
  }
  function api(path, method, body){
    var opt = {method: method || "GET", headers: {"Content-Type": "application/json"}};
    if(body !== undefined) opt.body = JSON.stringify(body);
    return fetch(withShare(path), opt).then(function(r){
      return r.json().catch(function(){ return {}; }).then(function(d){
        if(!r.ok) throw new Error(d.error || ("请求失败 " + r.status));
        return d;
      });
    });
  }
  function post(path, body){
    var payload = Object.assign({}, body || {});
    if(state.identity) payload.identity = state.identity;
    return api(path, "POST", payload);
  }

  function loadToken(){
    try { state.token = localStorage.getItem(TOKEN_KEY) || null; } catch(e){ state.token = null; }
    return state.token;
  }
  function getTeacherToken(){ return state.token || loadToken(); }
  /* ---------------- 教师在线心跳（与轮询分离：切到其他标签页/PPT 时仍保持在线） ---------------- */
  var hbTimer = null;
  var HB_MS = 20000;
  function pingTeacher(){
    var tok = getTeacherToken();
    if(!tok || !state.identity || state.identity.role !== "teacher") return;
    api("/api/teacher/ping?token=" + encodeURIComponent(tok), "GET").catch(function(){});
  }
  function syncHeartbeat(){
    var should = !!(state.identity && state.identity.role === "teacher" && getTeacherToken());
    if(should){
      if(!hbTimer && typeof setInterval === "function"){
        hbTimer = setInterval(pingTeacher, HB_MS);
        pingTeacher();
      }
    } else if(hbTimer){
      clearInterval(hbTimer); hbTimer = null;
    }
  }
  /* 关闭/刷新页面时上报离线，避免教师已离开仍显示「已有教师在线」 */
  function beaconTeacherOffline(){
    var tok = getTeacherToken();
    if(!tok || !state.identity || state.identity.role !== "teacher") return;
    if(typeof fetch !== "function") return;
    try {
      fetch(withShare("/api/teacher/offline"), {
        method: "POST", keepalive: true,
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify({token: tok})
      }).catch(function(){});
    } catch(e){}
  }
  function setDemoCode(raw, token){
    var code = trim(raw);
    if(!code) return Promise.resolve(false);
    var body = {code: code, deviceId: getDeviceId()};
    var t = token || getTeacherToken();
    if(t) body.token = t;
    return api("/api/code", "POST", body).then(function(){
      state.token = null;
      try { localStorage.removeItem(TOKEN_KEY); } catch(e){}
      clearLastReport();
      syncHeartbeat();
      return true;
    }).catch(function(){ return false; });
  }
  function hasDemoCode(){
    return api("/api/hello", "GET").then(function(d){ return !!(d && d.hasCode); }).catch(function(){ return false; });
  }
  function hasTeacherSession(){
    return api("/api/hello", "GET").then(function(d){ return !!(d && d.hasTeacherSession); }).catch(function(){ return false; });
  }
  /* 本设备（令牌或当初设码/验码的设备）能否免码恢复教师端：与「教师是否在线」解耦，
     即使教师暂时离线，只要会话未被新码/结束课堂清掉，本设备仍可一键恢复 */
  function canResumeTeacher(){
    var dev = getDeviceId(), tok = getTeacherToken();
    return api("/api/hello?deviceId=" + encodeURIComponent(dev) + (tok ? "&token=" + encodeURIComponent(tok) : ""), "GET")
      .then(function(d){ return !!(d && d.teacherSessionValid); })
      .catch(function(){ return false; });
  }
  /* 原教师恢复：服务端校验令牌或设备后轮换令牌，避免旧令牌长期有效 */
  function resumeTeacher(){
    return api("/api/session/resume", "POST", {token: getTeacherToken(), deviceId: getDeviceId()})
      .then(function(d){
        if(!(d && d.ok && d.token)) throw new Error("恢复教师端失败");
        state.token = d.token;
        try { localStorage.setItem(TOKEN_KEY, d.token); } catch(e){}
        clearLastReport();
        syncHeartbeat();
        return true;
      });
  }
  function checkTeacherCode(code){
    return api("/api/code/check", "POST", {code: trim(code), deviceId: getDeviceId()})
      .then(function(d){
        if(!(d && d.ok)) return false;
        if(d.token){
          state.token = d.token;
          try { localStorage.setItem(TOKEN_KEY, d.token); } catch(e){}
        }
        clearLastReport();
        syncHeartbeat();
        return true;
      })
      .catch(function(){ return false; });
  }
  function saveRoster(json){
    var payload = {roster: String(json == null ? "" : json), token: getTeacherToken()};
    return api("/api/roster", "POST", payload).then(function(d){ return !!d.ok; });
  }
  function loadRoster(){
    return api("/api/roster", "GET").then(function(d){ return d && d.roster ? d.roster : null; })
      .catch(function(){ return null; });
  }

  function sendDanmaku(text){
    if(!state.identity) return Promise.reject(new Error("请先进入课堂"));
    return post("/api/danmaku", {text: trim(text).slice(0, 200)});
  }
  function fetchDanmaku(sinceId, limit){
    var cap = Math.min(parseInt(limit, 10) || 50, 100);
    return api("/api/danmaku?room=" + encodeURIComponent(roomOf()) + "&since=" + (parseInt(sinceId, 10) || 0) + "&limit=" + cap, "GET");
  }
  function hideDanmaku(id){
    if(!state.identity || state.identity.role !== "teacher") return Promise.reject(new Error("仅教师可隐藏弹幕"));
    return post("/api/danmaku/hide", {id: Number(id)});
  }
  function publishQuestion(q){
    if(!state.identity || state.identity.role !== "teacher") return Promise.reject(new Error("仅教师可发布题目"));
    return post("/api/questions", {q: q});
  }
  function fetchQuestions(sinceId){
    return api("/api/questions?room=" + encodeURIComponent(roomOf()) + "&since=" + (parseInt(sinceId, 10) || 0), "GET");
  }
  function withdrawQuestion(id){
    if(!state.identity || state.identity.role !== "teacher") return Promise.reject(new Error("仅教师可撤回题目"));
    return post("/api/questions/withdraw", {id: Number(id)});
  }
  function submitAnswer(questionId, choice, text){
    if(!state.identity) return Promise.reject(new Error("请先进入课堂"));
    var body = {question_id: parseInt(questionId, 10), choice: parseInt(choice, 10)};
    if(text) body.text = String(text);
    return post("/api/answers", body);
  }
  function fetchAnswers(questionId){
    return api("/api/answers?room=" + encodeURIComponent(roomOf()) + "&question_id=" + parseInt(questionId, 10), "GET");
  }
  function checkIn(nickname){
    if(!state.identity || state.identity.role !== "student") return Promise.resolve({ok: false, error: "仅学生端可签到"});
    return post("/api/attendance/in", {deviceId: getDeviceId(), nickname: trim(nickname || state.identity.nickname)})
      .catch(function(e){ return {ok: false, error: e.message}; });
  }
  function checkOut(){
    if(!state.identity || state.identity.role !== "student") return Promise.resolve({ok: false, error: "仅学生端可签退"});
    return post("/api/attendance/out", {deviceId: getDeviceId()})
      .catch(function(e){ return {ok: false, error: e.message}; });
  }
  function fetchAttendance(){
    return api("/api/attendance?room=" + encodeURIComponent(roomOf()), "GET");
  }
  function fetchAttendanceWindow(){
    return api("/api/attendance/window", "GET").then(function(d){ return d && d.window ? d.window : null; }).catch(function(){ return null; });
  }
  function saveAttendanceWindow(win){
    var payload = Object.assign({}, win || {});
    payload.token = getTeacherToken();
    return api("/api/attendance/window", "POST", payload);
  }
  function fetchMyAnswers(room, name){
    return api("/api/answers?room=" + encodeURIComponent(room || roomOf()) + "&name=" + encodeURIComponent(name || ""), "GET")
      .catch(function(){ return []; });
  }
  /* 课堂报告：教师端详细报告（带令牌），学生端课堂结束后只看本人投影 */
  function fetchReport(room, name){
    var p = "/api/report?room=" + encodeURIComponent(room || roomOf());
    if(name){
      /* 学生端投影：带姓名不带教师令牌，避免同设备教师令牌误取详细报告 */
      p += "&name=" + encodeURIComponent(name);
    } else {
      var tok = getTeacherToken();
      if(tok) p += "&token=" + encodeURIComponent(tok);
      var lr = getLastReportInfo();
      if(lr && lr.token) p += "&reportToken=" + encodeURIComponent(lr.token);
    }
    return api(p, "GET");
  }
  /* 往期课堂报告：非开课时间学生可回看（列表仅摘要；带姓名附本人正确率摘要用于趋势对比；单份按姓名取本人投影，不含他人姓名） */
  function listPastReports(room, name){
    return api("/api/reports?room=" + encodeURIComponent(room || roomOf()) +
      (name ? "&name=" + encodeURIComponent(name) : ""), "GET")
      .then(function(d){ return (d && d.reports) || []; })
      .catch(function(){ return []; });
  }
  function fetchPastReport(id, name, room){
    return api("/api/reports?room=" + encodeURIComponent(room || roomOf()) +
      "&id=" + encodeURIComponent(id || "") + "&name=" + encodeURIComponent(name || ""), "GET");
  }
  /* 只读报告分享：教师生成只读快照链接（需教师令牌），任何持链接者只读查看；写接口仍照常校验 */
  function createReportShare(room, reportId){
    var lr = getLastReportInfo();
    var body = {
      room: room || roomOf(), reportId: reportId || "", token: getTeacherToken(),
      by: (state.identity && state.identity.nickname) || ""
    };
    if(lr && lr.token) body.reportToken = lr.token;
    if(!body.reportId && lr && lr.reportId && (!room || room === lr.room)) body.reportId = lr.reportId;
    return api("/api/report/share", "POST", body);
  }
  function fetchSharedReport(token){
    return api("/api/report/shared?token=" + encodeURIComponent(token || ""), "GET");
  }
  function endClass(room){
    var r = room || roomOf();
    return post("/api/report/end", {room: r, token: getTeacherToken(), by: (state.identity && state.identity.nickname) || ""})
      .then(function(d){
        if(d && d.ok && d.reportToken){
          saveLastReport({token: d.reportToken, room: r, reportId: d.reportId || "", endedAt: d.endedAt || ""});
        }
        return d;
      });
  }
  function reopenClass(room){
    return post("/api/report/reopen", {room: room || roomOf(), token: getTeacherToken()});
  }
  function sync(since){
    var s = since || {};
    var me = state.identity;
    var syncTok = (me && me.role === "teacher") ? getTeacherToken() : "";
    return api("/api/sync?room=" + encodeURIComponent(roomOf()) +
      "&sinceDm=" + (parseInt(s.dm, 10) || 0) +
      "&sinceQ=" + (parseInt(s.q, 10) || 0) +
      "&sinceAtt=" + (parseInt(s.att, 10) || 0) +
      (me ? "&role=" + encodeURIComponent(me.role) + "&name=" + encodeURIComponent(me.nickname) + "&deviceId=" + encodeURIComponent(getDeviceId()) : "") +
      (syncTok ? "&token=" + encodeURIComponent(syncTok) : ""), "GET");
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
    return api("/api/reset", "POST", {}).then(function(){
      state.token = null;
      try {
        localStorage.removeItem("isad_classflow_roster_v1");
        localStorage.removeItem(TOKEN_KEY);
        localStorage.removeItem(REPORT_KEY);
      } catch(e){}
      clearIdentity();
      syncHeartbeat();
    });
  }

  state.identity = loadIdentity();
  loadToken();
  syncHeartbeat();
  if(typeof window !== "undefined" && window.addEventListener){
    window.addEventListener("pagehide", beaconTeacherOffline);
  }
  window.ClassFlowCloud = {
    config: CFG,
    ready: function(){ return api("/api/hello", "GET").then(function(){ return true; }); },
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
    getReportToken: function(){ var lr = getLastReportInfo(); return lr ? lr.token : null; },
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

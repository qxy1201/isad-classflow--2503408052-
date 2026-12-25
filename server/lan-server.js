/* ===========================================================
   ClassFlow 局域网课堂服务器（零外部依赖，仅用 Node.js 内置模块）
   用途：教室电脑启动后，全班连同一 Wi-Fi，用浏览器访问
         http://<教师机局域网IP>:8080/index.html 共享弹幕、题目与答卷。
   特点：① 不改 05-实施成果/classflow.js，仅在返回 index.html 时
            把 mock-cloud.js 注入替换为 lan-cloud.js（15 个接口一致）；
         ② 数据存于 server/lan-db.json（已加入 .gitignore，不入库）；
         ③ 保留 A3 一次性课堂码（服务端只存 SHA-256 哈希，一次性消费）；
         ④ 题目读取接口不含答案列，与云端列级权限一致。
   边界：HTTP 局域网无 TLS；昵称与角色由前端提交，课堂码抬高冒充门槛
         但不防抓包伪造；仅限可信 WiFi 课堂使用，不要暴露公网。
   启动：node server/lan-server.js   （或双击根目录 ClassFlow.cmd）
   =========================================================== */
"use strict";

var http = require("http");
var fs = require("fs");
var path = require("path");
var os = require("os");
var crypto = require("crypto");

var ROOT = path.resolve(__dirname, "..");
var PORT = parseInt(process.env.PORT || "8080", 10);
var HOST = process.env.HOST || "0.0.0.0";
var DB_FILE = process.env.CLASSROOM_DB_FILE
  ? path.resolve(process.env.CLASSROOM_DB_FILE)
  : path.join(__dirname, "lan-db.json");

function emptyDb(){
  return {
    danmaku: [], questions: [], answers: [],
    seq: {danmaku: 0, questions: 0, answers: 0, attendance: 0},
    code: null, lastCode: null, classActive: false, classSeenAt: 0, room: "ISAD-2026",
    usedCodes: [], sessions: [], sessionSeen: {}, teacherDevices: [], roster: null,
    attendance: {}, deviceNames: {}, attendanceLog: [],
    attWindow: null, reports: {}, reportHistory: [], reportShares: [], reportTokens: []
  };
}

var db = emptyDb();
try {
  if(fs.existsSync(DB_FILE)){
    var loaded = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
    db = Object.assign(emptyDb(), loaded);
    db.seq = Object.assign(emptyDb().seq, loaded.seq || {});
  }
} catch(e){
  console.warn("[ClassFlow LAN] 读取旧数据失败，已使用空数据：" + e.message);
}

var persistTimer = null;
function persist(){
  if(persistTimer) return;
  persistTimer = setTimeout(function(){
    persistTimer = null;
    try {
      var tmp = DB_FILE + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify(db, null, 2), "utf8");
      fs.renameSync(tmp, DB_FILE);
    } catch(e){
      console.error("[ClassFlow LAN] 保存数据失败：" + e.message);
    }
  }, 30);
}

function trim(v){ return String(v == null ? "" : v).trim(); }
function sha256(str){ return crypto.createHash("sha256").update(String(str), "utf8").digest("hex"); }
function nowIso(){ return new Date().toISOString(); }
/* 在线记录（仅内存，不写入库）：同一姓名可在多台设备进入（如电脑换手机），30 秒无心跳自动释放；
   不再以“姓名已被别的设备占用”拒绝进入，仅记录最新活跃设备 */
var presence = {};
var PRESENCE_TTL = 30000;
function presenceKey(room, name){ return trim(room || "ISAD-2026") + "::" + trim(name); }
function prunePresence(){
  var now = Date.now();
  Object.keys(presence).forEach(function(k){ if(now - presence[k].lastSeen > PRESENCE_TTL) delete presence[k]; });
}
/* 教师在线判定：会话最近一次活跃（令牌使用/心跳轮询）在 TTL 内才算在线（默认 150 秒，可用环境变量覆盖）。
   主动离线或被清理时仅把 sessionSeen 归零/删除，不立即销毁会话凭据，原教师设备仍可恢复；
   新课堂设定课堂码或结束课堂会清空旧会话与旧教师设备，避免旧设备永久占用教师端。 */
var TEACHER_TTL = parseInt(process.env.CLASSROOM_TEACHER_TTL_MS || "150000", 10);
if(!(TEACHER_TTL > 0)) TEACHER_TTL = 150000;
function sessionSeenMap(){
  if(!db.sessionSeen || typeof db.sessionSeen !== "object") db.sessionSeen = {};
  return db.sessionSeen;
}
function sessionExists(token){
  var t = trim(token);
  return !!(t && Array.isArray(db.sessions) && db.sessions.indexOf(t) > -1);
}
function trimSessionSeen(){
  var seen = sessionSeenMap();
  Object.keys(seen).forEach(function(t){ if(!Array.isArray(db.sessions) || db.sessions.indexOf(t) === -1) delete seen[t]; });
}
function touchSession(token){
  if(!sessionExists(token)) return false;
  var now = Date.now();
  sessionSeenMap()[trim(token)] = now;
  db.classSeenAt = now;
  return true;
}
/* 是否存在在线教师：只认 TTL 内活跃过的会话，不再把历史会话当成在线 */
function teacherOnline(){
  if(!Array.isArray(db.sessions) || !db.sessions.length) return false;
  var seen = sessionSeenMap(), now = Date.now();
  for(var i = 0; i < db.sessions.length; i++){
    var ts = seen[db.sessions[i]];
    if(typeof ts === "number" && ts > 0 && now - ts <= TEACHER_TTL) return true;
  }
  return false;
}
/* 课堂是否进行中：教师验证课堂码/恢复教师端即开课，结束课堂即下课。
   以教师有效在线为准，并给予 TEACHER_TTL 宽限（教师刷新页面/切标签短暂离线不打断课堂）；
   教师离开超过 TTL（关闭浏览器/断线未下课）后课堂自动失效，学生端不能进入与互动。
   非课堂期间（未开课、已结束或教师已离开超时）学生端不能进入与互动。 */
function lastTeacherSeen(){
  var seen = sessionSeenMap(), m = 0;
  Object.keys(seen).forEach(function(t){ var v = seen[t]; if(typeof v === "number" && v > m) m = v; });
  return m;
}
function classOpen(room){
  var r = trim(room) || "ISAD-2026";
  if(!db.classActive) return false;
  if(db.reports && db.reports[r]) return false;
  if(teacherOnline()) return true;
  var last = Math.max(db.classSeenAt || 0, lastTeacherSeen());
  return last > 0 && (Date.now() - last) <= TEACHER_TTL;
}
/* 教师发布的签到/签退允许时间段：HH:MM（本地时间），支持跨零点（如 23:50–00:20） */
function hhmmNow(){ var d = new Date(); return ("0" + d.getHours()).slice(-2) + ":" + ("0" + d.getMinutes()).slice(-2); }
function validHHMM(v){ return /^([01]\d|2[0-3]):[0-5]\d$/.test(trim(v)); }
function toMinOfDay(t){ var p = String(t || "").split(":"); return (parseInt(p[0], 10) || 0) * 60 + (parseInt(p[1], 10) || 0); }
/* 校验时段：格式、成对、开始≠结束、签到与签退不冲突（两段不能重叠，签退须在签到结束之后） */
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
/* 默认开启时间限制：只要教师发布了时段，就按本机时间强制校验（不再有关闭开关） */
function inAttWindow(win, action){
  if(!win) return {ok: true, open: true};
  var s = action === "out" ? win.outStart : win.inStart;
  var e = action === "out" ? win.outEnd : win.inEnd;
  if(!s || !e){
    if(action === "in") return {ok: false, open: false, missing: true, error: "教师尚未设置签到时段，暂不能签到"};
    return {ok: true, open: true};
  }
  var now = hhmmNow();
  var pass = s <= e ? (now >= s && now <= e) : (now >= s || now <= e);
  return pass ? {ok: true, open: true, start: s, end: e, now: now}
    : {ok: false, open: false, start: s, end: e, now: now, action: action,
       error: "当前不在教师开放的" + (action === "out" ? "签退" : "签到") + "时段（" + s + "–" + e + "），现在是 " + now};
}

function attendanceSnapshot(room){
  var r = room || "ISAD-2026";
  var signedIn = Object.keys(db.attendance).map(function(k){ return db.attendance[k]; })
    .filter(function(x){ return x.room === r; })
    .sort(function(a, b){ return a.ts - b.ts; });
  var inIds = {};
  signedIn.forEach(function(x){ inIds[x.deviceId] = true; });
  var lastOut = {};
  db.attendanceLog.forEach(function(x){
    if(x.room === r && x.action === "out") lastOut[x.deviceId] = x;
  });
  var signedOut = Object.keys(lastOut).filter(function(k){ return !inIds[k]; })
    .map(function(k){
      var out = lastOut[k];
      var ins = db.attendanceLog.filter(function(y){ return y.deviceId === k && y.action === "in"; });
      var entry = ins.length ? ins[ins.length - 1] : null;
      return {deviceId: k, nickname: out.nickname, room: r, inTime: entry ? entry.time : "", outTime: out.time};
    }).sort(function(a, b){ return (a.inTime || "").localeCompare(b.inTime || ""); });
  return {
    signedIn: signedIn,
    signedOut: signedOut,
    count: {in: signedIn.length, out: signedOut.length, total: signedIn.length + signedOut.length},
    log: db.attendanceLog.filter(function(x){ return x.room === r; }).slice(-200).reverse(),
    seq: db.seq.attendance
  };
}

function roundPct(n, d){ return d > 0 ? Math.round(n * 100 / d) : null; }
function rosterStudents(){
  var out = [];
  try {
    var obj = typeof db.roster === "string" ? JSON.parse(db.roster) : db.roster;
    if(obj && Array.isArray(obj["学生"])) out = obj["学生"];
  } catch(e){}
  return out;
}
/* 名单姓名集合（忽略空白差异）；名单未导入时返回 null */
function normName(v){ return trim(v).replace(/\s+/g, ""); }
function rosterNameSet(){
  var m = {}, n = 0;
  rosterStudents().forEach(function(st){
    var name = normName(st && st["姓名"]);
    if(name && !m[name]){ m[name] = true; n++; }
  });
  return n ? m : null;
}
/* 当前开课课堂号：以教师端进入/轮询时上报的课堂号为准（默认 ISAD-2026），用于拦住「填了没有老师开课的课堂号」 */
function activeRoom(){
  var r = trim(db.room);
  return r || "ISAD-2026";
}
function noteTeacherRoom(room){
  var r = trim(room);
  if(r && db.room !== r){ db.room = r; persist(); }
}
/* 学生端准入门槛（全部由服务端判定，不依赖前端隐藏）：
   ① 课堂进行中（教师已开课、未结束、教师在线未超时）；
   ② 课堂号必须等于教师当前开课的课堂号——否则提示「该课堂号没有老师开课」；
   ③ 姓名必须在本节课学生名单内，名单未导入时谁都不能进。 */
function studentGate(room, name, label){
  label = label || "进入学生端";
  var r = trim(room) || "ISAD-2026";
  if(!classOpen(r)){
    return {code: "closed", inClass: false,
      error: (db.reports && db.reports[r])
        ? "本节课已结束，当前不在课堂时间内，暂不能" + label
        : "课堂号「" + r + "」当前没有老师开课，不在课堂时间内，暂不能" + label};
  }
  if(r !== activeRoom()){
    return {code: "room", inClass: false, error: "课堂号「" + r + "」当前没有老师开课，请核对教师端显示的课堂号后再" + label};
  }
  var names = rosterNameSet();
  if(!names){
    return {code: "noRoster", inClass: false, error: "教师尚未导入本节课学生名单，暂不能" + label + "，请联系教师"};
  }
  if(!names[normName(name)]){
    return {code: "notInRoster", inClass: false, error: "姓名「" + trim(name) + "」不在本节课学生名单内，请核对姓名或联系教师"};
  }
  return null;
}
function reportOptionTexts(q){
  if((q.type || "choice") === "judge") return ["正确", "错误"];
  if((q.type || "choice") === "subjective") return [];
  try { var a = JSON.parse(q.options || "[]"); return Array.isArray(a) ? a : []; } catch(e){ return []; }
}
function reportChoiceLabel(q, opts, choice){
  var type = q.type || "choice";
  if(type === "subjective") return "";
  if(type === "judge") return opts[choice] || (choice === 0 ? "正确" : choice === 1 ? "错误" : "—");
  return ("ABCDE"[choice] || "?") + ". " + (opts[choice] || "");
}
/* 课堂参与画像（仅教师详细报告返回，不进学生投影）：
   四维评分 = 考勤 25（已签到 15 / 已签退 25）+ 作答 30（作答题目占比）+ 正确率 25（客观题正确率）+ 互动 20（弹幕最多 4 条）
   silent = 本节课既未作答也未发弹幕的学生（建议教师重点关注） */
function buildParticipation(questions, students){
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

/* 课堂报告：仅统计已发布题目；同一学生对同一题多次提交取最后一次；选项/判断题按 answer_index 判正确 */
function buildReport(room){
  var r = trim(room) || "ISAD-2026";
  var roster = rosterStudents();
  var qs = db.questions.filter(function(q){ return q.room === r && q.published !== false; }).sort(function(a, b){ return a.id - b.id; });
  var latest = {};
  db.answers.filter(function(a){ return a.room === r; }).sort(function(a, b){ return a.id - b.id; }).forEach(function(a){
    var k = String(a.question_id);
    if(!latest[k]) latest[k] = {};
    latest[k][a.display_name] = a;
  });
  var studentMap = {};
  function ensure(name, info){
    name = trim(name);
    if(!name) return null;
    if(!studentMap[name]){
      studentMap[name] = {name: name, studentNo: "", major: "", rosterStatus: "", answered: 0, objectiveAnswered: 0, correct: 0, accuracy: null, subjective: 0, danmaku: 0, attendance: "未签到", inTime: "", outTime: ""};
    }
    if(info){
      if(info["学号"]) studentMap[name].studentNo = trim(info["学号"]);
      if(info["专业"]) studentMap[name].major = trim(info["专业"]);
      if(info["状态"]) studentMap[name].rosterStatus = trim(info["状态"]);
    }
    return studentMap[name];
  }
  roster.forEach(function(st){ ensure(st["姓名"], st); });
  var att = attendanceSnapshot(r);
  att.signedIn.forEach(function(a){
    var st = ensure(a.nickname);
    if(st){ st.attendance = "已签到"; st.inTime = a.inTime || ""; }
  });
  att.signedOut.forEach(function(a){
    var st = ensure(a.nickname);
    if(st){ st.attendance = "已签退"; if(a.inTime) st.inTime = a.inTime; st.outTime = a.outTime || ""; }
  });
  var dm = db.danmaku.filter(function(x){ return x.room === r; });
  dm.forEach(function(x){ var st = ensure(x.nickname); if(st) st.danmaku++; });

  var questions = qs.map(function(q){
    var type = q.type || "choice";
    var opts = reportOptionTexts(q);
    var objective = type !== "subjective";
    var rowsMap = latest[String(q.id)] || {};
    var rows = Object.keys(rowsMap).map(function(name){
      var a = rowsMap[name];
      var correct = objective ? (Number(a.choice) === Number(q.answer_index)) : null;
      return {name: name, choice: a.choice, choiceLabel: reportChoiceLabel(q, opts, a.choice), correct: correct, text: a.text || "", created_at: a.created_at || ""};
    }).sort(function(a, b){ return a.name.localeCompare(b.name, "zh-CN"); });
    var correctCount = objective ? rows.filter(function(x){ return x.correct; }).length : null;
    var counts = objective ? opts.map(function(){ return 0; }) : [];
    if(objective) rows.forEach(function(x){ if(x.choice >= 0 && x.choice < counts.length) counts[x.choice]++; });
    var answeredNames = {};
    rows.forEach(function(x){
      answeredNames[x.name] = true;
      var st = ensure(x.name);
      if(st){
        st.answered++;
        if(objective){ st.objectiveAnswered++; if(x.correct) st.correct++; }
        else st.subjective++;
      }
    });
    var unanswered = roster.map(function(st){ return trim(st["姓名"]); }).filter(function(n){ return n && !answeredNames[n]; });
    return {
      id: q.id, type: type, stem: q.stem, options: opts, answerIndex: q.answer_index,
      answerLabel: objective ? (type === "judge" ? (opts[q.answer_index] || "") : (("ABCDE"[q.answer_index] || "?") + ". " + (opts[q.answer_index] || ""))) : "",
      explanation: q.explanation || "", published: !!q.published,
      answered: rows.length, correct: correctCount,
      accuracy: objective ? roundPct(correctCount, rows.length) : null,
      distribution: objective ? opts.map(function(o, i){
        return {label: type === "judge" ? o : ("ABCDE"[i] || String(i + 1)), text: o, count: counts[i], ratio: roundPct(counts[i], rows.length)};
      }) : [],
      wrongNames: objective ? rows.filter(function(x){ return !x.correct; }).map(function(x){ return x.name; }) : [],
      unansweredNames: unanswered,
      answers: rows
    };
  });

  var students = Object.keys(studentMap).map(function(k){
    var st = studentMap[k];
    st.accuracy = st.objectiveAnswered ? roundPct(st.correct, st.objectiveAnswered) : null;
    return st;
  }).sort(function(a, b){ if(b.correct !== a.correct) return b.correct - a.correct; return a.name.localeCompare(b.name, "zh-CN"); });

  var objectiveQs = questions.filter(function(q){ return q.type !== "subjective"; });
  var objectiveResponses = 0, correctResponses = 0;
  questions.forEach(function(q){
    if(q.type !== "subjective"){ objectiveResponses += q.answered; correctResponses += q.correct; }
  });
  var accList = objectiveQs.filter(function(q){ return q.accuracy !== null; }).map(function(q){ return q.accuracy; });
  var avgQAcc = accList.length ? Math.round(accList.reduce(function(a, b){ return a + b; }, 0) / accList.length) : null;
  var participants = {}, dmNicks = {};
  questions.forEach(function(q){ q.answers.forEach(function(a){ participants[a.name] = true; }); });
  dm.forEach(function(x){ dmNicks[x.nickname] = true; });
  return {
    room: r, generatedAt: nowIso(),
    summary: {
      totalQuestions: questions.length,
      objectiveQuestions: objectiveQs.length,
      subjectiveQuestions: questions.length - objectiveQs.length,
      answeredQuestions: questions.filter(function(q){ return q.answered > 0; }).length,
      objectiveResponses: objectiveResponses,
      correctResponses: correctResponses,
      overallAccuracy: roundPct(correctResponses, objectiveResponses),
      avgQuestionAccuracy: avgQAcc,
      rosterCount: roster.length,
      participantsAnswered: Object.keys(participants).length,
      participantsDanmaku: Object.keys(dmNicks).length,
      totalDanmaku: dm.length,
      visibleDanmaku: dm.filter(function(x){ return x.visible !== false; }).length,
      attendanceIn: att.count.in,
      attendanceOut: att.count.out
    },
    questions: questions,
    students: students,
    participation: buildParticipation(questions, students),
    danmaku: {total: dm.length, visible: dm.filter(function(x){ return x.visible !== false; }).length, participants: Object.keys(dmNicks).length}
  };
}
/* 学生端投影：只保留班级汇总、题目正确率与解析、自己的作答，不暴露他人姓名/答卷 */
function studentReport(full, name){
  var nm = trim(name);
  var mine = (full.students || []).filter(function(st){ return st.name === nm; })[0] || null;
  var qs = (full.questions || []).map(function(q){
    var my = null;
    (q.answers || []).forEach(function(a){ if(a.name === nm) my = a; });
    return {
      id: q.id, type: q.type, stem: q.stem, options: q.options,
      answerIndex: q.answerIndex, answerLabel: q.answerLabel, explanation: q.explanation,
      answered: q.answered, accuracy: q.accuracy, distribution: q.distribution,
      myAnswer: my ? {choice: my.choice, choiceLabel: my.choiceLabel, correct: my.correct, text: my.text, created_at: my.created_at} : null
    };
  });
  var me = mine ? {
    name: mine.name, answered: mine.answered, objectiveAnswered: mine.objectiveAnswered,
    correct: mine.correct, accuracy: mine.accuracy, subjective: mine.subjective,
    danmaku: mine.danmaku, attendance: mine.attendance, inTime: mine.inTime, outTime: mine.outTime
  } : {name: nm, answered: 0, objectiveAnswered: 0, correct: 0, accuracy: null, subjective: 0, danmaku: 0, attendance: "未签到", inTime: "", outTime: ""};
  return {
    room: full.room, generatedAt: full.generatedAt, endedAt: full.endedAt || "",
    summary: full.summary, questions: qs, me: me
  };
}

/* 往期课堂报告归档：结束课堂时额外留存一份（跨课堂不清理，仅 /api/reset 清空），
   供非开课时间学生回看；列表只返回摘要，回看走 studentReport 投影，不含他人姓名与答卷 */
var REPORT_HISTORY_MAX = 30;
function archiveReport(room, record){
  if(!Array.isArray(db.reportHistory)) db.reportHistory = [];
  var id = "R" + Date.now().toString(36) + "-" + (db.reportHistory.length + 1);
  db.reportHistory.push({
    id: id, room: room,
    ended_at: (record && record.ended_at) || "",
    ended_by: (record && record.ended_by) || "",
    report: (record && record.report) || null
  });
  if(db.reportHistory.length > REPORT_HISTORY_MAX){
    db.reportHistory = db.reportHistory.slice(-REPORT_HISTORY_MAX);
  }
  return id;
}
/* 往期报告摘要：列表只给班级汇总；带姓名时追加该生本人的正确率摘要（仅本人投影口径），
   供前端绘制「往期趋势对比」（班级正确率 vs 我的正确率），仍不含其他同学姓名与答卷 */
function reportBrief(entry, name){
  var s = (entry.report && entry.report.summary) || {};
  var brief = {
    id: entry.id, room: entry.room, endedAt: entry.ended_at || "",
    generatedAt: (entry.report && entry.report.generatedAt) || "",
    summary: {
      totalQuestions: s.totalQuestions || 0,
      participantsAnswered: s.participantsAnswered || 0,
      overallAccuracy: (s.overallAccuracy == null ? null : s.overallAccuracy),
      attendanceIn: s.attendanceIn || 0,
      totalDanmaku: s.totalDanmaku || 0
    }
  };
  var nm = trim(name);
  if(nm){
    var st = ((entry.report && entry.report.students) || []).filter(function(x){ return x.name === nm; })[0];
    brief.mine = st ? {answered: st.answered || 0, accuracy: (st.accuracy == null ? null : st.accuracy), danmaku: st.danmaku || 0, attendance: st.attendance || "未签到"} : null;
  }
  return brief;
}
/* 只读报告分享：教师把已固化报告冻结为只读快照，生成带有效期的只读链接；
   持有链接者只能查看与导出，不能进入课堂、不能修改数据；过期或重置即失效 */
var SHARE_TTL_MS = 7 * 24 * 3600 * 1000;
/* 结束课堂后的「报告令牌」：仅限刚结束本节课的教师查看详细报告与生成只读分享，
   不能用于设码/重设/同步等任何教师会话操作；新课堂开始或数据重置即清空，24 小时过期 */
var REPORT_TOKEN_TTL_MS = 24 * 3600 * 1000;
function pruneReportTokens(){
  if(!Array.isArray(db.reportTokens)) db.reportTokens = [];
  var now = Date.now();
  db.reportTokens = db.reportTokens.filter(function(t){ return t.expires_at > now; }).slice(-30);
  return db.reportTokens;
}
function issueReportToken(room){
  pruneReportTokens();
  var tk = crypto.randomBytes(12).toString("hex");
  db.reportTokens.push({token: tk, room: room, expires_at: Date.now() + REPORT_TOKEN_TTL_MS});
  pruneReportTokens();
  return tk;
}
function validReportToken(tk, room){
  tk = trim(tk);
  if(!tk) return false;
  pruneReportTokens();
  return db.reportTokens.some(function(t){ return t.token === tk && (!room || t.room === trim(room)); });
}
function pruneReportShares(){
  if(!Array.isArray(db.reportShares)) db.reportShares = [];
  var now = Date.now();
  db.reportShares = db.reportShares.filter(function(sh){
    var exp = Date.parse(sh.expires_at || "");
    return !(exp && exp < now);
  }).slice(-50);
  return db.reportShares;
}
function publicShare(rec){
  return {
    ok: true, readOnly: true, room: rec.room, createdAt: rec.created_at || "",
    expiresAt: rec.expires_at || "", endedAt: rec.ended_at || "",
    report: rec.report
  };
}

function send(res, status, obj, isHtml){
  var body = isHtml ? String(obj) : JSON.stringify(obj);
  res.writeHead(status, {
    "Content-Type": isHtml ? "text/html; charset=utf-8" : "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*"
  });
  res.end(body);
}
function readBody(req){
  return new Promise(function(resolve, reject){
    var chunks = [], size = 0;
    req.on("data", function(c){
      size += c.length;
      if(size > 1 << 20){ reject(new Error("请求体过大")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", function(){
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}); }
      catch(e){ reject(new Error("请求格式错误")); }
    });
    req.on("error", reject);
  });
}
function identityOf(body){
  var id = body && body.identity;
  if(!id || !trim(id.role) || !trim(id.nickname)) return null;
  return {role: trim(id.role), room: trim(id.room) || "ISAD-2026", nickname: trim(id.nickname).slice(0, 40)};
}
function requireTeacher(id){
  return !!(id && id.role === "teacher");
}
function lanIps(){
  var out = [];
  var nets = os.networkInterfaces() || {};
  Object.keys(nets).forEach(function(name){
    (nets[name] || []).forEach(function(a){
      if(a.family === "IPv4" && !a.internal) out.push(a.address);
    });
  });
  return out;
}

var MIME = {
  ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".csv": "text/csv; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg",
  ".ico": "image/x-icon", ".xls": "application/vnd.ms-excel",
  ".md": "text/markdown; charset=utf-8"
};

function serveStatic(req, res, pathname){
  var rel = decodeURIComponent(pathname);
  if(rel === "/" || rel === "") rel = "/index.html";
  var full = path.resolve(ROOT, "." + rel);
  /* 路径穿越防护：必须在仓库根目录内 */
  if(full !== ROOT && full.indexOf(ROOT + path.sep) !== 0){
    send(res, 403, {error: "禁止访问"});
    return;
  }
  fs.stat(full, function(err, st){
    if(err || !st.isFile()){ send(res, 404, {error: "文件不存在"}); return; }
    var ext = path.extname(full).toLowerCase();
    if(path.basename(full) === "index.html" && ext === ".html"){
      fs.readFile(full, "utf8", function(e, html){
        if(e){ send(res, 500, {error: "读取失败"}); return; }
        /* 注入：把本地模拟云端替换为局域网共享云端，页面其余部分保持原样 */
        var out = html.replace(
          /05-实施成果\/demo\/mock-cloud\.js/g,
          "05-实施成果/demo/lan-cloud.js"
        );
        /* 首页徽章由 lan-cloud.js 的 mode="lan" 自动识别，无需替换文案 */
        res.writeHead(200, {"Content-Type": MIME[".html"], "Cache-Control": "no-store"});
        res.end(out);
      });
      return;
    }
    res.writeHead(200, {
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Cache-Control": ext === ".html" ? "no-store" : "public, max-age=60"
    });
    fs.createReadStream(full).pipe(res);
  });
}

function handleApi(req, res, url){
  var p = url.pathname;
  var q = url.searchParams;

  function teacherDevices(){
    if(!Array.isArray(db.teacherDevices)) db.teacherDevices = [];
    return db.teacherDevices;
  }
  function rememberTeacherDevice(dev){
    var d = trim(dev);
    if(d && d.length >= 8 && teacherDevices().indexOf(d) === -1){
      teacherDevices().push(d);
      db.teacherDevices = teacherDevices().slice(-20);
    }
  }
  function validTeacherToken(token){
    var t = trim(token);
    return !!(t && db.sessions.indexOf(t) > -1);
  }
  if(p === "/api/hello" && req.method === "GET"){
    var helloToken = trim(q.get("token") || "");
    var helloDevice = trim(q.get("deviceId") || "");
    /* 状态查询只读取，不续期在线：仅真正使用教师端/心跳（sync/ping/写接口）才刷新活跃时间 */
    var online = teacherOnline();
    var byToken = sessionExists(helloToken);
    var byDevice = !!(helloDevice && teacherDevices().indexOf(helloDevice) > -1 && db.sessions.length > 0);
    send(res, 200, {ok: true, mode: "lan", room: activeRoom(), hasCode: !!db.code,
      classActive: !!db.classActive,
      hasTeacherSession: online,
      teacherOnline: online,
      teacherSessionValid: byToken || byDevice,
      teacherOnlineTtlMs: TEACHER_TTL,
      lanIps: lanIps(), port: PORT});
    return;
  }
  /* 教师端在线心跳：TTL 内有效令牌续期；供隐藏标签页/切到其他应用时仍判定在线 */
  if(p === "/api/teacher/ping" && req.method === "GET"){
    var pingTok = trim(q.get("token") || "");
    if(!touchSession(pingTok)){
      send(res, 403, {ok: false, online: false, error: "教师会话已失效，请重新验证或恢复教师端"});
      return;
    }
    persist();
    send(res, 200, {ok: true, online: true, ttlMs: TEACHER_TTL});
    return;
  }
  /* 教师主动离线（关闭/刷新页面时上报）：保留会话凭据供本设备恢复，但不再计入在线 */
  if(p === "/api/teacher/offline" && req.method === "POST"){
    readBody(req).then(function(b){
      var offTok = trim(b.token || "");
      if(sessionExists(offTok)){
        db.classSeenAt = Date.now(); /* 课堂宽限从教师离开时刻起算 */
        sessionSeenMap()[offTok] = 0;
        persist();
      }
      send(res, 200, {ok: true, online: false});
    }).catch(function(e){ send(res, 400, {ok: false, error: e.message}); });
    return;
  }
  /* 原教师恢复会话：认教师令牌（会话仍存在即可，含已离线）或当初设码/验码的设备，成功后轮换令牌并重新计入在线 */
  if(p === "/api/session/resume" && req.method === "POST"){
    readBody(req).then(function(b){
      var token = trim(b.token || b.teacherToken);
      var dev = trim(b.deviceId);
      var byToken = sessionExists(token);
      var byDevice = !!(dev && teacherDevices().indexOf(dev) > -1 && db.sessions.length > 0);
      if(!byToken && !byDevice){
        send(res, 403, {error: "仅原教师设备或持教师令牌可恢复教师端"}); return;
      }
      var fresh = crypto.randomBytes(16).toString("hex");
      if(byToken){
        db.sessions[db.sessions.indexOf(token)] = fresh;
        delete sessionSeenMap()[token];
      } else {
        db.sessions = [fresh]; /* 设备恢复同样作废旧令牌，只留一个新会话 */
        db.sessionSeen = {};
      }
      sessionSeenMap()[fresh] = Date.now();
      trimSessionSeen();
      rememberTeacherDevice(dev);
      /* 恢复教师端即回到课堂：课堂恢复进行中，上节固化报告随新课堂开始清理 */
      db.classActive = true;
      db.classSeenAt = Date.now();
      if(db.reports) db.reports = {};
      db.reportTokens = [];
      persist();
      send(res, 200, {ok: true, token: fresh});
    }).catch(function(e){ send(res, 400, {error: e.message}); });
    return;
  }
  if(p === "/api/code" && req.method === "POST"){
    readBody(req).then(function(b){
      var code = trim(b.code);
      if(!code){ send(res, 400, {error: "课堂码不能为空"}); return; }
      /* 设定/重设课堂码：教师在线或课堂仍在进行（含 TTL 宽限）时须持教师会话令牌才能改码；
         无教师在线且课堂已结束/已离开超时/尚未开课时可直接设新码——
         此时也可不设新码，直接在首页沿用教师刚用过的课堂码。
         新码会清空旧会话与旧教师设备绑定。
         不信任 remoteAddress=127.0.0.1，避免在线发布经代理转发时把远程请求误判为本机教师。 */
      var online = teacherOnline();
      var canSetFreely = !online && !classOpen(activeRoom());
      if(!canSetFreely){
        if(!validTeacherToken(b.token || b.teacherToken)){
          send(res, 403, {ok: false, error: "已有教师在线，仅教师端可重设课堂码"});
          return;
        }
      }
      db.code = {algo: "sha256", hash: sha256(code)};
      db.lastCode = {algo: "sha256", hash: sha256(code)};
      db.usedCodes = [];
      db.sessions = [];
      db.sessionSeen = {};
      db.teacherDevices = [];
      rememberTeacherDevice(b.deviceId);
      /* 新课堂开始：上节课的报告令牌随之失效（归档快照仍可分享/回看，但仅限已归档内容） */
      db.reportTokens = [];
      /* 非课堂期间设新码视为准备新课堂：清理上节课固化报告（结束课堂后、新码设定前仍可查看） */
      if(!db.classActive && db.reports) db.reports = {};
      persist();
      send(res, 200, {ok: true});
    }).catch(function(e){ send(res, 400, {error: e.message}); });
    return;
  }
  if(p === "/api/code/check" && req.method === "POST"){
    readBody(req).then(function(b){
      var code = trim(b.code);
      if(!code || !db.code){ send(res, 200, {ok: false}); return; }
      var hash = sha256(code);
      if(hash !== db.code.hash || db.usedCodes.indexOf(hash) > -1){
        send(res, 200, {ok: false}); return;
      }
      db.usedCodes.push(hash);
      /* 记住本次成功使用的课堂码：结束课堂后恢复为待验证码，供下一节课继续沿用 */
      db.lastCode = {algo: (db.code && db.code.algo) || "sha256", hash: (db.code && db.code.hash) || hash};
      /* 一次性消费：验证成功后立即作废待验证的码，页面不会停留在"输入已用过的码"的死循环 */
      db.code = null;
      rememberTeacherDevice(b.deviceId);
      var token = crypto.randomBytes(16).toString("hex");
      db.sessions.push(token);
      db.sessions = db.sessions.slice(-20);
      sessionSeenMap()[token] = Date.now();
      trimSessionSeen();
      /* 教师验证课堂码即开课：学生端允许进入；上一节课固化报告随新课堂开始清理 */
      db.classActive = true;
      db.classSeenAt = Date.now();
      if(db.reports) db.reports = {};
      db.reportTokens = [];
      persist();
      send(res, 200, {ok: true, token: token});
    }).catch(function(e){ send(res, 400, {error: e.message}); });
    return;
  }
  if(p === "/api/roster" && req.method === "GET"){
    send(res, 200, {roster: db.roster || null});
    return;
  }
  if(p === "/api/roster" && req.method === "POST"){
    readBody(req).then(function(b){
      var token = trim(b.token || b.teacherToken);
      if(!token || db.sessions.indexOf(token) === -1){
        send(res, 403, {error: "仅教师端可保存名单"}); return;
      }
      db.roster = typeof b.roster === "string" ? b.roster.slice(0, 2000000) : null;
      persist();
      send(res, 200, {ok: true});
    }).catch(function(e){ send(res, 400, {error: e.message}); });
    return;
  }
  if(p === "/api/danmaku" && req.method === "GET"){
    var since = parseInt(q.get("since"), 10) || 0;
    var cap = Math.min(parseInt(q.get("limit"), 10) || 50, 100);
    var room = q.get("room") || "ISAD-2026";
    var rows = db.danmaku.filter(function(r){ return r.room === room && r.id > since; })
      .sort(function(a, b){ return a.id - b.id; }).slice(0, cap);
    send(res, 200, rows);
    return;
  }
  if(p === "/api/danmaku" && req.method === "POST"){
    readBody(req).then(function(b){
      var id = identityOf(b);
      if(!id){ send(res, 400, {error: "请先进入课堂"}); return; }
      if(id.role === "student"){
        var dmGate = studentGate(id.room, id.nickname, "发送弹幕");
        if(dmGate){ send(res, 403, {ok: false, code: dmGate.code, error: dmGate.error}); return; }
      }
      var content = trim(b.text).slice(0, 200);
      if(!content){ send(res, 400, {error: "弹幕内容不能为空"}); return; }
      var row = {id: ++db.seq.danmaku, room: id.room, content: content, nickname: id.nickname, visible: true, created_at: nowIso()};
      db.danmaku.push(row);
      persist();
      send(res, 200, [row]);
    }).catch(function(e){ send(res, 400, {error: e.message}); });
    return;
  }
  if(p === "/api/danmaku/hide" && req.method === "POST"){
    readBody(req).then(function(b){
      var id = identityOf(b);
      if(!requireTeacher(id)){ send(res, 403, {error: "仅教师可隐藏弹幕"}); return; }
      var row = db.danmaku.filter(function(r){ return r.id === Number(b.id); })[0];
      if(row){ row.visible = false; persist(); send(res, 200, [{id: row.id, visible: false}]); }
      else send(res, 200, []);
    }).catch(function(e){ send(res, 400, {error: e.message}); });
    return;
  }
  if(p === "/api/questions" && req.method === "GET"){
    var qs = parseInt(q.get("since"), 10) || 0;
    var qr = q.get("room") || "ISAD-2026";
    var list = db.questions.filter(function(r){ return r.room === qr && r.published && r.id > qs; })
      .sort(function(a, b){ return a.id - b.id; }).slice(0, 100)
      /* 答案列隔离：与线上列级权限一致 */
      .map(function(r){ return {id: r.id, room: r.room, type: r.type || "choice", stem: r.stem, options: r.options, published: r.published, created_at: r.created_at}; });
    send(res, 200, list);
    return;
  }
  if(p === "/api/questions" && req.method === "POST"){
    readBody(req).then(function(b){
      var id = identityOf(b);
      if(!requireTeacher(id)){ send(res, 403, {error: "仅教师可发布题目"}); return; }
      var qq = b.q || {}, stem = trim(qq.stem).slice(0, 500);
      if(!stem){ send(res, 400, {error: "题干不能为空"}); return; }
      var qtype = ["choice", "judge", "subjective"].indexOf(qq.type) > -1 ? qq.type : "choice";
      var opts = qtype === "judge" ? ["正确", "错误"]
        : qtype === "subjective" ? []
        : (qq.options || []).map(function(o){ return trim(o).slice(0, 120); }).filter(Boolean).slice(0, 5);
      if(qtype === "choice" && opts.length < 2){ send(res, 400, {error: "选择题至少填写两个选项"}); return; }
      var ansIdx = parseInt(qq.answer_index, 10);
      if(ansIdx < 0 || ansIdx >= opts.length) ansIdx = 0;
      var row = {
        id: ++db.seq.questions, room: id.room, type: qtype, stem: stem,
        options: JSON.stringify(opts),
        answer_index: ansIdx,
        explanation: trim(qq.explanation || "").slice(0, 500),
        published: true, updated_at: nowIso(), created_at: nowIso()
      };
      db.questions.push(row);
      persist();
      send(res, 200, [{id: row.id, type: qtype, stem: row.stem, options: row.options, published: true, created_at: row.created_at}]);
    }).catch(function(e){ send(res, 400, {error: e.message}); });
    return;
  }
  if(p === "/api/questions/withdraw" && req.method === "POST"){
    readBody(req).then(function(b){
      var id = identityOf(b);
      if(!requireTeacher(id)){ send(res, 403, {error: "仅教师可撤回题目"}); return; }
      var row = db.questions.filter(function(r){ return r.id === Number(b.id); })[0];
      if(row){ row.published = false; row.updated_at = nowIso(); persist(); send(res, 200, [{id: row.id, published: false}]); }
      else send(res, 200, []);
    }).catch(function(e){ send(res, 400, {error: e.message}); });
    return;
  }
  if(p === "/api/answers" && req.method === "GET"){
    var qid = parseInt(q.get("question_id"), 10);
    var ar = q.get("room") || "ISAD-2026";
    var who = trim(q.get("name") || "");
    var list2 = db.answers.filter(function(r){
      if(r.room !== ar) return false;
      if(who) return r.display_name === who && (!qid || r.question_id === qid);
      return r.question_id === qid;
    }).sort(function(a, b){ return a.id - b.id; }).slice(0, 500);
    send(res, 200, list2);
    return;
  }
  if(p === "/api/answers" && req.method === "POST"){
    readBody(req).then(function(b){
      var id = identityOf(b);
      if(!id){ send(res, 400, {error: "请先进入课堂"}); return; }
      if(id.role === "student"){
        var ansGate = studentGate(id.room, id.nickname, "作答");
        if(ansGate){ send(res, 403, {ok: false, code: ansGate.code, error: ansGate.error}); return; }
      }
      var questionId = parseInt(b.question_id, 10), choice = parseInt(b.choice, 10);
      var text = trim(b.text).slice(0, 1000);
      if(isNaN(choice)) choice = -1;
      if(!questionId || (choice < 0 && !text)){ send(res, 400, {error: "作答无效"}); return; }
      var row = {id: ++db.seq.answers, question_id: questionId, room: id.room, display_name: id.nickname, choice: choice, text: text, created_at: nowIso()};
      db.answers.push(row);
      persist();
      send(res, 200, [row]);
    }).catch(function(e){ send(res, 400, {error: e.message}); });
    return;
  }
  if(p === "/api/enter" && req.method === "POST"){
    readBody(req).then(function(b){
      var id = identityOf(b);
      var dev = trim(b.deviceId);
      if(!id || !id.nickname){ send(res, 400, {ok: false, error: "请填写姓名"}); return; }
      if(dev.length < 8){ send(res, 400, {ok: false, error: "缺少设备标识"}); return; }
      prunePresence();
      if(id.role === "teacher"){
        /* 教师进入课堂：以当前课堂号作为「正在开课的课堂号」，只认有效教师令牌上报 */
        if(validTeacherToken(b.token || b.teacherToken)) noteTeacherRoom(id.room);
      }
      if(id.role === "student"){
        /* 准入三道门槛（服务端判定）：教师开课中 → 课堂号与当前开课课堂号一致 → 姓名在学生名单内 */
        var gate = studentGate(id.room, id.nickname, "进入学生端");
        if(gate){
          send(res, 403, {ok: false, inClass: false, code: gate.code, error: gate.error});
          return;
        }
        /* 姓名不与设备绑定：同一姓名换设备（电脑→手机）也可直接进入，在线记录更新为最新设备 */
        presence[presenceKey(id.room, id.nickname)] = {deviceId: dev, role: id.role, room: id.room, nickname: id.nickname, lastSeen: Date.now()};
      }
      send(res, 200, {ok: true});
    }).catch(function(e){ send(res, 400, {ok: false, error: e.message}); });
    return;
  }
  if(p === "/api/leave" && req.method === "POST"){
    readBody(req).then(function(b){
      var id = identityOf(b);
      var dev = trim(b.deviceId);
      if(id && id.role === "student"){
        var key = presenceKey(id.room, id.nickname);
        if(presence[key] && presence[key].deviceId === dev) delete presence[key];
      }
      send(res, 200, {ok: true});
    }).catch(function(e){ send(res, 400, {ok: false, error: e.message}); });
    return;
  }
  if(p === "/api/attendance/window" && req.method === "GET"){
    send(res, 200, {ok: true, window: db.attWindow || null, now: hhmmNow()});
    return;
  }
  if(p === "/api/attendance/window" && req.method === "POST"){
    readBody(req).then(function(b){
      if(!validTeacherToken(b.token || b.teacherToken)){
        send(res, 403, {ok: false, error: "仅教师端可发布签到/签退时段"}); return;
      }
      if(b.clear){
        db.attWindow = null; persist();
        send(res, 200, {ok: true, window: null}); return;
      }
      var w = {
        enabled: true, /* 默认开启时间限制，不再允许关闭 */
        inStart: trim(b.inStart), inEnd: trim(b.inEnd),
        outStart: trim(b.outStart), outEnd: trim(b.outEnd),
        updated_at: nowIso()
      };
      var winErr = attWindowError(w);
      if(winErr){ send(res, 400, {ok: false, error: winErr}); return; }
      db.attWindow = w; persist();
      send(res, 200, {ok: true, window: w});
    }).catch(function(e){ send(res, 400, {ok: false, error: e.message}); });
    return;
  }
  if(p === "/api/attendance/in" && req.method === "POST"){
    readBody(req).then(function(b){
      var id = identityOf(b);
      if(!id || id.role !== "student"){ send(res, 403, {ok: false, error: "仅学生端可签到"}); return; }
      var inGate = studentGate(id.room, id.nickname, "签到");
      if(inGate){ send(res, 403, {ok: false, code: inGate.code, error: inGate.error}); return; }
      var win = inAttWindow(db.attWindow, "in");
      if(!win.ok){
        send(res, 403, {ok: false, error: win.error || "当前不在教师开放的签到时段", window: db.attWindow});
        return;
      }
      var deviceId = trim(b.deviceId);
      var nickname = trim(b.nickname || id.nickname);
      if(deviceId.length < 8 || !nickname){ send(res, 400, {ok: false, error: "缺少设备标识或姓名"}); return; }
      var bound = db.deviceNames[deviceId];
      if(bound && bound !== nickname){
        send(res, 403, {ok: false, error: "本设备已以「" + bound + "」签到，不能换姓名重复签到", boundName: bound});
        return;
      }
      var existing = db.attendance[deviceId];
      if(existing){ send(res, 200, {ok: true, already: true, record: existing, count: attendanceSnapshot(id.room).count}); return; }
      var alreadyOut = db.attendanceLog.some(function(x){ return x.deviceId === deviceId && x.action === "out"; });
      if(alreadyOut){ send(res, 403, {ok: false, error: "本设备已完成签到与签退，本节课不能重复签到", repeated: true}); return; }
      var rec = {deviceId: deviceId, nickname: nickname, room: id.room, inTime: nowIso(), ts: Date.now()};
      db.deviceNames[deviceId] = nickname;
      db.attendance[deviceId] = rec;
      db.attendanceLog.push({id: ++db.seq.attendance, deviceId: deviceId, nickname: nickname, room: id.room, action: "in", time: rec.inTime, ts: rec.ts});
      db.attendanceLog = db.attendanceLog.slice(-500);
      persist();
      send(res, 200, {ok: true, already: false, record: rec, count: attendanceSnapshot(id.room).count});
    }).catch(function(e){ send(res, 400, {ok: false, error: e.message}); });
    return;
  }
  if(p === "/api/attendance/out" && req.method === "POST"){
    readBody(req).then(function(b){
      var id = identityOf(b);
      if(!id || id.role !== "student"){ send(res, 403, {ok: false, error: "仅学生端可签退"}); return; }
      var outGate = studentGate(id.room, id.nickname, "签退");
      if(outGate){ send(res, 403, {ok: false, code: outGate.code, error: outGate.error}); return; }
      var win = inAttWindow(db.attWindow, "out");
      if(!win.ok){
        send(res, 403, {ok: false, error: win.error || "当前不在教师开放的签退时段", window: db.attWindow});
        return;
      }
      var deviceId = trim(b.deviceId);
      var existing = db.attendance[deviceId];
      if(!existing){ send(res, 200, {ok: false, error: "本设备尚未签到"}); return; }
      delete db.attendance[deviceId];
      var outTime = nowIso();
      db.attendanceLog.push({id: ++db.seq.attendance, deviceId: deviceId, nickname: existing.nickname, room: id.room, action: "out", time: outTime, ts: Date.now()});
      db.attendanceLog = db.attendanceLog.slice(-500);
      persist();
      send(res, 200, {ok: true, record: {deviceId: deviceId, nickname: existing.nickname, inTime: existing.inTime, outTime: outTime}, count: attendanceSnapshot(id.room).count});
    }).catch(function(e){ send(res, 400, {ok: false, error: e.message}); });
    return;
  }
  if(p === "/api/attendance" && req.method === "GET"){
    send(res, 200, attendanceSnapshot(q.get("room") || "ISAD-2026"));
    return;
  }
  /* 聚合增量同步：教师端一次请求拿全弹幕/题目/考勤变化，避免多次全量请求造成卡顿 */
  if(p === "/api/sync" && req.method === "GET"){
    var sRoom = q.get("room") || "ISAD-2026";
    /* 学生端：未开课 / 课堂号无老师开课 / 姓名不在名单，一律不下发课堂数据，只告知原因 */
    if(q.get("role") === "student"){
      var syncGate = studentGate(sRoom, q.get("name") || "", "参与课堂互动");
      if(syncGate){
        send(res, 200, {ok: true, classActive: false, code: syncGate.code, error: syncGate.error,
          ended: !!(db.reports && db.reports[sRoom]),
          danmaku: [], questions: [], dmMax: 0, attSeq: db.seq.attendance, attendance: null});
        return;
      }
    }
    /* 学生在线心跳：任一设备的活跃心跳都刷新在线记录（姓名不再与设备绑定） */
    if(q.get("role") === "student"){
      var hbName = trim(q.get("name") || ""), hbDev = trim(q.get("deviceId") || "");
      if(hbName && hbDev.length >= 8){
        prunePresence();
        presence[presenceKey(sRoom, hbName)] = {deviceId: hbDev, role: "student", room: sRoom, nickname: hbName, lastSeen: Date.now()};
      }
    }
    /* 教师端聚合轮询同时作为在线心跳：仅教师身份且携带有效令牌时续期，并记录当前开课课堂号 */
    if(q.get("role") === "teacher"){
      var syncTok = trim(q.get("token") || "");
      if(syncTok && touchSession(syncTok)){ noteTeacherRoom(sRoom); persist(); }
    }
    var sDm = parseInt(q.get("sinceDm"), 10) || 0;
    var sQ = parseInt(q.get("sinceQ"), 10) || 0;
    var sAtt = parseInt(q.get("sinceAtt"), 10) || 0;
    var dmRows = db.danmaku.filter(function(r){ return r.room === sRoom && r.id > sDm; })
      .sort(function(a, b){ return a.id - b.id; }).slice(0, 100);
    var qRows = db.questions.filter(function(r){ return r.room === sRoom && r.published && r.id > sQ; })
      .sort(function(a, b){ return a.id - b.id; }).slice(0, 100)
      .map(function(r){ return {id: r.id, room: r.room, type: r.type || "choice", stem: r.stem, options: r.options, published: r.published, created_at: r.created_at}; });
    var dmMax = 0;
    db.danmaku.forEach(function(r){ if(r.room === sRoom && r.id > dmMax) dmMax = r.id; });
    send(res, 200, {
      ok: true, classActive: !!db.classActive, danmaku: dmRows, questions: qRows, dmMax: dmMax,
      ended: !!(db.reports && db.reports[sRoom]),
      attSeq: db.seq.attendance,
      attendance: sAtt < db.seq.attendance ? attendanceSnapshot(sRoom) : null
    });
    return;
  }
  /* 往期课堂报告（非开课时间学生可回看，但不能进入上课页面）：
     GET /api/reports?room=            → 已归档报告摘要列表（不含姓名/答卷）
     GET /api/reports?room=&id=&name=  → 指定报告的学生个人投影（教师令牌可看详细） */
  if(p === "/api/reports" && req.method === "GET"){
    var histRoom = trim(q.get("room") || "ISAD-2026");
    var histId = trim(q.get("id") || "");
    var hist = Array.isArray(db.reportHistory) ? db.reportHistory : [];
    if(histId){
      var hit = hist.filter(function(x){ return x.id === histId && x.room === histRoom && x.report; })[0];
      if(!hit){ send(res, 404, {ok: false, error: "往期报告不存在或已过期"}); return; }
      if(validTeacherToken(q.get("token") || "") || validReportToken(q.get("reportToken"), histRoom)){
        send(res, 200, {ok: true, id: hit.id, room: hit.room, endedAt: hit.ended_at, report: hit.report});
        return;
      }
      var histView = studentReport(hit.report, q.get("name") || "");
      histView.endedAt = hit.ended_at || histView.endedAt || "";
      send(res, 200, {ok: true, id: hit.id, room: hit.room, endedAt: hit.ended_at, report: histView});
      return;
    }
    var histName = trim(q.get("name") || "");
    var histList = hist.filter(function(x){ return x.room === histRoom && x.report; })
      .slice().reverse().map(function(x){ return reportBrief(x, histName); });
    send(res, 200, {ok: true, room: histRoom, reports: histList});
    return;
  }
  /* 只读报告分享：教师生成只读快照链接（需教师令牌），任何人持链接只读查看，7 天过期；
     只读视图不含进入课堂/改数据的入口，所有写接口仍照常校验身份与课堂状态 */
  if(p === "/api/report/share" && req.method === "POST"){
    readBody(req).then(function(b){
      var shRoom = trim(b.room) || "ISAD-2026";
      if(!validTeacherToken(b.token || b.teacherToken) && !validReportToken(b.reportToken, shRoom)){
        send(res, 403, {ok: false, error: "仅教师端可生成只读分享链接"}); return;
      }
      var shReportId = trim(b.reportId || "");
      var snap = null, endedAt = "";
      if(shReportId){
        var hitHist = (Array.isArray(db.reportHistory) ? db.reportHistory : []).filter(function(x){ return x.id === shReportId && x.room === shRoom && x.report; })[0];
        if(hitHist){ snap = hitHist.report; endedAt = hitHist.ended_at || snap.endedAt || ""; }
      } else {
        var recCur = db.reports ? db.reports[shRoom] : null;
        if(recCur && recCur.report){ snap = recCur.report; endedAt = recCur.ended_at || snap.endedAt || ""; }
      }
      if(!snap){ send(res, 404, {ok: false, error: "暂无已固化报告可分享，请先结束课堂生成报告"}); return; }
      pruneReportShares();
      var shToken = crypto.randomBytes(12).toString("hex");
      var expiresAt = new Date(Date.now() + SHARE_TTL_MS).toISOString();
      db.reportShares.push({
        token: shToken, room: shRoom, created_at: nowIso(), expires_at: expiresAt,
        ended_at: endedAt, created_by: trim(b.by || ""), source: shReportId || "current",
        report: JSON.parse(JSON.stringify(snap))
      });
      pruneReportShares();
      persist();
      send(res, 200, {ok: true, readOnly: true, token: shToken, expiresAt: expiresAt, room: shRoom});
    }).catch(function(e){ send(res, 400, {ok: false, error: e.message}); });
    return;
  }
  if(p === "/api/report/shared" && req.method === "GET"){
    var shTok = trim(q.get("token") || "");
    pruneReportShares();
    var shHit = shTok ? db.reportShares.filter(function(x){ return x.token === shTok; })[0] : null;
    if(!shHit){ send(res, 404, {ok: false, error: "只读分享链接不存在或已过期"}); return; }
    send(res, 200, publicShare(shHit));
    return;
  }
  /* 课堂报告：教师端详细报告（需教师令牌），学生端在课堂结束后只看本人投影 */
  if(p === "/api/report" && req.method === "GET"){
    var rpRoom = q.get("room") || "ISAD-2026";
    var rpToken = trim(q.get("token") || "");
    var savedRecord = db.reports ? db.reports[rpRoom] : null;
    if(validTeacherToken(rpToken) || (savedRecord && validReportToken(q.get("reportToken"), rpRoom))){
      send(res, 200, {ok: true, ended: !!savedRecord, endedAt: savedRecord ? savedRecord.ended_at : "",
        report: savedRecord ? savedRecord.report : buildReport(rpRoom)});
      return;
    }
    if(savedRecord){
      send(res, 200, {ok: true, ended: true, endedAt: savedRecord.ended_at, report: studentReport(savedRecord.report, q.get("name") || "")});
    } else {
      send(res, 200, {ok: true, ended: false});
    }
    return;
  }
  if(p === "/api/report/end" && req.method === "POST"){
    readBody(req).then(function(b){
      if(!validTeacherToken(b.token || b.teacherToken)){
        send(res, 403, {ok: false, error: "仅教师端可结束课堂并生成报告"}); return;
      }
      var erRoom = trim(b.room) || "ISAD-2026";
      var report = buildReport(erRoom);
      report.endedAt = nowIso();
      report.endedBy = trim(b.by || "");
      if(!db.reports) db.reports = {};
      db.reports[erRoom] = {ended_at: report.endedAt, ended_by: report.endedBy, report: report};
      var erHistId = archiveReport(erRoom, db.reports[erRoom]);
      /* 结束课堂后教师会话立即作废；另发一枚仅限查看/分享本次报告的短期报告令牌返回给教师端 */
      var erReportToken = issueReportToken(erRoom);
      /* 结束课堂：清空本节课互动数据（题目/答卷/弹幕/考勤/时段），报告保留供课后查看 */
      db.questions = db.questions.filter(function(q){ return q.room !== erRoom; });
      db.answers = db.answers.filter(function(a){ return a.room !== erRoom; });
      db.danmaku = db.danmaku.filter(function(d){ return d.room !== erRoom; });
      Object.keys(db.attendance || {}).forEach(function(k){
        if(db.attendance[k] && db.attendance[k].room === erRoom) delete db.attendance[k];
      });
      db.attendanceLog = db.attendanceLog.filter(function(x){ return x.room !== erRoom; });
      db.deviceNames = {};
      db.attWindow = null;
      /* 结束课堂：作废全部教师会话与设备绑定；保留（沿用）本次课堂码供下一节课继续使用，
         结束期间学生端不能进入；新课堂设新码或重新验证原码后清理上节固化报告 */
      db.code = db.lastCode ? {algo: db.lastCode.algo || "sha256", hash: db.lastCode.hash} : null;
      db.usedCodes = [];
      db.sessions = [];
      db.sessionSeen = {};
      db.teacherDevices = [];
      db.classActive = false;
      presence = {};
      persist();
      send(res, 200, {ok: true, ended: true, endedAt: report.endedAt, report: report, codeReused: true, classActive: false, sessionCleared: true,
        reportId: erHistId, reportToken: erReportToken});
    }).catch(function(e){ send(res, 400, {ok: false, error: e.message}); });
    return;
  }
  if(p === "/api/report/reopen" && req.method === "POST"){
    readBody(req).then(function(b){
      if(!validTeacherToken(b.token || b.teacherToken)){
        send(res, 403, {ok: false, error: "仅教师端可重新开放课堂"}); return;
      }
      var roRoom = trim(b.room) || "ISAD-2026";
      if(db.reports) delete db.reports[roRoom];
      /* 重新开放课堂：课堂恢复进行中，学生端可重新进入 */
      db.classActive = true;
      db.classSeenAt = Date.now();
      persist();
      send(res, 200, {ok: true, ended: false, classActive: true});
    }).catch(function(e){ send(res, 400, {ok: false, error: e.message}); });
    return;
  }
  if(p === "/api/reset" && req.method === "POST"){
    db = emptyDb();
    presence = {};
    persist();
    send(res, 200, {ok: true});
    return;
  }
  send(res, 404, {error: "接口不存在"});
}

var server = http.createServer(function(req, res){
  var url;
  try { url = new URL(req.url, "http://" + (req.headers.host || "localhost")); }
  catch(e){ send(res, 400, {error: "地址格式错误"}); return; }
  if(url.pathname.indexOf("/api/") === 0) handleApi(req, res, url);
  else serveStatic(req, res, url.pathname);
});

server.listen(PORT, HOST, function(){
  console.log("");
  console.log("[ClassFlow LAN] 局域网课堂服务器已启动（零外部依赖）");
  console.log("  教师本机： http://localhost:" + PORT + "/index.html");
  lanIps().forEach(function(ip){
    console.log("  学生端：  http://" + ip + ":" + PORT + "/index.html");
  });
  console.log("  数据文件： " + DB_FILE + "（含课堂信息，请勿公开提交）");
  console.log("  停止服务： 在本窗口按 Ctrl+C");
  console.log("");
});

module.exports = {server: server, getDb: function(){ return db; }};

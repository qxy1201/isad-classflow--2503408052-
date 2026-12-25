/* ===========================================================
   Week16 局域网模式端到端测试（纯 Node 内置模块，无第三方依赖）
   用法：node 05-实施成果/demo/verify-lan.js
   检查：静态注入 / 路径穿越 / 多端共享 / 教师权限 / 答案列隔离
         / A3 一次性课堂码 / 数据重置
   =========================================================== */
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const {spawn} = require("child_process");

const ROOT = path.resolve(__dirname, "../..");
const PORT = 18080 + (process.pid % 200);
// 测试数据库落在仓库内（测试结束即删除），保证所有测试产物不离开本仓库
const TMP_DB = path.join(ROOT, "05-实施成果/tests/.tmp-lan-db-" + process.pid + ".json");
const PORT2 = PORT + 1;
const TMP_DB2 = path.join(ROOT, "05-实施成果/tests/.tmp-lan-ttl-db-" + process.pid + ".json");
const CODE = "lan-verify-code-2026";

let pass = 0, fail = 0;
function ok(name, cond, detail){
  if(cond){ pass++; console.log("PASS  " + name); }
  else{ fail++; console.log("FAIL  " + name + (detail ? " -> " + detail : "")); }
}
function req(method, p, body, port){
  return new Promise(function(resolve, reject){
    const data = body === undefined ? null : JSON.stringify(body);
    const r = http.request({
      host: "127.0.0.1", port: port || PORT, path: p, method: method,
      headers: data ? {"Content-Type": "application/json", "Content-Length": Buffer.byteLength(data)} : {}
    }, function(res){
      let buf = "";
      res.on("data", c => buf += c);
      res.on("end", function(){
        let json = null;
        try { json = JSON.parse(buf); } catch(e){}
        resolve({status: res.statusCode, text: buf, json: json});
      });
    });
    r.on("error", reject);
    if(data) r.write(data);
    r.end();
  });
}

const child = spawn(process.execPath, [path.join(ROOT, "server/lan-server.js")], {
  env: Object.assign({}, process.env, {PORT: String(PORT), CLASSROOM_DB_FILE: TMP_DB}),
  stdio: ["ignore", "pipe", "pipe"]
});
let readyResolve, readyReject;
const ready = new Promise((res, rej) => { readyResolve = res; readyReject = rej; });
let bootLog = "";
child.stdout.on("data", c => {
  bootLog += c.toString();
  if(bootLog.indexOf("已启动") > -1) readyResolve();
});
child.stderr.on("data", c => { bootLog += c.toString(); });

let child2 = null;
function spawnSecond(port, dbFile, extraEnv){
  child2 = spawn(process.execPath, [path.join(ROOT, "server/lan-server.js")], {
    env: Object.assign({}, process.env, {PORT: String(port), CLASSROOM_DB_FILE: dbFile}, extraEnv || {}),
    stdio: ["ignore", "pipe", "pipe"]
  });
  let log = "";
  return new Promise(function(resolve, reject){
    const timer = setTimeout(() => reject(new Error("TTL 测试服务启动超时：" + log)), 8000);
    child2.stdout.on("data", c => {
      log += c.toString();
      if(log.indexOf("已启动") > -1){ clearTimeout(timer); resolve(); }
    });
    child2.stderr.on("data", c => { log += c.toString(); });
  });
}

(async function(){
  try {
    await Promise.race([ready, new Promise((_, rej) => setTimeout(() => rej(new Error("服务启动超时：" + bootLog)), 8000))]);

    const student = {role: "student", room: "ISAD-2026", nickname: "测试同学"};
    const teacher = {role: "teacher", room: "ISAD-2026", nickname: "测试教师"};

    const home = await req("GET", "/index.html");
    ok("首页 HTTP 200", home.status === 200);
    ok("首页注入 lan-cloud.js", home.text.indexOf("05-实施成果/demo/lan-cloud.js") > -1);
    ok("首页不再加载 mock-cloud.js", home.text.indexOf('src="05-实施成果/demo/mock-cloud.js"') === -1);
    ok("首页按云端模式自动识别局域网课堂", home.text.indexOf('id="modeBadge"') > -1 && home.text.indexOf('C.mode === "lan"') > -1);

    const core = await req("GET", encodeURI("/05-实施成果/classflow.js"));
    ok("核心脚本可访问", core.status === 200 && core.text.indexOf("ClassFlow") > -1);

    const bad = await req("GET", "/%2e%2e/%2e%2e/%2e%2e/etc/passwd");
    ok("路径穿越被拦截", bad.status === 403 || bad.status === 404);

    const hello1 = await req("GET", "/api/hello");
    ok("hello 返回局域网模式", hello1.status === 200 && hello1.json.mode === "lan" && hello1.json.hasCode === false && hello1.json.classActive === false);

    let r = await req("POST", "/api/enter", {identity: student, deviceId: "dev-early-0001"});
    ok("未开课时学生无法进入课堂（非课堂期间）", r.status === 403 && r.json.ok === false && r.json.inClass === false && /不在课堂时间/.test(r.json.error));
    r = await req("POST", "/api/danmaku", {identity: student, text: "未开课弹幕"});
    ok("未开课时学生不能发弹幕", r.status === 403 && /不在课堂时间/.test(r.json.error));

    r = await req("POST", "/api/code/check", {code: CODE});
    ok("未设课堂码时教师校验拒绝", r.json.ok === false);

    r = await req("POST", "/api/code", {code: CODE, deviceId: "teacher-dev-1"});
    ok("设定课堂码成功", r.status === 200 && r.json.ok === true);
    await new Promise(res => setTimeout(res, 120));
    const dbText = fs.readFileSync(TMP_DB, "utf8");
    ok("服务端只存哈希不存明文", dbText.indexOf(CODE) === -1 && dbText.indexOf("sha256") > -1);

    r = await req("POST", "/api/code/check", {code: CODE});
    ok("正确课堂码通过", r.json.ok === true);
    const teacherToken = r.json.token;
    ok("教师校验返回会话令牌", typeof teacherToken === "string" && teacherToken.length >= 16);
    /* 准入三道门槛：教师开课中 → 课堂号与教师当前开课课堂号一致 → 姓名在学生名单内 */
    const ROSTER_JSON = '{"学生":[{"学号":"2503408052","姓名":"瞿欣媛"},{"学号":"2503408053","姓名":"测试同学"},{"学号":"2503408054","姓名":"在线同学"},{"学号":"2503408055","姓名":"另一位同学"},{"学号":"2503408056","姓名":"时段同学"}]}';
    r = await req("POST", "/api/enter", {identity: student, deviceId: "dev-early-0001"});
    ok("开课后尚未导入名单时学生不能进入（名单未导入）", r.status === 403 && r.json.ok === false && r.json.code === "noRoster" && /尚未导入.*名单/.test(r.json.error));
    r = await req("POST", "/api/roster", {roster: ROSTER_JSON});
    ok("无教师令牌保存名单被拒", r.status === 403);
    r = await req("POST", "/api/roster", {token: teacherToken, roster: ROSTER_JSON});
    ok("教师令牌可保存名单", r.status === 200 && r.json.ok === true);
    r = await req("POST", "/api/enter", {identity: {role: "student", room: "ISAD-2026", nickname: "名单外同学"}, deviceId: "dev-early-0001"});
    ok("姓名不在学生名单内不能进入课堂", r.status === 403 && r.json.ok === false && r.json.code === "notInRoster" && /不在本节课学生名单/.test(r.json.error));
    r = await req("POST", "/api/enter", {identity: {role: "student", room: "NO-SUCH-ROOM", nickname: "测试同学"}, deviceId: "dev-early-0001"});
    ok("课堂号没有老师开课时不能进入（不让独自进空课堂）", r.status === 403 && r.json.ok === false && r.json.code === "room" && /NO-SUCH-ROOM.*没有老师开课/.test(r.json.error) && r.json.error.indexOf("ISAD-2026") === -1);
    r = await req("POST", "/api/enter", {identity: student, deviceId: "dev-early-0001"});
    ok("教师验证课堂码开课、名单已导入且课堂号一致后学生可进入课堂", r.status === 200 && r.json.ok === true);
    r = await req("GET", "/api/roster");
    ok("名单可由服务端共享读取", r.status === 200 && !!r.json.roster && r.json.roster.indexOf("2503408052") > -1);
    r = await req("POST", "/api/code/check", {code: CODE});
    ok("同一课堂码第二次被拒（一次性）", r.json.ok === false);
    r = await req("POST", "/api/code/check", {code: "wrong-code"});
    ok("错误课堂码被拒", r.json.ok === false);
    r = await req("GET", "/api/hello");
    ok("课堂码用后即作废（hasCode=false，不卡死在验证页）", r.json.hasCode === false);
    ok("服务端保留教师会话（可凭令牌恢复）", r.json.hasTeacherSession === true && r.json.teacherOnline === true);
    r = await req("POST", "/api/code", {code: "student-takeover"});
    ok("已有教师在线时学生无权重设课堂码", r.status === 403);
    r = await req("POST", "/api/code", {code: CODE + "-2", token: teacherToken});
    ok("教师凭会话令牌可重设课堂码", r.status === 200 && r.json.ok === true);
    r = await req("POST", "/api/code/check", {code: CODE + "-2", deviceId: "teacher-dev-1"});
    ok("重设后的新课堂码可再次验证进入", r.json.ok === true && typeof r.json.token === "string");
    const teacherToken2 = r.json.token;
    r = await req("GET", "/api/hello?deviceId=teacher-dev-1");
    ok("原教师设备可被识别（不再误报已有教师）", r.json.hasTeacherSession === true && r.json.teacherSessionValid === true);
    r = await req("GET", "/api/hello?deviceId=student-dev-x");
    ok("其他设备不会被识别为教师", r.json.hasTeacherSession === true && r.json.teacherSessionValid === false);
    r = await req("POST", "/api/session/resume", {deviceId: "student-dev-x"});
    ok("其他设备无权恢复教师端", r.status === 403);
    r = await req("POST", "/api/session/resume", {deviceId: "teacher-dev-1"});
    ok("原教师设备无需令牌即可恢复教师端", r.status === 200 && r.json.ok === true && typeof r.json.token === "string");
    const resumedToken = r.json.token;
    r = await req("GET", "/api/hello?token=" + encodeURIComponent(teacherToken2));
    ok("恢复后旧教师令牌已轮换失效", r.json.teacherSessionValid === false);
    r = await req("POST", "/api/roster", {token: resumedToken, roster: ROSTER_JSON});
    ok("恢复后的新令牌具备教师写权限", r.status === 200 && r.json.ok === true);

    /* 教师在线判定：心跳续期 / 主动离线 / 状态查询不误续期 / 离线设备仍可恢复 */
    r = await req("GET", "/api/teacher/ping?token=" + encodeURIComponent(resumedToken));
    ok("教师端心跳续期成功", r.status === 200 && r.json.online === true && typeof r.json.ttlMs === "number");
    r = await req("GET", "/api/teacher/ping?token=invalid-teacher-token");
    ok("无效令牌心跳被拒", r.status === 403 && r.json.online === false);
    r = await req("POST", "/api/teacher/offline", {token: resumedToken});
    ok("教师主动离线后不再计为在线", r.status === 200 && r.json.online === false);
    r = await req("GET", "/api/hello");
    ok("离线后 hasTeacherSession=false 且会话凭据保留", r.json.hasTeacherSession === false && r.json.teacherOnline === false && r.json.hasCode === false);
    r = await req("GET", "/api/hello?deviceId=teacher-dev-1&token=" + encodeURIComponent(resumedToken));
    ok("离线教师设备仍可识别为可恢复（teacherSessionValid=true）", r.json.teacherSessionValid === true && r.json.hasTeacherSession === false);
    r = await req("GET", "/api/sync?room=ISAD-2026&sinceDm=0&sinceQ=0&sinceAtt=0&role=teacher&token=" + encodeURIComponent(resumedToken));
    ok("教师端聚合轮询会刷新在线状态", r.status === 200 && r.json.ok === true);
    r = await req("GET", "/api/hello");
    ok("轮询后教师恢复在线", r.json.hasTeacherSession === true && r.json.teacherOnline === true);

    r = await req("POST", "/api/danmaku", {identity: student, text: "局域网弹幕测试"});
    ok("学生发弹幕成功", r.status === 200 && r.json.length === 1);
    r = await req("GET", "/api/danmaku?room=ISAD-2026&since=0");
    ok("教师端可读取学生弹幕（服务端共享）", r.json.length === 1 && r.json[0].content === "局域网弹幕测试");

    r = await req("POST", "/api/danmaku/hide", {identity: student, id: 1});
    ok("学生无权隐藏弹幕", r.status === 403);
    r = await req("POST", "/api/questions", {identity: student, q: {stem: "越权题", options: ["A"]}});
    ok("学生无权发布题目", r.status === 403);

    r = await req("POST", "/api/questions", {identity: teacher, q: {stem: "单选题", options: ["A项", "B项"], answer_index: 1}});
    ok("教师发题成功", r.status === 200 && r.json.length === 1);
    const qid = r.json[0].id;
    r = await req("GET", "/api/questions?room=ISAD-2026&since=0");
    ok("学生端题目投影不含答案列", r.json.length === 1 && r.json[0].answer_index === undefined && r.json[0].explanation === undefined);

    r = await req("POST", "/api/answers", {identity: student, question_id: qid, choice: 1});
    ok("学生提交答卷成功", r.status === 200 && r.json.length === 1);
    r = await req("GET", "/api/answers?room=ISAD-2026&question_id=" + qid);
    ok("教师端可读取答卷统计", r.json.length === 1 && r.json[0].display_name === "测试同学" && r.json[0].choice === 1);

    r = await req("POST", "/api/danmaku/hide", {identity: teacher, id: 1});
    ok("教师可隐藏弹幕", r.json.length === 1 && r.json[0].visible === false);
    r = await req("POST", "/api/questions/withdraw", {identity: teacher, id: qid});
    ok("教师可撤回题目", r.json.length === 1 && r.json[0].published === false);
    r = await req("GET", "/api/questions?room=ISAD-2026&since=0");
    ok("撤回后学生端不再看到题目", r.json.length === 0);

    /* 三种题型与主观题文字作答 */
    r = await req("POST", "/api/questions", {identity: teacher, q: {type: "choice", stem: "三选项题", options: ["甲", "乙", "丙", "", ""], answer_index: 2}});
    ok("选择题只保留填过的选项", r.status === 200 && r.json.length === 1 && r.json[0].type === "choice" && JSON.parse(r.json[0].options).length === 3);
    r = await req("POST", "/api/questions", {identity: teacher, q: {type: "judge", stem: "判断题", answer_index: 1}});
    ok("判断题固定正确/错误两项", r.status === 200 && JSON.parse(r.json[0].options).join(",") === "正确,错误");
    r = await req("POST", "/api/questions", {identity: teacher, q: {type: "subjective", stem: "简答题", explanation: "参考答案"}});
    const subjId = r.json[0].id;
    ok("主观题无选项且带类型", r.json[0].type === "subjective" && r.json[0].options === "[]");
    r = await req("POST", "/api/answers", {identity: student, question_id: subjId, choice: -1, text: "我的文字作答"});
    ok("主观题文字作答可提交", r.status === 200 && r.json.length === 1 && r.json[0].text === "我的文字作答");
    r = await req("GET", "/api/sync?room=ISAD-2026&sinceDm=0&sinceQ=0&sinceAtt=0");
    ok("聚合题目投影含类型且不含答案", r.json.questions.length === 3 && r.json.questions.every(function(x){ return x.type && x.answer_index === undefined && x.explanation === undefined; }));

    /* 签到签退与同设备去重 */
    const devA = "dev-student-a-0001", devB = "dev-student-b-0002";
    r = await req("POST", "/api/attendance/in", {identity: student, deviceId: devA, nickname: "测试同学"});
    ok("学生签到成功", r.status === 200 && r.json.ok === true && r.json.count.in === 1);
    r = await req("POST", "/api/attendance/in", {identity: student, deviceId: devA, nickname: "测试同学"});
    ok("同设备同名重复签到幂等（不重复计数）", r.json.ok === true && r.json.already === true && r.json.count.in === 1);
    r = await req("POST", "/api/attendance/in", {identity: student, deviceId: devA, nickname: "换名同学"});
    ok("同设备换姓名签到被拒绝", r.status === 403 && r.json.ok === false && r.json.boundName === "测试同学");
    r = await req("POST", "/api/attendance/in", {identity: student, deviceId: devB, nickname: "另一位同学"});
    ok("不同设备可独立签到", r.json.ok === true && r.json.count.in === 2);
    r = await req("POST", "/api/attendance/out", {identity: student, deviceId: devA});
    ok("学生签退成功", r.json.ok === true && r.json.count.in === 1 && r.json.count.out === 1);
    r = await req("POST", "/api/attendance/in", {identity: student, deviceId: devA, nickname: "换名同学"});
    ok("签退后同设备仍不能换姓名再签到", r.status === 403 && r.json.boundName === "测试同学");
    r = await req("POST", "/api/attendance/in", {identity: student, deviceId: devA, nickname: "测试同学"});
    ok("签退后同设备同名也不能重复签到（防止反复签到签退）", r.status === 403 && r.json.ok === false && r.json.repeated === true && /不能重复签到/.test(r.json.error));
    r = await req("GET", "/api/attendance?room=ISAD-2026");
    ok("重复签到被拒后考勤计数不变", r.json.count.in === 1 && r.json.count.out === 1 && r.json.count.total === 2);
    r = await req("GET", "/api/attendance?room=ISAD-2026");
    ok("教师端可读取签到人数、名单与时间", r.json.count.in === 1 && r.json.count.out === 1 &&
      r.json.signedIn.length === 1 && !!r.json.signedIn[0].inTime &&
      r.json.signedOut.length === 1 && !!r.json.signedOut[0].outTime);
    r = await req("GET", "/api/sync?room=ISAD-2026&sinceDm=0&sinceQ=0&sinceAtt=0");
    ok("聚合同步一次返回弹幕题目与考勤", r.json.ok === true && Array.isArray(r.json.danmaku) &&
      Array.isArray(r.json.questions) && !!r.json.attendance && r.json.attSeq > 0);
    ok("聚合同步题目投影不含答案列", r.json.questions.length === 0 || r.json.questions[0].answer_index === undefined);
    r = await req("GET", "/api/sync?room=ISAD-2026&sinceDm=9999&sinceQ=9999&sinceAtt=9999");
    ok("聚合同步按增量游标返回空集", r.json.danmaku.length === 0 && r.json.questions.length === 0 && r.json.attendance === null);

    /* 姓名不与设备绑定：同一姓名换设备（电脑→手机）也能进入，不再 409 */
    r = await req("POST", "/api/enter", {identity: {role: "student", room: "ISAD-2026", nickname: "在线同学"}, deviceId: "dev-online-1"});
    ok("学生首次进入成功", r.status === 200 && r.json.ok === true);
    r = await req("POST", "/api/enter", {identity: {role: "student", room: "ISAD-2026", nickname: "在线同学"}, deviceId: "dev-online-2"});
    ok("同一姓名换设备（手机）也能直接进入，不再被设备占位拒绝", r.status === 200 && r.json.ok === true);
    r = await req("POST", "/api/enter", {identity: {role: "student", room: "ISAD-2026", nickname: "在线同学"}, deviceId: "dev-online-1"});
    ok("同设备刷新重进允许", r.status === 200 && r.json.ok === true);
    r = await req("GET", "/api/sync?room=ISAD-2026&role=student&name=" + encodeURIComponent("在线同学") + "&deviceId=dev-online-2");
    ok("多设备心跳均正常返回", r.status === 200);
    r = await req("POST", "/api/leave", {identity: {role: "student", room: "ISAD-2026", nickname: "在线同学"}, deviceId: "dev-online-2"});
    ok("切换身份释放该设备的在线记录", r.json.ok === true);
    r = await req("POST", "/api/enter", {identity: {role: "student", room: "ISAD-2026", nickname: "在线同学"}, deviceId: "dev-online-1"});
    ok("释放后原设备仍可进入", r.status === 200 && r.json.ok === true);

    /* 教师发布签到/签退允许时间段（默认开启时间限制、时段不得冲突） */
    const now = new Date();
    const hm = x => ("0" + x.getHours()).slice(-2) + ":" + ("0" + x.getMinutes()).slice(-2);
    const t1 = new Date(now.getTime() - 10 * 60000), t2 = new Date(now.getTime() + 10 * 60000);
    const c1 = new Date(now.getTime() + 3 * 3600000), c2 = new Date(now.getTime() + 4 * 3600000);
    const o1 = new Date(now.getTime() + 5 * 3600000), o2 = new Date(now.getTime() + 6 * 3600000);
    r = await req("POST", "/api/attendance/window", {inStart: hm(t1), inEnd: hm(t2)});
    ok("无教师令牌不能发布签到时段", r.status === 403);
    r = await req("POST", "/api/attendance/window", {token: resumedToken, enabled: true, inStart: hm(c1), inEnd: hm(c2), outStart: hm(c1), outEnd: hm(c2)});
    ok("签到与签退时段重叠冲突被拒绝", r.status === 400 && r.json.ok === false && /冲突/.test(r.json.error));
    r = await req("POST", "/api/attendance/window", {token: resumedToken, inStart: hm(c1), inEnd: hm(c2), outStart: hm(c1), outEnd: hm(o2)});
    ok("签退时段包含签到时段（冲突）被拒绝", r.status === 400 && /冲突/.test(r.json.error));
    r = await req("POST", "/api/attendance/window", {token: resumedToken, inStart: hm(c1), inEnd: hm(c2), outStart: hm(o1), outEnd: hm(o1)});
    ok("签退开始与结束时间相同被拒绝", r.status === 400 && /相同/.test(r.json.error));
    r = await req("POST", "/api/attendance/window", {token: resumedToken, inStart: hm(c1), inEnd: hm(c2)});
    ok("不传 enabled 也默认开启时间限制", r.status === 200 && r.json.ok === true && r.json.window.enabled === true);
    r = await req("POST", "/api/attendance/in", {identity: student, deviceId: "dev-window-1", nickname: "时段同学"});
    ok("非开放时段签到被拒绝", r.status === 403 && r.json.ok === false && /不在/.test(r.json.error));
    r = await req("POST", "/api/attendance/window", {token: resumedToken, inStart: hm(c1), inEnd: hm(c2), outStart: hm(o1), outEnd: hm(o2)});
    ok("教师可发布不冲突的签到/签退时段（默认开启）", r.status === 200 && r.json.ok === true && r.json.window.enabled === true);
    r = await req("POST", "/api/attendance/in", {identity: student, deviceId: "dev-window-1", nickname: "时段同学"});
    ok("非当前签到时段仍被拒绝", r.status === 403 && /不在/.test(r.json.error));
    r = await req("POST", "/api/attendance/window", {token: resumedToken, inStart: hm(t1), inEnd: hm(t2), outStart: hm(o1), outEnd: hm(o2)});
    ok("教师可改开放时段为当前时间", r.status === 200);
    r = await req("GET", "/api/attendance/window");
    ok("时段时间可读取且当前生效", r.json.ok === true && r.json.window && r.json.window.inStart === hm(t1) && r.json.window.enabled === true);
    r = await req("POST", "/api/attendance/in", {identity: student, deviceId: "dev-window-1", nickname: "时段同学"});
    ok("开放时段内签到成功", r.status === 200 && r.json.ok === true);
    r = await req("POST", "/api/attendance/window", {token: resumedToken, clear: true});
    ok("教师可清除时段限制", r.status === 200 && r.json.window === null);

    /* 学生历史恢复：按姓名取回本人答卷 */
    r = await req("GET", "/api/answers?room=ISAD-2026&name=" + encodeURIComponent(student.nickname));
    ok("我的答题记录可按姓名恢复", r.status === 200 && Array.isArray(r.json) && r.json.length >= 2 &&
      r.json.every(function(x){ return x.display_name === student.nickname; }) &&
      r.json.some(function(x){ return x.text === "我的文字作答"; }));

    /* 每节课答题正确率与课堂报告（结束固化 / 学生端投影） */
    r = await req("GET", "/api/questions?room=ISAD-2026&since=0");
    const qsReport = r.json || [];
    const chQ = qsReport.filter(function(q){ return q.stem === "三选项题"; })[0];
    const jdQ = qsReport.filter(function(q){ return q.stem === "判断题"; })[0];
    await req("POST", "/api/answers", {identity: student, question_id: chQ.id, choice: 2});
    await req("POST", "/api/answers", {identity: student, question_id: jdQ.id, choice: 0});
    r = await req("GET", "/api/report?room=ISAD-2026");
    ok("课堂未结束时非教师读不到报告", r.status === 200 && r.json.ok === true && r.json.ended === false && !r.json.report);
    r = await req("GET", "/api/report?room=ISAD-2026&token=" + encodeURIComponent(resumedToken));
    ok("教师可查看实时课堂报告与每题正确率", r.status === 200 && r.json.ok === true && r.json.ended === false && r.json.report &&
      r.json.report.summary.totalQuestions === 3 &&
      r.json.report.summary.objectiveQuestions === 2 &&
      r.json.report.summary.subjectiveQuestions === 1 &&
      r.json.report.summary.objectiveResponses === 2 &&
      r.json.report.summary.correctResponses === 1 &&
      r.json.report.summary.overallAccuracy === 50 &&
      r.json.report.summary.avgQuestionAccuracy === 50);
    const repQs = r.json.report.questions;
    ok("报告按题给出正确率与错答/未作答名单", repQs.length === 3 &&
      repQs.some(function(q){ return q.stem === "三选项题" && q.accuracy === 100 && q.correct === 1 && q.answered === 1; }) &&
      repQs.some(function(q){ return q.stem === "判断题" && q.accuracy === 0 && q.correct === 0 && q.wrongNames.indexOf("测试同学") > -1; }) &&
      repQs.some(function(q){ return q.type === "subjective" && q.accuracy === null && q.answers.some(function(a){ return a.text === "我的文字作答"; }); }));
    ok("报告含学生个人正确率与考勤统计", Array.isArray(r.json.report.students) &&
      r.json.report.students.some(function(st){ return st.name === "测试同学" && st.answered >= 2 && st.accuracy === 50 && st.subjective === 1; }) &&
      r.json.report.students.some(function(st){ return st.name === "瞿欣媛"; }));
    r = await req("POST", "/api/report/end", {room: "ISAD-2026"});
    ok("非教师不能结束课堂生成报告", r.status === 403);
    r = await req("POST", "/api/report/end", {room: "ISAD-2026", token: resumedToken, by: "测试教师"});
    ok("教师结束课堂并固化课堂报告", r.status === 200 && r.json.ok === true && r.json.ended === true && !!r.json.endedAt && r.json.report.summary.totalQuestions === 3 && r.json.codeReused === true && r.json.classActive === false);
    const endReportToken = r.json.reportToken, endReportId = r.json.reportId;
    ok("结束课堂返回本次报告令牌与归档 id（教师会话已作废仍可看/分享本节报告）", typeof endReportToken === "string" && endReportToken.length >= 16 && typeof endReportId === "string" && endReportId.indexOf("R") === 0);
    {
      const tp = r.json.report && r.json.report.participation;
      ok("教师详细报告含课堂参与画像（四维评分/分档/沉默学生）", !!tp && tp.total === r.json.report.students.length && tp.students.length === r.json.report.students.length &&
        tp.formula.indexOf("考勤25") > -1 && Array.isArray(tp.silentNames) && typeof tp.silentCount === "number" &&
        tp.activeCount + tp.normalCount + tp.quietCount === tp.total &&
        tp.students.every(function(x){ return typeof x.score === "number" && x.score >= 0 && x.score <= 100 && ["活跃","一般","待关注"].indexOf(x.level) > -1; }));
      ok("参与画像覆盖全班学生且按参与度降序", tp.students.map(function(x){ return x.name; }).sort().join("|") === r.json.report.students.map(function(x){ return x.name; }).sort().join("|") &&
        tp.students.every(function(x, i){ return i === 0 || tp.students[i - 1].score >= x.score; }));
    }

    /* 结束课堂后的报告令牌：仅可查看/分享本次报告，不能设码/恢复会话/重新开课 */
    r = await req("GET", "/api/report?room=ISAD-2026&reportToken=" + encodeURIComponent(endReportToken));
    ok("持报告令牌可查看刚结束的教师详细报告（含参与画像）", r.status === 200 && r.json.ended === true && r.json.report &&
      Array.isArray(r.json.report.students) && r.json.report.students.length >= 2 && !!r.json.report.participation &&
      r.json.report.participation.total === r.json.report.students.length);
    r = await req("GET", "/api/report?room=ISAD-2026");
    ok("无令牌读报告只得班级汇总投影（不含学生姓名与画像）", r.status === 200 && r.json.ended === true && r.json.report && r.json.report.participation === undefined && r.text.indexOf("瞿欣媛") === -1);
    r = await req("POST", "/api/report/share", {room: "ISAD-2026", reportToken: endReportToken, by: "测试教师"});
    const endShareTok = r.json && r.json.token;
    ok("持报告令牌可为刚结束的报告生成只读分享", r.status === 200 && r.json.ok === true && r.json.readOnly === true && typeof endShareTok === "string" && !!r.json.expiresAt);
    r = await req("POST", "/api/report/reopen", {room: "ISAD-2026", reportToken: endReportToken});
    ok("报告令牌不能重新开放课堂", r.status === 403);
    r = await req("GET", "/api/hello?token=" + encodeURIComponent(endReportToken));
    ok("报告令牌不被认作教师在线会话", r.status === 200 && r.json.hasTeacherSession === false && r.json.teacherSessionValid === false);
    r = await req("POST", "/api/report/share", {room: "ISAD-2026", reportToken: "no-such-report-token"});
    ok("无效报告令牌不能生成分享", r.status === 403);

    /* 往期课堂报告：非开课时间学生可回看（列表摘要 + 本人投影），但仍不能进入课堂页面 */
    r = await req("GET", "/api/reports?room=ISAD-2026");
    ok("往期报告列表返回已归档摘要", r.status === 200 && r.json.ok === true && Array.isArray(r.json.reports) && r.json.reports.length === 1 &&
      r.json.reports[0].room === "ISAD-2026" && !!r.json.reports[0].id && !!r.json.reports[0].endedAt &&
      r.json.reports[0].summary.totalQuestions === 3 && r.json.reports[0].summary.overallAccuracy === 50 &&
      r.json.reports[0].report === undefined);
    const pastId = r.json.reports[0].id;
    ok("往期报告列表不泄露学生姓名", r.text.indexOf("瞿欣媛") === -1 && r.text.indexOf("测试同学") === -1);
    r = await req("GET", "/api/reports?room=ISAD-2026&id=" + encodeURIComponent(pastId) + "&name=" + encodeURIComponent(student.nickname));
    ok("非开课时间学生可按姓名回看往期报告投影", r.status === 200 && r.json.ok === true && !!r.json.report &&
      r.json.report.me && r.json.report.me.accuracy === 50 && r.json.report.summary.overallAccuracy === 50 &&
      r.json.report.questions.length === 3 && r.json.report.students === undefined &&
      r.json.report.questions.every(function(q){ return q.answers === undefined; }) &&
      r.json.report.questions.some(function(q){ return q.myAnswer && q.myAnswer.correct === true; }));
    ok("往期报告学生投影不泄露他人姓名", r.text.indexOf("瞿欣媛") === -1);
    r = await req("GET", "/api/reports?room=ISAD-2026&id=" + encodeURIComponent(pastId));
    ok("往期报告不填姓名只返回班级汇总", r.status === 200 && r.json.ok === true && r.json.report.me.answered === 0 && r.json.report.summary.overallAccuracy === 50);
    r = await req("GET", "/api/reports?room=ISAD-2026&id=no-such-report");
    ok("往期报告不存在返回 404", r.status === 404 && r.json.ok === false);
    r = await req("GET", "/api/reports?room=OTHER-ROOM&id=" + encodeURIComponent(pastId) + "&name=" + encodeURIComponent(student.nickname));
    ok("往期报告按课堂号隔离", r.status === 404);
    r = await req("POST", "/api/enter", {identity: student, deviceId: "dev-past-view-01"});
    ok("回看往期报告后学生仍不能进入课堂页面", r.status === 403 && r.json.inClass === false && /不在课堂时间/.test(r.json.error));

    /* 结束课堂即进入非课堂期间：学生端无法进入与互动；教师原课堂码保留可沿用 */
    r = await req("POST", "/api/enter", {identity: student, deviceId: "dev-after-end-01"});
    ok("结束课堂后学生无法进入（非课堂期间）", r.status === 403 && r.json.ok === false && r.json.inClass === false && /已结束/.test(r.json.error) && /不在课堂时间/.test(r.json.error));
    r = await req("POST", "/api/danmaku", {identity: student, text: "下课弹幕"});
    ok("结束课堂后学生不能发弹幕", r.status === 403 && /不在课堂时间/.test(r.json.error));
    r = await req("POST", "/api/attendance/in", {identity: student, deviceId: "dev-after-end-01", nickname: "测试同学"});
    ok("结束课堂后学生不能签到", r.status === 403 && /不在课堂时间/.test(r.json.error));
    r = await req("GET", "/api/sync?room=ISAD-2026&role=student&name=" + encodeURIComponent(student.nickname) + "&deviceId=dev-after-end-01&sinceDm=0&sinceQ=0&sinceAtt=0");
    ok("结束课堂后学生端同步只收到已结束且无数据", r.status === 200 && r.json.classActive === false && r.json.ended === true && r.json.danmaku.length === 0 && r.json.questions.length === 0);
    r = await req("GET", "/api/hello");
    ok("结束课堂后课堂码沿用保留、会话与在线教师清空", r.json.hasCode === true && r.json.hasTeacherSession === false && r.json.classActive === false);
    r = await req("GET", "/api/sync?room=ISAD-2026&sinceDm=0&sinceQ=0&sinceAtt=0");
    ok("结束后聚合同步返回 ended 与弹幕游标", r.json.ended === true && r.json.classActive === false && typeof r.json.dmMax === "number");
    r = await req("GET", "/api/report?room=ISAD-2026&name=" + encodeURIComponent(student.nickname));
    ok("学生端结束后可看课堂报告投影", r.status === 200 && r.json.ended === true && r.json.report &&
      r.json.report.me && r.json.report.me.accuracy === 50 && r.json.report.me.correct === 1 &&
      r.json.report.summary.overallAccuracy === 50 &&
      r.json.report.questions.length === 3 &&
      r.json.report.questions.some(function(q){ return q.myAnswer && q.myAnswer.correct === true; }) &&
      r.json.report.students === undefined &&
      r.json.report.questions.every(function(q){ return q.answers === undefined && Array.isArray(q.distribution); }));
    ok("学生端投影不泄露其他学生姓名", r.text.indexOf("瞿欣媛") === -1 && r.text.indexOf("答错") === -1);
    r = await req("POST", "/api/report/reopen", {room: "ISAD-2026", token: resumedToken});
    ok("结束课堂后旧教师会话失效", r.status === 403);
    r = await req("GET", "/api/sync?room=ISAD-2026&sinceDm=0&sinceQ=0&sinceAtt=0");
    ok("结束课堂后本节课互动数据已清空", r.json.questions.length === 0 && r.json.danmaku.length === 0 && r.json.attendance && r.json.attendance.count.total === 0);
    r = await req("GET", "/api/hello?deviceId=teacher-dev-1");
    ok("结束课堂后旧教师设备绑定已清除", r.json.teacherSessionValid === false && r.json.hasTeacherSession === false);
    r = await req("POST", "/api/session/resume", {deviceId: "teacher-dev-1"});
    ok("结束课堂后旧教师设备不能恢复教师端", r.status === 403);

    /* 课堂码沿用：无需重新设码，用原课堂码重新验证即可开下一节课 */
    r = await req("POST", "/api/code/check", {code: CODE + "-2", deviceId: "teacher-dev-reuse"});
    ok("结束课堂后可沿用原课堂码重新验证开课", r.json.ok === true && typeof r.json.token === "string");
    const reuseToken = r.json.token;
    r = await req("POST", "/api/enter", {identity: student, deviceId: "dev-reuse-enter-01"});
    ok("沿用原码开课后学生可重新进入", r.status === 200 && r.json.ok === true);
    r = await req("GET", "/api/sync?room=ISAD-2026&role=student&name=" + encodeURIComponent(student.nickname) + "&deviceId=dev-reuse-enter-01&sinceDm=0&sinceQ=0&sinceAtt=0");
    ok("沿用开课后学生端同步恢复课堂进行中", r.status === 200 && r.json.classActive === true && r.json.ended === false);

    /* 教师切换到另一课堂号开课：学生填旧课堂号或随意课堂号都被拦下并提示没有老师开课，填对课堂号+名单内姓名才可进入 */
    r = await req("POST", "/api/enter", {identity: {role: "teacher", room: "CS-2026", nickname: "测试教师"}, deviceId: "teacher-dev-reuse", token: reuseToken});
    ok("教师进入课堂时可指定当前开课课堂号", r.status === 200 && r.json.ok === true);
    r = await req("POST", "/api/enter", {identity: student, deviceId: "dev-room-01"});
    ok("教师换课堂号后，填旧课堂号的学生被拦下并提示该课堂号没有老师开课", r.status === 403 && r.json.code === "room" && /ISAD-2026.*没有老师开课/.test(r.json.error));
    r = await req("POST", "/api/enter", {identity: {role: "student", room: "CS-2026", nickname: "名单外同学"}, deviceId: "dev-room-01"});
    ok("填对课堂号但姓名不在名单仍不能进入", r.status === 403 && r.json.code === "notInRoster");
    r = await req("POST", "/api/enter", {identity: {role: "student", room: "CS-2026", nickname: "测试同学"}, deviceId: "dev-room-01"});
    ok("填对课堂号且姓名在名单内可进入对应课堂", r.status === 200 && r.json.ok === true);
    r = await req("GET", "/api/sync?room=CS-2026&role=student&name=" + encodeURIComponent("测试同学") + "&deviceId=dev-room-01&sinceDm=0&sinceQ=0&sinceAtt=0");
    ok("对应课堂号的学生端同步正常", r.status === 200 && r.json.classActive === true);
    r = await req("GET", "/api/sync?room=ISAD-2026&role=student&name=" + encodeURIComponent("测试同学") + "&deviceId=dev-room-01&sinceDm=0&sinceQ=0&sinceAtt=0");
    ok("旧课堂号的学生端同步不下发数据并提示没有老师开课", r.status === 200 && r.json.classActive === false && r.json.code === "room" && /没有老师开课/.test(r.json.error));
    r = await req("POST", "/api/danmaku", {identity: {role: "student", room: "ISAD-2026", nickname: "测试同学"}, text: "错课堂弹幕"});
    ok("错课堂号不能发弹幕", r.status === 403 && r.json.code === "room");
    r = await req("POST", "/api/answers", {identity: {role: "student", room: "CS-2026", nickname: "名单外同学"}, question_id: 1, choice: 0});
    ok("填对课堂号但名单外姓名仍不能提交答卷", r.status === 403 && r.json.code === "notInRoster");
    r = await req("POST", "/api/attendance/in", {identity: {role: "student", room: "CS-2026", nickname: "名单外同学"}, deviceId: "dev-room-02", nickname: "名单外同学"});
    ok("填对课堂号但名单外姓名仍不能签到", r.status === 403 && r.json.code === "notInRoster");
    r = await req("GET", "/api/hello");
    ok("hello 返回当前开课课堂号", r.status === 200 && r.json.room === "CS-2026");
    r = await req("POST", "/api/enter", {identity: teacher, deviceId: "teacher-dev-reuse", token: reuseToken});
    const helloBack = await req("GET", "/api/hello");
    ok("教师切回原课堂号后 hello 同步更新", r.status === 200 && r.json.ok === true && helloBack.json.room === "ISAD-2026");
    r = await req("GET", "/api/report?room=ISAD-2026&name=" + encodeURIComponent(student.nickname));
    ok("沿用开课后上节课固化报告已清理", r.json.ended === false && !r.json.report);
    r = await req("GET", "/api/report?room=ISAD-2026&reportToken=" + encodeURIComponent(endReportToken));
    ok("新课堂开始后上节报告令牌失效（不能读新课堂详细报告）", r.status === 200 && r.json.ended === false && !r.json.report);
    r = await req("GET", "/api/reports?room=ISAD-2026&id=" + encodeURIComponent(pastId) + "&reportToken=" + encodeURIComponent(endReportToken));
    ok("新课堂开始后旧报告令牌也不再解锁归档详细报告", r.status === 200 && r.json.report && r.json.report.students === undefined && r.json.report.participation === undefined);
    r = await req("GET", "/api/reports?room=ISAD-2026");
    ok("沿用原码开新课后往期报告仍保留可回看", r.status === 200 && r.json.ok === true && r.json.reports.length === 1 && r.json.reports[0].id === pastId);
    r = await req("GET", "/api/reports?room=ISAD-2026&id=" + encodeURIComponent(pastId) + "&name=" + encodeURIComponent(student.nickname));
    ok("新课堂开始后仍可按姓名回看往期报告投影", r.status === 200 && r.json.ok === true && r.json.report.me.accuracy === 50 && r.json.report.students === undefined && r.json.report.participation === undefined);
    /* 创新点一：往期趋势对比（按姓名附本人正确率摘要，不泄露他人姓名） */
    r = await req("GET", "/api/reports?room=ISAD-2026&name=" + encodeURIComponent(student.nickname));
    ok("往期列表按姓名附本人正确率用于趋势对比", r.status === 200 && r.json.ok === true && r.json.reports.length === 1 && r.json.reports[0].mine && r.json.reports[0].mine.accuracy === 50 && r.json.reports[0].mine.answered >= 1 && r.text.indexOf("瞿欣媛") === -1 && r.json.reports[0].students === undefined);
    r = await req("GET", "/api/reports?room=ISAD-2026&name=" + encodeURIComponent("查无此人"));
    ok("往期趋势对无记录姓名返回空本人摘要", r.status === 200 && r.json.reports[0].mine === null);
    /* 创新点三：只读分享快照 */
    r = await req("POST", "/api/report/share", {room: "ISAD-2026", reportId: pastId});
    ok("无教师令牌不能生成只读分享", r.status === 403 && r.json.ok === false);
    r = await req("POST", "/api/report/share", {room: "ISAD-2026", reportId: pastId, token: reuseToken, by: "测试教师"});
    ok("教师可为往期报告生成只读分享快照（带有效期）", r.status === 200 && r.json.ok === true && r.json.readOnly === true && typeof r.json.token === "string" && !!r.json.expiresAt && r.json.room === "ISAD-2026");
    const shTok = r.json.token;
    r = await req("GET", "/api/report/shared?token=" + encodeURIComponent(shTok));
    ok("持只读分享链接可查看冻结报告（含参与画像，无需登录）", r.status === 200 && r.json.ok === true && r.json.readOnly === true && r.json.report && r.json.report.room === "ISAD-2026" && Array.isArray(r.json.report.students) && !!r.json.report.participation && r.json.report.summary.totalQuestions === 3);
    ok("只读分享快照与实时课堂数据隔离", r.json.report.questions.length === 3 && !!r.json.endedAt && typeof r.json.expiresAt === "string");
    r = await req("GET", "/api/report/shared?token=no-such-token");
    ok("无效只读分享链接返回 404", r.status === 404 && r.json.ok === false);
    r = await req("POST", "/api/code", {code: "share-hijack", token: shTok, deviceId: "dev-share-hijack"});
    ok("只读分享令牌不能用于教师写操作", r.status === 403);
    r = await req("POST", "/api/report/end", {room: "ISAD-2026", token: reuseToken});
    ok("沿用开课后可再次结束课堂", r.status === 200 && r.json.ended === true && r.json.codeReused === true);
    r = await req("GET", "/api/reports?room=ISAD-2026");
    ok("多次结束课堂累积往期报告且最新在前", r.status === 200 && r.json.reports.length === 2 && r.json.reports[0].id !== pastId && r.json.reports[1].id === pastId);

    /* 新教师/新课堂直接设新码：仅设新码未验证开课时学生仍不能进入，验证后才开课 */
    r = await req("POST", "/api/code", {code: "new-class-code-2026", deviceId: "teacher-dev-new"});
    ok("新课堂可无需旧令牌直接设定新课堂码", r.status === 200 && r.json.ok === true);
    r = await req("POST", "/api/enter", {identity: student, deviceId: "dev-newcode-01"});
    ok("仅设新码未验证开课时学生仍不能进入", r.status === 403 && /不在课堂时间/.test(r.json.error));
    r = await req("GET", "/api/report?room=ISAD-2026&name=" + encodeURIComponent(student.nickname));
    ok("新课堂码设定后上节课报告已清理", r.json.ended === false && !r.json.report);
    r = await req("GET", "/api/reports?room=ISAD-2026");
    ok("新课堂设新码不清空往期报告归档", r.status === 200 && r.json.ok === true && r.json.reports.length === 2);
    r = await req("GET", "/api/hello?deviceId=teacher-dev-1");
    ok("新课堂设码后旧教师设备绑定已清除", r.json.teacherSessionValid === false && r.json.hasTeacherSession === false);
    r = await req("POST", "/api/session/resume", {deviceId: "teacher-dev-1"});
    ok("新课堂设码后旧教师设备不能恢复教师端", r.status === 403);
    r = await req("POST", "/api/code/check", {code: "new-class-code-2026", deviceId: "teacher-dev-new"});
    ok("新课堂验证新码后开课", r.json.ok === true && typeof r.json.token === "string");
    r = await req("POST", "/api/enter", {identity: student, deviceId: "dev-newcode-01"});
    ok("新课堂验证开课后学生可进入", r.status === 200 && r.json.ok === true);

    /* 在线状态 TTL 过期场景：独立短 TTL 服务（CLASSROOM_TEACHER_TTL_MS=2000）验证真实超时 */
    const TTL = 2000;
    await spawnSecond(PORT2, TMP_DB2, {CLASSROOM_TEACHER_TTL_MS: String(TTL)});
    const req2 = (m, p, b) => req(m, p, b, PORT2);
    const sleep = ms => new Promise(res => setTimeout(res, ms));
    r = await req2("GET", "/api/hello");
    ok("TTL 场景：初始无教师在线", r.json.hasTeacherSession === false && r.json.teacherOnline === false && r.json.teacherOnlineTtlMs === TTL);
    r = await req2("POST", "/api/code", {code: "ttl-code-2026", deviceId: "ttl-dev-a"});
    ok("TTL 场景：首次设码成功", r.status === 200 && r.json.ok === true);
    r = await req2("POST", "/api/code/check", {code: "ttl-code-2026", deviceId: "ttl-dev-a"});
    const ttlTokA = r.json.token;
    ok("TTL 场景：教师验证进入并计为在线", typeof ttlTokA === "string" && (await req2("GET", "/api/hello")).json.hasTeacherSession === true);
    r = await req2("POST", "/api/roster", {token: ttlTokA, roster: ROSTER_JSON});
    ok("TTL 场景：教师导入学生名单", r.status === 200 && r.json.ok === true);
    await sleep(900);
    r = await req2("GET", "/api/teacher/ping?token=" + encodeURIComponent(ttlTokA));
    ok("TTL 场景：心跳续期成功", r.status === 200 && r.json.online === true);
    await sleep(900);
    r = await req2("GET", "/api/hello");
    ok("TTL 场景：持续心跳不会误判离线", r.json.hasTeacherSession === true && r.json.teacherOnline === true);
    await sleep(2300);
    r = await req2("GET", "/api/hello");
    ok("TTL 场景：超过 TTL 无心跳自动判离线", r.json.hasTeacherSession === false && r.json.teacherOnline === false && r.json.hasCode === false);
    r = await req2("POST", "/api/enter", {identity: student, deviceId: "ttl-student-01"});
    ok("TTL 场景：教师离开超过 TTL 课堂自动失效，学生无法进入（非课堂期间）", r.status === 403 && r.json.inClass === false && /不在课堂时间/.test(r.json.error));
    r = await req2("GET", "/api/sync?room=ISAD-2026&role=student&name=" + encodeURIComponent(student.nickname) + "&deviceId=ttl-student-01&sinceDm=0&sinceQ=0&sinceAtt=0");
    ok("TTL 场景：课堂失效后学生端同步只收到已失效状态", r.status === 200 && r.json.classActive === false);
    r = await req2("GET", "/api/hello?deviceId=ttl-dev-a");
    ok("TTL 场景：离线后原教师设备仍标记可恢复", r.json.teacherSessionValid === true && r.json.hasTeacherSession === false);
    r = await req2("GET", "/api/hello?deviceId=ttl-dev-b");
    ok("TTL 场景：其他设备不可恢复教师端", r.json.teacherSessionValid === false);
    r = await req2("POST", "/api/code", {code: "ttl-new-2026", deviceId: "ttl-dev-b"});
    ok("TTL 场景：教师离线后新教师可无令牌设新码", r.status === 200 && r.json.ok === true);
    r = await req2("GET", "/api/hello?deviceId=ttl-dev-a");
    ok("TTL 场景：新码设定后旧教师设备失效", r.json.teacherSessionValid === false);
    r = await req2("POST", "/api/session/resume", {deviceId: "ttl-dev-a"});
    ok("TTL 场景：旧教师设备不能恢复", r.status === 403);
    r = await req2("GET", "/api/teacher/ping?token=" + encodeURIComponent(ttlTokA));
    ok("TTL 场景：旧令牌心跳被拒", r.status === 403);
    r = await req2("POST", "/api/code/check", {code: "ttl-new-2026", deviceId: "ttl-dev-b"});
    const ttlTokB = r.json.token;
    ok("TTL 场景：新教师用新码进入", typeof ttlTokB === "string");
    r = await req2("GET", "/api/hello");
    ok("TTL 场景：新教师在线", r.json.hasTeacherSession === true && r.json.teacherOnline === true && r.json.hasCode === false);
    r = await req2("POST", "/api/enter", {identity: student, deviceId: "ttl-student-01"});
    ok("TTL 场景：新教师开课后学生可进入课堂", r.status === 200 && r.json.ok === true);
    r = await req2("POST", "/api/code", {code: "ttl-hijack", deviceId: "ttl-dev-c"});
    ok("TTL 场景：新教师在线期间仍禁止无令牌设码", r.status === 403);

    r = await req("POST", "/api/reset", {});
    ok("重置接口清空数据", r.json.ok === true);
    r = await req("GET", "/api/danmaku?room=ISAD-2026&since=0");
    ok("重置后弹幕为空", r.json.length === 0);
    r = await req("GET", "/api/reports?room=ISAD-2026");
    ok("重置后往期报告归档清空", r.status === 200 && r.json.ok === true && r.json.reports.length === 0);
    r = await req("GET", "/api/report/shared?token=" + encodeURIComponent(shTok));
    ok("重置后只读分享链接失效", r.status === 404 && r.json.ok === false);

    const vm = require("vm");
    const sandbox = {window: {}, localStorage: {getItem: () => null, setItem: () => {}, removeItem: () => {}}, fetch: () => Promise.resolve({ok: true, json: () => Promise.resolve({})})};
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(ROOT, "05-实施成果/demo/lan-cloud.js"), "utf8"), sandbox, {filename: "lan-cloud.js"});
    const L = sandbox.window.ClassFlowCloud;
    ok("lan-cloud.js 已挂载 window.ClassFlowCloud", !!L);
    [
      "ready","getIdentity","setIdentity","clearIdentity","checkTeacherCode",
      "sendDanmaku","fetchDanmaku","hideDanmaku","publishQuestion","fetchQuestions",
      "withdrawQuestion","submitAnswer","fetchAnswers","poll","clearAll",
      "enterRoom","leaveRoom","fetchAttendanceWindow","saveAttendanceWindow","fetchMyAnswers",
      "canResumeTeacher","resumeTeacher","sync","hasTeacherSession",
      "fetchReport","getLastReportInfo","fetchLastReport","listPastReports","fetchPastReport","createReportShare","fetchSharedReport","endClass","reopenClass"
    ].forEach(function(m){ ok("接口齐备: " + m, typeof L[m] === "function"); });

    console.log("\n局域网端到端测试结果：" + pass + " 通过 / " + fail + " 失败");
  } catch(e){
    fail++;
    console.log("FAIL  测试执行异常 -> " + e.message);
  } finally {
    child.kill();
    if(child2) child2.kill();
    try { fs.unlinkSync(TMP_DB); } catch(e){}
    try { fs.unlinkSync(TMP_DB2); } catch(e){}
    process.exit(fail ? 1 : 0);
  }
})();

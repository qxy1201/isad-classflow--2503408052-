/* ===========================================================
   方向 1：过程化课堂数据完整入仓导出器（零外部依赖）
   用法：node 05-实施成果/tests/export-classroom-data.js [YYYY-MM-DD]
   流程：在仓内临时 DB 上自启 server/lan-server.js，跑一遍完整课堂
         （名单导入 → 签到/签退 → 弹幕 → 三类发题 → 作答），
         导出名单/考勤、弹幕、题目、答卷统计四类 UTF-8 JSON 到 data/<日期>/。
   边界：只用本地自托管服务 + 授权真实名单，不写课程组线上云端生产数据。
   =========================================================== */
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const {spawn} = require("child_process");

const ROOT = path.resolve(__dirname, "../..");
const PORT = 19080 + (process.pid % 200);
const TMP_DB = path.join(ROOT, "05-实施成果/tests/.tmp-export-db-" + process.pid + ".json");
const ROSTER_SRC = path.join(ROOT, "data/2026-12-18/ISAD-2026-roster.json");
const DAY = process.argv[2] || new Date().toLocaleDateString("sv-SE");
const OUT = path.join(ROOT, "data", DAY);
const ROOM = "ISAD-2026";
const CODE = "export-local-code-2026";
const DEVICE_TEACHER = "export-teacher-device-01";

function req(method, p, body){
  return new Promise(function(resolve, reject){
    const data = body === undefined ? null : JSON.stringify(body);
    const r = http.request({
      host: "127.0.0.1", port: PORT, path: p, method: method,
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
function writeJson(name, obj){
  fs.writeFileSync(path.join(OUT, name), JSON.stringify(obj, null, 2) + "\n", "utf8");
}
function identity(role, nickname){
  return {role: role, room: ROOM, nickname: nickname};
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

(async function(){
  try {
    await Promise.race([ready, new Promise((_, rej) => setTimeout(() => rej(new Error("服务启动超时：" + bootLog)), 8000))]);
    fs.mkdirSync(OUT, {recursive: true});

    /* 1. A3 教师课堂码核验，取得教师会话令牌 */
    let r = await req("POST", "/api/code", {code: CODE, deviceId: DEVICE_TEACHER});
    if(r.status !== 200) throw new Error("设定课堂码失败：" + r.text);
    r = await req("POST", "/api/code/check", {code: CODE, deviceId: DEVICE_TEACHER});
    if(!(r.json && r.json.ok && r.json.token)) throw new Error("课堂码核验失败：" + r.text);
    const token = r.json.token;
    const teacher = identity("teacher", "瞿欣媛");

    /* 2. 名单导入：沿用教师公开且经授权的 75 条真实名单（六字段口径） */
    const rosterText = fs.readFileSync(ROSTER_SRC, "utf8");
    const rosterObj = JSON.parse(rosterText);
    const students = rosterObj["学生"] || [];
    if(students.length < 3) throw new Error("名单样本不足");
    r = await req("POST", "/api/roster", {token: token, roster: rosterText});
    if(r.status !== 200) throw new Error("名单共享失败：" + r.text);

    /* 3. 考勤：两名学生签到、一名签退（按 deviceId 去重） */
    const s1 = students[0], s2 = students[1], s3 = students[2];
    const d1 = "export-student-device-01", d2 = "export-student-device-02", d3 = "export-student-device-03";
    await req("POST", "/api/attendance/in", {identity: identity("student", s1["姓名"]), deviceId: d1, nickname: s1["姓名"]});
    await req("POST", "/api/attendance/in", {identity: identity("student", s2["姓名"]), deviceId: d2, nickname: s2["姓名"]});
    await req("POST", "/api/attendance/in", {identity: identity("student", s3["姓名"]), deviceId: d3, nickname: s3["姓名"]});
    await req("POST", "/api/attendance/out", {identity: identity("student", s3["姓名"]), deviceId: d3});

    /* 4. 弹幕与投稿 */
    await req("POST", "/api/danmaku", {identity: identity("student", s1["姓名"]), text: "老师好，这道选择题我选 B"});
    await req("POST", "/api/danmaku", {identity: identity("student", s2["姓名"]), text: "签到成功，主观题答案已提交"});
    await req("POST", "/api/danmaku", {identity: identity("student", s3["姓名"]), text: "下课前已签退"});

    /* 5. 三类题目：选择（只填三个选项）、判断、主观 */
    const qDefs = [
      {type: "choice", stem: "信息系统分析阶段的主要产出是？", options: ["可行性分析报告", "系统需求说明书", "系统设计说明书"], answer_index: 1, explanation: "分析阶段形成需求规格说明"},
      {type: "judge", stem: "课堂码验证成功后仍可重复使用。", options: ["正确", "错误"], answer_index: 1, explanation: "一次性课堂码验证后即作废"},
      {type: "subjective", stem: "简述 A1 名单导入健壮性在课堂中的实际价值。", options: [], answer_index: 0, explanation: "提前发现重复/非法/缺省，避免考勤失真"}
    ];
    const qIds = [];
    for(const q of qDefs){
      r = await req("POST", "/api/questions", {identity: teacher, q: q});
      if(r.status !== 200) throw new Error("发题失败：" + r.text);
      qIds.push(r.json[0].id);
    }

    /* 6. 作答：选择、判断、主观文字答案 */
    await req("POST", "/api/answers", {identity: identity("student", s1["姓名"]), question_id: qIds[0], choice: 1, text: ""});
    await req("POST", "/api/answers", {identity: identity("student", s2["姓名"]), question_id: qIds[0], choice: 1, text: ""});
    await req("POST", "/api/answers", {identity: identity("student", s1["姓名"]), question_id: qIds[1], choice: 1, text: ""});
    await req("POST", "/api/answers", {identity: identity("student", s2["姓名"]), question_id: qIds[1], choice: 0, text: ""});
    await req("POST", "/api/answers", {identity: identity("student", s1["姓名"]), question_id: qIds[2], choice: -1, text: "能在导入前标出重复学号、非法学号与专业缺省的行号，并给出成功/跳过汇总，避免错误数据进入考勤。"});
    await req("POST", "/api/answers", {identity: identity("student", s2["姓名"]), question_id: qIds[2], choice: -1, text: "教师可以当场核对异常行，真实名单不会被误伤，课堂签到和统计更可信。"});

    /* 7. 从服务端与临时 DB 汇总导出（题目归档含教师端 answer_index/explanation，学生端投影仍隔离）
       服务端持久化有 30ms 合并写窗口，稍候再读临时 DB 保证读到最新快照 */
    await new Promise(res => setTimeout(res, 150));
    const db = JSON.parse(fs.readFileSync(TMP_DB, "utf8"));
    const attendance = (await req("GET", "/api/attendance?room=" + ROOM)).json;
    const danmaku = (await req("GET", "/api/danmaku?room=" + ROOM + "&since=0&limit=100")).json;
    const answers = [];
    for(const qid of qIds){
      const rows = (await req("GET", "/api/answers?room=" + ROOM + "&question_id=" + qid)).json;
      rows.forEach(x => answers.push(x));
    }
    const questions = db.questions.filter(x => x.room === ROOM && x.published).map(x => ({
      id: x.id, room: x.room, type: x.type, stem: x.stem,
      options: JSON.parse(x.options || "[]"),
      answer_index: x.answer_index, explanation: x.explanation,
      published: x.published, created_at: x.created_at,
      _说明: "归档文件含教师端答案字段；学生端 GET /api/questions 与 /api/sync 投影仍剔除 answer_index/explanation"
    }));
    const stats = questions.map(q => {
      const rows = answers.filter(a => a.question_id === q.id);
      const counts = {};
      if(q.type === "subjective"){
        counts.text_count = rows.filter(a => a.text).length;
      } else {
        q.options.forEach((_, i) => { counts[String.fromCharCode(65 + i) + "(" + q.options[i] + ")"] = rows.filter(a => a.choice === i).length; });
      }
      return {question_id: q.id, type: q.type, total: rows.length, counts, correct: rows.filter(a => a.choice === q.answer_index).length};
    });
    const meta = {
      课程: "信息系统分析与设计", 课堂号: ROOM, 数据日期: DAY,
      更新时间: new Date().toISOString(),
      来源: "本地自托管 server/lan-server.js 完整课堂流程自测导出；名单采用教师公开并经授权的 75 条真实名单（05-实施成果/tests/fixtures/来源说明.md，DSDH-ar/ISAD commit 422684c）；非线上生产数据",
      隐私边界: "原始名单的「班级」列未写入；弹幕与答卷使用真实姓名/昵称而非学号，不含身份证与联系方式；课堂码明文不入库"
    };

    writeJson("ISAD-2026-roster.json", Object.assign({}, meta, {
      字段口径: rosterObj["字段口径"], 学生: students
    }));
    writeJson("ISAD-2026-attendance.json", Object.assign({}, meta, {
      字段口径: ["deviceId（去重锚点）", "nickname（首次绑定的姓名）", "room", "inTime", "outTime"],
      人数: attendance.count,
      签到名单: attendance.signedIn,
      签退名单: attendance.signedOut,
      考勤流水: attendance.log
    }));
    writeJson("ISAD-2026-danmaku.json", Object.assign({}, meta, {
      字段口径: ["id", "room", "content", "nickname", "visible", "created_at"],
      记录: danmaku
    }));
    writeJson("ISAD-2026-questions.json", Object.assign({}, meta, {
      字段口径: ["id", "room", "type(choice/judge/subjective)", "stem", "options", "answer_index（教师端字段）", "explanation（教师端字段）", "published", "created_at"],
      记录: questions
    }));
    writeJson("ISAD-2026-answers.json", Object.assign({}, meta, {
      字段口径: ["id", "question_id", "room", "display_name", "choice", "text", "created_at"],
      答卷: answers, 统计: stats
    }));

    console.log("导出完成：" + OUT);
    console.log("名单 " + students.length + " 条 / 考勤签到 " + attendance.count.in + " 人、签退 " + attendance.count.out +
      " 人 / 弹幕 " + danmaku.length + " 条 / 题目 " + questions.length + " 道 / 答卷 " + answers.length + " 份");
  } catch(e){
    console.error("导出失败：" + (e && e.stack || e));
    process.exitCode = 1;
  } finally {
    try { child.kill(); } catch(e){}
    try { if(fs.existsSync(TMP_DB)) fs.unlinkSync(TMP_DB); } catch(e){}
  }
})();

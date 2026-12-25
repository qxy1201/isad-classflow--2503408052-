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
const CODE = "lan-verify-code-2026";

let pass = 0, fail = 0;
function ok(name, cond, detail){
  if(cond){ pass++; console.log("PASS  " + name); }
  else{ fail++; console.log("FAIL  " + name + (detail ? " -> " + detail : "")); }
}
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
    ok("hello 返回局域网模式", hello1.status === 200 && hello1.json.mode === "lan" && hello1.json.hasCode === false);

    let r = await req("POST", "/api/code/check", {code: CODE});
    ok("未设课堂码时教师校验拒绝", r.json.ok === false);

    r = await req("POST", "/api/code", {code: CODE});
    ok("设定课堂码成功", r.status === 200 && r.json.ok === true);
    await new Promise(res => setTimeout(res, 120));
    const dbText = fs.readFileSync(TMP_DB, "utf8");
    ok("服务端只存哈希不存明文", dbText.indexOf(CODE) === -1 && dbText.indexOf("sha256") > -1);

    r = await req("POST", "/api/code/check", {code: CODE});
    ok("正确课堂码通过", r.json.ok === true);
    const teacherToken = r.json.token;
    ok("教师校验返回会话令牌", typeof teacherToken === "string" && teacherToken.length >= 16);
    r = await req("POST", "/api/roster", {roster: '{"学生":[{"学号":"2503408052","姓名":"瞿欣媛"}]}'});
    ok("无教师令牌保存名单被拒", r.status === 403);
    r = await req("POST", "/api/roster", {token: teacherToken, roster: '{"学生":[{"学号":"2503408052","姓名":"瞿欣媛"}]}'});
    ok("教师令牌可保存名单", r.status === 200 && r.json.ok === true);
    r = await req("GET", "/api/roster");
    ok("名单可由服务端共享读取", r.status === 200 && !!r.json.roster && r.json.roster.indexOf("2503408052") > -1);
    r = await req("POST", "/api/code/check", {code: CODE});
    ok("同一课堂码第二次被拒（一次性）", r.json.ok === false);
    r = await req("POST", "/api/code/check", {code: "wrong-code"});
    ok("错误课堂码被拒", r.json.ok === false);
    r = await req("GET", "/api/hello");
    ok("课堂码用后即作废（hasCode=false，不卡死在验证页）", r.json.hasCode === false);
    ok("服务端保留教师会话（可凭令牌恢复）", r.json.hasTeacherSession === true);
    r = await req("POST", "/api/code", {code: "student-takeover"});
    ok("已有教师在线时学生无权重设课堂码", r.status === 403);
    r = await req("POST", "/api/code", {code: CODE + "-2", token: teacherToken});
    ok("教师凭会话令牌可重设课堂码", r.status === 200 && r.json.ok === true);
    r = await req("POST", "/api/code/check", {code: CODE + "-2"});
    ok("重设后的新课堂码可再次验证进入", r.json.ok === true && typeof r.json.token === "string");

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

    r = await req("POST", "/api/reset", {});
    ok("重置接口清空数据", r.json.ok === true);
    r = await req("GET", "/api/danmaku?room=ISAD-2026&since=0");
    ok("重置后弹幕为空", r.json.length === 0);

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
      "withdrawQuestion","submitAnswer","fetchAnswers","poll","clearAll"
    ].forEach(function(m){ ok("接口齐备: " + m, typeof L[m] === "function"); });

    console.log("\n局域网端到端测试结果：" + pass + " 通过 / " + fail + " 失败");
  } catch(e){
    fail++;
    console.log("FAIL  测试执行异常 -> " + e.message);
  } finally {
    child.kill();
    try { fs.unlinkSync(TMP_DB); } catch(e){}
    process.exit(fail ? 1 : 0);
  }
})();

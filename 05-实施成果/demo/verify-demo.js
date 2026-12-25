/* ===========================================================
   Week16 演示页自检脚本（纯 Node，无第三方依赖）
   用法：node 05-实施成果/demo/verify-demo.js
   检查：① 页面资源完整性 ② 本地模拟云端接口齐备
        ③ 无明文凭据入库 ④ A3 课堂码一次性校验与答案列隔离
   =========================================================== */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "../..");
const files = [
  "index.html",
  "05-实施成果/classflow.js",
  "05-实施成果/classflow-cloud.js",
  "05-实施成果/classflow-a1a3.css",
  "05-实施成果/demo/classflow-demo.css",
  "05-实施成果/demo/mock-cloud.js",
  "05-实施成果/demo/roster-sample.js",
  "data/2026-12-18/ISAD-2026-roster.json"
];

let pass = 0, fail = 0;
function ok(name, cond, detail){
  if(cond){ pass++; console.log("PASS  " + name); }
  else{ fail++; console.log("FAIL  " + name + (detail ? " -> " + detail : "")); }
}

files.forEach(function(f){
  ok("资源存在: " + f, fs.existsSync(path.join(ROOT, f)));
});

const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
["05-实施成果/demo/classflow-demo.css",
 "05-实施成果/demo/mock-cloud.js", "05-实施成果/classflow.js"].forEach(function(ref){
  ok("页面引用: " + ref, html.indexOf(ref) > -1);
});
ok("首页为教师/学生双入口应用", html.indexOf('id="teacherForm"') > -1 && html.indexOf('id="studentForm"') > -1);
ok("首页课堂号为灰色占位示例而非预填值", html.indexOf('id="tRoom" type="text" maxlength="24" placeholder="例如：ISAD-2026"') > -1 && html.indexOf('id="sRoom" type="text" maxlength="24" placeholder="例如：ISAD-2026"') > -1 && html.indexOf('value="ISAD-2026"') === -1);
ok("首页教师姓名占位示例为「打酱油」", html.indexOf('placeholder="例如：打酱油"') > -1 && html.indexOf("张老师") === -1);
ok("首页课堂号留空时给出提示而非静默默认", html.indexOf("请填写课堂号（例如：ISAD-2026）") > -1 && html.indexOf('.trim() || "ISAD-2026"') === -1);
ok("首页不含异常样例入口", html.indexOf("btnAnomaly") === -1 && html.indexOf("异常样例") === -1);
ok("首页不自动加载名单样例脚本", !/<script[^>]+src="[^"]*roster-sample\.js"/i.test(html));
const scriptTags = (html.match(/<script[^>]+src="[^"]+"/g) || []).join(" ");
ok("页面未加载真实云端脚本（避免写线上）", scriptTags.indexOf("classflow-cloud.js") === -1 && scriptTags.indexOf("workbuddy-cloud-sdk") === -1, scriptTags);
ok("页面不含明文课堂码常量", !/teacherCode\s*[:=]\s*["'][^"']+["']/i.test(html));
ok("首页仅保留上课指导（已删成果介绍与作业材料）", html.indexOf("课程作业材料") === -1 && html.indexOf("D1–D8") === -1 && html.indexOf("上课三步") > -1);
const css = fs.readFileSync(path.join(ROOT, "05-实施成果/demo/classflow-demo.css"), "utf8");
ok("弹幕六色底色横向飘过", ["cf-dm-pink","cf-dm-amber","cf-dm-mint","cf-dm-sky","cf-dm-violet","cf-dm-peach"].every(c => css.indexOf("." + c) > -1) && css.indexOf("@keyframes cf-move") > -1);
ok("考勤统计与名单表格样式齐备", css.indexOf(".cf-att-stat") > -1 && css.indexOf(".cf-att-table") > -1);
const coreSrc = fs.readFileSync(path.join(ROOT, "05-实施成果/classflow.js"), "utf8");
ok("教师端先选题型再按类型出表单", coreSrc.indexOf('data-qtype="choice"') > -1 && coreSrc.indexOf("cfQFormChoice") > -1 && coreSrc.indexOf("cfQFormJudge") > -1 && coreSrc.indexOf("cfQFormSubjective") > -1 && coreSrc.indexOf('id="cfQOpt') > -1);
ok("题型卡片点击兼容点到按钮内小字（closest 向上匹配，不只用 target.matches）", coreSrc.indexOf('closest("[data-qtype]")') > -1 && coreSrc.indexOf('e.target.matches("[data-qtype]")') === -1 && coreSrc.indexOf('t.matches("[data-qtype]")') === -1);
ok("教师端事件委托绑在课堂主页面容器而非已关闭的弹窗", coreSrc.indexOf('var liveBody = byId("cfLivePageBody");') > -1 && coreSrc.indexOf("liveBody.onclick = function(e)") > -1 && coreSrc.indexOf("liveBody.contains(qt)") > -1 && coreSrc.indexOf('var scope = byId("cfLivePageBody") || state.modal;') > -1);
{
  const tlStart = coreSrc.indexOf("function refreshTeacherList(");
  const tlEnd = coreSrc.indexOf("function parseOptions(");
  const tlSrc = (tlStart > -1 && tlEnd > tlStart) ? coreSrc.slice(tlStart, tlEnd) : "";
  ok("教师端弹幕管理/已发布题目刷新不再被隐藏弹窗拦截", tlSrc.length > 0 && tlSrc.indexOf("m.hidden") === -1 && tlSrc.indexOf("cfLiveDmList") > -1 && tlSrc.indexOf("cfLiveQuestionList") > -1);
}
ok("主观题学生端有题干与文字作答区", coreSrc.indexOf("cfSubjAnswer") > -1 && coreSrc.indexOf("submitSubjective") > -1);
ok("题型卡片与主观题作答区样式齐备", css.indexOf(".cf-qtypes") > -1 && css.indexOf(".cf-q-textarea") > -1);

const mockSrc = fs.readFileSync(path.join(ROOT, "05-实施成果/demo/mock-cloud.js"), "utf8");
const store = {};
const sandbox = {
  window: {},
  localStorage: {
    getItem: k => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: k => { delete store[k]; }
  },
  setInterval: () => 1,
  clearInterval: () => {},
  Date, Math, Promise, JSON, String, Number, parseInt, TextEncoder, Uint8Array,
  crypto: require("crypto").webcrypto
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(mockSrc, sandbox, {filename: "mock-cloud.js"});
const C = sandbox.window.ClassFlowCloud;
ok("模拟云端已挂载 window.ClassFlowCloud", !!C);
[
  "ready","getIdentity","setIdentity","clearIdentity","checkTeacherCode",
  "sendDanmaku","fetchDanmaku","hideDanmaku","publishQuestion","fetchQuestions",
  "withdrawQuestion","submitAnswer","fetchAnswers","poll","clearAll",
  "fetchReport","listPastReports","fetchPastReport","createReportShare","fetchSharedReport","endClass","reopenClass"
].forEach(function(m){ ok("接口齐备: " + m, typeof C[m] === "function"); });

(async function(){
  C.clearAll();
  ok("未设定课堂码时教师校验拒绝", (await C.checkTeacherCode("any-code")) === false);
  {
    const pre = await C.enterRoom("student", "ISAD-2026", "课前同学");
    ok("单机模式非课堂期间（教师未验证开课）学生无法进入", pre.ok === false && /不在课堂时间/.test(pre.error));
  }

  const DEMO_CODE = "verify-demo-code-2026";
  await C.setDemoCode(DEMO_CODE);
  ok("设定后只存哈希不存明文", !Object.values(store).some(v => v.indexOf(DEMO_CODE) > -1));
  ok("正确课堂码通过", (await C.checkTeacherCode(DEMO_CODE)) === true);
  ok("同一课堂码第二次被拒（一次性）", (await C.checkTeacherCode(DEMO_CODE)) === false);
  ok("错误课堂码被拒", (await C.checkTeacherCode("wrong-code")) === false);
  {
    const noRoster = await C.enterRoom("student", "ISAD-2026", "课前同学");
    ok("单机模式开课后尚未导入名单时学生不能进入（名单未导入）", noRoster.ok === false && noRoster.code === "noRoster" && /尚未导入.*名单/.test(noRoster.error));
  }
  const DEMO_ROSTER = JSON.stringify({学生: [{"学号": "20260001", "姓名": "演示同学"}, {"学号": "20260002", "姓名": "答错同学"}]});
  ok("单机模式保存学生名单", (await C.saveRoster(DEMO_ROSTER)) === true);
  {
    const wrongRoom = await C.enterRoom("student", "OTHER-ROOM", "课前同学");
    ok("单机模式课堂号没有老师开课时不能进入（不让独自进空课堂）", wrongRoom.ok === false && wrongRoom.code === "room" && /OTHER-ROOM.*没有老师开课/.test(wrongRoom.error) && wrongRoom.error.indexOf("ISAD-2026") === -1);
    const wrongName = await C.enterRoom("student", "ISAD-2026", "名单外同学");
    ok("单机模式姓名不在学生名单内不能进入", wrongName.ok === false && wrongName.code === "notInRoster" && /不在本节课学生名单/.test(wrongName.error));
    const after = await C.enterRoom("student", "ISAD-2026", "演示同学");
    ok("单机模式教师验证课堂码开课、名单已导入且课堂号一致后学生可进入", after.ok === true);
  }

  C.setIdentity("student", "ISAD-2026", "演示同学");
  await C.sendDanmaku("测试弹幕");
  const dm = await C.fetchDanmaku(0);
  ok("弹幕写入与增量拉取", dm.length === 1 && dm[0].content === "测试弹幕");

  C.setIdentity("teacher", "ISAD-2026", "演示教师");
  await C.hideDanmaku(dm[0].id);
  ok("教师可隐藏弹幕", (await C.fetchDanmaku(0))[0].visible === false);
  await C.publishQuestion({stem:"测试题", options:["A项","B项"], answer_index:1});
  const qs = await C.fetchQuestions(0);
  ok("学生端题目投影不含答案列", qs.length === 1 && qs[0].answer_index === undefined && qs[0].explanation === undefined);
  await C.submitAnswer(qs[0].id, 1);
  const ans = await C.fetchAnswers(qs[0].id);
  ok("答卷提交与统计读取", ans.length === 1 && ans[0].choice === 1 && ans[0].display_name === "演示教师");
  await C.withdrawQuestion(qs[0].id);
  ok("教师可撤回题目", (await C.fetchQuestions(0)).length === 0);

  const sample = fs.readFileSync(path.join(ROOT, "05-实施成果/demo/roster-sample.js"), "utf8");
  ok("样例仅含 75 条真实名单、无异常样例", sample.indexOf("\"realCount\": 75") > -1 && sample.indexOf("20260001") === -1 && sample.indexOf("\"anomaly\"") === -1);

  const core = fs.readFileSync(path.join(ROOT, "05-实施成果/classflow.js"), "utf8");
  ok("名单导入受教师门禁保护", core.indexOf("function isTeacher()") > -1 && core.indexOf("function requireTeacher(") > -1 && core.indexOf("if(!isTeacher()){ requireTeacher(openImport); return; }") > -1);
  ok("学生端隐藏名单与上传入口", core.indexOf("function syncDockByRole()") > -1 && core.indexOf('["roster", "export"]') > -1);
  ok("移除首页自动弹出名单导入", core.indexOf("SESSION_KEY") === -1);

  const serverSrc = fs.readFileSync(path.join(ROOT, "server/lan-server.js"), "utf8");
  ok("已设课堂码仅教师端可重设", serverSrc.indexOf("仅教师端可重设课堂码") > -1 && serverSrc.indexOf("db.sessions.indexOf(token)") > -1);
  ok("服务端提供名单共享接口", serverSrc.indexOf('p === "/api/roster" && req.method === "GET"') > -1 && serverSrc.indexOf('p === "/api/roster" && req.method === "POST"') > -1);
  ok("模拟云端与共享云端均支持名单共享", typeof C.saveRoster === "function" && typeof C.loadRoster === "function" && fs.readFileSync(path.join(ROOT, "05-实施成果/demo/lan-cloud.js"), "utf8").indexOf("function saveRoster(") > -1);
  ok("服务端与模拟云端均按「开课中 + 课堂号一致 + 姓名在名单内」三项拦截学生端", serverSrc.indexOf("function studentGate(") > -1 && serverSrc.indexOf("function rosterNameSet(") > -1 && serverSrc.indexOf("function activeRoom(") > -1 && serverSrc.indexOf("function noteTeacherRoom(") > -1 && mockSrc.indexOf("function studentGate(") > -1 && mockSrc.indexOf("function activeRoom(") > -1 && html.indexOf("课堂号没有老师开课") > -1 && html.indexOf("名单内") > -1);
  ok("局域网适配层进入课堂时附教师令牌上报开课课堂号", fs.readFileSync(path.join(ROOT, "05-实施成果/demo/lan-cloud.js"), "utf8").indexOf("if(role === \"teacher\"){") > -1 && fs.readFileSync(path.join(ROOT, "05-实施成果/demo/lan-cloud.js"), "utf8").indexOf("payload.token = tok") > -1);

  // 运行时权限闭环：学生端不可导入名单，教师端核验课堂码后可导入
  const nodes = {}, listeners2 = {};
  const dockButtons = {roster:{hidden:false}, export:{hidden:false}};
  function newEl(){
    let _id = "";
    const o = {
      textContent:"", innerHTML:"", hidden:false, className:"", value:"",
      style:{}, parentNode:{replaceChild(){}},
      classList:{add(){}, remove(){}, toggle(){}},
      addEventListener(){}, appendChild(){}, focus(){}, scrollIntoView(){},
      setAttribute(){}, getAttribute(){return null;},
      cloneNode(){ return newEl(); },
      querySelector(sel){
        if(this.id === "cfDock" && sel.indexOf('data-cf="roster"') > -1) return dockButtons.roster;
        if(this.id === "cfDock" && sel.indexOf('data-cf="export"') > -1) return dockButtons.export;
        return mk("modalPart:" + sel);
      },
      querySelectorAll(){ return []; }
    };
    Object.defineProperty(o, "id", {
      get(){ return _id; }, set(v){ _id = v; nodes[v] = o; }, configurable:true
    });
    return o;
  }
  function mk(id){
    if(nodes[id]) return nodes[id];
    const o = newEl(); o.id = id; return o;
  }
  const doc2 = {
    getElementById: id => (id === "cfDock" && !nodes.cfDock) ? undefined : mk(id),
    createElement: () => newEl(),
    addEventListener: (t, fn) => { listeners2[t] = fn; },
    querySelector: () => null, querySelectorAll: () => [],
    body: mk("body"), head: mk("head")
  };
  const box2 = {};
  const ls2 = {
    getItem: k => (k in box2 ? box2[k] : null),
    setItem: (k, v) => { box2[k] = String(v); },
    removeItem: k => { delete box2[k]; }
  };
  const sb2 = {
    window: {document:doc2, localStorage:ls2, location:{pathname:"/index.html"}, addEventListener(){}, setTimeout, clearTimeout, setInterval, clearInterval},
    document: doc2, localStorage: ls2, console,
    TextEncoder, TextDecoder, Uint8Array, DataView, Blob, Response, DecompressionStream, Promise, Math, Date, JSON, String, Number, parseInt, isNaN,
    encodeURIComponent, decodeURIComponent, btoa, unescape,
    setTimeout, clearTimeout, setInterval, clearInterval,
    fetch: () => Promise.reject(new Error("offline")),
    crypto: require("crypto").webcrypto
  };
  sb2.window.crypto = sb2.crypto;
  sb2.window.window = sb2.window;
  sb2.globalThis = sb2;
  vm.createContext(sb2);
  vm.runInContext(mockSrc, sb2, {filename:"mock-cloud.js"});
  vm.runInContext(core, sb2, {filename:"classflow.js"});
  if(listeners2.DOMContentLoaded) listeners2.DOMContentLoaded();
  const CF2 = sb2.window.ClassFlow, C2 = sb2.window.ClassFlowCloud;
  ok("初始状态非教师端", CF2.isTeacher() === false);
  ok("启动不自动弹出名单导入", mk("modalPart:.cf-modal-title").textContent !== "导入选课名单");
  ok("学生端悬浮条隐藏名单与上传入口", dockButtons.roster.hidden === true && dockButtons.export.hidden === true);
  CF2.openImport();
  ok("学生端调用导入被课堂码门禁拦截", mk("modalPart:.cf-modal-title").textContent === "教师身份验证");
  await C2.setDemoCode("guard-code-2026");
  ok("教师课堂码核验通过", (await CF2.unlockTeacher("guard-code-2026")) === true && CF2.isTeacher() === true);
  ok("单机模式（第二实例）保存学生名单", (await C2.saveRoster(JSON.stringify({学生:[{学号:"20260001",姓名:"签到同学"},{学号:"20260002",姓名:"换名同学"}]}))) === true);
  ok("核验后悬浮条显示名单入口", dockButtons.roster.hidden === false);
  CF2.openImport();
  ok("教师端可打开名单导入", mk("modalPart:.cf-modal-title").textContent === "导入选课名单");
  ok("xlsx 读取内置零外部依赖", core.indexOf("function parseXlsxBuffer(") > -1 && core.indexOf("XLSX_LIB") === -1 && core.indexOf("xlsx.full.min.js") === -1);
  {
    const xbuf = fs.readFileSync(path.join(ROOT, "学生名单-ISAD-2026.xlsx"));
    const xab = xbuf.buffer.slice(xbuf.byteOffset, xbuf.byteOffset + xbuf.byteLength);
    let xcsv = "";
    try { xcsv = await CF2.parseXlsxBuffer(xab); } catch(e){ xcsv = ""; }
    const xp = CF2.parseText(xcsv), xg = CF2.guessMapping(xp), xv = CF2.validateRoster(xp, xg);
    ok("内置读取真实 .xlsx 名单并自动匹配列（75 行全部可导入）", xp.rows.length === 75 && xg.学号 === 1 && xg.姓名 === 2 && xv.ok === 75 && xv.skipped === 0);
  }
  ok("一键考勤列表不再截断为 6 人", core.indexOf(").slice(0, kw ? 8 : 6)") === -1 && css.indexOf("max-height:220px") === -1);
  ok("课堂码验证后即作废（不卡在已用码页面）", (await C2.hasDemoCode()) === false);
  ok("已用课堂码不可重复验证", (await CF2.unlockTeacher("guard-code-2026")) === false);
  ok("首页支持教师凭令牌或原设备恢复教师端", html.indexOf("恢复教师端") > -1 && html.indexOf("canResumeTeacher") > -1 && html.indexOf("resumeTeacher") > -1);
  ok("首页对非原设备给出可读提示而非弹窗死锁", html.indexOf("刷新课堂状态") > -1 && html.indexOf("已有教师在线且本设备不是原教师设备") > -1);
  ok("核心脚本采用单路聚合增量同步", core.indexOf("C.sync(") > -1 && core.indexOf("cf-danmaku-item ") > -1);
  ok("弹幕单次飘过不循环播放", core.indexOf("SEEDS[Math.floor") === -1 && core.indexOf("state.danmakuTimer = setInterval") === -1 && core.indexOf("同一弹幕只飘一次") > -1 && core.indexOf("function hideDanmakuLayer") > -1);
  ok("弹幕仅进入课堂主页面后显示、登录页不显示", core.indexOf('body.classList.add("cf-live-active")') > -1 && core.indexOf("ensureDanmakuLayer()") > -1 && core.indexOf("firstTick") > -1 && css.indexOf("body:not(.cf-live-active) .cf-danmaku") > -1);
  ok("课堂报告界面与接口齐备（教师端详细/学生端投影）", core.indexOf("function renderTeacherReport(") > -1 && core.indexOf("function renderStudentReport(") > -1 && core.indexOf("function openReportModal(") > -1 && core.indexOf("endClass") > -1 && core.indexOf("每题正确率") > -1 && css.indexOf(".cf-rpt-table") > -1);
  ok("学生每条弹幕颜色不同（按消息 id 轮换六色）", core.indexOf("function dmColorFor(") > -1 && core.indexOf("shoot(r.content, r.nickname, r.id)") > -1 && core.indexOf("shoot(text, me && me.nickname, dmId)") > -1);
  ok("学生端非课堂期间停止互动（结束/未开课提示并禁用输入）", core.indexOf("function handleStudentClassClosed(") > -1 && core.indexOf("function applyStudentEndedUI(") > -1 && core.indexOf("d.classActive === false") > -1 && html.indexOf("非课堂期间都无法进入") > -1);
  ok("首页说明课堂码可沿用", html.indexOf("原课堂码仍可沿用") > -1 && html.indexOf("课堂码可继续沿用") > -1);
  ok("首页提供独立「查看往期课堂报告」入口且绑定开窗", html.indexOf('id="pastReportBtn"') > -1 && html.indexOf("查看往期课堂报告") > -1 && html.indexOf("CF.openPastReports()") > -1);
  ok("往期报告回看与进入课堂页面相互独立（不调用 enterAs/enterRoom）", core.indexOf("function openPastReports(") > -1 && core.indexOf("function loadPastReports(") > -1 && core.indexOf("function viewPastReport(") > -1 && core.indexOf("function renderPastReportList(") > -1 && core.indexOf("openPastReports: openPastReports") > -1 && core.indexOf("listPastReports") > -1 && core.indexOf("fetchPastReport") > -1);
  ok("往期报告样式齐备", css.indexOf(".cf-past-list") > -1 && css.indexOf(".cf-past-item") > -1 && css.indexOf(".past-report-link") > -1);
  ok("服务端提供往期报告归档与查询接口", serverSrc.indexOf("reportHistory") > -1 && serverSrc.indexOf('p === "/api/reports" && req.method === "GET"') > -1 && serverSrc.indexOf("function archiveReport(") > -1 && serverSrc.indexOf("function reportBrief(") > -1);
  ok("往期趋势对比 / 报告导出与只读分享 / 课堂参与画像前端齐备", core.indexOf("function trendSvg(") > -1 && core.indexOf("function renderTrendBlock(") > -1 && core.indexOf("function reportCsv(") > -1 && core.indexOf("function exportReportCsv(") > -1 && core.indexOf("function shareCurrentReport(") > -1 && core.indexOf("function openSharedFromUrl(") > -1 && core.indexOf("function renderParticipation(") > -1 && core.indexOf("function buildShareUrl(") > -1);
  ok("三类创新样式齐备", css.indexOf(".cf-trend-svg") > -1 && css.indexOf(".cf-trend-line.mine") > -1 && css.indexOf(".cf-share-box") > -1 && css.indexOf(".cf-share-banner") > -1 && css.indexOf(".cf-lv.active") > -1 && css.indexOf(".cf-silent-box") > -1);
  ok("服务端提供参与画像、只读分享与按姓名趋势接口", serverSrc.indexOf("function buildParticipation(") > -1 && serverSrc.indexOf('p === "/api/report/share" && req.method === "POST"') > -1 && serverSrc.indexOf('p === "/api/report/shared" && req.method === "GET"') > -1 && serverSrc.indexOf("brief.mine =") > -1 && mockSrc.indexOf("function buildMockParticipation(") > -1);
  ok("CSV 导出具备公式注入与 UTF-8 BOM 处理", core.indexOf("if(/^[=+@]/.test(s)) s = \"'\" + s") > -1 && core.indexOf("return \"\\ufeff\" + lines.join") > -1 && core.indexOf("replace(/\"/g, '\"\"')") > -1);
  ok("结束课堂先展示报告并可回首页重看（报告令牌 / 上节课记录入口）", html.indexOf("lastReportBtn") > -1 && html.indexOf("openLastReport") > -1 &&
    core.indexOf("function openLastReport(") > -1 && core.indexOf("state.reloadAfterReport = true") > -1 &&
    mockSrc.indexOf("LAST_REPORT_KEY") > -1 && mockSrc.indexOf("function fetchLastReport(") > -1 &&
    serverSrc.indexOf("function validReportToken(") > -1 && serverSrc.indexOf("function issueReportToken(") > -1);

  await C2.setIdentity("student", "ISAD-2026", "签到同学");
  const dev = C2.getDeviceId();
  ok("设备标识稳定生成", typeof dev === "string" && dev.length >= 8 && C2.getDeviceId() === dev);
  let ar = await C2.checkIn("签到同学");
  ok("单机模式学生签到成功", ar.ok === true && ar.record.deviceId === dev);
  ar = await C2.checkIn("换名同学");
  ok("单机模式同设备换名签到被拒", ar.ok === false && ar.boundName === "签到同学");
  ar = await C2.checkOut();
  ok("单机模式学生签退成功", ar.ok === true);
  ar = await C2.fetchAttendance();
  ok("单机模式考勤统计可读", ar.count.in === 0 && ar.count.out === 1 && !!ar.signedOut[0].outTime);
  ar = await C2.checkIn("签到同学");
  ok("单机模式签退后不能重复签到（防止反复签到签退）", ar.ok === false && ar.repeated === true && /不能重复签到/.test(ar.error));
  const attAfter = await C2.fetchAttendance();
  ok("单机模式重复签到被拒后考勤计数不变", attAfter.count.in === 0 && attAfter.count.out === 1 && attAfter.count.total === 1);
  const sy = await C2.sync({dm: 0, q: 0, att: 0});
  ok("单机模式聚合同步接口可用", sy.ok === true && typeof sy.attSeq === "number");

  /* 单机模式课堂报告：每题正确率、结束固化、学生端投影 */
  C.setIdentity("teacher", "ISAD-2026", "演示教师");
  const rpQ = await C.publishQuestion({type: "choice", stem: "报告统计题", options: ["对项", "错项"], answer_index: 0, explanation: "解析"});
  const rpId = rpQ[0].id;
  C.setIdentity("student", "ISAD-2026", "演示同学");
  await C.submitAnswer(rpId, 0);
  C.setIdentity("student", "ISAD-2026", "答错同学");
  await C.submitAnswer(rpId, 1);
  C.setIdentity("student", "ISAD-2026", "演示同学");
  let rr = await C.fetchReport("ISAD-2026", "演示同学");
  ok("单机模式未结束课堂学生看不到报告", rr.ok === true && rr.ended === false && !rr.report);
  let endErr = "";
  try { await C.endClass("ISAD-2026"); } catch(e){ endErr = e.message; }
  ok("单机模式仅教师可结束课堂", /仅教师/.test(endErr));
  C.setIdentity("teacher", "ISAD-2026", "演示教师");
  rr = await C.fetchReport("ISAD-2026");
  ok("单机模式教师实时报告统计每题正确率", rr.ok === true && rr.ended === false && rr.report &&
    rr.report.summary.objectiveResponses === 2 && rr.report.summary.correctResponses === 1 &&
    rr.report.summary.overallAccuracy === 50 && rr.report.questions[0].accuracy === 50 &&
    rr.report.students.some(function(st){ return st.name === "演示同学" && st.accuracy === 100; }));
  const ended = await C.endClass("ISAD-2026");
  ok("单机模式结束课堂生成报告", ended.ok === true && ended.ended === true && ended.report.summary.totalQuestions === 1 && ended.codeReused === true && ended.classActive === false);
  ok("单机模式结束课堂后课堂码沿用（原码仍有效）", C.hasDemoCode() === true);
  ok("单机模式结束课堂返回报告令牌与归档 id", typeof ended.reportToken === "string" && ended.reportToken.length > 4 && typeof ended.reportId === "string" && ended.reportId.indexOf("R") === 0 && !!C.getLastReportInfo() && C.getLastReportInfo().reportId === ended.reportId && C.getLastReportInfo().room === "ISAD-2026" && !!C.getReportToken());
  {
    const closed = await C.enterRoom("student", "ISAD-2026", "下课后再进");
    ok("单机模式结束课堂后学生无法进入（非课堂期间）", closed.ok === false && /已结束/.test(closed.error) && /不在课堂时间/.test(closed.error));
  }
  const syEnd = await C.sync({dm: 0, q: 0, att: 0});
  ok("单机模式结束课堂后本节课互动数据已清空", syEnd.ended === true && syEnd.classActive === false && syEnd.questions.length === 0 && syEnd.danmaku.length === 0);
  C.setIdentity("student", "ISAD-2026", "演示同学");
  const syClosed = await C.sync({dm: 0, q: 0, att: 0});
  ok("单机模式学生端非课堂期间同步只返回已结束且无数据", syClosed.classActive === false && syClosed.ended === true && syClosed.questions.length === 0 && syClosed.danmaku.length === 0);
  let blockedDm = "";
  try { await C.sendDanmaku("下课弹幕"); } catch(e){ blockedDm = e.message; }
  ok("单机模式学生下课不能发弹幕", /不在课堂时间/.test(blockedDm));
  const closedIn = await C.checkIn("演示同学");
  ok("单机模式学生下课不能签到", closedIn.ok === false && /不在课堂时间/.test(closedIn.error));
  rr = await C.fetchReport("ISAD-2026", "演示同学");
  ok("单机模式学生端结束可看报告投影", rr.ended === true && rr.report.me.accuracy === 100 && rr.report.questions[0].myAnswer.correct === true && rr.report.students === undefined);
  /* 往期课堂报告：非开课时间可回看，但学生仍不能进入课堂页面 */
  const pastList = await C.listPastReports("ISAD-2026");
  ok("单机模式往期报告列表返回已归档报告摘要", Array.isArray(pastList) && pastList.length === 1 && pastList[0].room === "ISAD-2026" && !!pastList[0].id && !!pastList[0].endedAt && pastList[0].summary && pastList[0].summary.totalQuestions === 1 && pastList[0].summary.overallAccuracy === 50 && pastList[0].summary.participantsAnswered === 2 && pastList[0].report === undefined);
  ok("单机模式往期报告列表不泄露学生姓名", JSON.stringify(pastList).indexOf("演示同学") === -1 && JSON.stringify(pastList).indexOf("答错同学") === -1);
  const pastOne = await C.fetchPastReport(pastList[0].id, "演示同学", "ISAD-2026");
  ok("单机模式非开课时间可按姓名回看往期报告投影", pastOne.ok === true && pastOne.report && pastOne.report.me && pastOne.report.me.accuracy === 100 && pastOne.report.questions[0].myAnswer.correct === true && pastOne.report.students === undefined && pastOne.report.questions.every(function(q){ return q.answers === undefined; }));
  ok("单机模式往期报告投影不泄露他人姓名", JSON.stringify(pastOne).indexOf("答错同学") === -1);
  const pastBlank = await C.fetchPastReport(pastList[0].id, "", "ISAD-2026");
  ok("单机模式往期报告不填姓名仅返回班级汇总", pastBlank.ok === true && pastBlank.report.me.answered === 0 && pastBlank.report.summary.overallAccuracy === 50);
  ok("单机模式往期报告不存在时返回错误", (await C.fetchPastReport("no-such-report", "演示同学", "ISAD-2026")).ok === false);
  /* 创新点一：往期报告趋势对比（按姓名附本人正确率摘要，仍不泄露他人） */
  {
    const pastNamed = await C.listPastReports("ISAD-2026", "演示同学");
    ok("单机模式往期列表按姓名附本人正确率用于趋势对比", pastNamed.length === 1 && pastNamed[0].mine && pastNamed[0].mine.accuracy === 100 && pastNamed[0].mine.answered >= 1 && typeof pastNamed[0].mine.attendance === "string");
    ok("单机模式往期趋势摘要不泄露他人姓名", JSON.stringify(pastNamed).indexOf("答错同学") === -1);
    const pastUnknown = await C.listPastReports("ISAD-2026", "查无此人");
    ok("单机模式往期趋势对无记录姓名返回空本人摘要", pastUnknown.length === 1 && pastUnknown[0].mine === null);
  }
  /* 创新点二：课堂参与画像（仅教师详细报告，学生投影不含） */
  {
    const tp = ended.report.participation;
    ok("单机模式报告含课堂参与画像（四维评分与分档）", tp && tp.total === 2 && tp.formula.indexOf("考勤25") > -1 && tp.students.length === 2 &&
      tp.activeCount + tp.normalCount + tp.quietCount === 2 && tp.silentCount === 0 &&
      tp.students.every(function(x){ return typeof x.score === "number" && x.score >= 0 && x.score <= 100 && ["活跃","一般","待关注"].indexOf(x.level) > -1; }));
    ok("单机模式参与画像按分数排序并含活跃学生", tp.students[0].score >= tp.students[1].score && tp.activeCount >= 1 && tp.silentNames.length === 0);
    ok("单机模式学生投影不含参与画像（仅教师可见）", pastOne.report.participation === undefined && rr.report.participation === undefined);
  }
  /* 创新点三：只读分享快照与仅教师可生成 */
  let demoShare = null;
  {
    C.setIdentity("student", "ISAD-2026", "演示同学");
    let shareErr = "";
    try { await C.createReportShare("ISAD-2026"); } catch(e){ shareErr = e.message; }
    ok("单机模式仅教师可生成只读分享链接", /仅教师/.test(shareErr));
    C.setIdentity("teacher", "ISAD-2026", "演示教师");
    const share = await C.createReportShare("ISAD-2026");
    demoShare = share;
    ok("单机模式教师生成只读报告分享快照（含有效期）", share.ok === true && share.readOnly === true && typeof share.token === "string" && !!share.expiresAt && share.room === "ISAD-2026");
    const shared = await C.fetchSharedReport(share.token);
    ok("单机模式持只读分享链接可查看冻结报告与参与画像", shared.ok === true && shared.readOnly === true && shared.report && shared.report.room === "ISAD-2026" && shared.report.students.length === 2 && !!shared.report.participation);
    ok("单机模式无效只读分享链接返回错误", (await C.fetchSharedReport("no-such-share")).ok === false);
    /* 只读分享后学生仍不能进入课堂页面 */
    const afterShare = await C.enterRoom("student", "ISAD-2026", "看完分享再进");
    ok("单机模式生成只读分享后非课堂期间学生仍无法进入", afterShare.ok === false && /不在课堂时间/.test(afterShare.error));
    /* 模拟关闭报告回首页（身份已清）：仍可凭上节课记录重看详细报告并生成只读分享 */
    C.clearIdentity();
    const lrInfo = C.getLastReportInfo();
    const lrRep = await C.fetchLastReport();
    ok("单机模式清身份回到首页仍可读取上节课详细报告", !!lrInfo && lrRep.ok === true && lrRep.report && Array.isArray(lrRep.report.students) && lrRep.report.students.length === 2 && !!lrRep.report.participation);
    const lrShare = await C.createReportShare("ISAD-2026", lrInfo.reportId);
    ok("单机模式无教师身份时也可为上节课报告生成只读分享", lrShare.ok === true && lrShare.readOnly === true && typeof lrShare.token === "string");
    C.setIdentity("teacher", "ISAD-2026", "演示教师");
  }
  {
    const stillClosed = await C.enterRoom("student", "ISAD-2026", "看完报告再进");
    ok("单机模式查看往期报告后学生仍不能进入课堂页面", stillClosed.ok === false && /不在课堂时间/.test(stillClosed.error));
  }
  /* 沿用原课堂码重新开课：无需重新设码；新课堂开始清理上节报告，学生可重新进入 */
  const reuseOk = await C.checkTeacherCode(DEMO_CODE);
  ok("单机模式结束课堂后可沿用原课堂码重新开课", reuseOk === true);
  ok("单机模式沿用原码开新课后上节课报告记录清空", C.getLastReportInfo() === null && C.getReportToken() === null);
  {
    const reopened = await C.enterRoom("student", "ISAD-2026", "演示同学");
    ok("单机模式沿用原码开课后学生可重新进入", reopened.ok === true);
  }
  C.setIdentity("student", "ISAD-2026", "演示同学");
  rr = await C.fetchReport("ISAD-2026", "演示同学");
  ok("单机模式沿用原码开课后上节课固化报告已清理", rr.ended === false && !rr.report);
  {
    const pastKept = await C.listPastReports("ISAD-2026");
    const pastAgain = await C.fetchPastReport(pastKept[0] && pastKept[0].id, "演示同学", "ISAD-2026");
    ok("单机模式新课堂开始后往期报告仍保留可回看", pastKept.length === 1 && pastAgain.ok === true && pastAgain.report.me.accuracy === 100);
  }
  C.setIdentity("teacher", "ISAD-2026", "演示教师");
  await C.reopenClass("ISAD-2026");
  const sy2 = await C.sync({dm: 0, q: 0, att: 0});
  ok("单机模式重新开放课堂", sy2.ended === false && sy2.classActive === true && typeof sy2.dmMax === "number");
  const nw = new Date(), hm = x => ("0" + x.getHours()).slice(-2) + ":" + ("0" + x.getMinutes()).slice(-2);
  const wc1 = new Date(nw.getTime() + 3 * 3600000), wc2 = new Date(nw.getTime() + 4 * 3600000);
  const wo1 = new Date(nw.getTime() + 5 * 3600000), wo2 = new Date(nw.getTime() + 6 * 3600000);
  let wErr = "";
  try { await C.saveAttendanceWindow({inStart: "10:00", inEnd: "11:00", outStart: "10:30", outEnd: "12:00"}); } catch(e){ wErr = e.message; }
  ok("单机模式签到与签退时段冲突被拒绝", /冲突/.test(wErr));
  const wSaved = await C.saveAttendanceWindow({inStart: hm(wc1), inEnd: hm(wc2), outStart: hm(wo1), outEnd: hm(wo2)});
  ok("单机模式时段默认开启时间限制", wSaved.ok === true && wSaved.window.enabled === true);
  C.setIdentity("student", "ISAD-2026", "时段测试同学");
  const wBlocked = await C.checkIn("时段测试同学");
  ok("单机模式非时段内签到被拒绝", wBlocked.ok === false && /不在/.test(wBlocked.error));
  await C.saveAttendanceWindow({clear: true});
  await C.clearAll();
  ok("单机模式重置后往期报告清空", (await C.listPastReports("ISAD-2026")).length === 0);
  ok("单机模式重置后上节课报告记录清空", C.getLastReportInfo() === null);
  ok("单机模式重置后只读分享链接失效", demoShare && (await C.fetchSharedReport(demoShare.token)).ok === false);

  console.log("\n演示页自检结果：" + pass + " 通过 / " + fail + " 失败");
  process.exit(fail ? 1 : 0);
})();

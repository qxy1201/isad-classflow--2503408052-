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
["05-实施成果/demo/classflow-demo.css", "05-实施成果/demo/roster-sample.js",
 "05-实施成果/demo/mock-cloud.js", "05-实施成果/classflow.js"].forEach(function(ref){
  ok("页面引用: " + ref, html.indexOf(ref) > -1);
});
const scriptTags = (html.match(/<script[^>]+src="[^"]+"/g) || []).join(" ");
ok("页面未加载真实云端脚本（避免写线上）", scriptTags.indexOf("classflow-cloud.js") === -1 && scriptTags.indexOf("workbuddy-cloud-sdk") === -1, scriptTags);
ok("页面不含明文课堂码常量", !/teacherCode\s*[:=]\s*["'][^"']+["']/i.test(html));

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
  "withdrawQuestion","submitAnswer","fetchAnswers","poll","clearAll"
].forEach(function(m){ ok("接口齐备: " + m, typeof C[m] === "function"); });

(async function(){
  C.clearAll();
  ok("未设定课堂码时教师校验拒绝", (await C.checkTeacherCode("any-code")) === false);

  const DEMO_CODE = "verify-demo-code-2026";
  await C.setDemoCode(DEMO_CODE);
  ok("设定后只存哈希不存明文", !Object.values(store).some(v => v.indexOf(DEMO_CODE) > -1));
  ok("正确课堂码通过", (await C.checkTeacherCode(DEMO_CODE)) === true);
  ok("同一课堂码第二次被拒（一次性）", (await C.checkTeacherCode(DEMO_CODE)) === false);
  ok("错误课堂码被拒", (await C.checkTeacherCode("wrong-code")) === false);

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
  ok("演示样例包含 75 条真实名单与异常样例", sample.indexOf("\"realCount\": 75") > -1 && sample.indexOf("20260001") > -1);

  console.log("\n演示页自检结果：" + pass + " 通过 / " + fail + " 失败");
  process.exit(fail ? 1 : 0);
})();

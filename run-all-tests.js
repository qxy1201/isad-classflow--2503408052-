/* ===========================================================
   ClassFlow 仓内一键复核入口（纯 Node 内置模块，无第三方依赖）
   用法：node run-all-tests.js    或    npm test
   可选：ISAD_DEMO_CODE=<线下发放码> node run-all-tests.js（A3 注入模式 14/14）
   说明：
     - 全部读取/写入都限定在本仓库目录内，不访问线上云端、不依赖外部托管
     - 覆盖：全量 JS 语法 + 四套自动化测试 + 明文凭据红线
     - 运行后将确定性输出写入 05-实施成果/tests/evidence/all-tests-output.txt
   =========================================================== */
"use strict";
const fs = require("fs");
const path = require("path");
const {spawnSync} = require("child_process");

const ROOT = __dirname;
const EVIDENCE = path.join(ROOT, "05-实施成果/tests/evidence/all-tests-output.txt");
const lines = [];
let groupsPass = 0, groupsFail = 0;

function log(s){ lines.push(s); console.log(s); }
function rel(p){ return path.relative(ROOT, p).split(path.sep).join("/"); }
function walk(dir){
  let out = [];
  for (const name of fs.readdirSync(dir)) {
    if (name === ".git" || name === "node_modules") continue;
    const p = path.join(dir, name);
    if (fs.statSync(p).isDirectory()) out = out.concat(walk(p));
    else if (name.endsWith(".js")) out.push(p);
  }
  return out;
}
function summaryOf(text){
  const arr = text.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  for (let i = arr.length - 1; i >= 0; i--) {
    if (/PASS\s*[:=]\s*\d+|\d+\s*通过\s*\/\s*\d+\s*失败/.test(arr[i])) return arr[i];
  }
  for (let i = arr.length - 1; i >= 0; i--) {
    if (/通过|PASS|FAIL|测试结果|汇总/.test(arr[i])) return arr[i];
  }
  return arr.length ? arr[arr.length - 1] : "(无输出)";
}
function group(title, fn){
  log("");
  log(title);
  const r = fn();
  if (r.ok) groupsPass++; else groupsFail++;
  log("  " + (r.ok ? "PASS" : "FAIL") + "  " + r.detail);
  return r;
}

log("ClassFlow 仓内一键复核（零外部依赖，不写线上云端）");
log("=" .repeat(56));

// 1. 全量 JS 语法检查
group("[1/7] 全量 JS 语法检查（node --check）", function(){
  const files = walk(ROOT).sort();
  const bad = [];
  for (const f of files) {
    const r = spawnSync(process.execPath, ["--check", f], {cwd: ROOT, encoding: "utf8"});
    if (r.status !== 0) bad.push(rel(f) + ": " + (r.stderr || "").trim().split("\n")[0]);
  }
  return {ok: bad.length === 0, detail: bad.length ? bad.join(" | ") : files.length + " 个 JS 文件全部通过"};
});

// 2~5. 四套自动化测试
const suites = [
  ["[2/7] A1/A3 自动化验收 · tests/run-tests.js", "05-实施成果/tests/run-tests.js"],
  ["[3/7] 真实名单导入验收 · tests/real-roster-test.js", "05-实施成果/tests/real-roster-test.js"],
  ["[4/7] 应用首页与权限自检 · demo/verify-demo.js", "05-实施成果/demo/verify-demo.js"],
  ["[5/7] 局域网端到端 · demo/verify-lan.js", "05-实施成果/demo/verify-lan.js"]
];
for (const [title, script] of suites) {
  group(title, function(){
    const r = spawnSync(process.execPath, [script], {cwd: ROOT, encoding: "utf8", env: process.env});
    const text = ((r.stdout || "") + "\n" + (r.stderr || "")).trim();
    const tail = text.split(/\r?\n/).filter(Boolean).slice(-3);
    if (r.status !== 0) tail.forEach(t => log("  | " + t));
    return {ok: r.status === 0, detail: summaryOf(text)};
  });
}

// 6. 方向 1：过程化课堂数据完整入仓校验（四类文本 + 字段口径 + 隐私边界）
group("[6/7] 过程化课堂数据完整入仓校验（data/2026-12-25）", function(){
  const dir = path.join(ROOT, "data/2026-12-25");
  const names = ["ISAD-2026-roster.json", "ISAD-2026-attendance.json", "ISAD-2026-danmaku.json", "ISAD-2026-questions.json", "ISAD-2026-answers.json"];
  const bad = [];
  const parsed = {};
  for (const n of names) {
    const p = path.join(dir, n);
    if (!fs.existsSync(p)) { bad.push("缺少 " + n); continue; }
    try {
      const j = JSON.parse(fs.readFileSync(p, "utf8"));
      if (!j["字段口径"] || !j["来源"] || !j["隐私边界"]) bad.push(n + " 元数据不全");
      parsed[n] = j;
    } catch(e){ bad.push(n + " JSON 解析失败"); }
  }
  if (!fs.existsSync(path.join(dir, "README.md"))) bad.push("缺少 README.md 说明");
  if (parsed["ISAD-2026-roster.json"] && parsed["ISAD-2026-roster.json"]["学生"].length !== 75) bad.push("名单非 75 条");
  if (parsed["ISAD-2026-attendance.json"] && parsed["ISAD-2026-attendance.json"]["人数"].in < 1) bad.push("无签到记录");
  if (parsed["ISAD-2026-danmaku.json"] && parsed["ISAD-2026-danmaku.json"]["记录"].length < 1) bad.push("无弹幕记录");
  if (parsed["ISAD-2026-questions.json"] && parsed["ISAD-2026-questions.json"]["记录"].length !== 3) bad.push("题目非三类");
  if (parsed["ISAD-2026-answers.json"] && parsed["ISAD-2026-answers.json"]["答卷"].length < 1) bad.push("无答卷记录");
  return {ok: bad.length === 0, detail: bad.length ? bad.join(" | ") : "名单/考勤/弹幕/题目/答卷 5 份文本齐备且字段口径、来源与隐私边界完整"};
});

// 7. 红线检查：交付源码与页面不含明文课堂码、不引用真实云端 SDK
group("[7/7] 红线检查（明文凭据 / 真实云端 SDK 引用）", function(){
  const targets = [
    "index.html",
    "05-实施成果/classflow.js",
    "05-实施成果/classflow-cloud.js",
    "05-实施成果/classflow-a1a3.css",
    "05-实施成果/demo/mock-cloud.js",
    "05-实施成果/demo/lan-cloud.js",
    "05-实施成果/demo/classflow-demo.css",
    "05-实施成果/demo/roster-sample.js",
    "server/lan-server.js"
  ];
  const bad = [];
  for (const t of targets) {
    const p = path.join(ROOT, t);
    if (!fs.existsSync(p)) { bad.push("缺少 " + t); continue; }
    const s = fs.readFileSync(p, "utf8");
    if (/isad-teacher-2026|teacherCode:\s*["']/.test(s)) bad.push(t + " 含明文凭据");
    if (/<script[^>]+src=["'][^"']*(classflow-cloud|workbuddy-cloud-sdk)/i.test(s)) {
      bad.push(t + " 引用真实云端 SDK");
    }
  }
  return {ok: bad.length === 0, detail: bad.length ? bad.join(" | ") : targets.length + " 个交付文件无明文凭据、演示页不连真实云端"};
});

log("");
log("-".repeat(56));
log("汇总：" + groupsPass + "/" + (groupsPass + groupsFail) + " 组通过，" + groupsFail + " 组失败");
log("证据文件：" + rel(EVIDENCE));

fs.mkdirSync(path.dirname(EVIDENCE), {recursive: true});
fs.writeFileSync(EVIDENCE, lines.join("\n") + "\n", "utf8");
process.exit(groupsFail ? 1 : 0);

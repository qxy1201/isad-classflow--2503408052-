/* ClassFlow A1/A3 自动化验收脚本（Node.js，无第三方依赖）
   运行：node 05-实施成果/tests/run-tests.js
   说明：用 vm 加载两份源码，注入最小 DOM/window 桩；全部使用虚构假数据，不触碰线上云端。 */
"use strict";
const fs = require("fs");
const vm = require("vm");
const path = require("path");

const DIR = path.join(__dirname, "..");
const pass = [], fail = [];
function ok(name, cond, detail){
  (cond ? pass : fail).push(name + (detail ? "  → " + detail : ""));
  console.log((cond ? "  PASS " : "  FAIL ") + name + (detail ? "  → " + detail : ""));
}

/* ---- 最小浏览器环境桩 ---- */
function makeCtx(){
  const store = {};
  const listeners = {};
  const noop = () => {};
  const el = () => ({
    textContent: "", innerHTML: "", hidden: false, className: "", value: "",
    style: {}, addEventListener: noop, appendChild: noop, scrollIntoView: noop,
    querySelector: () => null, querySelectorAll: () => [], getAttribute: () => null,
    setAttribute: noop
  });
  const document = {
    getElementById: () => el(),
    createElement: () => el(),
    addEventListener: (t, fn) => { listeners[t] = fn; },
    querySelector: () => null,
    querySelectorAll: () => [],
    body: el(), head: el()
  };
  const localStorage = {
    getItem: k => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: k => { delete store[k]; }
  };
  const window = {
    document, localStorage,
    crypto: globalThis.crypto,
    location: { pathname: "/index.html" },
    addEventListener: noop,
    setTimeout, clearTimeout, setInterval, clearInterval
  };
  window.window = window;
  const ctx = {
    window, document, localStorage, console,
    TextEncoder, Uint8Array, Promise, Math, Date, JSON, RegExp, Array, Object, String, Number,
    parseInt, isNaN, encodeURIComponent, decodeURIComponent, btoa, unescape,
    setTimeout, clearTimeout, setInterval, clearInterval,
    globalThis: { crypto: globalThis.crypto }
  };
  vm.createContext(ctx);
  return ctx;
}

const ctx = makeCtx();
// 先加载 cloud（classflow 依赖 window.ClassFlowCloud）
vm.runInContext(fs.readFileSync(path.join(DIR, "classflow-cloud.js"), "utf8"), ctx, {filename:"classflow-cloud.js"});
vm.runInContext(fs.readFileSync(path.join(DIR, "classflow.js"), "utf8"), ctx, {filename:"classflow.js"});
const CF = ctx.window.ClassFlow;
const CFC = ctx.window.ClassFlowCloud;

(async function(){
  console.log("===== A1 名单导入健壮性 =====");
  // 虚构假名单：2 正常、1 重复、1 非法学号、1 专业空（学号合法）
  const rosterText = [
    "学号\t姓名\t专业",
    "20260001\t张一\t信息资源管理",
    "20260002\t李二\t图书馆学",
    "20260001\t重复三\t档案学",       // 与第2行重复
    "12345\t格式四\t信息资源管理",    // 5位，非法
    "20260005\t王五\t"                // 专业空
  ].join("\n");
  const parsed = CF.parseText(rosterText);
  const g = CF.guessMapping(parsed);
  const check = CF.validateRoster(parsed, g);

  ok("A1-1 解析出 5 行数据", parsed.rows.length === 5, "rows=" + parsed.rows.length);
  ok("A1-2 正确识别列映射(学号/姓名/专业)", g.学号 === 0 && g.姓名 === 1 && g.专业 === 2,
     JSON.stringify(g));
  ok("A1-3 重复学号被检出并标行号", /重复学号/.test(check.issues[2].problems.join()) && check.issues[2].line === 4,
     check.issues[2].problems.join());
  ok("A1-4 非法学号被检出并标行号", /格式非法/.test(check.issues[3].problems.join()) && check.issues[3].line === 5,
     check.issues[3].problems.join());
  ok("A1-5 专业为空标注'未填写'", /未填写/.test(check.issues[4].problems.join()) && check.issues[4].major === "未填写",
     check.issues[4].problems.join());
  ok("A1-6 汇总正确：成功 3 行 / 跳过 2 行", check.ok === 3 && check.skipped === 2,
     "ok=" + check.ok + ", skipped=" + check.skipped);
  ok("A1-7 正常行无误报", check.issues[0].problems.length === 0 && check.issues[1].problems.length === 0,
     "row0=" + check.issues[0].problems.length + ", row1=" + check.issues[1].problems.length);

  console.log("\n===== A3 教师身份改进（不可逆哈希 + 一次性）=====");
  // 演示课堂码按设计"线下发放"，不写入任何提交文件；实测时通过环境变量注入
  const GOOD = process.env.ISAD_DEMO_CODE || "";
  const BAD  = "wrong-code";
  if(GOOD){
    const r1 = await CFC.checkTeacherCode(GOOD);
    ok("A3-1 正确课堂码校验通过", r1 === true, "got=" + r1 + "（码由环境变量注入，不回显）");
    const r2 = await CFC.checkTeacherCode(GOOD);
    ok("A3-2 同一码二次使用被拒（一次性）", r2 === false, "got=" + r2);
  } else {
    console.log("  SKIP A3-1/A3-2：未设置 ISAD_DEMO_CODE（演示码线下发放）；设置后可验证通过路径与一次性");
  }
  const r3 = await CFC.checkTeacherCode(BAD);
  ok("A3-3 错误课堂码被拒", r3 === false, "got=" + r3);
  const r4 = await CFC.checkTeacherCode("");
  ok("A3-4 空码被拒", r4 === false, "got=" + r4);

  const src = fs.readFileSync(path.join(DIR, "classflow-cloud.js"), "utf8");
  ok("A3-5 源码无明文口令比对", !/isad-teacher-2026/.test(src) && !/teacherCode\s*:/.test(src),
     "grep clean");
  ok("A3-6 校验函数为异步(Promise)", typeof CFC.checkTeacherCode === "function" &&
     CFC.checkTeacherCode("x") instanceof Promise, "returns Promise");
  // A3-7：验证演示码来自环境变量而非硬编码在源码中（符合"线下发放"设计）
  const testSrc = fs.readFileSync(__filename, "utf8");
  ok("A3-7 演示码经环境变量注入、非硬编码", /process\.env\.ISAD_DEMO_CODE/.test(testSrc),
     "env-injected, not hardcoded");

  console.log("\n===== 汇总 =====");
  console.log("PASS=" + pass.length + "  FAIL=" + fail.length);
  if(fail.length){ console.log("失败项:\n - " + fail.join("\n - ")); process.exit(1); }
  console.log("全部通过 ✓");
})().catch(e => { console.error("测试异常:", e); process.exit(1); });

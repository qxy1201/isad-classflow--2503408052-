/* 真实名单导入验收脚本（Node.js，无第三方依赖）
   运行：node 05-实施成果/tests/real-roster-test.js
   数据：tests/fixtures/选课名单-真实数据.csv（教师公开测试数据，来源见 fixtures/来源说明.md）
   说明：用 vm 加载 classflow.js，注入最小 DOM/window 桩，把真实名单 CSV 喂给
        parseRosterText → guessMapping → validateRoster → rosterJson 全链路。
        仅在本地内存运行，不触碰 localStorage 实际数据、不访问线上云端。 */
"use strict";
const fs = require("fs");
const vm = require("vm");
const path = require("path");

const DIR = path.join(__dirname, "..");
const FIX = path.join(__dirname, "fixtures");
const pass = [], fail = [];
function ok(name, cond, detail){
  (cond ? pass : fail).push(name + (detail ? "  → " + detail : ""));
  console.log((cond ? "  PASS " : "  FAIL ") + name + (detail ? "  → " + detail : ""));
}

/* ---- 最小浏览器环境桩（复用 run-tests.js 的方案） ---- */
function makeCtx(){
  const store = {};
  const noop = () => {};
  const el = () => ({
    textContent: "", innerHTML: "", hidden: false, className: "", value: "",
    style: {}, addEventListener: noop, appendChild: noop, scrollIntoView: noop,
    querySelector: () => null, querySelectorAll: () => [], getAttribute: () => null,
    setAttribute: noop
  });
  const document = {
    getElementById: () => el(), createElement: () => el(),
    addEventListener: noop, querySelector: () => null, querySelectorAll: () => [],
    body: el(), head: el()
  };
  const localStorage = {
    getItem: k => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: k => { delete store[k]; }
  };
  const window = {
    document, localStorage, crypto: globalThis.crypto,
    location: { pathname: "/index.html" }, addEventListener: noop,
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
vm.runInContext(fs.readFileSync(path.join(DIR, "classflow-cloud.js"), "utf8"), ctx, {filename:"classflow-cloud.js"});
vm.runInContext(fs.readFileSync(path.join(DIR, "classflow.js"), "utf8"), ctx, {filename:"classflow.js"});
const CF = ctx.window.ClassFlow;

console.log("===== 真实名单导入验收（教师公开测试数据）=====");

// 读取 CSV（去掉 UTF-8 BOM）
let csv = fs.readFileSync(path.join(FIX, "选课名单-真实数据.csv"), "utf8").replace(/^\uFEFF/, "");

// R-1 解析：识别表头与全部数据行
const parsed = CF.parseText(csv);
ok("R-1 识别到 75 条数据行", parsed.rows.length === 75, "rows=" + parsed.rows.length);
ok("R-2 检测到表头", parsed.hasHeader === true, "hasHeader=" + parsed.hasHeader);
ok("R-3 表头含 5 列（序号/学号/姓名/专业/班级）", parsed.header.length === 5,
   "header=[" + parsed.header.join(",") + "]");
ok("R-4 分隔符识别为逗号(CSV)", parsed.delimiter === ",", "delim=" + JSON.stringify(parsed.delimiter));

// R-5 列映射：班级列不应占用任何系统字段
const g = CF.guessMapping(parsed);
ok("R-5 学号列映射正确", g.学号 === 1, "学号→col" + g.学号);
ok("R-6 姓名列映射正确", g.姓名 === 2, "姓名→col" + g.姓名);
ok("R-7 专业列映射正确", g.专业 === 3, "专业→col" + g.专业);
ok("R-8 班级列(第4列)未被误映射到六字段中的任何一个",
   ![g.序号, g.学号, g.姓名, g.专业, g.状态, g.备注].includes(4),
   "班级列索引4未被占用");

// R-9 校验：75 行全部合规，0 跳过
const v = CF.validateRoster(parsed, g);
ok("R-9 全部 75 行可导入", v.ok === 75, "ok=" + v.ok);
ok("R-10 跳过 0 行", v.skipped === 0, "skipped=" + v.skipped);
ok("R-11 未发现数据问题（无重复/非法学号/空专业）", v.hasProblem === false,
   "hasProblem=" + v.hasProblem);

// R-12 数据完整性：每行都能取到学号/姓名/专业
let allFields = true;
for (const row of parsed.rows){
  if (!String(row[g.学号]).trim() || !String(row[g.姓名]).trim() || !String(row[g.专业]).trim()){
    allFields = false; break;
  }
}
ok("R-12 每行均含学号/姓名/专业", allFields, "allFields=" + allFields);

// R-13 生成 JSON 的字段口径正确
// rosterJson() 返回的是 JSON 字符串（经确认），解析后验证顶层结构与六字段口径
const jsonText = CF.rosterJson();
ok("R-13 rosterJson 返回合法 JSON 字符串", typeof jsonText === "string", "type=" + typeof jsonText);
let parsedJson = null;
try { parsedJson = JSON.parse(jsonText); } catch(e){}
ok("R-14 JSON 可解析且含 学生 数组", !!(parsedJson && Array.isArray(parsedJson.学生)),
   "keys=" + (parsedJson ? Object.keys(parsedJson).join(",") : "null"));
const sixKeys = ["序号", "学号", "姓名", "专业", "状态", "备注"];
const shapeOk = !!(parsedJson && parsedJson.学生.every(s => sixKeys.every(k => k in s)));
ok("R-15 每名学生含六字段（班级不在其中）", shapeOk, "sixKeys=" + sixKeys.join("/"));

console.log("\n===== 汇总 =====");
console.log("PASS: " + pass.length + " | FAIL: " + fail.length);
if (fail.length){ console.log("失败项:\n - " + fail.join("\n - ")); process.exit(1); }
console.log("✓ 教师真实名单全链路导入验收通过");

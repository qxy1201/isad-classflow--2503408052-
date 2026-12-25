/* ===========================================================
   ClassFlow · 《信息系统分析与设计》课堂悬浮条
   功能：名单导入 / 考勤状态标记 / 选课名单.json 生成 · 弹幕 · 练习入口
   依赖：无（原生 JS）；样式见 style.css 末尾 ClassFlow 段
   =========================================================== */
(function(){
  "use strict";

  var STORE_KEY  = "isad_classflow_roster_v1";
  var ROSTER_URL = "../%E9%80%89%E8%AF%BE%E5%90%8D%E5%8D%95.json";
  var REPO_FILE = "选课名单.json";
  var XLSX_MAX_BYTES = 8 * 1024 * 1024; /* .xlsx 读取上限，防止误选超大文件 */
  var DB_NAME = "isad-classflow";
  var GH_API = "https://api.github.com/repos/DSDH-Python/ISAD";
  var GH_BRANCH = "main";
  var GH_TOKEN_KEY = "isad_classflow_github_token_v1";
  var STATUS = ["正常", "请假", "缺勤", "迟到", "早退", "其他"];
  var STATUS_CODE = {"正常":"normal", "请假":"leave", "缺勤":"absent", "迟到":"late", "早退":"early", "其他":"other"};
  var SEEDS = [
    "欢迎来到《信息系统分析与设计》课堂",
    "ClassFlow 弹幕已开启，请文明发言",
    "有疑问可以课后在课程仓库提 Issue",
    "第 1—9 章实验共用同一项目主线",
    "记得保存学习进度与练习证据"
  ];

  var state = {
    roster: {课程:"信息系统分析与设计", 更新时间:"", 学生:[]},
    modal: null,
    lastFocus: null,
    toastTimer: null,
    danmakuOn: false,
    danmakuTimer: null,
    rosterView: {filter:"全部", keyword:""},
    quickMark: {keyword:"", recent:[]},
    xlsxPromise: null,
    githubToken: "",
    teacherUnlocked: false,
    gatePass: null,
    live: {stop:null, dmStop:null, qStop:null, lastDm:0, lastQ:0, lastAtt:0, currentQ:0, dmList:[], inFlight:false, checkedIn:false, lastQuestion:null, qMap:{}},
    reportView: null
  };

  function cloud(){ return window.ClassFlowCloud || null; }
  function isSharedMode(){
    var c = cloud();
    return !!(c && c.config && c.config.mode && c.config.mode !== "local-mock");
  }

  /* ---------------- 通用工具 ---------------- */
  function esc(v){
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function trim(v){ return String(v == null ? "" : v).trim(); }
  function byId(id){ return document.getElementById(id); }
  function baseHref(){
    try { return decodeURIComponent(location.pathname).indexOf("html教材") > -1 ? "" : "../html教材/"; }
    catch(e){ return ""; }
  }
  function isHomepage(){
    return /index\.html$/.test(location.pathname) && decodeURIComponentSafe(location.pathname).indexOf("html教材") > -1;
  }
  function decodeURIComponentSafe(s){
    try { return decodeURIComponent(s); } catch(e){ return s; }
  }
  function toast(msg, type){
    var t = byId("cfToast");
    if(!t){
      t = document.createElement("div");
      t.id = "cfToast";
      t.className = "cf-toast";
      t.setAttribute("role", "status");
      t.setAttribute("aria-live", "polite");
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.className = "cf-toast show" + (type ? " " + type : "");
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(function(){ t.className = "cf-toast"; }, 3200);
  }

  /* ---------------- 名单解析 ---------------- */
  function detectDelimiter(line){
    var s = String(line || "");
    var tabs = (s.match(/\t/g) || []).length;
    var commas = (s.match(/,/g) || []).length;
    var cn = (s.match(/，/g) || []).length;
    var semi = (s.match(/;/g) || []).length;
    var best = null, max = 0;
    if(tabs > max){ best = "\t"; max = tabs; }
    if(commas > max){ best = ","; max = commas; }
    if(cn > max){ best = "，"; max = cn; }
    if(semi > max){ best = ";"; max = semi; }
    return best;
  }
  function parseCsvLine(line){
    var out = [], cur = "", quoted = false;
    for(var i = 0; i < line.length; i++){
      var c = line.charAt(i);
      if(c === '"'){
        if(quoted && line.charAt(i + 1) === '"'){ cur += '"'; i++; }
        else quoted = !quoted;
      }else if(c === "," && !quoted){
        out.push(cur.trim()); cur = "";
      }else cur += c;
    }
    out.push(cur.trim());
    return out;
  }
  function splitLine(line, delim){
    if(delim === null) return line.trim().split(/\s{2,}/).map(trim);
    if(delim === ",") return parseCsvLine(line);
    return line.split(delim).map(trim);
  }
  function pick(o, keys){
    for(var i = 0; i < keys.length; i++){
      var v = o[keys[i]];
      if(v !== undefined && v !== null && v !== "") return v;
    }
    return "";
  }
  function normalizeData(data){
    var arr = Array.isArray(data) ? data : ((data && (data.学生 || data.students || data.data)) || []);
    if(!Array.isArray(arr)) return [];
    return arr.map(function(o){
      return {
        序号: pick(o, ["序号", "no", "NO", "index", "order"]),
        学号: pick(o, ["学号", "studentId", "student_id", "sid", "id", "ID"]),
        姓名: pick(o, ["姓名", "name", "Name"]),
        专业: pick(o, ["专业", "major", "Major", "院系"]),
        状态: pick(o, ["状态", "status", "statusText"]),
        备注: pick(o, ["备注", "note", "remark"])
      };
    });
  }
  function parseRosterText(text){
    var t = String(text || "").trim();
    if(!t) return {header:[], rows:[], hasHeader:false};
    if(t.charAt(0) === "[" || t.charAt(0) === "{"){
      var data;
      try { data = JSON.parse(t); }
      catch(e){ throw new Error("JSON 解析失败：" + e.message); }
      var arr = normalizeData(data);
      if(!arr.length) throw new Error("JSON 中没有读到学生记录");
      var keys = ["序号", "学号", "姓名", "专业", "状态", "备注"];
      return {
        header: keys,
        rows: arr.map(function(s){ return keys.map(function(k){ return s[k] || ""; }); }),
        hasHeader: true,
        json: true
      };
    }
    var lines = t.split(/\r?\n/).filter(function(l){ return l.trim(); });
    var delim = detectDelimiter(lines[0]);
    var matrix = lines.map(function(l){ return splitLine(l, delim); });
    var width = 0;
    matrix.forEach(function(r){ if(r.length > width) width = r.length; });
    if(width > 12) width = 12;
    matrix.forEach(function(r){ while(r.length < width) r.push(""); });
    var hasHeader = matrix[0].some(function(c){
      return /学号|姓名|专业|序号|student|name|major|^id$|^no\.?$/i.test(trim(c));
    });
    var header = hasHeader ? matrix[0].slice(0, width) : [];
    if(!hasHeader){ for(var i = 0; i < width; i++) header.push("第" + (i + 1) + "列"); }
    var rows = hasHeader ? matrix.slice(1) : matrix;
    return {header:header, rows:rows, hasHeader:hasHeader, delimiter:delim};
  }
  function guessMapping(parsed){
    var g = {};
    var patterns = {
      学号: /学号|student\s*id|^id$|^sno$|^no\./i,
      姓名: /姓名|名字|^name$/i,
      专业: /专业|major|院系/i,
      状态: /状态|考勤|status/i,
      备注: /备注|说明|note|remark/i,
      序号: /序号|^no\.?$|编号|index|序/i
    };
    ["学号", "姓名", "专业", "状态", "备注", "序号"].forEach(function(k){
      for(var i = 0; i < parsed.header.length; i++){
        if(g[k] === undefined && patterns[k].test(trim(parsed.header[i]))) g[k] = i;
      }
    });
    if(!parsed.hasHeader){
      if(parsed.header.length >= 4){ g.序号 = 0; g.学号 = 1; g.姓名 = 2; g.专业 = 3; }
      else if(parsed.header.length === 3){ g.学号 = 0; g.姓名 = 1; g.专业 = 2; }
      else if(parsed.header.length === 2){ g.学号 = 0; g.姓名 = 1; }
    }
    return g;
  }

  /* ---------------- A1：名单数据质量校验（2026-12-18） ----------------
     规则：学号须为 8–12 位数字；同批内学号不得重复；专业为空填"未填写"。
     返回每行问题（含源文件行号）与 成功/跳过 汇总，供预览高亮与导入使用。 */
  function cell(row, idx){ return idx === undefined ? "" : trim(row[idx]); }
  function validateRoster(parsed, mapping){
    var seen = {}, issues = [], skipped = 0;
    var base = parsed.hasHeader ? 2 : 1;   // 源文件行号：有表头时数据从第 2 行起
    parsed.rows.forEach(function(row, i){
      var sid  = cell(row, mapping.学号);
      var name = cell(row, mapping.姓名);
      var maj  = cell(row, mapping.专业);
      var problems = [];
      if(!sid && !name) return;                       // 完全空行：忽略，不计入
      if(!sid){
        problems.push("学号为空（可用姓名临时占位）");   // 允许导入但标注
      } else if(!/^\d{8,12}$/.test(sid)){
        problems.push("学号格式非法（应为 8–12 位数字）");
      } else if(seen[sid]){
        problems.push("重复学号（与第 " + seen[sid] + " 行相同）");
      } else {
        seen[sid] = base + i;
      }
      if(!maj) problems.push("专业为空，将填「未填写」");
      var fatal = problems.some(function(p){ return /格式非法|重复学号/.test(p); });
      if(fatal) skipped++;
      issues[i] = {line: base + i, problems: problems, fatal: fatal, sid: sid, name: name, major: maj || "未填写"};
    });
    var total = parsed.rows.length;
    return {
      issues: issues,
      skipped: skipped,
      ok: total - skipped,
      hasProblem: issues.some(function(x){ return x && x.problems.length; })
    };
  }

  /* ---------------- 存取与 JSON ---------------- */
  function loadLocal(){
    try {
      var raw = localStorage.getItem(STORE_KEY);
      var data = raw ? JSON.parse(raw) : null;
      return data && Array.isArray(data.学生) ? data : null;
    } catch(e){ return null; }
  }
  function saveLocal(){
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(state.roster));
      return true;
    } catch(e){
      toast("本机存储不可用，状态可能无法保留", "warn");
      return false;
    }
  }
  function hasRoster(){ return state.roster.学生.length > 0; }
  function rosterJson(){
    return JSON.stringify({
      课程: state.roster.课程 || "信息系统分析与设计",
      更新时间: state.roster.更新时间 || "",
      学生: state.roster.学生.map(function(s){
        return {
          序号: Number(s.序号) || 0,
          学号: String(s.学号 || ""),
          姓名: String(s.姓名 || ""),
          专业: String(s.专业 || ""),
          状态: STATUS.indexOf(s.状态) > -1 ? s.状态 : "正常",
          备注: String(s.备注 || "")
        };
      })
    }, null, 2);
  }
  function downloadJson(text){
    try {
      var blob = new Blob([text], {type:"application/json;charset=utf-8"});
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url;
      a.download = "选课名单.json";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function(){ URL.revokeObjectURL(url); }, 1500);
      return true;
    } catch(e){ return false; }
  }
  /* ---- 导出到仓库：绑定目录后可一键写入 ---- */
  function openDb(){
    return new Promise(function(resolve, reject){
      if(!window.indexedDB){ reject(new Error("浏览器不支持目录记忆")); return; }
      var req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = function(){ req.result.createObjectStore("settings"); };
      req.onsuccess = function(){ resolve(req.result); };
      req.onerror = function(){ reject(req.error || new Error("数据库打开失败")); };
    });
  }
  function getRepoHandle(){
    return openDb().then(function(db){
      return new Promise(function(resolve, reject){
        var req = db.transaction("settings", "readonly").objectStore("settings").get("repoDir");
        req.onsuccess = function(){ resolve(req.result || null); };
        req.onerror = function(){ reject(req.error); };
      });
    }).catch(function(){ return null; });
  }
  function setRepoHandle(handle){
    return openDb().then(function(db){
      return new Promise(function(resolve, reject){
        var tx = db.transaction("settings", "readwrite");
        tx.objectStore("settings").put(handle, "repoDir");
        tx.oncomplete = function(){ resolve(true); };
        tx.onerror = function(){ reject(tx.error); };
      });
    }).catch(function(){ return false; });
  }
  function canWrite(handle){
    if(!handle || !handle.queryPermission) return Promise.resolve(false);
    return handle.queryPermission({mode:"readwrite"}).then(function(p){ return p === "granted"; }).catch(function(){ return false; });
  }
  function askWrite(handle){
    if(!handle || !handle.requestPermission) return Promise.resolve(false);
    return handle.requestPermission({mode:"readwrite"}).then(function(p){ return p === "granted"; }).catch(function(){ return false; });
  }
  function writeToDir(handle, text){
    return handle.getFileHandle(REPO_FILE, {create:true})
      .then(function(fh){ return fh.createWritable(); })
      .then(function(w){ return w.write(text).then(function(){ return w.close(); }); });
  }
  function updateRepoState(){
    var el = byId("cfRepoState");
    if(!el) return;
    if(isSharedMode()){ el.textContent = "在线课堂模式：导入后名单会自动同步到课堂服务，全班学生可见；不需要选择本地目录或填写 GitHub 令牌。"; return; }
    if(!window.showDirectoryPicker){ el.textContent = "本地目录：当前浏览器不支持直接写入，可使用下载方式。"; return; }
    getRepoHandle().then(function(h){
      if(!h){ el.textContent = "本地目录：尚未绑定，点「写入本地目录」时选择 ISAD 仓库根目录。"; return; }
      canWrite(h).then(function(ok){
        el.textContent = ok ? "本地目录：已绑定，可一键写入 " + REPO_FILE + "。" : "本地目录：已绑定，写入时会请求重新授权。";
      });
    });
  }
  function saveToRepo(forcePick){
    var text = rosterJson();
    if(!hasRoster()){ openImport(); return; }
    if(!window.showDirectoryPicker){
      downloadJson(text);
      toast("当前浏览器不支持直接写入目录，已下载 " + REPO_FILE);
      return;
    }
    getRepoHandle().then(function(handle){
      if(forcePick || !handle) return null;
      return canWrite(handle).then(function(ok){
        if(ok) return handle;
        return askWrite(handle).then(function(ok2){ return ok2 ? handle : null; });
      });
    }).then(function(handle){
      if(handle) return handle;
      return window.showDirectoryPicker({id:"isad-repo", mode:"readwrite"}).then(function(picked){
        return setRepoHandle(picked).then(function(){ return picked; });
      });
    }).then(function(handle){
      if(!handle) return;
      return writeToDir(handle, text).then(function(){
        toast("已写入仓库目录：" + REPO_FILE);
        updateRepoState();
      });
    }).catch(function(e){
      if(e && e.name === "AbortError"){ toast("已取消导出", "warn"); return; }
      downloadJson(text);
      toast("直接写入失败，已改为下载 JSON", "warn");
    });
  }
  /* ---------------- 内置 .xlsx 读取（零外部依赖：ZIP 目录 + XML 文本） ---------------- */
  function xmlUnesc(str){
    return String(str || "")
      .replace(/&lt;/g, "<").replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
      .replace(/&amp;/g, "&")
      .replace(/&#x([0-9a-fA-F]+);/g, function(_, h){ return String.fromCharCode(parseInt(h, 16)); })
      .replace(/&#(\d+);/g, function(_, d){ return String.fromCharCode(parseInt(d, 10)); });
  }
  function csvEscapeCell(v){
    var t = String(v == null ? "" : v);
    return /[",\r\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
  }
  function colIndexOf(letters){
    var n = 0;
    String(letters || "A").toUpperCase().split("").forEach(function(ch){
      n = n * 26 + (ch.charCodeAt(0) - 64);
    });
    return Math.max(0, n - 1);
  }
  function decodeUtf8(u8){
    if(typeof TextDecoder !== "undefined") return new TextDecoder("utf-8").decode(u8);
    var s = "";
    for(var i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
    return decodeURIComponent(escape(s));
  }
  function inflateRawBytes(u8){
    if(typeof DecompressionStream === "undefined" || typeof Blob === "undefined" || typeof Response === "undefined"){
      return Promise.reject(new Error("当前浏览器不支持内置解压，请用新版 Chrome/Edge，或将 Excel 另存为 CSV 后上传"));
    }
    try {
      var stream = new Blob([u8]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
      return new Response(stream).arrayBuffer().then(function(ab){ return new Uint8Array(ab); });
    } catch(e){
      return Promise.reject(new Error("解压失败：" + e.message));
    }
  }
  function readZipEntries(buffer){
    var u8 = new Uint8Array(buffer);
    if(u8.length < 22) throw new Error("文件为空或不是有效的 .xlsx");
    var dv = new DataView(buffer);
    var eocd = -1, min = Math.max(0, u8.length - 65557);
    for(var i = u8.length - 22; i >= min; i--){
      if(dv.getUint32(i, true) === 0x06054b50){ eocd = i; break; }
    }
    if(eocd < 0) throw new Error("不是有效的 .xlsx（缺少 ZIP 目录），旧版 .xls 请在 Excel 中另存为 .xlsx 或 CSV");
    var total = dv.getUint16(eocd + 10, true);
    var off = dv.getUint32(eocd + 16, true);
    var entries = {};
    for(var n = 0; n < total; n++){
      if(off + 46 > u8.length || dv.getUint32(off, true) !== 0x02014b50) break;
      var method = dv.getUint16(off + 10, true);
      var csize = dv.getUint32(off + 20, true);
      var nlen = dv.getUint16(off + 28, true);
      var elen = dv.getUint16(off + 30, true);
      var clen = dv.getUint16(off + 32, true);
      var lho = dv.getUint32(off + 42, true);
      var name = decodeUtf8(u8.subarray(off + 46, off + 46 + nlen));
      if(lho + 30 <= u8.length){
        var lfn = dv.getUint16(lho + 26, true), lel = dv.getUint16(lho + 28, true);
        var start = lho + 30 + lfn + lel;
        entries[name] = {method: method, data: u8.subarray(start, Math.min(u8.length, start + csize))};
      }
      off += 46 + nlen + elen + clen;
    }
    return entries;
  }
  function zipEntryText(entries, name){
    var e = entries[name];
    if(!e) return Promise.resolve(null);
    if(e.method === 0) return Promise.resolve(decodeUtf8(e.data));
    if(e.method === 8) return inflateRawBytes(e.data).then(decodeUtf8);
    return Promise.reject(new Error("不支持的压缩方式（method " + e.method + "）"));
  }
  function parseXlsxBuffer(buffer){
    return new Promise(function(resolve){
      if(!buffer || buffer.byteLength > XLSX_MAX_BYTES) throw new Error("文件过大（上限 8MB），请精简名单后再上传");
      var entries = readZipEntries(buffer);
      resolve(entries);
    }).then(function(entries){
      /* 按 workbook.xml 的首个工作表 + rels 定位工作表，失败则退回 sheet1.xml */
      return Promise.all([zipEntryText(entries, "xl/workbook.xml"), zipEntryText(entries, "xl/_rels/workbook.xml.rels")]).then(function(res){
        var wbXml = res[0] || "", relXml = res[1] || "", sheetPath = "xl/worksheets/sheet1.xml";
        var sheetTag = (wbXml.match(/<sheet\b[^>]*>/) || [""])[0];
        var rid = (sheetTag.match(/\br:id="([^"]+)"/) || [])[1];
        if(rid && relXml){
          var relTag = (relXml.match(new RegExp('<Relationship\\b[^>]*\\bId="' + rid + '"[^>]*>')) || [""])[0];
          var target = (relTag.match(/\bTarget="([^"]+)"/) || [])[1];
          if(target){
            target = target.replace(/^\/+/, "");
            sheetPath = target.indexOf("xl/") === 0 ? target : ("xl/" + target);
          }
        }
        return Promise.all([zipEntryText(entries, "xl/sharedStrings.xml"), zipEntryText(entries, sheetPath)]).then(function(r2){
          var shared = [];
          var ssXml = r2[0] || "";
          (ssXml.match(/<si\b[\s\S]*?<\/si>/g) || []).forEach(function(si){
            var ts = si.match(/<t\b[^>]*>[\s\S]*?<\/t>/g) || [];
            shared.push(ts.map(function(t){ return xmlUnesc(t.replace(/^<t\b[^>]*>/, "").replace(/<\/t>$/, "")); }).join(""));
          });
          var sheetXml = r2[1];
          if(!sheetXml) throw new Error("工作簿中没有可读取的工作表");
          var rows = [];
          (sheetXml.match(/<row\b[\s\S]*?<\/row>/g) || []).forEach(function(rowTag){
            var arr = [], cells = rowTag.match(/<c\b[^>]*\/>|<c\b[^>]*>[\s\S]*?<\/c>/g) || [];
            cells.forEach(function(cTag){
              var refM = cTag.match(/\br="([A-Z]+)\d+"/);
              var col = refM ? colIndexOf(refM[1]) : arr.length;
              var typeM = cTag.match(/\bt="([^"]+)"/);
              var type = typeM ? typeM[1] : "";
              var vM = cTag.match(/<v\b[^>]*>([\s\S]*?)<\/v>/);
              var val = "";
              if(type === "s"){ val = shared[parseInt(vM && vM[1], 10)] || ""; }
              else if(type === "inlineStr"){
                var ts2 = cTag.match(/<t\b[^>]*>[\s\S]*?<\/t>/g) || [];
                val = ts2.map(function(t){ return xmlUnesc(t.replace(/^<t\b[^>]*>/, "").replace(/<\/t>$/, "")); }).join("");
              }
              else if(type === "b"){ val = (vM && vM[1] === "1") ? "TRUE" : "FALSE"; }
              else { val = vM ? xmlUnesc(vM[1]) : ""; }
              arr[col] = val;
            });
            if(arr.some(function(x){ return String(x == null ? "" : x).trim(); })) rows.push(arr);
          });
          var width = 0;
          rows.forEach(function(r){ if(r.length > width) width = r.length; });
          return rows.map(function(r){
            var out = [];
            for(var c = 0; c < width; c++) out.push(csvEscapeCell(r[c] == null ? "" : r[c]));
            return out.join(",");
          }).join("\n");
        });
      });
    });
  }
  function loadFromRepo(silent){
    return fetch(ROSTER_URL + "?t=" + Date.now(), {cache:"no-store"})
      .then(function(r){ if(!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .then(function(data){
        var arr = normalizeData(data);
        if(!arr.length) throw new Error("仓库名单为空");
        state.roster.学生 = arr.map(function(s, i){
          return {
            序号: s.序号 || (i + 1),
            学号: trim(s.学号),
            姓名: trim(s.姓名),
            专业: trim(s.专业),
            状态: STATUS.indexOf(s.状态) > -1 ? s.状态 : "正常",
            备注: trim(s.备注)
          };
        });
        state.roster.更新时间 = (data && data.更新时间) || new Date().toLocaleString("zh-CN");
        saveLocal();
        refreshRosterRows();
        if(!silent) toast("已从仓库载入 " + arr.length + " 人");
        return arr.length;
      })
      .catch(function(e){
        if(!silent) toast("读取仓库名单失败：" + e.message, "warn");
        throw e;
      });
  }

  /* ---------------- 上传到线上仓库（GitHub Contents API） ---------------- */
  function toBase64(str){
    if(window.TextEncoder){
      var bytes = new TextEncoder().encode(str), bin = "";
      for(var i = 0; i < bytes.length; i += 0x8000){
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      }
      return btoa(bin);
    }
    return btoa(unescape(encodeURIComponent(str)));
  }
  function ghHeaders(token){
    return {
      "Authorization": "Bearer " + token,
      "Accept": "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json"
    };
  }
  function ghPath(){ return encodeURIComponent(REPO_FILE); }
  function getOnlineSha(token){
    return fetch(GH_API + "/contents/" + ghPath() + "?ref=" + GH_BRANCH, {headers:ghHeaders(token)})
      .then(function(r){
        if(r.status === 200) return r.json().then(function(j){ return j.sha || null; });
        if(r.status === 404) return null;
        if(r.status === 401) throw new Error("令牌无效或已过期");
        if(r.status === 403) throw new Error("没有访问权限或请求过于频繁");
        throw new Error("HTTP " + r.status);
      });
  }
  function putOnline(token, text, sha){
    var payload = {message:"ClassFlow: 更新选课名单", content:toBase64(text), branch:GH_BRANCH};
    if(sha) payload.sha = sha;
    return fetch(GH_API + "/contents/" + ghPath(), {
      method:"PUT", headers:ghHeaders(token), body:JSON.stringify(payload)
    }).then(function(r){
      return r.json().then(function(j){
        var failed = (typeof r.status === "number") ? (r.status >= 400) : !r.ok;
        if(failed) throw new Error(j.message || ("HTTP " + (r.status || "")));
        return j;
      });
    });
  }
  function getToken(){
    if(state.githubToken) return state.githubToken;
    try { return sessionStorage.getItem(GH_TOKEN_KEY) || ""; } catch(e){ return ""; }
  }
  function openUploadModal(){
    var token = getToken();
    var body =
      '<p class="cf-sub">将当前名单直接提交到线上仓库 <code>DSDH-Python/ISAD</code> → <code>' + REPO_FILE + '</code>（<code>' + GH_BRANCH + '</code> 分支）。</p>' +
      '<label class="cf-field"><span>GitHub Personal Access Token</span>' +
        '<input type="password" id="cfToken" autocomplete="off" spellcheck="false" placeholder="ghp_… 或 github_pat_…" value="' + esc(token) + '">' +
      '</label>' +
      '<label class="cf-check"><input type="checkbox" id="cfRememberToken"' + (token ? " checked" : "") + '> 本次会话记住令牌（只存于浏览器会话，不写入本地文件）</label>' +
      '<p class="cf-sub">令牌需对该仓库有 Contents 写权限：经典 token 勾选 <code>repo</code>；fine-grained token 授予该仓库 <code>Contents: write</code>。' +
        '<a href="https://github.com/settings/tokens/new?scopes=repo&description=ISAD%20ClassFlow" target="_blank" rel="noopener noreferrer">创建令牌 →</a></p>' +
      '<p class="cf-sub" id="cfUploadStatus">令牌只用于调用 GitHub API，不会随名单内容上传。</p>';
    var foot =
      '<button type="button" class="cf-btn ghost" data-cf-modal="close">取消</button>' +
      '<button type="button" class="cf-btn" data-cf-modal="doUpload">上传并提交</button>';
    openModal("上传到线上仓库", body, foot);
  }
  function performUpload(){
    var input = byId("cfToken");
    var token = input ? input.value.trim() : "";
    if(!token){ toast("请输入 GitHub 令牌", "warn"); return; }
    state.githubToken = token;
    try {
      if(byId("cfRememberToken").checked) sessionStorage.setItem(GH_TOKEN_KEY, token);
      else sessionStorage.removeItem(GH_TOKEN_KEY);
    } catch(e){}
    var status = byId("cfUploadStatus");
    status.textContent = "正在检查线上文件…";
    var text = rosterJson();
    getOnlineSha(token).then(function(sha){
      status.textContent = "正在提交到 GitHub…";
      return putOnline(token, text, sha);
    }).then(function(res){
      var url = res.html_url || ("https://github.com/DSDH-Python/ISAD/blob/" + GH_BRANCH + "/" + ghPath());
      status.innerHTML = '✓ 已上传并提交 · <a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">查看线上文件 →</a>';
      status.className = "cf-sub cf-ok-inline";
      toast("已上传到线上仓库");
    }).catch(function(e){
      var msg = (e && e.message) || "未知错误";
      if(msg.indexOf("fetch") > -1 || msg.indexOf("Failed") > -1) msg = "网络请求失败，请检查网络后重试";
      status.textContent = "上传失败：" + msg;
      status.className = "cf-sub";
      toast("上传失败：" + msg, "warn");
    });
  }

  /* ---------------- 悬浮条 ---------------- */
  function initDock(){
    if(byId("cfDock")) return;
    var dock = document.createElement("aside");
    dock.id = "cfDock";
    dock.className = "cf-dock";
    dock.setAttribute("aria-label", "ClassFlow 课堂工具");
    dock.innerHTML =
      '<div class="cf-tools" id="cfTools" hidden>' +
        '<button type="button" class="cf-tool" data-cf="roster"><span class="cf-ico">名</span><span>名单</span></button>' +
        '<button type="button" class="cf-tool" data-cf="live"><span class="cf-ico">互</span><span>互动</span></button>' +
        '<button type="button" class="cf-tool" data-cf="danmaku" aria-pressed="false"><span class="cf-ico">弹</span><span>弹幕</span></button>' +
        '<button type="button" class="cf-tool" data-cf="practice"><span class="cf-ico">练</span><span>练习</span></button>' +
        '<button type="button" class="cf-tool" data-cf="export" title="上传到线上仓库（GitHub）"><span class="cf-ico">云</span><span>上传</span></button>' +
      '</div>' +
      '<button type="button" class="cf-toggle" id="cfToggle" aria-expanded="false" aria-controls="cfTools" aria-label="展开 ClassFlow 课堂工具">' +
        '<span class="cf-mark">CF</span><span class="cf-name">ClassFlow</span><span class="cf-arrow" aria-hidden="true">›</span>' +
      '</button>';
    document.body.appendChild(dock);

    byId("cfToggle").addEventListener("click", function(){
      var tools = byId("cfTools");
      var open = tools.hidden;
      tools.hidden = !open;
      dock.classList.toggle("open", open);
      this.setAttribute("aria-expanded", String(open));
      this.setAttribute("aria-label", (open ? "收起" : "展开") + " ClassFlow 课堂工具");
    });

    dock.addEventListener("click", function(e){
      var btn = e.target.closest ? e.target.closest(".cf-tool") : null;
      if(!btn) return;
      var action = btn.getAttribute("data-cf");
      if(action === "roster"){ requireTeacher(function(){ hasRoster() ? openRoster() : openImport(); }); }
      else if(action === "live"){ if(liveIdentity()) openLivePanel(); else openLiveEntry(); }
      else if(action === "danmaku") toggleDanmaku(btn);
      else if(action === "practice") openPractice();
      else if(action === "export"){ requireTeacher(openUploadModal); }
    });
    syncDockByRole();
  }

  /* ---------------- 弹窗 ---------------- */
  function ensureModal(){
    if(state.modal) return state.modal;
    var m = document.createElement("div");
    m.className = "cf-modal";
    m.id = "cfModal";
    m.hidden = true;
    m.setAttribute("role", "dialog");
    m.setAttribute("aria-modal", "true");
    m.setAttribute("aria-labelledby", "cfModalTitle");
    m.innerHTML =
      '<div class="cf-modal-card">' +
        '<header class="cf-modal-head"><h3 class="cf-modal-title" id="cfModalTitle"></h3>' +
        '<button type="button" class="cf-modal-close" data-cf-modal="close" aria-label="关闭弹窗">×</button></header>' +
        '<div class="cf-modal-body"></div><footer class="cf-modal-foot"></footer>' +
      '</div>';
    document.body.appendChild(m);
    state.modal = m;
    m.addEventListener("click", function(e){
      if(!m.classList.contains("floating") && e.target === m) closeModal();
    });
    m.querySelector(".cf-modal-close").addEventListener("click", closeModal);
    document.addEventListener("keydown", function(e){
      if(!state.modal || state.modal.hidden) return;
      if(e.key === "Escape"){ closeModal(); return; }
      if(e.key !== "Tab") return;
      var f = state.modal.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href]');
      if(!f.length) return;
      var first = f[0], last = f[f.length - 1];
      if(e.shiftKey && document.activeElement === first){ e.preventDefault(); last.focus(); }
      else if(!e.shiftKey && document.activeElement === last){ e.preventDefault(); first.focus(); }
    });
    return m;
  }
  var TEACHER_ACTIONS = ["roster","import","save","doUpload","localSave","download","rebind","reload","clear"];
  function dispatch(a){
      if(!a) return;
      if(a === "gatePass"){ verifyGate(); return; }
      if(a === "resetCode"){
        var next = prompt("请输入新的教师课堂码（仅存哈希，可沿用原码或另设新码）");
        if(!next || !next.trim() || !cloud()) return;
        cloud().setDemoCode(next.trim()).then(function(ok){
          toast(ok ? "课堂码已重设，请用新码重新验证进入教师端" : "重设失败", ok ? "" : "warn");
          if(ok){ cloud().clearIdentity(); stopLiveSync(); closeModal(); closeLivePage(); }
        });
        return;
      }
      if(TEACHER_ACTIONS.indexOf(a) > -1 && !isTeacher()){
        requireTeacher(function(){ dispatch(a); });
        return;
      }
      if(a === "close") closeModal();
      else if(a === "liveEnter") enterLive();
      else if(a === "liveHome"){
        closeLivePage();
        toast("已返回首页，教师身份仍在线，点「教师端在线」或「互动」可回到课堂");
      }
      else if(a === "liveSwitch"){
        if(!confirm("切换身份会退出当前课堂身份（同一姓名仅允许一台设备在线，退出后其他设备才能用该姓名进入），确定吗？")) return;
        var C = cloud();
        var p = (C && typeof C.leaveRoom === "function") ? C.leaveRoom().catch(function(){}) : Promise.resolve();
        p.then(function(){
          C.clearIdentity(); stopLiveSync(); closeModal(); closeLivePage(); openLiveEntry();
        });
      }
      else if(a === "saveAttWindow"){
        if(!cloud() || typeof cloud().saveAttendanceWindow !== "function"){ toast("当前模式不支持时段设置", "warn"); return; }
        if(!isTeacher()){ requireTeacher(function(){ dispatch("saveAttWindow"); }); return; }
        var v = function(id){ var el = byId(id); return el ? el.value : ""; };
        var payload = {
          enabled: true, /* 默认开启时间限制：不再提供关闭开关 */
          inStart: v("cfWinInStart"), inEnd: v("cfWinInEnd"),
          outStart: v("cfWinOutStart"), outEnd: v("cfWinOutEnd")
        };
        var winErr = attWindowError(payload);
        if(winErr){
          var errEl = byId("cfWinErr");
          if(errEl) errEl.textContent = winErr;
          toast(winErr, "warn");
          return;
        }
        cloud().saveAttendanceWindow(payload).then(function(r){
          if(r && r.ok === false) throw new Error(r.error || "发布失败");
          toast("签到/签退时段已发布，非该时段学生无法签到/签退");
          fetchAndRenderAttWindow();
        }).catch(function(err){ toast((err && err.message) || "发布失败", "warn"); });
      }
      else if(a === "clearAttWindow"){
        if(!cloud() || typeof cloud().saveAttendanceWindow !== "function"){ toast("当前模式不支持时段设置", "warn"); return; }
        if(!isTeacher()){ requireTeacher(function(){ dispatch("clearAttWindow"); }); return; }
        cloud().saveAttendanceWindow({clear: true}).then(function(){
          toast("已清除时段设置（当前暂不限时间）");
          fetchAndRenderAttWindow();
        }).catch(function(err){ toast((err && err.message) || "操作失败", "warn"); });
      }
      else if(a === "livePublish"){
        var t = state.qType || "choice";
        var stemEl = null, options = [], ansIdx = 0, explanation = "";
        if(t === "choice"){
          stemEl = byId("cfQStem");
          for(var i = 0; i < 5; i++){
            var oi = byId("cfQOpt" + i);
            if(oi && oi.value.trim()) options.push(oi.value.trim());
          }
          if(options.length < 2){ toast("选择题至少填写两个选项", "warn"); return; }
          var sel = byId("cfQAnswer");
          ansIdx = sel ? parseInt(sel.value, 10) || 0 : 0;
          if(ansIdx >= options.length) ansIdx = 0;
        } else if(t === "judge"){
          stemEl = byId("cfQStemJudge");
          options = ["正确", "错误"];
          var sj = byId("cfQAnswerJudge");
          ansIdx = sj ? parseInt(sj.value, 10) || 0 : 0;
        } else {
          stemEl = byId("cfQStemSubj");
          var rf = byId("cfQRef");
          explanation = rf ? rf.value.trim() : "";
        }
        if(!stemEl || !stemEl.value.trim()){ toast("请输入题干", "warn"); return; }
        var stemVal = stemEl.value.trim();
        cloud().publishQuestion({type: t, stem: stemVal, options: options, answer_index: ansIdx, explanation: explanation}).then(function(){
          toast("题目已发布给学生端");
          stemEl.value = "";
          if(t === "choice"){
            for(var j = 0; j < 5; j++){ var oj = byId("cfQOpt" + j); if(oj) oj.value = ""; }
            updateChoiceAnswer();
          }
          if(t === "subjective"){ var r2 = byId("cfQRef"); if(r2) r2.value = ""; }
          refreshTeacherList();
        }).catch(function(err){ toast(err.message, "warn"); });
      }
      else if(a === "liveSend") sendLive();
      else if(a === "viewReport") openReportModal();
      else if(a === "exportReport") exportReportCsv();
      else if(a === "shareReport") shareCurrentReport();
      else if(a === "pastQuery") loadPastReports();
      else if(a === "pastBack") openPastReports(state.pastRoom, state.pastName, true);
      else if(a === "endClass"){
        if(!cloud() || typeof cloud().endClass !== "function"){ toast("当前模式不支持结束课堂", "warn"); return; }
        var idE = liveIdentity();
        if(!idE || idE.role !== "teacher"){ toast("仅教师端可结束课堂", "warn"); return; }
        if(typeof confirm === "function" && !confirm("结束课堂后将生成课堂报告、清空本节课互动数据并停止学生端进入与互动；课堂码保留可继续沿用，确定吗？")) return;
        cloud().endClass(idE.room).then(function(d){
          toast("课堂已结束，学生端已停止互动；下次上课可继续沿用当前课堂码");
          stopLiveSync();
          closeLivePage();
          var rep = d && d.report;
          if(rep){
            if(d.endedAt) rep.endedAt = d.endedAt;
            state.reportView = {report: rep, kind: "teacher", reportId: (d && d.reportId) || ""};
            state.reloadAfterReport = true;
            showTeacherReportView(rep, "课堂已结束并生成课堂报告：可导出 CSV，或生成只读分享链接（持链接者只读查看，不能进入课堂）；关闭本报告后回到首页，课堂码可继续沿用或另设新码。", "");
            return;
          }
          closeModal();
          if(typeof cloud().clearIdentity === "function"){ try{ cloud().clearIdentity(); }catch(e){} }
          setTimeout(function(){
            try { if(typeof location !== "undefined" && location.reload) location.reload(); } catch(e){}
          }, 600);
        }).catch(function(err){ toast((err && err.message) || "结束课堂失败", "warn"); });
      }
      else if(a === "reopenClass"){
        if(!cloud() || typeof cloud().reopenClass !== "function"){ toast("当前模式不支持重新开放课堂", "warn"); return; }
        var idR = liveIdentity();
        if(!idR || idR.role !== "teacher"){ toast("仅教师端可重新开放课堂", "warn"); return; }
        cloud().reopenClass(idR.room).then(function(){
          toast("课堂已重新开放");
          refreshReportBox();
        }).catch(function(err){ toast((err && err.message) || "操作失败", "warn"); });
      }
      else if(a === "checkIn"){
        if(state.live.ended){ toast("当前不在课堂时间内，暂不能签到", "warn"); return; }
        if(!cloud() || typeof cloud().checkIn !== "function"){ toast("当前模式不支持签到", "warn"); return; }
        var me = liveIdentity();
        cloud().checkIn(me && me.nickname).then(function(r){
          if(!r.ok){ toast(r.error || "签到失败", "warn"); return; }
          state.live.checkedIn = true;
          setStudentAttStatus("已签到 · " + fmtTime(r.record.inTime));
          toast(r.already ? "本设备已签到" : "签到成功");
        }).catch(function(err){ toast(err.message || "签到失败", "warn"); });
      }
      else if(a === "checkOut"){
        if(state.live.ended){ toast("当前不在课堂时间内，暂不能签退", "warn"); return; }
        if(!cloud() || typeof cloud().checkOut !== "function"){ toast("当前模式不支持签退", "warn"); return; }
        cloud().checkOut().then(function(r){
          if(!r.ok){ toast(r.error || "签退失败", "warn"); return; }
          state.live.checkedIn = false;
          state.live.checkedOut = true;
          setStudentAttStatus("已签退 · " + fmtTime(r.record.outTime) + "（本节课签到签退已完成）");
          toast("签退成功，本节课不可重复签到");
        }).catch(function(err){ toast(err.message || "签退失败", "warn"); });
      }
      else if(a === "liveBack") openTeacherPanel(liveIdentity());
      else if(a === "save") openUploadModal();
      else if(a === "doUpload") performUpload();
      else if(a === "localSave") saveToRepo();
      else if(a === "download"){ downloadJson(rosterJson()); toast("已下载 选课名单.json"); }
      else if(a === "roster") openRoster();
      else if(a === "import") openImport();
      else if(a === "reload") loadFromRepo(false).catch(function(){});
      else if(a === "rebind") saveToRepo(true);  /* 本地目录备用路径 */
      else if(a === "send"){
        var input = byId("cfDanmakuText");
        if(input && input.value.trim()){ shoot(input.value.trim()); input.value = ""; input.focus(); }
        else toast("请输入弹幕内容", "warn");
      }
      else if(a === "stop"){
        var dockBtn = document.querySelector('#cfDock [data-cf="danmaku"]');
        closeModal();
        toggleDanmaku(dockBtn);
      }
      else if(a === "clear"){
        if(confirm("确定清空本机名单吗？仓库中的 JSON 文件不会被删除。")){
          state.roster.学生 = [];
          state.roster.更新时间 = "";
          saveLocal();
          closeModal();
          toast("名单已清空");
        }
      }
    }
  function wireFoot(){
    var foot = state.modal.querySelector(".cf-modal-foot");
    function handle(e){
      var b = e.target.closest ? e.target.closest("[data-cf-modal]") : null;
      if(!b) return;
      var act = b.getAttribute("data-cf-modal");
      if(act === "pastView"){ viewPastReport(b.getAttribute("data-rpt-id")); return; }
      dispatch(act);
    }
    foot.onclick = handle;
    var mb = state.modal.querySelector(".cf-modal-body");
    if(mb) mb.addEventListener("click", handle);
  }
  function openModal(title, bodyHtml, footHtml){
    var m = ensureModal();
    m.classList.remove("floating");
    state.lastFocus = document.activeElement;
    m.querySelector(".cf-modal-title").textContent = title;
    var oldBody = m.querySelector(".cf-modal-body");
    var freshBody = oldBody.cloneNode(false);
    oldBody.parentNode.replaceChild(freshBody, oldBody);
    freshBody.innerHTML = bodyHtml;
    m.querySelector(".cf-modal-foot").innerHTML = footHtml || "";
    m.hidden = false;
    document.body.classList.add("cf-lock");
    wireFoot();
    var f = m.querySelector(".cf-modal-body button, .cf-modal-body input, .cf-modal-body textarea, .cf-modal-body select");
    if(f) f.focus();
    syncFloatChip();
    return m;
  }
  /* 课堂主页面：进入教师端/学生端后切换到完整页面，不遮罩、不易误退出 */
  function ensureLivePage(){
    var p = byId("cfLivePage");
    if(p) return p;
    p = document.createElement("section");
    p.id = "cfLivePage";
    p.className = "cf-live-page";
    p.hidden = true;
    p.innerHTML =
      '<header class="cf-live-page-head"><div class="cf-live-page-brand"><span class="cf-badge" id="cfLiveRoleBadge">课堂</span>' +
      '<span id="cfLivePageTitle">课堂互动</span><small id="cfLivePageMeta"></small></div>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="liveHome">返回首页</button></header>' +
      '<div class="cf-live-page-body" id="cfLivePageBody"></div>';
    p.addEventListener("click", function(e){
      var b = e.target.closest ? e.target.closest("[data-cf-modal]") : null;
      if(b) dispatch(b.getAttribute("data-cf-modal"));
    });
    document.body.appendChild(p);
    return p;
  }
  function openLivePage(title, bodyHtml, role, meta){
    if(state.modal && !state.modal.hidden) closeModal();
    var p = ensureLivePage();
    p.hidden = false;
    byId("cfLiveRoleBadge").textContent = role === "teacher" ? "教师端" : "学生端";
    byId("cfLiveRoleBadge").className = "cf-badge" + (role === "teacher" ? " teacher" : "");
    byId("cfLivePageTitle").textContent = title;
    byId("cfLivePageMeta").textContent = meta || "";
    byId("cfLivePageBody").innerHTML = bodyHtml;
    document.body.classList.add("cf-live-active");
    ensureDanmakuLayer();
    window.scrollTo(0, 0);
    syncFloatChip();
    return p;
  }
  function closeLivePage(){
    var p = byId("cfLivePage");
    if(p) p.hidden = true;
    document.body.classList.remove("cf-live-active");
    hideDanmakuLayer();
    syncFloatChip();
  }
  function ensureFloatChip(){
    if(byId("cfLiveChip")) return byId("cfLiveChip");
    var chip = document.createElement("button");
    chip.type = "button";
    chip.id = "cfLiveChip";
    chip.className = "cf-float-chip";
    chip.addEventListener("click", function(){ openLivePanel(); });
    document.body.appendChild(chip);
    return chip;
  }
  function syncFloatChip(){
    var chip = ensureFloatChip();
    var id = liveIdentity();
    var p = byId("cfLivePage");
    var visible = !!(id && (!p || p.hidden));
    chip.hidden = !visible;
    if(id) chip.textContent = (id.role === "teacher" ? "教师端在线" : "学生端在线") + " · " + (id.nickname || "") + " ▴";
  }
  function closeModal(){
    if(!state.modal || state.modal.hidden) return;
    state.modal.hidden = true;
    state.modal.classList.remove("floating");
    state.modal.setAttribute("aria-modal", "true");
    document.body.classList.remove("cf-lock");
    if(state.lastFocus && typeof state.lastFocus.focus === "function") state.lastFocus.focus();
    state.lastFocus = null;
    syncFloatChip();
    /* 结束课堂后先看报告（导出/只读分享），关掉报告再回首页重设/沿用课堂码 */
    if(state.reloadAfterReport){
      state.reloadAfterReport = false;
      try { if(typeof cloud === "function" && cloud() && typeof cloud().clearIdentity === "function") cloud().clearIdentity(); } catch(e){}
      setTimeout(function(){
        try { if(typeof location !== "undefined" && location.reload) location.reload(); } catch(e){}
      }, 260);
    }
  }

  /* ---------------- 导入名单（仅教师端） ---------------- */
  function openImport(){
    if(!isTeacher()){ requireTeacher(openImport); return; }
    var body =
      '<p class="cf-sub">支持选择 <b>.xlsx</b> 工作簿（内置读取，无需安装任何库）、CSV / TSV / TXT / JSON，或直接在 Excel 里复制整张表粘贴到下方。首行可以是表头。</p>' +
      '<label class="cf-field"><span>方式一：粘贴名单（从 Excel 直接复制即可）</span><textarea id="cfInput" rows="8" spellcheck="false" placeholder="序号,学号,姓名,专业&#10;1,2503408001,张三,信息资源管理&#10;2,2503408002,李四,图书馆学"></textarea></label>' +
      '<label class="cf-field"><span>方式二：选择文件（.xlsx / .csv / .tsv / .txt / .json）</span><input type="file" id="cfFile" accept=".xlsx,.csv,.tsv,.txt,.json,text/csv,application/json,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"></label>' +
      '<p class="cf-sub" id="cfFileMsg" role="status"></p>' +
      '<p class="cf-sub" id="cfRepoState"></p>' +
      '<div id="cfPreview" class="cf-preview" hidden></div>';
    var foot =
      '<label class="cf-check"><input type="radio" name="cfMode" value="replace" checked> 替换现有名单</label>' +
      '<label class="cf-check"><input type="radio" name="cfMode" value="append"' + (hasRoster() ? "" : " disabled") + '> 追加到现有名单</label>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="close">取消</button>' +
      '<button type="button" class="cf-btn" id="cfParse">解析并预览</button>';
    var m = openModal("导入选课名单", body, foot);
    updateRepoState();

    function setFileMsg(text, warn){
      var el = byId("cfFileMsg");
      if(!el) return;
      el.textContent = text || "";
      el.style.color = warn ? "#b45309" : "";
    }
    function runParse(){
      var text = byId("cfInput").value;
      if(!text.trim()){ toast("请先粘贴名单或选择文件", "warn"); return; }
      var parsed;
      try { parsed = parseRosterText(text); }
      catch(err){ setFileMsg(err.message, true); toast(err.message, "warn"); return; }
      if(!parsed.rows.length){ setFileMsg("文件中没有读到学生数据行", true); toast("没有读到数据行", "warn"); return; }
      setFileMsg("");
      renderPreview(parsed);
    }
    byId("cfParse").addEventListener("click", runParse);

    byId("cfFile").addEventListener("change", function(e){
      var file = e.target.files && e.target.files[0];
      if(!file) return;
      var name = file.name.toLowerCase();
      var reader = new FileReader();
      if(/\.xlsx$/.test(name)){
        setFileMsg("正在读取 " + file.name + " …");
        reader.onload = function(){
          parseXlsxBuffer(reader.result).then(function(text){
            if(!text.trim()) throw new Error("工作表没有内容");
            byId("cfInput").value = text;
            setFileMsg("已读取 " + file.name + "，已自动生成预览，请在下方确认列对应关系。");
            toast("已读取 Excel，已自动生成预览");
            runParse();
          }).catch(function(err){
            setFileMsg("Excel 读取失败：" + err.message, true);
            toast("Excel 读取失败：" + err.message, "warn");
          });
        };
        reader.onerror = function(){ setFileMsg("文件读取失败，请重试", true); };
        reader.readAsArrayBuffer(file);
        return;
      }
      if(/\.xls$/.test(name)){
        setFileMsg("旧版 .xls 暂不支持直接读取：请在 Excel 里「另存为」.xlsx 或 CSV 后再选择，或直接复制单元格粘贴到上方。", true);
        toast("请将 .xls 另存为 .xlsx 或 CSV", "warn");
        return;
      }
      setFileMsg("正在读取 " + file.name + " …");
      reader.onload = function(){
        byId("cfInput").value = String(reader.result || "");
        setFileMsg("已读取 " + file.name + "，已自动生成预览。");
        toast("文件已读入并生成预览");
        runParse();
      };
      reader.onerror = function(){ setFileMsg("文件读取失败，请重试", true); };
      reader.readAsText(file, "UTF-8");
    });
  }
  function renderPreview(parsed){
    var box = byId("cfPreview");
    if(!box) return;
    var guess = guessMapping(parsed);
    var check = validateRoster(parsed, guess);
    var keys = ["序号", "学号", "姓名", "专业", "状态", "备注"];
    var selects = parsed.header.map(function(h, i){
      return '<select data-col="' + i + '" aria-label="第' + (i + 1) + '列映射">' +
        '<option value="">不使用</option>' +
        keys.map(function(k){ return '<option value="' + k + '"' + (guess[k] === i ? " selected" : "") + '>' + k + "</option>"; }).join("") +
        "</select>";
    }).join("");
    // A1：表头追加"校验"列，问题行整行高亮并标源文件行号
    var head = "<tr>" + selects + '<th>校验</th></tr><tr>' + parsed.header.map(function(h){ return "<th>" + esc(h) + "</th>"; }).join("") + "<th>结果</th></tr>";
    var body = parsed.rows.slice(0, 8).map(function(row, i){
      var issue = check.issues[i];
      var bad = issue && issue.fatal, warn = issue && !issue.fatal && issue.problems.length;
      var cls = bad ? ' class="cf-row-invalid"' : (warn ? ' class="cf-row-warn"' : "");
      var note = issue && issue.problems.length
        ? "第" + issue.line + "行：" + esc(issue.problems.join("；"))
        : '<span class="cf-ok-inline">✓</span>';
      return "<tr" + cls + ">" + row.map(function(c){ return "<td>" + esc(c) + "</td>"; }).join("") + "<td>" + note + "</td></tr>";
    }).join("");
    var summary = '<div class="cf-preview-summary' + (check.skipped ? ' has-skip' : '') + '">' +
      "✅ 可导入 " + check.ok + " 行 · ⏭ 将跳过 " + check.skipped + " 行" +
      (check.hasProblem ? "（详见“校验”列，问题行已高亮）" : "（未发现数据问题）") + "</div>";
    box.innerHTML =
      '<div class="cf-preview-head">识别到 ' + parsed.rows.length + " 行 · 第一行是每列对应字段（已自动匹配，可下拉修改）；确认预览无误后点「确认导入」即可，无需勾选其他项</div>" +
      summary +
      '<div class="cf-table-scroll"><table class="cf-table cf-preview-table"><thead>' + head + "</thead><tbody>" + body + "</tbody></table></div>" +
      '<button type="button" class="cf-btn" id="cfConfirm">确认导入</button>';
    box.hidden = false;
    // 列映射变化后重渲染，保证校验随映射实时更新
    Array.prototype.forEach.call(box.querySelectorAll("select[data-col]"), function(s){
      s.addEventListener("change", function(){
        var m = {};
        Array.prototype.forEach.call(box.querySelectorAll("select[data-col]"), function(t){
          if(t.value) m[t.value] = parseInt(t.getAttribute("data-col"), 10);
        });
        var c2 = validateRoster(parsed, m);
        var sm = box.querySelector(".cf-preview-summary");
        if(sm) sm.innerHTML = "✅ 可导入 " + c2.ok + " 行 · ⏭ 将跳过 " + c2.skipped + " 行（映射已更新）";
      });
    });
    byId("cfConfirm").addEventListener("click", function(){ confirmImport(parsed); });
    box.scrollIntoView({behavior:"smooth", block:"nearest"});
  }
  function confirmImport(parsed){
    var mapping = {};
    var sels = byId("cfPreview").querySelectorAll("select[data-col]");
    Array.prototype.forEach.call(sels, function(s){
      if(s.value) mapping[s.value] = parseInt(s.getAttribute("data-col"), 10);
    });
    if(mapping.学号 === undefined && mapping.姓名 === undefined){
      toast("请至少指定“学号”或“姓名”列", "warn"); return;
    }
    var mode = "replace";
    var checked = document.querySelector('input[name="cfMode"]:checked');
    if(checked) mode = checked.value;
    if(mode === "append" && !hasRoster()) mode = "replace";

    var list = mode === "append" ? state.roster.学生.slice() : [];
    var seen = {};
    list.forEach(function(s){ if(s.学号) seen[String(s.学号)] = true; });
    // A1：复用统一校验规则，逐行判定跳过原因；专业缺省统一填"未填写"
    var check = validateRoster(parsed, mapping);
    var added = 0, skipped = 0, filledMajor = 0;
    parsed.rows.forEach(function(row, i){
      var issue = check.issues[i];
      if(!issue || !issue.problems.length) { /* 正常行继续 */ }
      var sid = mapping.学号 !== undefined ? trim(row[mapping.学号]) : "";
      var name = mapping.姓名 !== undefined ? trim(row[mapping.姓名]) : "";
      if(!sid && !name) return;
      // 非法学号 / 重复学号 → 跳过；空学号允许临时占位
      if(issue && issue.fatal){ skipped++; return; }
      if(sid && seen[sid]){ skipped++; return; }
      var rawStatus = mapping.状态 !== undefined ? trim(row[mapping.状态]) : "";
      var major = mapping.专业 !== undefined ? trim(row[mapping.专业]) : "";
      if(!major){ major = "未填写"; filledMajor++; }
      var remark = mapping.备注 !== undefined ? trim(row[mapping.备注]) : "";
      var no = mapping.序号 !== undefined ? trim(row[mapping.序号]) : "";
      list.push({
        序号: no || (list.length + 1),
        学号: sid || ("—" + (list.length + 1)),
        姓名: name || "（未填）",
        专业: major,
        状态: STATUS.indexOf(rawStatus) > -1 ? rawStatus : "正常",
        备注: remark
      });
      if(sid) seen[sid] = true;
      added++;
    });
    if(!added){ toast("没有可导入的有效行，请检查列映射", "warn"); return; }
    list.forEach(function(s, i){ s.序号 = i + 1; });
    state.roster.学生 = list;
    state.roster.更新时间 = new Date().toLocaleString("zh-CN");
    saveLocal();
    var json = rosterJson();
    downloadJson(json);
    showImportSuccess(added, json, skipped, filledMajor);
    if(cloud() && typeof cloud().saveRoster === "function"){
      cloud().saveRoster(json).catch(function(){});
    }
  }
  function showImportSuccess(added, json, skipped, filledMajor){
    var m = state.modal;
    m.querySelector(".cf-modal-title").textContent = "导入完成";
    var skipped = arguments[2] || 0, filledMajor = arguments[3] || 0;
    var shared = isSharedMode();
    var tip = shared
      ? '<p class="cf-sub"><b>已自动同步到在线课堂服务</b>：无需勾选或填写任何令牌，也无需选择本地目录。教师刷新或学生进入课堂即可看到这份名单。</p>'
      : '<p class="cf-sub">单机模式：名单已保存在本机浏览器，可下载 <code>选课名单.json</code> 备份；切到在线课堂服务后名单会自动同步给全班。</p>';
    m.querySelector(".cf-modal-body").innerHTML =
      '<div class="cf-ok"><b>✓ 导入完成：成功 ' + added + " 行 / 跳过 " + skipped + " 行</b>" +
      (filledMajor ? '<p class="cf-sub">其中 ' + filledMajor + ' 行专业为空，已自动填「未填写」。</p>' : "") +
      "<p>已生成 <code>选课名单.json</code>，包含序号、学号、姓名、专业（另含状态、备注）。跳过行为：学号格式非法（非 8–12 位数字）或重复学号。</p>" +
      tip + "</div>" +
      '<pre class="cf-json-preview">' + esc(json.slice(0, 1200)) + (json.length > 1200 ? "\n…" : "") + "</pre>";
    m.querySelector(".cf-modal-foot").innerHTML =
      '<button type="button" class="cf-btn" data-cf-modal="roster">查看全班名单</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="download">下载 JSON 备份</button>' +
      (shared ? '' : '<button type="button" class="cf-btn ghost" data-cf-modal="localSave">写入本地目录</button><button type="button" class="cf-btn ghost" data-cf-modal="save">上传到 GitHub 仓库</button>') +
      '<button type="button" class="cf-btn ghost" data-cf-modal="close">关闭</button>';
    wireFoot();
  }

  /* ---------------- 全班名单与考勤状态 ---------------- */
  function statsHtml(){
    var c = {全部:state.roster.学生.length};
    STATUS.forEach(function(s){ c[s] = 0; });
    state.roster.学生.forEach(function(s){
      var k = STATUS.indexOf(s.状态) > -1 ? s.状态 : "正常";
      c[k]++;
    });
    var keys = ["全部"].concat(STATUS);
    return '<div class="cf-stats">' + keys.map(function(k){
      return '<span class="cf-stat">' + k + " <b>" + c[k] + "</b></span>";
    }).join("") + "</div>";
  }
  function rowsHtml(){
    var kw = state.rosterView.keyword.toLowerCase();
    var filter = state.rosterView.filter;
    var rows = [];
    state.roster.学生.forEach(function(s, i){
      if(filter !== "全部" && (STATUS.indexOf(s.状态) > -1 ? s.状态 : "正常") !== filter) return;
      var hay = [s.序号, s.学号, s.姓名, s.专业, s.备注].join(" ").toLowerCase();
      if(kw && hay.indexOf(kw) < 0) return;
      rows.push({i:i, s:s});
    });
    if(!rows.length) return '<tr><td colspan="6" class="cf-empty">没有符合条件的学生</td></tr>';
    return rows.map(function(r){
      var s = r.s, st = STATUS.indexOf(s.状态) > -1 ? s.状态 : "正常";
      return "<tr>" +
        "<td>" + esc(s.序号) + "</td>" +
        "<td>" + esc(s.学号) + "</td>" +
        "<td><b>" + esc(s.姓名) + "</b></td>" +
        "<td>" + esc(s.专业) + "</td>" +
        '<td><select class="cf-status cf-s-' + STATUS_CODE[st] + '" data-status="' + r.i + '" aria-label="' + esc(s.姓名) + '的考勤状态">' +
          STATUS.map(function(k){ return '<option value="' + k + '"' + (k === st ? " selected" : "") + ">" + k + "</option>"; }).join("") +
        "</select></td>" +
        '<td><input class="cf-remark" data-remark="' + r.i + '" value="' + esc(s.备注) + '" placeholder="备注" aria-label="' + esc(s.姓名) + '的备注"></td>' +
      "</tr>";
    }).join("");
  }
  function refreshRosterRows(){
    var m = state.modal;
    if(!m || m.hidden) return;
    var body = m.querySelector(".cf-modal-body");
    var tbody = byId("cfRosterRows");
    if(!body || !tbody) return;
    tbody.innerHTML = rowsHtml();
    var stats = byId("cfStats");
    if(stats) stats.innerHTML = statsHtml();
    Array.prototype.forEach.call(body.querySelectorAll(".cf-chip"), function(chip){
      chip.classList.toggle("on", chip.getAttribute("data-filter") === state.rosterView.filter);
    });
  }
  function openRoster(){
    if(!isTeacher()){ requireTeacher(openRoster); return; }
    state.rosterView = {filter:"全部", keyword:""};
    var body =
      '<div id="cfStats">' + statsHtml() + "</div>" +
      '<div class="cf-toolbar"><input id="cfSearch" class="cf-search" type="search" placeholder="搜索学号 / 姓名 / 专业" aria-label="搜索名单">' +
      '<div class="cf-chips">' + ["全部"].concat(STATUS).map(function(k){
        return '<button type="button" class="cf-chip' + (k === "全部" ? " on" : "") + '" data-filter="' + k + '">' + k + "</button>";
      }).join("") + "</div></div>" +
      '<div class="cf-table-scroll"><table class="cf-table"><thead><tr>' +
        "<th>序号</th><th>学号</th><th>姓名</th><th>专业</th><th>状态</th><th>备注</th>" +
      "</tr></thead><tbody id=\"cfRosterRows\">" + rowsHtml() + "</tbody></table></div>" +
      '<p class="cf-sub" id="cfRepoState"></p>' +
      '<p class="cf-sub">状态与备注保存后同步到当前课堂；更新时间：' + esc(state.roster.更新时间 || "—") + "</p>";
    var foot = (isSharedMode()
      ? '<button type="button" class="cf-btn ghost" data-cf-modal="download">下载 JSON 备份</button>'
      : '<button type="button" class="cf-btn" data-cf-modal="save">上传到 GitHub 仓库</button>' +
        '<button type="button" class="cf-btn ghost" data-cf-modal="localSave">写入本地目录</button>' +
        '<button type="button" class="cf-btn ghost" data-cf-modal="download">下载 JSON</button>' +
        '<button type="button" class="cf-btn ghost" data-cf-modal="rebind">换本地目录</button>') +
      '<button type="button" class="cf-btn ghost" data-cf-modal="import">重新导入</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="close">关闭</button>' +
      (!isSharedMode() ? '<button type="button" class="cf-btn danger" data-cf-modal="clear">清空名单</button>' : '');
    var m = openModal("全班名单 · 考勤标记", body, foot);
    updateRepoState();
    var mb = m.querySelector(".cf-modal-body");
    mb.addEventListener("input", function(e){
      if(e.target.id === "cfSearch"){
        state.rosterView.keyword = e.target.value.trim();
        refreshRosterRows();
      }
      if(e.target.matches && e.target.matches("[data-remark]")){
        var i = parseInt(e.target.getAttribute("data-remark"), 10);
        if(state.roster.学生[i]){
          state.roster.学生[i].备注 = e.target.value;
          state.roster.更新时间 = new Date().toLocaleString("zh-CN");
          saveLocal();
          if(cloud() && typeof cloud().saveRoster === "function") cloud().saveRoster(rosterJson()).catch(function(){});
        }
      }
    });
    mb.addEventListener("change", function(e){
      if(!e.target.matches || !e.target.matches("[data-status]")) return;
      var i = parseInt(e.target.getAttribute("data-status"), 10);
      var s = state.roster.学生[i];
      if(!s) return;
      s.状态 = e.target.value;
      s.备注 = s.备注 || "";
      state.roster.更新时间 = new Date().toLocaleString("zh-CN");
      saveLocal();
      if(cloud() && typeof cloud().saveRoster === "function") cloud().saveRoster(rosterJson()).catch(function(){});
      e.target.className = "cf-status cf-s-" + (STATUS_CODE[s.状态] || "other");
      refreshRosterRows();
      toast(s.姓名 + " 已标记为“" + s.状态 + "”");
    });
    mb.addEventListener("click", function(e){
      var chip = e.target.closest ? e.target.closest("[data-filter]") : null;
      if(!chip) return;
      state.rosterView.filter = chip.getAttribute("data-filter");
      refreshRosterRows();
    });
  }

  /* ---------------- 云端师生互动 ---------------- */
  function hasCloud(){ return !!cloud(); }
  function liveIdentity(){ return hasCloud() ? cloud().getIdentity() : null; }
  function isTeacher(){
    if(state.teacherUnlocked) return true;
    var id = liveIdentity();
    return !!(id && id.role === "teacher");
  }
  function syncDockByRole(){
    var dock = byId("cfDock");
    if(!dock) return;
    var allow = isTeacher();
    ["roster", "export"].forEach(function(a){
      var b = dock.querySelector('[data-cf="' + a + '"]');
      if(b) b.hidden = !allow;
    });
  }
  function requireTeacher(onPass){
    if(isTeacher()){ onPass(); return; }
    openTeacherGate(onPass);
  }
  function openTeacherGate(onPass){
    if(!hasCloud()){ toast("互动模块未加载", "warn"); return; }
    var body =
      '<p class="cf-sub">名单导入与课堂管理仅限教师端。请输入教师一次性课堂码完成身份核验（仅存哈希、明文不入库）。</p>' +
      '<label class="cf-field"><span>一次性课堂码</span><input id="cfGateCode" type="password" autocomplete="off" placeholder="由教师线下发放，本会话仅用一次"></label>' +
      '<p class="cf-sub">安全边界：前端校验抬高风险门槛，不构成服务端身份鉴权；局域网模式下由教师机校验。</p>';
    var foot =
      '<button type="button" class="cf-btn ghost" data-cf-modal="close">取消</button>' +
      '<button type="button" class="cf-btn" data-cf-modal="gatePass">验证并进入教师端</button>';
    state.gatePass = onPass || null;
    openModal("教师身份验证", body, foot);
  }
  function verifyGate(){
    var input = byId("cfGateCode");
    var code = input ? input.value : "";
    if(!hasCloud()){ toast("互动模块未加载", "warn"); return; }
    cloud().checkTeacherCode(code).then(function(ok){
      if(!ok){ toast("课堂码错误或本会话已使用", "warn"); return; }
      state.teacherUnlocked = true;
      syncDockByRole();
      var cb = state.gatePass; state.gatePass = null;
      closeModal();
      toast("教师身份已核验，可进行名单导入与课堂管理");
      if(cb) cb();
    }).catch(function(err){ toast((err && err.message) || "校验失败", "warn"); });
  }
  function unlockTeacher(code){
    if(!hasCloud()) return Promise.resolve(false);
    return cloud().checkTeacherCode(code).then(function(ok){
      if(ok){ state.teacherUnlocked = true; syncDockByRole(); }
      return ok;
    });
  }
  /* 原教师凭本设备身份恢复教师端，无需重新输入已作废的一次性课堂码 */
  function resumeTeacher(){
    if(!hasCloud() || typeof cloud().resumeTeacher !== "function") return Promise.resolve(false);
    return cloud().resumeTeacher().then(function(ok){
      if(ok){ state.teacherUnlocked = true; syncDockByRole(); }
      return !!ok;
    });
  }
  function restoreTeacherRoster(){
    if(!cloud() || typeof cloud().loadRoster !== "function") return;
    cloud().loadRoster().then(function(txt){
      if(!txt) return;
      var obj = null;
      try { obj = JSON.parse(txt); } catch(e){ return; }
      if(obj && Array.isArray(obj.学生)){
        state.roster = {
          课程: obj.课程 || "信息系统分析与设计",
          更新时间: obj.更新时间 || "",
          学生: obj.学生
        };
        saveLocal();
      }
    }).catch(function(){});
  }
  function enterAs(role, room, name){
    if(!hasCloud()){ toast("互动模块未加载", "warn"); return Promise.resolve(false); }
    var C = cloud();
    var guard = (typeof C.enterRoom === "function")
      ? C.enterRoom(role, room, name).catch(function(e){ return {ok: false, error: e && e.message}; })
      : Promise.resolve({ok: true});
    return guard.then(function(res){
      if(res && res.ok === false) throw new Error(res.error || "进入课堂被拒绝");
      return Promise.resolve(C.setIdentity(role, room, name));
    }).then(function(){
      if(role === "teacher"){ state.teacherUnlocked = true; syncDockByRole(); restoreTeacherRoster(); }
      startLiveSync();
      openLivePanel();
      toast("已进入" + (role === "teacher" ? "教师端" : "学生端") + "：" + (room || C.config.defaultRoom));
      return true;
    });
  }

  function openLiveEntry(){
    if(!hasCloud()){ toast("互动模块未加载", "warn"); return; }
    var id = liveIdentity();
    if(id){ openLivePanel(); return; }
    var body =
      '<p class="cf-sub">输入课堂号与昵称即可进入；同一课堂号内学生弹幕与答题实时汇聚到教师端（约 2 秒同步）。</p>' +
      '<label class="cf-field"><span>身份</span><select id="cfLiveRole">' +
        '<option value="student">学生（发弹幕 / 答题）</option>' +
        '<option value="teacher">教师（发布题目 / 管理弹幕）</option>' +
      '</select></label>' +
      '<label class="cf-field"><span>课堂号</span><input id="cfLiveRoom" type="text" maxlength="24" value="' + esc(cloud().config.defaultRoom) + '" placeholder="ISAD"></label>' +
      '<label class="cf-field"><span>昵称 / 姓名</span><input id="cfLiveName" type="text" maxlength="40" placeholder="例如：张三"></label>' +
      '<div id="cfTeacherGate" hidden><label class="cf-field"><span>一次性课堂码</span><input id="cfTeacherCode" type="password" autocomplete="off" placeholder="由教师线下发放，本会话仅用一次"></label>' +
      '<p class="cf-sub">安全边界：课堂码经不可逆哈希校验，源码与控制台均不含明文；同一码本会话仅可使用一次。此为前端安全边界增强，<b>不构成服务端身份鉴权</b>，高利害考核请配合线下核验。</p></div>';
    var foot =
      '<button type="button" class="cf-btn ghost" data-cf-modal="close">取消</button>' +
      '<button type="button" class="cf-btn" data-cf-modal="liveEnter">进入课堂</button>';
    openModal("进入课堂互动", body, foot);
    var role = byId("cfLiveRole");
    role.addEventListener("change", function(){ byId("cfTeacherGate").hidden = role.value !== "teacher"; });
  }
  function enterLive(){
    var role = byId("cfLiveRole").value;
    var room = byId("cfLiveRoom").value.trim();
    var name = byId("cfLiveName").value.trim();
    if(!name){ toast("请输入昵称", "warn"); return; }
    if(role === "teacher"){
      /* 本设备已核验过教师身份：切换身份后回来无需重输已作废的一次性课堂码 */
      if(state.teacherUnlocked){ enterLiveAs(role, room, name); return; }
      // A3：异步哈希校验（Web Crypto SHA-256，降级 FNV-1a）；一次性课堂码
      cloud().checkTeacherCode(byId("cfTeacherCode").value).then(function(ok){
        if(!ok){ toast("课堂码错误或本会话已使用", "warn"); return; }
        enterLiveAs(role, room, name);
      });
      return;
    }
    enterLiveAs(role, room, name);
  }
  function enterLiveAs(role, room, name){
    var C = cloud();
    var guard = (typeof C.enterRoom === "function")
      ? C.enterRoom(role, room, name).catch(function(e){ return {ok: false, error: e && e.message}; })
      : Promise.resolve({ok: true});
    guard.then(function(res){
      if(res && res.ok === false){ toast(res.error || "进入课堂被拒绝", "warn"); return; }
      C.setIdentity(role, room, name);
      if(role === "teacher"){ state.teacherUnlocked = true; syncDockByRole(); restoreTeacherRoster(); }
      startLiveSync();
      openLivePanel();
      toast("已进入课堂：" + (room || C.config.defaultRoom));
    });
  }
  function stopLiveSync(){
    if(state.live.stop){ state.live.stop(); state.live.stop = null; }
    if(state.live.dmStop){ state.live.dmStop(); state.live.dmStop = null; }
    if(state.live.qStop){ state.live.qStop(); state.live.qStop = null; }
  }
  function applyDmDelta(id, rows){
    if(!rows || !rows.length) return false;
    var changed = false;
    var inLive = !!(document.body && document.body.classList && document.body.classList.contains("cf-live-active"));
    rows.forEach(function(r){
      if(r.id <= state.live.lastDm) return; /* 同一弹幕只飘一次，不重复播放 */
      changed = true;
      state.live.lastDm = Math.max(state.live.lastDm, r.id);
      if(inLive && r.visible !== false && (id.role === "teacher" || r.nickname !== id.nickname)) shoot(r.content, r.nickname, r.id);
    });
    return changed;
  }
  function applyQDelta(id, rows){
    if(!rows || !rows.length) return false;
    rows.forEach(function(r){ state.live.lastQ = Math.max(state.live.lastQ, r.id); });
    rows.forEach(function(r){ state.live.qMap[String(r.id)] = r; });
    state.live.lastQuestion = rows[rows.length - 1];
    if(id.role === "student"){ showIncomingQuestion(state.live.lastQuestion); renderStudentHistory(); }
    return true;
  }
  function startLiveSync(){
    stopLiveSync();
    var id = liveIdentity();
    if(!id || !hasCloud()) return;
    ensureDanmakuLayer();
    state.live.lastDm = 0;
    state.live.lastQ = 0;
    state.live.lastAtt = 0;
    state.live.checkedIn = false;
    state.live.ended = false;
    state.live.lastQuestion = null;
    var C = cloud();
    var busy = false, stopped = false, timer = null, firstTick = true;
    function tick(){
      if(stopped || busy || document.hidden) return;
      busy = true;
      var task;
      if(typeof C.sync === "function"){
        /* 聚合增量：一次请求拿全弹幕/题目/考勤变化，避免教师端多次全量拉取造成卡顿 */
        task = C.sync({dm: state.live.lastDm, q: state.live.lastQ, att: state.live.lastAtt}).then(function(d){
          /* 学生端非课堂期间（尚未开课或教师已结束课堂）：停止同步，进入只读结束态或退出残留身份 */
          if(id.role === "student" && d && d.classActive === false){ handleStudentClassClosed(d); return; }
          state.live.lastAtt = d.attSeq || state.live.lastAtt;
          if(firstTick){
            /* 首次同步只记录游标：进入课堂前/登录页的旧弹幕不重播，只飘进入之后的新弹幕 */
            firstTick = false;
            var base = (typeof d.dmMax === "number" && d.dmMax > 0) ? d.dmMax : 0;
            (d.danmaku || []).forEach(function(r){ if(r.id > base) base = r.id; });
            state.live.lastDm = Math.max(state.live.lastDm, base);
            applyQDelta(id, d.questions || []);
            if(d.attendance) renderAttendance(d.attendance);
            return;
          }
          var changed = applyDmDelta(id, d.danmaku || []) || applyQDelta(id, d.questions || []);
          if(changed && id.role === "teacher") refreshTeacherList();
          if(d.attendance) renderAttendance(d.attendance);
        });
      } else {
        /* 回退：兼容旧版 15 接口 */
        var changed = false;
        task = C.fetchDanmaku(state.live.lastDm).then(function(rows){
          if(firstTick){
            firstTick = false;
            (rows || []).forEach(function(r){ state.live.lastDm = Math.max(state.live.lastDm, r.id); });
            return C.fetchQuestions(state.live.lastQ);
          }
          changed = applyDmDelta(id, rows);
          return C.fetchQuestions(state.live.lastQ);
        }).then(function(rows){
          changed = applyQDelta(id, rows) || changed;
          if(changed && id.role === "teacher") refreshTeacherList();
        });
      }
      return task.catch(function(){}).then(function(){ busy = false; });
    }
    tick();
    timer = setInterval(tick, 2000);
    state.live.stop = function(){ stopped = true; clearInterval(timer); };
  }
  /* 学生端非课堂期间（课堂未开始或已结束）：停止轮询；在课堂主页面时切换为只读结束态（可看报告），
     仅在后台残留身份（刷新后）则清除身份返回首页，需教师开课后重新进入 */
  function handleStudentClassClosed(d){
    stopLiveSync();
    state.live.ended = true;
    var inLive = !!(document.body && document.body.classList && document.body.classList.contains("cf-live-active"));
    if(!inLive){
      if(typeof cloud().clearIdentity === "function"){ try{ cloud().clearIdentity(); }catch(e){} }
      return;
    }
    toast(d && d.error ? d.error : (d && d.ended ? "教师已结束课堂，互动已停止；可查看课堂报告" : "当前不在课堂时间内，课堂互动已停止"), "warn");
    applyStudentEndedUI(!!(d && d.ended));
    refreshStudentReportBox();
  }
  function applyStudentEndedUI(ended){
    var box = byId("cfLiveQuestion");
    if(box) box.innerHTML = '<div class="cf-empty">' + (ended ? "本节课已结束，暂不能作答" : "当前不在课堂时间内，暂不能作答") + "</div>";
    var dmInput = byId("cfLiveDmText");
    if(dmInput){ dmInput.disabled = true; dmInput.placeholder = "当前不在课堂时间内，暂不能发送弹幕"; }
    var attStatus = byId("cfAttStatus");
    if(attStatus && ended) attStatus.textContent = "课堂已结束";
  }
  function fmtTime(t){
    if(!t) return "—";
    var d = new Date(t);
    if(isNaN(d.getTime())) return String(t).replace("T", " ").slice(0, 19);
    return d.toLocaleString("zh-CN", {hour12: false, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit"});
  }
  /* 教师发布签到/签退允许时间段（默认开启时间限制：非该时段服务端拒绝签到/签退） */
  function toMinOfDay(t){ var p = String(t || "").split(":"); return (parseInt(p[0], 10) || 0) * 60 + (parseInt(p[1], 10) || 0); }
  function validTimeStr(v){ return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(v || "")); }
  /* 校验时段：格式、成对、开始≠结束、签到与签退不冲突（重叠/互相包含/签退早于签到结束） */
  function attWindowError(w){
    w = w || {};
    var iS = String(w.inStart || "").trim(), iE = String(w.inEnd || "").trim();
    var oS = String(w.outStart || "").trim(), oE = String(w.outEnd || "").trim();
    if(iS && !validTimeStr(iS)) return "签到开始时间格式应为 HH:MM";
    if(iE && !validTimeStr(iE)) return "签到结束时间格式应为 HH:MM";
    if(oS && !validTimeStr(oS)) return "签退开始时间格式应为 HH:MM";
    if(oE && !validTimeStr(oE)) return "签退结束时间格式应为 HH:MM";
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
  function winStateText(w){
    if(!w) return "尚未发布签到/签退时段：发布后时间限制立即生效，学生只能在时段内签到/签退";
    var parts = [];
    if(w.inStart && w.inEnd) parts.push("签到 " + w.inStart + "–" + w.inEnd);
    if(w.outStart && w.outEnd) parts.push("签退 " + w.outStart + "–" + w.outEnd);
    if(!parts.length) return "尚未发布有效时段：发布后学生只能在时段内签到/签退";
    return "时间限制已开启：" + parts.join("；") + "（其他时间学生无法签到/签退）";
  }
  function validateAttWinInputs(){
    var v = function(id){ var el = byId(id); return el ? el.value : ""; };
    var err = attWindowError({inStart: v("cfWinInStart"), inEnd: v("cfWinInEnd"), outStart: v("cfWinOutStart"), outEnd: v("cfWinOutEnd")});
    var e = byId("cfWinErr");
    if(e) e.textContent = err || "";
    return err;
  }
  function renderAttWindow(win){
    var box = byId("cfAttWinBox");
    if(!box) return;
    var w = win || {};
    box.innerHTML =
      '<p class="cf-win-note">时间限制默认开启：学生只能在以下时段内签到/签退，其余时间签到会被拒绝。</p>' +
      '<div class="cf-win-row"><span>签到时段</span><input type="time" id="cfWinInStart" value="' + esc(w.inStart || "") + '" aria-label="签到开始时间"><em>至</em><input type="time" id="cfWinInEnd" value="' + esc(w.inEnd || "") + '" aria-label="签到结束时间"></div>' +
      '<div class="cf-win-row"><span>签退时段</span><input type="time" id="cfWinOutStart" value="' + esc(w.outStart || "") + '" aria-label="签退开始时间"><em>至</em><input type="time" id="cfWinOutEnd" value="' + esc(w.outEnd || "") + '" aria-label="签退结束时间"></div>' +
      '<div class="cf-win-err" id="cfWinErr" role="alert"></div>' +
      '<div class="cf-win-actions"><button type="button" class="cf-btn" id="cfWinPublish" data-cf-modal="saveAttWindow">发布时段</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="clearAttWindow">清除时段</button>' +
      '<span class="cf-win-state" id="cfWinState">' + esc(winStateText(win)) + "</span></div>";
    ["cfWinInStart", "cfWinInEnd", "cfWinOutStart", "cfWinOutEnd"].forEach(function(id){
      var el = byId(id);
      if(el) el.addEventListener("input", validateAttWinInputs);
    });
  }
  function fetchAndRenderAttWindow(){
    var box = byId("cfAttWinBox");
    if(!box) return;
    if(!cloud() || typeof cloud().fetchAttendanceWindow !== "function"){
      box.innerHTML = '<div class="cf-empty">当前模式不支持时段设置</div>'; return;
    }
    cloud().fetchAttendanceWindow().then(function(w){ if(byId("cfAttWinBox")) renderAttWindow(w); }).catch(function(){});
  }
  function fetchAttWindowForStudent(){
    var el = byId("cfAttWinHint");
    if(!el || !cloud() || typeof cloud().fetchAttendanceWindow !== "function") return;
    Promise.all([cloud().fetchAttendanceWindow(), cloud().fetchAttendance ? cloud().fetchAttendance() : Promise.resolve(null)]).then(function(r){
      var w = r[0];
      var txt = winStateText(w);
      el.textContent = txt;
    }).catch(function(){});
  }

  /* 教师主页一键考勤标注：无需打开名单弹窗，标注后立即回显统计与最近记录 */
  var QM_STATUS = ["请假", "缺勤", "迟到", "早退", "正常"];
  function renderQmStats(){
    var el = byId("cfQmStats");
    if(!el) return;
    var c = {}; STATUS.forEach(function(k){ c[k] = 0; });
    state.roster.学生.forEach(function(s){ c[STATUS.indexOf(s.状态) > -1 ? s.状态 : "正常"]++; });
    el.innerHTML = '<span class="cf-qm-stat">总 <b>' + state.roster.学生.length + '</b></span>' +
      ["请假", "缺勤", "迟到", "早退"].map(function(k){
        return '<span class="cf-qm-stat s-' + STATUS_CODE[k] + '">' + k + ' <b>' + c[k] + '</b></span>';
      }).join("");
  }
  function renderQmList(){
    var el = byId("cfQmList");
    if(!el) return;
    var kw = state.quickMark.keyword.toLowerCase();
    var total = state.roster.学生.length;
    var list = state.roster.学生.map(function(s, i){ return {s:s, i:i}; }).filter(function(r){
      if(!kw) return true;
      return [r.s.姓名, r.s.学号, r.s.专业].join(" ").toLowerCase().indexOf(kw) > -1;
    });
    var cnt = byId("cfQmCount");
    if(cnt) cnt.textContent = total ? (kw ? "筛选到 " + list.length + " / 共 " + total + " 人" : "共 " + total + " 人，已全部列出（可在上方搜索姓名/学号）") : "";
    if(!list.length){
      el.innerHTML = '<div class="cf-empty">' + (total ? "没有匹配的学生" : "请先在教师端导入名单") + "</div>";
      return;
    }
    el.innerHTML = list.map(function(r){
      var st = STATUS.indexOf(r.s.状态) > -1 ? r.s.状态 : "正常";
      return '<div class="cf-qm-row"><span class="cf-qm-name"><b>' + esc(r.s.姓名) + '</b> <small>' + esc(r.s.学号) + '</small></span>' +
        '<span class="cf-qm-ops">' + QM_STATUS.map(function(k){
          return '<button type="button" class="cf-qm-btn' + (k === st ? " on" : "") + '" data-qm-index="' + r.i +
            '" data-qm-status="' + k + '">' + k + "</button>";
        }).join("") + "</span></div>";
    }).join("");
  }
  function renderQmRecent(){
    var el = byId("cfQmRecent");
    if(!el) return;
    var recent = state.quickMark.recent.slice(0, 3);
    el.innerHTML = recent.length
      ? '<div class="cf-qm-recent-title">刚刚标注</div>' + recent.map(function(r){
          return '<span class="cf-qm-tag s-' + (STATUS_CODE[r.status] || "other") + '">' + esc(r.name) + " → " + esc(r.status) + "</span>";
        }).join("")
      : "";
  }
  function renderQuickMark(){
    var box = byId("cfQuickMark");
    if(!box) return;
    if(!byId("cfQmSearch")){
      box.innerHTML =
        '<div id="cfQmStats" class="cf-qm-stats"></div>' +
        '<div class="cf-qm-bar"><input id="cfQmSearch" class="cf-search" type="search" placeholder="输入姓名 / 学号，一键标注请假或缺勤" value="' + esc(state.quickMark.keyword) + '"></div>' +
        '<div id="cfQmCount" class="cf-qm-count"></div>' +
        '<div id="cfQmList" class="cf-qm-list"></div>' +
        '<div id="cfQmRecent" class="cf-qm-recent"></div>';
      byId("cfQmSearch").addEventListener("input", function(){ state.quickMark.keyword = this.value.trim(); renderQmList(); });
      box.addEventListener("click", function(e){
        var b = e.target.closest ? e.target.closest("[data-qm-status]") : null;
        if(b) setAttendanceStatus(parseInt(b.getAttribute("data-qm-index"), 10), b.getAttribute("data-qm-status"));
      });
    }
    renderQmStats();
    renderQmList();
    renderQmRecent();
  }
  function setAttendanceStatus(i, status){
    var s = state.roster.学生[i];
    if(!s || QM_STATUS.indexOf(status) < 0) return;
    s.状态 = status;
    s.备注 = s.备注 || "";
    state.roster.更新时间 = new Date().toLocaleString("zh-CN");
    saveLocal();
    if(cloud() && typeof cloud().saveRoster === "function") cloud().saveRoster(rosterJson()).catch(function(){});
    state.quickMark.recent.unshift({name: s.姓名, status: status, time: Date.now()});
    state.quickMark.recent = state.quickMark.recent.slice(0, 8);
    renderQmStats();
    renderQmList();
    renderQmRecent();
    refreshRosterRows();
    toast(s.姓名 + " 已标记为「" + status + "」");
  }
  function renderAttendance(snap){
    var box = byId("cfAttendanceBox");
    if(!box || !snap) return;
    var c = snap.count || {in: 0, out: 0, total: 0};
    var rows = (snap.signedIn || []).map(function(r){
      return "<tr><td>" + esc(r.nickname) + "</td><td>" + fmtTime(r.inTime) + "</td><td>—</td><td><span class=\"cf-att-on\">在席</span></td></tr>";
    }).concat((snap.signedOut || []).map(function(r){
      return "<tr><td>" + esc(r.nickname) + "</td><td>" + fmtTime(r.inTime) + "</td><td>" + fmtTime(r.outTime) + "</td><td><span class=\"cf-att-off\">已签退</span></td></tr>";
    })).join("");
    box.innerHTML =
      '<div class="cf-att-stat"><span>已签到 <b>' + c.in + '</b> 人</span><span>已签退 <b>' + c.out + '</b> 人</span><span>累计 <b>' + c.total + '</b> 人次</span></div>' +
      (rows ? '<div class="cf-att-scroll"><table class="cf-att-table"><thead><tr><th>姓名</th><th>签到时间</th><th>签退时间</th><th>状态</th></tr></thead><tbody>' + rows + '</tbody></table></div>'
            : '<div class="cf-empty">暂无签到记录</div>');
  }
  function refreshAttendancePanel(){
    if(!cloud() || typeof cloud().fetchAttendance !== "function") return;
    cloud().fetchAttendance().then(renderAttendance).catch(function(){});
  }
  function setStudentAttStatus(text){
    var el = byId("cfAttStatus");
    if(el) el.textContent = text;
  }
  function refreshStudentAtt(){
    if(!cloud() || typeof cloud().fetchAttendance !== "function" || typeof cloud().getDeviceId !== "function") return;
    var dev = cloud().getDeviceId();
    cloud().fetchAttendance().then(function(snap){
      var mine = (snap.signedIn || []).filter(function(r){ return r.deviceId === dev; })[0];
      if(mine){
        state.live.checkedIn = true;
        setStudentAttStatus("已签到 · " + fmtTime(mine.inTime));
      } else {
        state.live.checkedIn = false;
        setStudentAttStatus("未签到");
      }
    }).catch(function(){});
  }
  function refreshTeacherList(){
    /* 教师端弹幕管理/已发布题目在课堂主页面里，不再依赖弹窗是否打开；容器不存在时下面的 byId 为空会安全跳过 */
    var box = byId("cfLiveDmList");
    if(box){
      cloud().fetchDanmaku(0, 100).then(function(rows){
        var sig = rows.map(function(r){ return r.id + ":" + (r.visible === false ? "0" : "1"); }).join(",");
        if(box.getAttribute("data-sig") === sig) return;
        box.setAttribute("data-sig", sig);
        box.innerHTML = rows.length ? rows.slice().reverse().map(function(r){
          return '<div class="cf-dm-row"><span class="cf-dm-nick">' + esc(r.nickname) + "</span>" +
            '<span class="cf-dm-text">' + esc(r.content) + "</span>" +
            (r.visible !== false ? '<button type="button" class="cf-dm-hide" data-hide="' + r.id + '">隐藏</button>' : '<span class="cf-dm-hidden">已隐藏</span>') +
            "</div>";
        }).join("") : '<div class="cf-empty">暂无弹幕</div>';
      }).catch(function(){});
    }
    var qbox = byId("cfLiveQuestionList");
    if(qbox){
      cloud().fetchQuestions(0).then(function(rows){
        var sig = rows.map(function(r){ return r.id + ":" + (r.published === false ? "0" : "1"); }).join(",");
        if(qbox.getAttribute("data-sig") === sig) return;
        qbox.setAttribute("data-sig", sig);
        qbox.innerHTML = rows.length ? rows.slice().reverse().map(function(r){
          var opts = parseOptions(r.options);
          var typeTag = r.type === "judge" ? "判断题" : r.type === "subjective" ? "主观题" : "选择题";
          return '<div class="cf-q-row"><b>#' + r.id + ' <span class="cf-q-tag">' + typeTag + '</span> ' + esc(r.stem) + "</b>" +
            '<span class="cf-sub">' + (r.type === "subjective" ? "学生文字作答" : opts.map(function(o, i){ return (r.type === "judge" ? "" : "ABCDE"[i] + ". ") + esc(o); }).join(" · ")) + "</span>" +
            '<button type="button" class="cf-btn ghost" data-stats="' + r.id + '">答题统计</button>' +
            '<button type="button" class="cf-btn ghost" data-withdraw="' + r.id + '">撤回</button></div>';
        }).join("") : '<div class="cf-empty">暂无已发布题目</div>';
      }).catch(function(){});
    }
  }
  function parseOptions(raw){
    if(Array.isArray(raw)) return raw;
    try { var a = JSON.parse(raw || "[]"); return Array.isArray(a) ? a : []; } catch(e){ return []; }
  }
  function updateChoiceAnswer(){
    var sel = byId("cfQAnswer");
    if(!sel) return;
    var filled = [];
    for(var i = 0; i < 5; i++){
      var o = byId("cfQOpt" + i);
      if(o && o.value.trim()) filled.push(i);
    }
    if(filled.length < 2) filled = [0, 1];
    var old = parseInt(sel.value, 10);
    sel.innerHTML = filled.map(function(i){
      return '<option value="' + i + '">' + "ABCDE"[i] + " · " + esc(byId("cfQOpt" + i).value.trim().slice(0, 18)) + "</option>";
    }).join("");
    if(filled.indexOf(old) > -1) sel.value = String(old);
  }
  function setQuestionType(t){
    if(["choice", "judge", "subjective"].indexOf(t) === -1) t = "choice";
    state.qType = t;
    var map = {choice: "cfQFormChoice", judge: "cfQFormJudge", subjective: "cfQFormSubjective"};
    Object.keys(map).forEach(function(k){
      var el = byId(map[k]);
      if(el) el.hidden = (k !== t);
    });
    var scope = byId("cfLivePageBody") || state.modal;
    if(scope && scope.querySelectorAll){
      Array.prototype.forEach.call(scope.querySelectorAll("[data-qtype]"), function(b){
        if(b.classList) b.classList.toggle("active", b.getAttribute("data-qtype") === t);
      });
    }
    if(t === "choice") updateChoiceAnswer();
  }
  /* ---------------- 课堂报告（每节课答题正确率与参与统计） ---------------- */
  function pctText(v){ return (v === null || v === undefined) ? "—" : (v + "%"); }
  function reportTypeName(t){ return t === "judge" ? "判断题" : t === "subjective" ? "主观题" : "选择题"; }
  function reportSummaryCards(r){
    var s = r.summary || {};
    var cards = [
      ["名单人数", s.rosterCount], ["作答人数", s.participantsAnswered],
      ["题目总数", s.totalQuestions], ["客观题数", s.objectiveQuestions], ["主观题数", s.subjectiveQuestions],
      ["有作答的题", s.answeredQuestions], ["客观题作答次数", s.objectiveResponses], ["答对次数", s.correctResponses],
      ["总正确率", pctText(s.overallAccuracy)], ["题目平均正确率", pctText(s.avgQuestionAccuracy)],
      ["弹幕总数", s.totalDanmaku], ["弹幕参与人数", s.participantsDanmaku],
      ["已签到", s.attendanceIn], ["已签退", s.attendanceOut]
    ];
    return '<div class="cf-rpt-cards">' + cards.map(function(c){
      return '<div class="cf-rpt-card"><small>' + esc(c[0]) + '</small><b>' + esc(c[1] == null ? "—" : c[1]) + '</b></div>';
    }).join("") + '</div>';
  }
  /* ---------------- 往期报告趋势对比（班级正确率 vs 我的正确率） ---------------- */
  function trendSeries(list){
    return (list || []).slice().reverse().map(function(rp){
      var s = rp.summary || {};
      return {
        id: rp.id, endedAt: rp.endedAt || "",
        day: (rp.endedAt || rp.generatedAt || "").slice(5, 10) || "—",
        classAcc: (s.overallAccuracy == null ? null : s.overallAccuracy),
        mineAcc: (rp.mine && rp.mine.accuracy != null) ? rp.mine.accuracy : null,
        answered: s.participantsAnswered || 0
      };
    });
  }
  function trendDeltaText(cur, prev){
    if(cur == null || prev == null) return "";
    var d = cur - prev;
    if(d === 0) return "与上次持平（上次 " + prev + "%）";
    return "较上次" + (d > 0 ? "提升 " : "下降 ") + Math.abs(d) + " 个百分点（上次 " + prev + "%）";
  }
  function trendSvg(series){
    var n = series.length;
    if(!n) return "";
    var hasMine = series.some(function(x){ return x.mineAcc != null; });
    var W = 560, H = 186, L = 40, R = 18, T = 18, B = 32;
    var iw = W - L - R, ih = H - T - B;
    function xOf(i){ return n === 1 ? L + iw / 2 : L + iw * i / (n - 1); }
    function yOf(v){ return T + ih * (1 - Math.max(0, Math.min(100, v)) / 100); }
    var out = '<svg class="cf-trend-svg" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="往期正确率趋势图">';
    [0, 50, 100].forEach(function(g){
      var y = yOf(g);
      out += '<line x1="' + L + '" y1="' + y + '" x2="' + (W - R) + '" y2="' + y + '" class="cf-trend-grid"/>';
      out += '<text x="' + (L - 6) + '" y="' + (y + 3) + '" text-anchor="end" class="cf-trend-axis">' + g + '%</text>';
    });
    function poly(vals, cls){
      var d = "", pen = false;
      vals.forEach(function(v, i){
        if(v == null){ pen = false; return; }
        d += (pen ? " L " : " M ") + xOf(i).toFixed(1) + " " + yOf(v).toFixed(1);
        pen = true;
      });
      return d ? '<path d="' + d + '" class="' + cls + '"/>' : "";
    }
    out += poly(series.map(function(x){ return x.classAcc; }), "cf-trend-line class");
    if(hasMine) out += poly(series.map(function(x){ return x.mineAcc; }), "cf-trend-line mine");
    series.forEach(function(pt, i){
      var x = xOf(i);
      if(pt.classAcc != null){
        out += '<circle cx="' + x + '" cy="' + yOf(pt.classAcc) + '" r="3.5" class="cf-trend-dot class"/>';
        out += '<text x="' + x + '" y="' + (yOf(pt.classAcc) - 8) + '" text-anchor="middle" class="cf-trend-val">' + pt.classAcc + '%</text>';
      }
      if(pt.mineAcc != null){
        out += '<circle cx="' + x + '" cy="' + yOf(pt.mineAcc) + '" r="3.5" class="cf-trend-dot mine"/>';
        out += '<text x="' + x + '" y="' + (yOf(pt.mineAcc) + 15) + '" text-anchor="middle" class="cf-trend-val mine">' + pt.mineAcc + '%</text>';
      }
      out += '<text x="' + x + '" y="' + (H - 11) + '" text-anchor="middle" class="cf-trend-axis">' + esc(pt.day) + '</text>';
    });
    return out + '</svg>';
  }
  function renderTrendBlock(room, list, name){
    var series = trendSeries(list);
    if(!series.length) return "";
    var accs = series.map(function(x){ return x.classAcc; }).filter(function(v){ return v != null; });
    var latest = series[series.length - 1], prev = series.length > 1 ? series[series.length - 2] : null;
    var avg = accs.length ? Math.round(accs.reduce(function(a, b){ return a + b; }, 0) / accs.length) : null;
    var hi = accs.length ? Math.max.apply(null, accs) : null, lo = accs.length ? Math.min.apply(null, accs) : null;
    var lines = [];
    lines.push('<div class="cf-trend-summary"><b>最近一次班级正确率 ' + pctText(latest.classAcc) + '</b>' +
      (prev ? ' · ' + trendDeltaText(latest.classAcc, prev.classAcc) : '') +
      ' · 共 ' + series.length + ' 次课堂记录 · 平均 ' + pctText(avg) + ' · 最高 ' + pctText(hi) + ' / 最低 ' + pctText(lo) + '</div>');
    var mineSeries = series.filter(function(x){ return x.mineAcc != null; });
    if(name && mineSeries.length){
      var ml = mineSeries[mineSeries.length - 1], mp = mineSeries.length > 1 ? mineSeries[mineSeries.length - 2] : null;
      lines.push('<div class="cf-trend-summary mine"><b>' + esc(name) + ' 最近一次正确率 ' + pctText(ml.mineAcc) + '</b>' +
        (mp ? ' · ' + trendDeltaText(ml.mineAcc, mp.mineAcc) : '') + ' · 共 ' + mineSeries.length + ' 次作答记录</div>');
    } else if(name){
      lines.push('<div class="cf-trend-summary mine">「' + esc(name) + '」在往期课堂暂无作答记录，仅显示班级趋势。</div>');
    }
    var svg = trendSvg(series);
    return '<div class="cf-trend"><div class="cf-trend-head"><b>往期正确率趋势对比</b>' +
      '<span class="cf-trend-legend">' + (svg ? '<i class="cf-trend-key class"></i>班级总正确率' +
        (series.some(function(x){ return x.mineAcc != null; }) ? '<i class="cf-trend-key mine"></i>我的正确率' : '') : '') + '</span></div>' +
      lines.join("") +
      (svg || '<div class="cf-empty">暂无趋势数据</div>') +
      (series.length === 1 ? '<p class="cf-sub">目前只有 1 次课堂记录，再完成一次课堂即可看到两次对比曲线。</p>' : '') +
      '</div>';
  }
  /* ---------------- 报告导出（CSV，Excel 可直接打开）与只读分享 ---------------- */
  function csvCell(v){
    var s = String(v == null ? "" : v);
    if(/^[=+@]/.test(s)) s = "'" + s; /* 防止表格公式注入 */
    return '"' + s.replace(/"/g, '""') + '"';
  }
  function csvRow(arr){ return arr.map(csvCell).join(","); }
  function reportCsv(report, kind){
    var r = report || {}, s = r.summary || {}, lines = [];
    var roleName = kind === "student" ? "学生个人报告" : "教师详细报告";
    lines.push(csvRow(["ClassFlow 课堂报告（" + roleName + "）", r.room || "", r.endedAt || r.generatedAt || ""]));
    lines.push(csvRow(["生成时间", r.generatedAt || "", "结束时间", r.endedAt || ""]));
    lines.push("");
    lines.push(csvRow(["班级总览"]));
    lines.push(csvRow(["指标", "数值"]));
    [
      ["总正确率(%)", s.overallAccuracy == null ? "" : s.overallAccuracy],
      ["题目平均正确率(%)", s.avgQuestionAccuracy == null ? "" : s.avgQuestionAccuracy],
      ["题目总数", s.totalQuestions || 0], ["客观题数", s.objectiveQuestions || 0], ["主观题数", s.subjectiveQuestions || 0],
      ["作答人数", s.participantsAnswered || 0], ["已签到", s.attendanceIn || 0], ["已签退", s.attendanceOut || 0],
      ["弹幕总数", s.totalDanmaku || 0]
    ].forEach(function(kv){ lines.push(csvRow(kv)); });
    lines.push("");
    lines.push(csvRow(["每题统计"]));
    lines.push(csvRow(["题号", "题型", "题干", "作答人数", "答对", "正确率(%)", "正确答案", "选项分布"]));
    (r.questions || []).forEach(function(q){
      var dist = (q.distribution || []).map(function(d){
        return d.label + " " + d.count + "人" + (d.ratio == null ? "" : "(" + d.ratio + "%)");
      }).join(" / ");
      lines.push(csvRow([q.id, reportTypeName(q.type), q.stem, q.answered, q.type === "subjective" ? "" : q.correct,
        q.accuracy == null ? "" : q.accuracy, q.answerLabel || "", dist]));
    });
    lines.push("");
    if(kind === "student"){
      var me = r.me || {};
      lines.push(csvRow(["我的表现"]));
      lines.push(csvRow(["姓名", me.name || "", "考勤", me.attendance || "", "作答数", me.answered || 0,
        "客观作答", me.objectiveAnswered || 0, "答对", me.correct || 0, "正确率(%)", me.accuracy == null ? "" : me.accuracy, "弹幕", me.danmaku || 0]));
      lines.push(csvRow(["题号", "题型", "题干", "我的作答", "是否正确"]));
      (r.questions || []).forEach(function(q){
        var my = q.myAnswer;
        var myText = my ? (my.text || my.choiceLabel || "") : "";
        var ok = !my ? "未作答" : (q.type === "subjective" ? "主观题" : (my.correct ? "正确" : "错误"));
        lines.push(csvRow([q.id, reportTypeName(q.type), q.stem, myText, ok]));
      });
    } else {
      var scoreMap = {};
      ((r.participation && r.participation.students) || []).forEach(function(p){ scoreMap[p.name] = p; });
      lines.push(csvRow(["学生个人统计与参与画像"]));
      lines.push(csvRow(["姓名", "学号", "考勤", "作答数", "客观作答", "答对", "正确率(%)", "主观题", "弹幕", "参与度", "画像"]));
      (r.students || []).forEach(function(st){
        var pf = scoreMap[st.name] || {};
        lines.push(csvRow([st.name, st.studentNo || "", st.attendance, st.answered, st.objectiveAnswered, st.correct,
          st.accuracy == null ? "" : st.accuracy, st.subjective, st.danmaku, pf.score == null ? "" : pf.score, pf.level || ""]));
      });
      if(r.participation){
        var pp = r.participation;
        lines.push("");
        lines.push(csvRow(["参与画像汇总", "评分口径：" + (pp.formula || "")]));
        lines.push(csvRow(["活跃", pp.activeCount, "一般", pp.normalCount, "待关注", pp.quietCount, "沉默(未作答且未发弹幕)", pp.silentCount]));
        if(pp.silentNames && pp.silentNames.length) lines.push(csvRow(["沉默学生名单", pp.silentNames.join("、")]));
      }
    }
    return "\ufeff" + lines.join("\r\n");
  }
  function downloadTextFile(filename, text, mime){
    try {
      var blob = new Blob([text], {type: mime || "text/csv;charset=utf-8"});
      var URLRef = (typeof window !== "undefined" && window.URL) || (typeof URL !== "undefined" ? URL : null);
      if(!URLRef || typeof URLRef.createObjectURL !== "function"){ toast("当前浏览器不支持直接下载", "warn"); return false; }
      var url = URLRef.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url; a.download = filename;
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      setTimeout(function(){ try { URLRef.revokeObjectURL(url); } catch(e){} }, 1000);
      return true;
    } catch(e){ toast("导出失败：" + ((e && e.message) || e), "warn"); return false; }
  }
  function exportReportCsv(){
    var rv = state.reportView;
    if(!rv || !rv.report){ toast("暂无可导出的报告", "warn"); return; }
    var r = rv.report;
    var day = String(r.endedAt || r.generatedAt || new Date().toISOString()).slice(0, 10);
    var fn = ("ClassFlow报告_" + (r.room || "课堂") + "_" + (rv.kind === "student" ? "学生版" : "教师版") + "_" + day + ".csv")
      .replace(/[\\/:*?"<>|]/g, "_");
    if(downloadTextFile(fn, reportCsv(r, rv.kind))) toast("已导出 " + fn);
  }
  function buildShareUrl(token){
    var base = "";
    try { base = String(location.href).split("#")[0]; } catch(e){ base = ""; }
    base = base.replace(/[?&]rshare=[^&]*/g, "").replace(/\?$/, "");
    return base + (base.indexOf("?") > -1 ? "&" : "?") + "rshare=" + encodeURIComponent(token);
  }
  function shareBoxHtml(url, note){
    return '<div class="cf-share-box"><b>' + esc(note || "只读分享链接") + '</b>' +
      '<input class="cf-share-input" type="text" readonly value="' + esc(url) + '" onclick="this.select()">' +
      '<small>持链接者只能只读查看这份报告快照，不能进入课堂页面，也不能修改任何数据；链接 7 天后自动失效，课堂数据重置时也会清空。</small></div>';
  }
  function showTeacherReportView(report, shareNote, shareUrl){
    var rid = state.reportView ? state.reportView.reportId : "";
    state.reportView = {report: report || {}, kind: "teacher", reportId: rid};
    var body = (shareUrl ? shareBoxHtml(shareUrl, shareNote) : "") + renderTeacherReport(report || {});
    var foot = '<button type="button" class="cf-btn" data-cf-modal="exportReport">导出 CSV</button>' +
      '<button type="button" class="cf-btn" data-cf-modal="shareReport">' + (shareUrl ? "重新生成只读分享" : "生成只读分享") + '</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="close">关闭</button>';
    openModal("课堂报告 · 教师端（详细）", body, foot);
  }
  function shareCurrentReport(){
    var rv = state.reportView;
    if(!rv || !rv.report || rv.kind !== "teacher"){ toast("仅教师端详细报告支持只读分享，学生报告可导出 CSV", "warn"); return; }
    if(!cloud() || typeof cloud().createReportShare !== "function"){ toast("当前模式不支持只读分享", "warn"); return; }
    cloud().createReportShare(rv.report.room, rv.reportId || "").then(function(d){
      if(!d || !d.ok || !d.token) throw new Error((d && d.error) || "生成只读分享失败");
      var url = buildShareUrl(d.token);
      try {
        if(typeof navigator !== "undefined" && navigator.clipboard && navigator.clipboard.writeText){
          navigator.clipboard.writeText(url).catch(function(){});
        }
      } catch(e){}
      showTeacherReportView(rv.report, "只读分享链接已生成（7 天内有效，持链接者只读查看，不能进入课堂或修改数据）", url);
      toast("只读分享链接已生成，已尝试复制到剪贴板");
    }).catch(function(err){ toast((err && err.message) || "生成只读分享失败", "warn"); });
  }
  function showSharedReport(d){
    var rep = d.report || {};
    if(d.endedAt) rep.endedAt = d.endedAt;
    state.reportView = {report: rep, kind: "teacher", reportId: "", shared: true};
    var banner = '<div class="cf-share-banner"><b>只读分享</b> · 课堂 ' + esc(rep.room || d.room || "") +
      ' · 生成于 ' + esc(fmtTime(d.createdAt)) + ' · 有效期至 ' + esc(fmtTime(d.expiresAt)) +
      (d.endedAt ? ' · 课堂结束于 ' + esc(fmtTime(d.endedAt)) : '') +
      '<br>这是冻结的只读快照：不能进入课堂页面，也不能修改任何数据。</div>';
    openModal("课堂报告 · 只读分享", banner + renderTeacherReport(rep),
      '<button type="button" class="cf-btn" data-cf-modal="exportReport">导出 CSV</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="close">关闭</button>');
  }
  function openSharedFromUrl(){
    var m = /[?&]rshare=([^&]+)/.exec((typeof location !== "undefined" && location.search) || "");
    if(!m) return;
    var token = decodeURIComponent(m[1]);
    if(!cloud() || typeof cloud().fetchSharedReport !== "function") return;
    cloud().fetchSharedReport(token).then(function(d){
      if(!d || !d.ok || !d.report) throw new Error((d && d.error) || "只读分享链接不存在或已过期");
      showSharedReport(d);
    }).catch(function(err){ toast((err && err.message) || "只读分享链接不存在或已过期", "warn"); });
  }
  /* ---------------- 课堂参与画像（教师端报告内，按四维评分标注沉默学生） ---------------- */
  function renderParticipation(r){
    var p = r && r.participation;
    if(!p) return "";
    var html = '<h4 class="cf-h4">课堂参与画像（教师可见）</h4>' +
      '<p class="cf-sub">参与度口径：' + esc(p.formula || "") + '；画像分档：活跃 ≥60 / 一般 30–59 / 待关注 &lt;30。</p>' +
      '<div class="cf-rpt-cards">' +
        [["活跃", p.activeCount, "ok"], ["一般", p.normalCount, ""], ["待关注", p.quietCount, "warn"], ["沉默（未作答且未发弹幕）", p.silentCount, "danger"]].map(function(c){
          return '<div class="cf-rpt-card cf-prof-card ' + c[2] + '"><small>' + esc(c[0]) + '</small><b>' + esc(c[1] == null ? 0 : c[1]) + '</b></div>';
        }).join("") + '</div>';
    if(p.silentCount){
      html += '<div class="cf-silent-box"><b>沉默学生（' + p.silentCount + ' 人，建议点名提问或单独跟进）</b><div class="cf-silent-list">' +
        (p.silentNames || []).map(function(n){ return '<span class="cf-chip">' + esc(n) + '</span>'; }).join("") + '</div></div>';
    } else {
      html += '<p class="cf-sub">本节课没有「既未作答也未发弹幕」的学生。</p>';
    }
    if(p.top && p.top.length){
      html += '<div class="cf-rpt-table-wrap"><table class="cf-rpt-table"><thead><tr><th>参与排名</th><th>姓名</th><th>参与度</th><th>画像</th><th>考勤</th><th>作答</th><th>正确率</th><th>弹幕</th></tr></thead><tbody>' +
        p.top.map(function(x, i){
          return '<tr><td>' + (i + 1) + '</td><td><b>' + esc(x.name) + '</b></td><td><b>' + x.score + '</b></td>' +
            '<td><span class="cf-lv ' + (x.level === "活跃" ? "active" : x.level === "一般" ? "normal" : "quiet") + '">' + esc(x.level) + '</span></td>' +
            '<td>' + esc(x.attendance || "") + '</td><td>' + x.answered + '</td><td>' + pctText(x.accuracy) + '</td><td>' + x.danmaku + '</td></tr>';
        }).join("") + '</tbody></table></div>';
    }
    return html;
  }
  function renderTeacherReport(r){
    var html = '<div class="cf-rpt-meta">课堂 <b>' + esc(r.room || "") + '</b> · 生成时间 ' + esc(fmtTime(r.generatedAt)) +
      (r.endedAt ? ' · 结束时间 ' + esc(fmtTime(r.endedAt)) : ' · <span class="cf-rpt-live">课堂进行中（实时统计）</span>') + '</div>';
    html += '<h4 class="cf-h4">课堂总览</h4>' + reportSummaryCards(r);
    html += '<h4 class="cf-h4">每题正确率与作答明细</h4>';
    if(!r.questions || !r.questions.length){
      html += '<div class="cf-empty">本节课尚未发布题目</div>';
    } else {
      html += '<div class="cf-rpt-table-wrap"><table class="cf-rpt-table"><thead><tr><th>#</th><th>题型</th><th>题干</th><th>作答</th><th>答对</th><th>正确率</th><th>选项分布</th><th>答错学生</th><th>未作答学生</th></tr></thead><tbody>' +
        r.questions.map(function(q){
          var dist = (q.distribution || []).map(function(d){
            return esc(d.label) + " " + d.count + " 人" + (d.ratio == null ? "" : "（" + d.ratio + "%）");
          }).join(" · ") || "主观题";
          return '<tr><td>' + q.id + '</td><td>' + reportTypeName(q.type) + '</td><td class="cf-rpt-stem">' + esc(q.stem) + '</td>' +
            '<td>' + q.answered + '</td><td>' + (q.type === "subjective" ? "—" : q.correct) + '</td><td><b>' + (q.type === "subjective" ? "—" : pctText(q.accuracy)) + '</b></td>' +
            '<td class="cf-rpt-dist">' + dist + '</td>' +
            '<td>' + ((q.wrongNames && q.wrongNames.length) ? esc(q.wrongNames.join("、")) : "—") + '</td>' +
            '<td>' + ((q.unansweredNames && q.unansweredNames.length) ? esc(q.unansweredNames.join("、")) : "—（全员作答）") + '</td></tr>';
        }).join("") + '</tbody></table></div>';
    }
    html += '<h4 class="cf-h4">学生个人统计</h4>';
    var scoreOf = {};
    ((r.participation && r.participation.students) || []).forEach(function(p){ scoreOf[p.name] = p; });
    html += (r.students && r.students.length)
      ? '<div class="cf-rpt-table-wrap"><table class="cf-rpt-table"><thead><tr><th>姓名</th><th>学号</th><th>考勤</th><th>作答数</th><th>客观作答</th><th>答对</th><th>正确率</th><th>主观题</th><th>弹幕</th><th>参与度</th><th>画像</th></tr></thead><tbody>' +
        r.students.map(function(st){
          var pf = scoreOf[st.name];
          return '<tr><td><b>' + esc(st.name) + '</b></td><td>' + esc(st.studentNo || "—") + '</td><td>' + esc(st.attendance) + '</td>' +
            '<td>' + st.answered + '</td><td>' + st.objectiveAnswered + '</td><td>' + st.correct + '</td><td><b>' + pctText(st.accuracy) + '</b></td>' +
            '<td>' + st.subjective + '</td><td>' + st.danmaku + '</td>' +
            '<td>' + (pf ? '<b>' + pf.score + '</b>' : "—") + '</td>' +
            '<td>' + (pf ? '<span class="cf-lv ' + (pf.level === "活跃" ? "active" : pf.level === "一般" ? "normal" : "quiet") + '">' + esc(pf.level) + '</span>' : "—") + '</td></tr>';
        }).join("") + '</tbody></table></div>'
      : '<div class="cf-empty">暂无学生数据</div>';
    html += renderParticipation(r);
    html += '<h4 class="cf-h4">弹幕统计</h4><p class="cf-sub">共 ' + ((r.danmaku && r.danmaku.total) || 0) + ' 条弹幕，' +
      ((r.danmaku && r.danmaku.participants) || 0) + ' 人参与，当前可见 ' + ((r.danmaku && r.danmaku.visible) || 0) + ' 条。</p>';
    return html;
  }
  function renderStudentReport(r){
    var s = r.summary || {}, me = r.me || {};
    var html = '<div class="cf-rpt-meta">课堂 <b>' + esc(r.room || "") + '</b> · 报告生成 ' + esc(fmtTime(r.generatedAt)) +
      (r.endedAt ? ' · 结束时间 ' + esc(fmtTime(r.endedAt)) : '') + '</div>';
    html += '<div class="cf-rpt-me">' +
      '<div><small>我的作答</small><b>' + (me.answered || 0) + '</b></div>' +
      '<div><small>客观题作答</small><b>' + (me.objectiveAnswered || 0) + '</b></div>' +
      '<div><small>答对</small><b>' + (me.correct || 0) + '</b></div>' +
      '<div><small>我的正确率</small><b>' + pctText(me.accuracy) + '</b></div>' +
      '<div><small>我的弹幕</small><b>' + (me.danmaku || 0) + '</b></div>' +
      '<div><small>我的考勤</small><b>' + esc(me.attendance || "未签到") + '</b></div></div>';
    html += '<h4 class="cf-h4">班级总览</h4><div class="cf-rpt-cards">' +
      [["班级总正确率", pctText(s.overallAccuracy)], ["题目平均正确率", pctText(s.avgQuestionAccuracy)], ["题目总数", s.totalQuestions], ["作答人数", s.participantsAnswered], ["签到人数", s.attendanceIn], ["弹幕总数", s.totalDanmaku]].map(function(c){
        return '<div class="cf-rpt-card"><small>' + esc(c[0]) + '</small><b>' + esc(c[1] == null ? "—" : c[1]) + '</b></div>';
      }).join("") + '</div>';
    html += '<h4 class="cf-h4">每题正确率与我的作答</h4>';
    html += (r.questions && r.questions.length) ? r.questions.map(function(q){
      var dist = (q.distribution || []).map(function(d){ return esc(d.label) + " " + d.count + " 人" + (d.ratio == null ? "" : "（" + d.ratio + "%）"); }).join(" · ");
      var my = q.myAnswer;
      var myText = my
        ? (my.text ? esc(my.text) : esc(my.choiceLabel || "—")) + (q.type === "subjective" ? "" : (my.correct ? ' <span class="cf-rpt-right">✓ 正确</span>' : ' <span class="cf-rpt-wrong">✗ 错误</span>'))
        : '<span class="cf-rpt-none">未作答</span>';
      return '<div class="cf-rpt-q"><div class="cf-rpt-q-head"><b>#' + q.id + ' ' + esc(q.stem) + '</b><span class="cf-rpt-badge">' + reportTypeName(q.type) + '</span></div>' +
        '<div class="cf-rpt-q-line">全班作答 ' + q.answered + ' 人' + (q.type === "subjective" ? "" : ' · 正确率 <b>' + pctText(q.accuracy) + '</b>' + (q.answerLabel ? ' · 正确答案：' + esc(q.answerLabel) : '')) + '</div>' +
        (dist ? '<div class="cf-rpt-q-line">分布：' + dist + '</div>' : '') +
        '<div class="cf-rpt-q-line">我的作答：' + myText + '</div>' +
        (q.explanation ? '<div class="cf-rpt-q-line">解析：' + esc(q.explanation) + '</div>' : '') + '</div>';
    }).join("") : '<div class="cf-empty">本节课尚未发布题目</div>';
    return html;
  }
  function refreshReportBox(){
    var box = byId("cfReportBox");
    if(!box || !cloud() || typeof cloud().fetchReport !== "function") return;
    var id = liveIdentity();
    var room = (id && id.room) || (cloud().config && cloud().config.defaultRoom) || "ISAD-2026";
    cloud().fetchReport(room).then(function(d){
      var box2 = byId("cfReportBox");
      if(!box2) return;
      if(!d || !d.report){ box2.innerHTML = '<div class="cf-empty">暂无报告数据</div>'; return; }
      var s = d.report.summary || {};
      box2.innerHTML =
        '<div class="cf-rpt-status">' + (d.ended
          ? '<span class="cf-rpt-ended">课堂已结束 · ' + esc(fmtTime(d.endedAt)) + '</span>'
          : '<span class="cf-rpt-live">课堂进行中（可实时查看，结束后固化为课堂报告）</span>') +
        ' · 总正确率 <b>' + pctText(s.overallAccuracy) + '</b> · 题目平均正确率 <b>' + pctText(s.avgQuestionAccuracy) + '</b> · 作答 ' + (s.participantsAnswered || 0) + ' 人</div>' +
        '<div class="cf-rpt-actions">' +
          '<button type="button" class="cf-btn" data-cf-modal="viewReport">查看详细报告</button>' +
          (d.ended
            ? '<button type="button" class="cf-btn ghost" data-cf-modal="reopenClass">重新开放课堂</button>'
            : '<button type="button" class="cf-btn ghost" data-cf-modal="endClass">结束课堂并生成报告</button>') +
        '</div>';
    }).catch(function(){});
  }
  function refreshStudentReportBox(){
    var box = byId("cfReportBox");
    if(!box || !cloud() || typeof cloud().fetchReport !== "function") return;
    var id = liveIdentity();
    if(!id) return;
    cloud().fetchReport(id.room, id.nickname).then(function(d){
      var box2 = byId("cfReportBox");
      if(!box2) return;
      box2.innerHTML = '<div class="cf-rpt-status">' + (d && d.ended
        ? '<span class="cf-rpt-ended">课堂已结束 · ' + esc(fmtTime(d.endedAt)) + '</span> · 可查看本节课课堂报告与个人正确率'
        : '<span class="cf-rpt-live">课堂进行中 · 教师结束课堂后生成课堂报告</span>') + '</div>' +
        '<div class="cf-rpt-actions"><button type="button" class="cf-btn ghost" data-cf-modal="viewReport">查看课堂报告</button></div>';
    }).catch(function(){});
  }
  function openReportModal(){
    var id = liveIdentity();
    if(!id || !cloud() || typeof cloud().fetchReport !== "function"){ toast("当前模式不支持课堂报告", "warn"); return; }
    var room = id.room || cloud().config.defaultRoom;
    cloud().fetchReport(room, id.role === "student" ? id.nickname : "").then(function(d){
      if(id.role === "student"){
        if(!d || !d.ended || !d.report){
          openModal("课堂报告", '<div class="cf-empty">教师尚未结束课堂，结束后即可查看本节课的课堂报告。</div>',
            '<button type="button" class="cf-btn ghost" data-cf-modal="close">关闭</button>');
          return;
        }
        var sr = d.report; if(d.endedAt) sr.endedAt = d.endedAt;
        state.reportView = {report: sr, kind: "student", reportId: ""};
        openModal("课堂报告 · 学生端", renderStudentReport(sr),
          '<button type="button" class="cf-btn" data-cf-modal="exportReport">导出我的报告 CSV</button>' +
          '<button type="button" class="cf-btn ghost" data-cf-modal="close">关闭</button>');
        return;
      }
      if(!d || !d.report){ toast("暂无报告数据", "warn"); return; }
      var tr = d.report; if(d.endedAt) tr.endedAt = d.endedAt;
      state.reportView = {report: tr, kind: "teacher", reportId: ""};
      showTeacherReportView(tr);
    }).catch(function(err){ toast((err && err.message) || "读取报告失败", "warn"); });
  }
  /* 首页「查看上节课报告」：结束课堂后回到首页，教师仍可打开刚结束那节课的详细报告并导出/只读分享 */
  function openLastReport(){
    var C = cloud();
    if(!C || typeof C.fetchLastReport !== "function"){ toast("当前模式暂不支持查看上节课报告", "warn"); return; }
    var info = null;
    try { info = (typeof C.getLastReportInfo === "function") ? C.getLastReportInfo() : null; } catch(e){ info = null; }
    if(!info){ toast("暂无上节课课堂报告：结束课堂后会自动生成", "warn"); return; }
    C.fetchLastReport().then(function(d){
      if(!d || d.ok === false || !d.report){ toast((d && d.error) || "暂无上节课报告", "warn"); return; }
      var tr = d.report;
      if(d.endedAt) tr.endedAt = d.endedAt;
      state.reportView = {report: tr, kind: "teacher", reportId: (d.id || info.reportId || "")};
      showTeacherReportView(tr, "上节课的课堂报告（已结束）；可导出 CSV 或生成只读分享链接，持链接者只读查看、不能进入课堂。", "");
    }).catch(function(err){ toast((err && err.message) || "读取上节课报告失败", "warn"); });
  }
  /* ---------------- 往期课堂报告（非开课时间学生可回看，但不能进入上课页面） ---------------- */
  function pastDefaultRoom(){
    var el = byId("sRoom");
    if(el && trim(el.value)) return trim(el.value);
    var id = liveIdentity();
    if(id && id.room) return id.room;
    return (cloud() && cloud().config && cloud().config.defaultRoom) || "ISAD-2026";
  }
  function pastDefaultName(){
    var el = byId("sName");
    if(el && trim(el.value)) return trim(el.value);
    var id = liveIdentity();
    return (id && id.nickname) || "";
  }
  function renderPastReportList(room, reports, name){
    if(!reports || !reports.length){
      return '<div class="cf-empty">课堂 ' + esc(room) + ' 暂无往期课堂报告。教师结束课堂后，本节报告会归档到这里供回看。</div>';
    }
    return renderTrendBlock(room, reports, name) + '<div class="cf-past-list">' + reports.map(function(rp){
      var s = rp.summary || {};
      return '<div class="cf-past-item">' +
        '<div class="cf-past-main"><b>课堂 ' + esc(rp.room || room) + '</b>' +
        '<span class="cf-past-time">结束时间 ' + esc(fmtTime(rp.endedAt)) + '</span>' +
        '<small>题目 ' + (s.totalQuestions || 0) + ' 道 · 作答 ' + (s.participantsAnswered || 0) + ' 人 · 总正确率 ' + pctText(s.overallAccuracy) +
        (rp.mine && rp.mine.accuracy != null ? ' · 我的正确率 ' + pctText(rp.mine.accuracy) : '') +
        ' · 签到 ' + (s.attendanceIn || 0) + ' 人 · 弹幕 ' + (s.totalDanmaku || 0) + ' 条</small></div>' +
        '<button type="button" class="cf-btn ghost" data-cf-modal="pastView" data-rpt-id="' + esc(rp.id) + '">查看报告</button>' +
      '</div>';
    }).join("") + '</div>';
  }
  function loadPastReports(){
    var roomEl = byId("cfPastRoom"), nameEl = byId("cfPastName");
    var room = (roomEl && trim(roomEl.value)) || pastDefaultRoom();
    var name = nameEl ? trim(nameEl.value) : "";
    state.pastRoom = room;
    state.pastName = name;
    var listBox = byId("cfPastList");
    if(!cloud() || typeof cloud().listPastReports !== "function"){
      if(listBox) listBox.innerHTML = '<div class="cf-empty">当前模式不支持查看往期课堂报告</div>';
      return;
    }
    if(listBox) listBox.innerHTML = '<div class="cf-empty">正在读取往期课堂报告…</div>';
    cloud().listPastReports(room, name).then(function(list){
      var box = byId("cfPastList");
      if(box) box.innerHTML = renderPastReportList(room, list || [], name);
    }).catch(function(err){
      var box = byId("cfPastList");
      if(box) box.innerHTML = '<div class="cf-empty">' + esc((err && err.message) || "读取往期报告失败") + '</div>';
    });
  }
  function openPastReports(roomInit, nameInit, autoQuery){
    if(!cloud() || typeof cloud().listPastReports !== "function" || typeof cloud().fetchPastReport !== "function"){
      toast("当前模式不支持查看往期课堂报告", "warn");
      return;
    }
    var room = roomInit || pastDefaultRoom();
    var name = (nameInit != null) ? nameInit : pastDefaultName();
    state.pastRoom = room;
    state.pastName = name;
    var body =
      '<p class="cf-sub">非开课时间也可以回看<b>已结束课堂</b>的报告：上方折线对比<b>班级正确率趋势</b>（填写姓名后叠加「我的正确率」趋势）；列表只显示班级汇总，打开后仅显示班级正确率与<b>本人</b>作答，不显示其他同学姓名与答卷。往期报告回看不等同于进入课堂，上课仍需教师在课堂时间内开放。</p>' +
      '<div class="cf-past-query">' +
        '<label class="cf-field"><span>课堂号</span><input id="cfPastRoom" type="text" maxlength="24" value="' + esc(room) + '" placeholder="ISAD-2026"></label>' +
        '<label class="cf-field"><span>姓名 / 昵称（用于匹配本人作答）</span><input id="cfPastName" type="text" maxlength="40" value="' + esc(name) + '" placeholder="留空则只看班级汇总"></label>' +
        '<button type="button" class="cf-btn" data-cf-modal="pastQuery">查询往期报告</button>' +
      '</div>' +
      '<div id="cfPastList" class="cf-past-list"><div class="cf-empty">点击「查询往期报告」查看已归档的课堂报告</div></div>';
    openModal("往期课堂报告", body, '<button type="button" class="cf-btn ghost" data-cf-modal="close">关闭</button>');
    if(autoQuery) loadPastReports();
  }
  function viewPastReport(rptId){
    if(!rptId || !cloud() || typeof cloud().fetchPastReport !== "function"){ toast("往期报告不可用", "warn"); return; }
    var roomEl = byId("cfPastRoom"), nameEl = byId("cfPastName");
    var room = state.pastRoom || (roomEl && trim(roomEl.value)) || pastDefaultRoom();
    var name = state.pastName != null ? state.pastName : ((nameEl && trim(nameEl.value)) || "");
    cloud().fetchPastReport(rptId, name, room).then(function(d){
      if(!d || d.ok === false || !d.report){ toast((d && d.error) || "往期报告不存在或已过期", "warn"); return; }
      var sr = d.report;
      if(d.endedAt) sr.endedAt = d.endedAt;
      state.reportView = {report: sr, kind: "student", reportId: rptId};
      var top = name ? '' : '<p class="cf-sub">未填写姓名：以下仅显示班级汇总，「我的作答」为未匹配状态；返回后填写姓名再查看即可匹配本人作答。</p>';
      openModal("往期课堂报告 · 学生回看", top + renderStudentReport(sr) +
        '<p class="cf-sub">仅本人作答投影，不含其他同学姓名；完整明细仅教师在教师端可查看。</p>',
        '<button type="button" class="cf-btn" data-cf-modal="exportReport">导出我的报告 CSV</button>' +
        '<button type="button" class="cf-btn ghost" data-cf-modal="pastBack">返回报告列表</button>' +
        '<button type="button" class="cf-btn ghost" data-cf-modal="close">关闭</button>');
    }).catch(function(err){ toast((err && err.message) || "读取往期报告失败", "warn"); });
  }
  function openLivePanel(){
    var id = liveIdentity();
    if(!id) return openLiveEntry();
    if(id.role === "teacher") openTeacherPanel(id);
    else openStudentPanel(id);
  }
  function openTeacherPanel(id){
    var body =
      '<div class="cf-live-head"><span class="cf-badge teacher">教师端</span> 课堂 ' + esc(id.room || cloud().config.defaultRoom) + ' · ' + esc(id.nickname) +
      ' <button type="button" class="cf-btn ghost" data-cf-modal="import">名单</button>' +
      ' <button type="button" class="cf-btn ghost" data-cf-modal="roster">考勤</button>' +
      ' <button type="button" class="cf-btn ghost" data-cf-modal="resetCode">重设码</button>' +
      ' <button type="button" class="cf-btn ghost" data-cf-modal="liveSwitch">切换身份</button></div>' +
      '<h4 class="cf-h4">发布随堂题</h4>' +
      '<div class="cf-qtypes" id="cfQTypes">' +
        '<button type="button" class="cf-qtype" data-qtype="choice">选择题<small>五行选项可不全填</small></button>' +
        '<button type="button" class="cf-qtype" data-qtype="judge">判断题<small>正确 / 错误</small></button>' +
        '<button type="button" class="cf-qtype" data-qtype="subjective">主观题<small>学生文字作答</small></button>' +
      '</div>' +
      '<div class="cf-qform" id="cfQFormChoice" hidden>' +
        '<label class="cf-field"><span>题干</span><textarea id="cfQStem" rows="2" maxlength="500" placeholder="输入选择题题干"></textarea></label>' +
        '<div class="cf-qopts" id="cfQOpts">' +
          [0, 1, 2, 3, 4].map(function(i){
            return '<label class="cf-qopt-row"><span>' + "ABCDE"[i] + '</span><input type="text" id="cfQOpt' + i + '" maxlength="120" placeholder="选项 ' + "ABCDE"[i] + '（可不填）"></label>';
          }).join("") +
        '</div>' +
        '<label class="cf-field"><span>正确答案（仅列出已填选项）</span><select id="cfQAnswer"><option value="0">A</option><option value="1">B</option></select></label>' +
        '<button type="button" class="cf-btn" data-cf-modal="livePublish">发布选择题</button>' +
      '</div>' +
      '<div class="cf-qform" id="cfQFormJudge" hidden>' +
        '<label class="cf-field"><span>题干</span><textarea id="cfQStemJudge" rows="2" maxlength="500" placeholder="输入判断题题干"></textarea></label>' +
        '<label class="cf-field"><span>正确答案</span><select id="cfQAnswerJudge"><option value="0">正确</option><option value="1">错误</option></select></label>' +
        '<button type="button" class="cf-btn" data-cf-modal="livePublish">发布判断题</button>' +
      '</div>' +
      '<div class="cf-qform" id="cfQFormSubjective" hidden>' +
        '<label class="cf-field"><span>题干</span><textarea id="cfQStemSubj" rows="3" maxlength="500" placeholder="输入主观题题干"></textarea></label>' +
        '<label class="cf-field"><span>参考答案（选填，仅教师可见）</span><textarea id="cfQRef" rows="2" maxlength="500" placeholder="可留空"></textarea></label>' +
        '<button type="button" class="cf-btn" data-cf-modal="livePublish">发布主观题</button>' +
      '</div>' +
      '<h4 class="cf-h4">签到 / 签退时段（教师发布）</h4>' +
      '<div id="cfAttWinBox" class="cf-win-box"><div class="cf-empty">加载中…</div></div>' +
      '<h4 class="cf-h4">考勤标注（一键）</h4><div id="cfQuickMark" class="cf-qm"></div>' +
      '<h4 class="cf-h4">签到 / 签退名单</h4><div id="cfAttendanceBox" class="cf-att-box"><div class="cf-empty">加载中…</div></div>' +
      '<h4 class="cf-h4">课堂报告 <small class="cf-h-sub">每节课答题正确率统计 · 结束后生成报告</small></h4><div id="cfReportBox" class="cf-rpt-box"><div class="cf-empty">加载中…</div></div>' +
      '<h4 class="cf-h4">弹幕管理</h4><div id="cfLiveDmList" class="cf-live-list"><div class="cf-empty">加载中…</div></div>' +
      '<h4 class="cf-h4">已发布题目</h4><div id="cfLiveQuestionList" class="cf-live-list"><div class="cf-empty">加载中…</div></div>';
    openLivePage("课堂互动 · 教师端", body, "teacher", "课堂 " + (id.room || cloud().config.defaultRoom) + " · " + id.nickname);
    setQuestionType(state.qType || "choice");
    refreshTeacherList();
    refreshAttendancePanel();
    renderQuickMark();
    fetchAndRenderAttWindow();
    refreshReportBox();
    /* 教师端内容在课堂主页面 #cfLivePageBody 内（不是已关闭的弹窗）：委托必须绑到这个容器；
       用 onclick 赋值而非 addEventListener，重开面板时覆盖而不是叠加监听 */
    var liveBody = byId("cfLivePageBody");
    var optBox = byId("cfQOpts");
    if(optBox) optBox.addEventListener("input", updateChoiceAnswer);
    if(liveBody) liveBody.onclick = function(e){
      var t = e.target;
      if(!t || !t.closest) return;
      /* 用 closest 向上找：点到按钮里的 <small> 文案同样能切换题型 */
      var qt = t.closest("[data-qtype]");
      if(qt && liveBody.contains(qt)){
        setQuestionType(qt.getAttribute("data-qtype"));
        return;
      }
      var hd = t.closest("[data-hide]");
      if(hd && liveBody.contains(hd)){
        cloud().hideDanmaku(hd.getAttribute("data-hide")).then(function(){ toast("已隐藏该弹幕"); refreshTeacherList(); }).catch(function(err){ toast(err.message, "warn"); });
        return;
      }
      var wd = t.closest("[data-withdraw]");
      if(wd && liveBody.contains(wd)){
        cloud().withdrawQuestion(wd.getAttribute("data-withdraw")).then(function(){ toast("题目已撤回"); refreshTeacherList(); }).catch(function(err){ toast(err.message, "warn"); });
        return;
      }
      var st = t.closest("[data-stats]");
      if(st && liveBody.contains(st)) showStats(st.getAttribute("data-stats"));
    };
  }
  function showStats(qid){
    Promise.all([cloud().fetchQuestions(0), cloud().fetchAnswers(qid)]).then(function(res){
      var qs = res[0], rows = res[1];
      var q = qs.filter(function(x){ return String(x.id) === String(qid); })[0] || {};
      var type = q.type || "choice";
      var opts = parseOptions(q.options);
      var total = rows.length;
      var body = '<p class="cf-sub">题目 #' + esc(qid) + " · 共 " + total + " 份作答</p>";
      if(type === "subjective"){
        body += '<div class="cf-live-list">' + (rows.length ? rows.slice().reverse().map(function(r){
          return '<div class="cf-dm-row"><span class="cf-dm-nick">' + esc(r.display_name) + '</span><span class="cf-dm-text">' + esc(r.text || "（空）") + "</span></div>";
        }).join("") : '<div class="cf-empty">暂无作答</div>') + "</div>";
      } else {
        var labels = type === "judge" ? ["正确", "错误"] : opts.map(function(o, i){ return "ABCDE"[i]; });
        var counts = labels.map(function(){ return 0; });
        rows.forEach(function(r){ if(r.choice >= 0 && r.choice < counts.length) counts[r.choice]++; });
        body += '<div class="cf-stats">' + labels.map(function(k, i){
          return '<span class="cf-stat">' + esc(k) + " <b>" + counts[i] + "</b> 人" + (total ? "（" + Math.round(counts[i] * 100 / total) + "%）" : "") + "</span>";
        }).join("") + "</div>" +
        '<div class="cf-live-list">' + rows.slice(-20).map(function(r){
          var label = labels[r.choice] || "?";
          return '<div class="cf-dm-row"><span class="cf-dm-nick">' + esc(r.display_name) + '</span><span class="cf-dm-text">' + esc(label) + "</span></div>";
        }).join("") + "</div>";
      }
      openModal("答题统计", body, '<button type="button" class="cf-btn ghost" data-cf-modal="liveBack">返回教师端</button>');
    }).catch(function(err){ toast(err.message, "warn"); });
  }
  function openStudentPanel(id){
    var body =
      '<div class="cf-live-head"><span class="cf-badge">学生端</span> 课堂 ' + esc(id.room || cloud().config.defaultRoom) + ' · ' + esc(id.nickname) +
      ' <button type="button" class="cf-btn ghost" data-cf-modal="liveSwitch">切换身份</button></div>' +
      '<div class="cf-att-bar"><span id="cfAttStatus">未签到</span>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="checkIn">签到</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="checkOut">签退</button></div>' +
      '<p class="cf-sub" id="cfAttWinHint">正在读取教师发布的签到/签退时段…</p>' +
      '<label class="cf-field"><span>发送弹幕到教师端</span><input id="cfLiveDmText" type="text" maxlength="200" placeholder="输入弹幕，回车发送"></label>' +
      '<button type="button" class="cf-btn" data-cf-modal="liveSend">发送弹幕</button>' +
      '<h4 class="cf-h4">课堂报告 <small class="cf-h-sub">教师结束课堂后可查看班级正确率与我的表现</small></h4><div id="cfReportBox" class="cf-rpt-box"><div class="cf-empty">加载中…</div></div>' +
      '<h4 class="cf-h4">当前题目</h4><div id="cfLiveQuestion" class="cf-q-card"><div class="cf-empty">等待教师发布题目…</div></div>' +
      '<h4 class="cf-h4">我的答题记录 <small class="cf-h-sub">退出重进自动恢复</small></h4><div id="cfLiveMyAnswers" class="cf-my-list"><div class="cf-empty">还没有作答记录</div></div>' +
      '<h4 class="cf-h4">我的弹幕 <small class="cf-h-sub">退出重进自动恢复</small></h4><div id="cfLiveMyDanmaku" class="cf-my-list"><div class="cf-empty">还没有发过弹幕</div></div>';
    openLivePage("课堂互动 · 学生端", body, "student", "课堂 " + (id.room || cloud().config.defaultRoom) + " · " + id.nickname);
    refreshStudentAtt();
    fetchAttWindowForStudent();
    refreshStudentReportBox();
    renderStudentHistory();
    refreshStudentHistoryFromServer();
    state.live.currentQ = 0;
    if(state.live.ended){ applyStudentEndedUI(true); }
    else if(state.live.lastQuestion) showIncomingQuestion(state.live.lastQuestion);
    var f = byId("cfLiveDmText");
    f.addEventListener("keydown", function(e){ if(e.key === "Enter"){ e.preventDefault(); sendLive(); } });
  }

  /* ---------------- 学生个人历史（本地 + 服务端恢复） ---------------- */
  var HISTORY_KEY = "isad_classflow_student_history_v1";
  function historyKey(){
    var id = liveIdentity();
    return id ? (id.room || cloud().config.defaultRoom) + "::" + (id.nickname || "") : "";
  }
  function loadAllHistory(){
    try { return JSON.parse(localStorage.getItem(HISTORY_KEY) || "{}") || {}; } catch(e){ return {}; }
  }
  function myHistory(){
    var k = historyKey();
    var all = loadAllHistory();
    if(!all[k]) all[k] = {answers: {}, danmaku: []};
    if(!all[k].answers) all[k].answers = {};
    if(!all[k].danmaku) all[k].danmaku = [];
    return all[k];
  }
  function saveMyHistory(h){
    var k = historyKey(); if(!k) return;
    var all = loadAllHistory();
    all[k] = h;
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(all)); } catch(e){}
  }
  function rememberAnswer(qid, choice, text){
    var h = myHistory();
    h.answers[String(qid)] = {choice: parseInt(choice, 10), text: text || "", time: new Date().toISOString()};
    saveMyHistory(h);
    renderStudentHistory();
  }
  function rememberDanmaku(text){
    var h = myHistory();
    h.danmaku.unshift({text: text, time: new Date().toISOString()});
    h.danmaku = h.danmaku.slice(0, 30);
    saveMyHistory(h);
    renderStudentHistory();
  }
  function renderStudentHistory(){
    var listEl = byId("cfLiveMyAnswers"), dmEl = byId("cfLiveMyDanmaku");
    if(!listEl && !dmEl) return;
    var h = myHistory();
    if(listEl){
      var qs = state.live.qMap || {};
      var ids = Object.keys(h.answers).sort(function(a, b){ return Number(b) - Number(a); });
      listEl.innerHTML = ids.length ? ids.map(function(qid){
        var a = h.answers[qid];
        var q = qs[qid];
        var stem = q ? esc(String(q.stem || "").slice(0, 40)) : ("题目 #" + qid);
        var ans = (a.text && a.text.trim()) ? esc(a.text.trim()) : (a.choice >= 0 && q && q.options ? esc(("ABCDE"[a.choice] || "") + ". " + (parseOptions(q.options)[a.choice] || "")) : (a.choice >= 0 ? "选项 " + "ABCDE"[a.choice] : "—"));
        return '<div class="cf-my-item"><b>#' + esc(qid) + " " + stem + '</b><span>我的答案：' + ans + '</span><small>' + esc(fmtTime(a.time)) + "</small></div>";
      }).join("") : '<div class="cf-empty">还没有作答记录</div>';
    }
    if(dmEl){
      var dms = h.danmaku || [];
      dmEl.innerHTML = dms.length ? dms.slice(0, 10).map(function(d){
        return '<div class="cf-my-item"><span>' + esc(d.text) + "</span><small>" + esc(fmtTime(d.time)) + "</small></div>";
      }).join("") : '<div class="cf-empty">还没有发过弹幕</div>';
    }
  }
  function refreshStudentHistoryFromServer(){
    var id = liveIdentity();
    if(!id || id.role !== "student" || !cloud()) return;
    var room = id.room || cloud().config.defaultRoom;
    var tasks = [];
    if(typeof cloud().fetchMyAnswers === "function"){
      tasks.push(cloud().fetchMyAnswers(room, id.nickname).then(function(rows){
        if(!rows || !rows.length) return;
        var h = myHistory();
        rows.forEach(function(r){
          var key = String(r.question_id);
          if(!h.answers[key]) h.answers[key] = {choice: typeof r.choice === "number" ? r.choice : -1, text: r.text || "", time: r.created_at || ""};
        });
        saveMyHistory(h); renderStudentHistory();
        if(state.live.lastQuestion && h.answers[String(state.live.lastQuestion.id)]){
          var qbox = byId("cfLiveQuestion");
          if(qbox && !qbox.querySelector(".cf-q-done")){ state.live.currentQ = 0; showIncomingQuestion(state.live.lastQuestion); }
        }
      }));
    }
    if(typeof cloud().fetchDanmaku === "function"){
      tasks.push(cloud().fetchDanmaku(0, 100).then(function(rows){
        if(!rows || !rows.length) return;
        var h = myHistory();
        rows.filter(function(r){ return r.nickname === id.nickname; }).forEach(function(r){
          if(!h.danmaku.some(function(x){ return x.text === r.content; })) h.danmaku.push({text: r.content, time: r.created_at || ""});
        });
        saveMyHistory(h); renderStudentHistory();
      }));
    }
    Promise.all(tasks).catch(function(){});
  }
  function sendLive(){
    if(state.live.ended){ toast("当前不在课堂时间内，暂不能发送弹幕", "warn"); return; }
    var f = byId("cfLiveDmText");
    if(!f || !f.value.trim()){ toast("请输入弹幕内容", "warn"); return; }
    var text = f.value.trim();
    var me = liveIdentity();
    cloud().sendDanmaku(text).then(function(res){
      f.value = "";
      var row = Array.isArray(res) ? res[0] : (res && res.row ? res.row : res);
      var dmId = row && typeof row.id === "number" ? row.id : null;
      shoot(text, me && me.nickname, dmId);
      rememberDanmaku(text);
      f.focus();
    }).catch(function(err){ toast(err.message, "warn"); });
  }
  function showIncomingQuestion(q){
    var box = byId("cfLiveQuestion");
    if(!box) return;
    var saved = myHistory().answers[String(q.id)] || null;
    if(state.live.currentQ === q.id && !saved) return;
    state.live.currentQ = q.id;
    var type = q.type || "choice";
    var opts = parseOptions(q.options);
    var typeName = type === "judge" ? "判断题" : type === "subjective" ? "主观题" : "选择题";
    var html = '<div class="cf-q-type">' + typeName + '</div><div class="cf-q-stem">#' + q.id + " " + esc(q.stem) + "</div>";
    if(saved){
      html += '<div class="cf-q-done">✓ 已提交' + (type === "subjective" ? "：" + esc(saved.text || "") : "：" + esc((type === "judge" ? (opts[saved.choice] || "") : ("ABCDE"[saved.choice] || "") + ". " + (opts[saved.choice] || "")))) + "</div>";
    } else if(type === "subjective"){
      html += '<textarea id="cfSubjAnswer" class="cf-q-textarea" rows="4" maxlength="1000" placeholder="在这里输入你的答案"></textarea>' +
        '<button type="button" class="cf-btn" data-cf-modal="submitSubjective" data-qid="' + q.id + '">确认提交作答</button>';
    } else {
      html += '<div class="cf-q-opt-hint">先点选答案，再点「确认提交」</div>' +
        opts.map(function(o, i){
          var label = type === "judge" ? o : "ABCDE"[i] + ". " + o;
          return '<button type="button" class="cf-q-opt" data-answer="' + q.id + ":" + i + '">' + esc(label) + "</button>";
        }).join("") +
        '<button type="button" class="cf-btn cf-q-confirm" data-cf-modal="submitChoice" data-qid="' + q.id + '" disabled>确认提交答案</button>';
    }
    box.innerHTML = html;
    box.onclick = function(e){
      var sub = e.target.closest ? e.target.closest("[data-cf-modal='submitSubjective']") : null;
      if(sub){
        var ta = byId("cfSubjAnswer");
        if(!ta || !ta.value.trim()){ toast("请输入作答内容", "warn"); return; }
        var btn = sub; btn.disabled = true;
        var qidS = sub.getAttribute("data-qid"), txt = ta.value.trim();
        cloud().submitAnswer(qidS, -1, txt).then(function(){
          rememberAnswer(qidS, -1, txt);
          btn.textContent = "✓ 已提交"; toast("作答已提交");
        }).catch(function(err){ btn.disabled = false; toast(err.message, "warn"); });
        return;
      }
      var confirmBtn = e.target.closest ? e.target.closest("[data-cf-modal='submitChoice']") : null;
      if(confirmBtn){
        var picked = box.querySelector(".cf-q-opt.picked");
        if(!picked){ toast("请先点选一个答案", "warn"); return; }
        var parts2 = picked.getAttribute("data-answer").split(":");
        confirmBtn.disabled = true;
        cloud().submitAnswer(parts2[0], parts2[1]).then(function(){
          rememberAnswer(parts2[0], parts2[1], "");
          confirmBtn.textContent = "✓ 已提交";
          Array.prototype.forEach.call(box.querySelectorAll(".cf-q-opt"), function(x){ x.disabled = true; });
          toast("已提交答案：" + picked.textContent);
        }).catch(function(err){ confirmBtn.disabled = false; toast(err.message, "warn"); });
        return;
      }
      var b = e.target.closest ? e.target.closest("[data-answer]") : null;
      if(!b || b.disabled) return;
      Array.prototype.forEach.call(box.querySelectorAll(".cf-q-opt"), function(x){ x.classList.remove("picked"); });
      b.classList.add("picked");
      var cb = box.querySelector(".cf-q-confirm");
      if(cb) cb.disabled = false;
    };
  }

  /* ---------------- 弹幕 ---------------- */
  var DM_COLORS = ["cf-dm-pink", "cf-dm-amber", "cf-dm-mint", "cf-dm-sky", "cf-dm-violet", "cf-dm-peach"];
  function colorOf(nick){
    var s = String(nick || ""), h = 0;
    for(var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return DM_COLORS[(h || Math.floor(Math.random() * DM_COLORS.length)) % DM_COLORS.length];
  }
  var dmColorSeq = Math.floor(Math.random() * DM_COLORS.length);
  /* 每条弹幕按消息 id 轮换颜色：同一学生连续发送的弹幕颜色各不相同，且教师端与学生端看到的同一条弹幕颜色一致 */
  function dmColorFor(dmId, nick){
    var n = Number(dmId);
    if(dmId !== null && dmId !== undefined && dmId !== "" && !isNaN(n) && isFinite(n)){
      return DM_COLORS[Math.abs(Math.floor(n)) % DM_COLORS.length];
    }
    dmColorSeq = (dmColorSeq + 1) % DM_COLORS.length;
    return DM_COLORS[dmColorSeq];
  }
  /* 弹幕层只在进入课堂主页面后显示；登录页/首页不显示、不重播旧弹幕 */
  function ensureDanmakuLayer(){
    var layer = byId("cfDanmaku");
    if(!layer){
      layer = document.createElement("div");
      layer.id = "cfDanmaku";
      layer.className = "cf-danmaku";
      layer.setAttribute("aria-hidden", "true");
      layer.hidden = true;
      document.body.appendChild(layer);
    }
    var inLive = !!(document.body && document.body.classList && document.body.classList.contains("cf-live-active"));
    if(!inLive){
      layer.hidden = true;
      if(layer.innerHTML) layer.innerHTML = "";
      return null;
    }
    layer.hidden = false;
    return layer;
  }
  function hideDanmakuLayer(){
    var layer = byId("cfDanmaku");
    if(!layer) return;
    layer.hidden = true;
    if(layer.innerHTML) layer.innerHTML = "";
  }
  function shoot(text, nick, dmId){
    var layer = ensureDanmakuLayer();
    if(!layer || layer.hidden || !text) return;
    if(layer.children && layer.children.length >= 24 && layer.removeChild) layer.removeChild(layer.firstChild);
    var item = document.createElement("span");
    item.className = "cf-danmaku-item " + dmColorFor(dmId, nick);
    item.textContent = text;
    item.style.top = (6 + Math.random() * 76) + "%";
    item.style.animationDuration = (9 + Math.random() * 5) + "s";
    layer.appendChild(item);
    var cleaned = false;
    function clean(){
      if(cleaned) return;
      cleaned = true;
      if(item.parentNode && item.parentNode.removeChild) item.parentNode.removeChild(item);
    }
    item.addEventListener("animationend", clean);
    setTimeout(clean, 16000);
  }
  /* 弹幕为单次飘过：发送一条只飘一次，飘完自动移除，不做循环播放 */
  function toggleDanmaku(btn){
    if(state.danmakuTimer){ clearInterval(state.danmakuTimer); state.danmakuTimer = null; }
    state.danmakuOn = false;
    if(btn){ btn.classList.remove("on"); btn.setAttribute("aria-pressed", "false"); }
    if(!liveIdentity()){
      toast("请先进入教师端或学生端课堂，进入后即可在课堂内查看与发送弹幕", "warn");
      return;
    }
    openLivePanel();
  }
  function openDanmakuInput(){
    var body =
      '<p class="cf-sub">弹幕仅在本机显示，不上传、不共享。输入内容后点击发送。</p>' +
      '<label class="cf-field"><span>弹幕内容</span><input id="cfDanmakuText" type="text" maxlength="60" placeholder="例如：这道题我选 B，对吗？"></label>';
    var foot =
      '<button type="button" class="cf-btn" data-cf-modal="send">发送弹幕</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="stop">关闭弹幕</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="close">关闭面板</button>';
    openModal("课堂弹幕", body, foot);
    var f = byId("cfDanmakuText");
    f.addEventListener("keydown", function(e){
      if(e.key === "Enter"){
        e.preventDefault();
        if(f.value.trim()){ shoot(f.value.trim()); f.value = ""; f.focus(); }
        else toast("请输入弹幕内容", "warn");
      }
    });
  }

  /* ---------------- 练习入口 ---------------- */
  function openPractice(){
    var titles = [
      "信息系统与智能体概述", "规划与可行性", "需求分析", "总体设计与架构",
      "知识库与提示词", "记忆与多模态", "工作流与多智能体", "低代码与 AI 编程", "实施测试与项目管理"
    ];
    var cards = titles.map(function(t, i){
      var n = i + 1 < 10 ? "0" + (i + 1) : String(i + 1);
      return '<a class="cf-practice-card" href="' + baseHref() + 'ch' + n + '.html"><b>第 ' + n + " 章</b>" + esc(t) + "</a>";
    }).join("");
    var body =
      '<p class="cf-sub">九章练习与实验入口均来自教材现有页面，点击即可打开。</p>' +
      '<div class="cf-practice-grid">' + cards +
        '<a class="cf-practice-card" href="' + baseHref() + 'lab-redesign.html"><b>实验体系</b>抗 AI 代做四机制</a>' +
        '<a class="cf-practice-card" href="' + baseHref() + 'project-packs.html"><b>场景项目包</b>三套贯穿式项目</a>' +
        '<a class="cf-practice-card" href="' + baseHref() + '课程实验环境.html"><b>实验环境</b>平台与工具说明</a>' +
      "</div>";
    openModal("练习入口", body, '<button type="button" class="cf-btn ghost" data-cf-modal="close">关闭</button>');
  }

  /* ---------------- 启动 ---------------- */
  document.addEventListener("DOMContentLoaded", function(){
    var local = loadLocal();
    if(local) state.roster = local;
    else loadFromRepo(true).catch(function(){});
    initDock();
    openSharedFromUrl();
    if(cloud() && cloud().getIdentity()){
      cloud().ready().then(startLiveSync).catch(function(){});
    }
  });

  /* 供自动化检查使用 */
  window.ClassFlow = {
    parseText: parseRosterText,
    parseXlsxBuffer: parseXlsxBuffer,
    guessMapping: guessMapping,
    validateRoster: validateRoster,
    rosterJson: rosterJson,
    getRoster: function(){ return state.roster; },
    isTeacher: isTeacher,
    unlockTeacher: unlockTeacher,
    resumeTeacher: resumeTeacher,
    openTeacherGate: requireTeacher,
    openImport: openImport,
    openRoster: openRoster,
    enterAs: enterAs,
    openReportModal: openReportModal,
    openLastReport: openLastReport,
    openPastReports: openPastReports,
    reportCsv: reportCsv,
    renderTeacherReport: renderTeacherReport,
    renderStudentReport: renderStudentReport,
    buildShareUrl: buildShareUrl
  };
})();

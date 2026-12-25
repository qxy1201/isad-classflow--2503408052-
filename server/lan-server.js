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
    seq: {danmaku: 0, questions: 0, answers: 0},
    code: null, usedCodes: [], sessions: [], roster: null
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

  if(p === "/api/hello" && req.method === "GET"){
    send(res, 200, {ok: true, mode: "lan", room: "ISAD-2026", hasCode: !!db.code,
      hasTeacherSession: db.sessions.length > 0, lanIps: lanIps(), port: PORT});
    return;
  }
  if(p === "/api/code" && req.method === "POST"){
    readBody(req).then(function(b){
      var code = trim(b.code);
      if(!code){ send(res, 400, {error: "课堂码不能为空"}); return; }
      /* 首次设定：教师先打开即可设定；已有码或已有教师会话后：必须持教师会话 token 才能重设。
         不信任 remoteAddress=127.0.0.1，避免在线发布经代理转发时把远程请求误判为本机教师。 */
      if(db.code || db.sessions.length > 0){
        var token = trim(b.token || b.teacherToken);
        if(!token || db.sessions.indexOf(token) === -1){
          send(res, 403, {error: "已有教师在线，仅教师端可重设课堂码"}); return;
        }
      }
      db.code = {algo: "sha256", hash: sha256(code)};
      db.usedCodes = [];
      db.sessions = [];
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
      /* 一次性消费：验证成功后立即作废待验证的码，页面不会停留在"输入已用过的码"的死循环 */
      db.code = null;
      var token = crypto.randomBytes(16).toString("hex");
      db.sessions.push(token);
      db.sessions = db.sessions.slice(-20);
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
      .map(function(r){ return {id: r.id, room: r.room, stem: r.stem, options: r.options, published: r.published, created_at: r.created_at}; });
    send(res, 200, list);
    return;
  }
  if(p === "/api/questions" && req.method === "POST"){
    readBody(req).then(function(b){
      var id = identityOf(b);
      if(!requireTeacher(id)){ send(res, 403, {error: "仅教师可发布题目"}); return; }
      var qq = b.q || {}, stem = trim(qq.stem).slice(0, 500);
      if(!stem){ send(res, 400, {error: "题干不能为空"}); return; }
      var row = {
        id: ++db.seq.questions, room: id.room, stem: stem,
        options: JSON.stringify((qq.options || []).map(function(o){ return trim(o).slice(0, 120); }).filter(Boolean)),
        answer_index: parseInt(qq.answer_index, 10) >= 0 ? parseInt(qq.answer_index, 10) : 0,
        explanation: trim(qq.explanation || "").slice(0, 500),
        published: true, updated_at: nowIso(), created_at: nowIso()
      };
      db.questions.push(row);
      persist();
      send(res, 200, [{id: row.id, stem: row.stem, options: row.options, published: true, created_at: row.created_at}]);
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
    var list2 = db.answers.filter(function(r){ return r.room === ar && r.question_id === qid; })
      .sort(function(a, b){ return a.id - b.id; }).slice(0, 500);
    send(res, 200, list2);
    return;
  }
  if(p === "/api/answers" && req.method === "POST"){
    readBody(req).then(function(b){
      var id = identityOf(b);
      if(!id){ send(res, 400, {error: "请先进入课堂"}); return; }
      var questionId = parseInt(b.question_id, 10), choice = parseInt(b.choice, 10);
      if(!questionId || choice < 0){ send(res, 400, {error: "作答无效"}); return; }
      var row = {id: ++db.seq.answers, question_id: questionId, room: id.room, display_name: id.nickname, choice: choice, created_at: nowIso()};
      db.answers.push(row);
      persist();
      send(res, 200, [row]);
    }).catch(function(e){ send(res, 400, {error: e.message}); });
    return;
  }
  if(p === "/api/reset" && req.method === "POST"){
    db = emptyDb();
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

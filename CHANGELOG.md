# CHANGELOG · ClassFlow 迭代变更记录

> 项目编号：R-052　｜　姓名：瞿欣媛　｜　学号：2503408052
> 本文件记录 Week 15（阶段五）对 v1.0 原型的增量改进；Week 14 的规划/需求/设计文档见 `01`~`04`。

---

## [1.13.3-w16] - 2026-12-25 — 修复：教师端事件委托绑错容器、弹幕管理与已发布题目列表被隐藏弹窗拦截

发布前复查「还有没有同类问题」时发现两处比题型卡片更根本的缺陷：教师端早已从弹窗迁到课堂主页面（`#cfLivePageBody`），但 `openTeacherPanel` 仍把点击委托绑在已关闭弹窗的 `.cf-modal-body` 上，`setQuestionType` 也只在旧弹窗内找按钮切 active，`refreshTeacherList` 开头还保留 `if(!state.modal || state.modal.hidden) return;`。结果：教师端题型卡片（判断题/主观题）无点击处理，且「弹幕管理」「已发布题目」两个列表在课堂主页面一直停在"加载中…"、定时刷新也被拦下。

### 改动文件

| 文件 | 改动类型 | 改动原因 |
| --- | --- | --- |
| `05-实施成果/classflow.js` | 修改 | ① `openTeacherPanel` 的点击委托改绑 `byId("cfLivePageBody").onclick`（赋值覆盖，避免重开面板叠加监听），处理 `[data-qtype]/[data-hide]/[data-withdraw]/[data-stats]`；② `setQuestionType` 的 active 查找范围改为 `byId("cfLivePageBody") \|\| state.modal`；③ `refreshTeacherList` 去掉仅对弹窗有效的 `m.hidden` 拦截（容器不存在时 byId 为空安全跳过）。 |
| `05-实施成果/demo/verify-demo.js` | 修改 | 新增两条断言：委托绑在 `#cfLivePageBody` 且用 `liveBody.onclick`、`liveBody.contains`；`refreshTeacherList` 函数体内无 `m.hidden` 且含两个列表容器；断言 147→149。 |
| `04-详细设计.md` / `06-测试报告.md` / `07-部署交付.md` / `08-AI交互过程证明.md` | 修改 | 同步断言数字（149/149）、版本号 [1.13.3-w16]、D8 I-37 与 §5.25。 |

### 验证

- `npm test` → 7/7 组通过（`verify-demo.js` 149/149、`verify-lan.js` 203/203）。

---

## [1.13.2-w16] - 2026-12-25 — 修复：教师端判断题 / 主观题题型卡片点不动

用户反馈「教师端的判断题和主观题好像点不了」。根因：教师端题型切换监听用 `e.target.matches("[data-qtype]")`，点击按钮内部的 `<small>` 说明文字（如「正确 / 错误」）时事件目标是 small 而非按钮本身，判定不通过、无任何反应；选择题因为用户多点在按钮标题文字上才显得正常。

### 改动文件

| 文件 | 改动类型 | 改动原因 |
| --- | --- | --- |
| `05-实施成果/classflow.js` | 修改 | 教师端弹窗点击监听改用 `closest("[data-qtype]")` 向上匹配（并校验在弹窗内），点到按钮内 `<small>` 同样切换题型；同处的 `[data-hide]`、`[data-withdraw]`、`[data-stats]` 一并改 `closest` 防同类问题。 |
| `05-实施成果/demo/verify-demo.js` | 修改 | 新增断言：题型切换使用 `closest("[data-qtype]")` 且源码不再出现 `matches("[data-qtype]")`；断言 146→147。 |
| `04-详细设计.md` / `06-测试报告.md` / `07-部署交付.md` / `08-AI交互过程证明.md` | 修改 | 同步断言数字（147/147）、版本号 [1.13.2-w16]、D8 I-36 与 §5.24。 |

### 验证

- `npm test` → 7/7 组通过（`verify-demo.js` 147/147、`verify-lan.js` 203/203）。

---

## [1.13.1-w16] - 2026-12-25 — 修复：结束课堂后教师无法查看详细报告 / 生成只读分享（报告令牌）

线上实测发现：`/api/report/end` 按设计作废全部教师会话后，教师仍停留在“结束课堂”成功的页面却已失去令牌，导致紧接着的「查看详细报告（含参与画像）/ 导出 CSV / 生成只读分享」在局域网与在线模式返回 403 或退化为学生投影；回首页后也只能看到学生式往期投影。

### 改动文件

| 文件 | 改动类型 | 改动原因 |
| --- | --- | --- |
| `server/lan-server.js` | 修改 | `emptyDb()` 增 `reportTokens`；新增 `issueReportToken/pruneReportTokens/validReportToken`（24 小时、最多 30 枚，按课堂号绑定）；`/api/report/end` 归档后签发 `reportToken` 并在响应返回 `reportId` + `reportToken`；`/api/report` 详细读取与 `/api/reports?id=` 详细读取、`/api/report/share` 接受报告令牌；新课堂开始（设码 / 验码 / 恢复会话）清空 `reportTokens`，报告令牌不参与教师在线、恢复、设码、重开课堂等任何教师会话判定。 |
| `05-实施成果/demo/lan-cloud.js` | 修改 | 新增 `REPORT_KEY` 上节课报告记录（`getLastReportInfo/saveLastReport/clearLastReport/fetchLastReport/getReportToken`）；`endClass` 成功保存 `reportToken + reportId`；`fetchReport`（教师端）与 `createReportShare` 附带 `reportToken`；设码 / 验码 / 恢复教师成功与 `clearAll` 清空记录。 |
| `05-实施成果/demo/mock-cloud.js` | 修改 | 单机同口径：`LAST_REPORT_KEY`、`getLastReportInfo/fetchLastReport`、`endClass` 返回 `reportId/reportToken` 并写入记录、`fetchReport` 与 `createReportShare` 在回首页（身份已清）时仍可读/分享上节课归档报告、新课堂开始与 `clearAll` 清空。 |
| `05-实施成果/classflow.js` | 修改 | 结束课堂成功后不再立即清身份刷新，而是先弹出本次详细报告（含参与画像、导出 CSV、生成只读分享），关闭报告后（`state.reloadAfterReport`）才清身份回首页；新增 `openLastReport()` 供首页重看；导出 `openLastReport`。 |
| `index.html` | 修改 | 教师卡片新增「查看上节课报告（导出 CSV / 只读分享）」入口（本机保留报告记录时显示），首页三步 ③ 说明同步。 |
| `05-实施成果/demo/verify-demo.js` / `verify-lan.js` | 修改 | 断言 140→146、192→203：结束响应携带报告令牌与归档 id、清身份回首页仍可读上节课详细报告并生成只读分享、新课堂开始 / 重置清空记录；局域网端补充报告令牌可读详细报告、可生成只读分享、不能重开课堂、不被认作教师会话、新课堂开始后失效、无效令牌 403。 |
| `04-详细设计.md` / `06-测试报告.md` / `07-部署交付.md` / `08-AI交互过程证明.md` / `server/README.md` | 修改 | 同步报告令牌口径、断言数字（146/146、203/203）、交付版本 [1.13.1-w16]、D8 I-35 与 §5.23、接口说明。 |

### 验证

- `npm test` → 7/7 组通过（`verify-demo.js` 146/146、`verify-lan.js` 203/203、12/12、15/15、12 个 JS 语法、数据入仓校验、9 个交付文件红线检查），证据见 `05-实施成果/tests/evidence/all-tests-output.txt`。

---

## [1.13.0-w16] - 2026-12-25 — 创新点：往期报告趋势对比 + 报告导出/只读分享 + 课堂参与画像

用户要求：「往期报告趋势对比、报告一键导出 / 只读分享、课堂参与画像做一下。」

### 改动文件

| 文件 | 改动类型 | 改动原因 |
| --- | --- | --- |
| `server/lan-server.js` | 修改 | ① 参与画像：`buildParticipation(questions, students)` 计算四维评分（考勤 25：已签到 15/已签退 25 + 作答 30：作答题目占比 + 正确率 25：客观题正确率 + 互动 20：弹幕最多 4 条计满），分档「活跃≥60 / 一般 30–59 / 待关注<30」，按分降序输出 `top5` 与全员、统计沉默学生（未作答且未发弹幕）名单，挂在 `buildReport()` 的 `participation`（仅教师详细报告返回，`studentReport()` 投影不含）；② 趋势对比：`reportBrief(entry, name)` 带姓名时追加 `mine`（本人作答数/正确率/弹幕/考勤摘要），仍不含他人姓名；`GET /api/reports` 列表读取 `name` 参数；③ 只读分享：`emptyDb()` 增 `reportShares: []`，`pruneReportShares()` 清理过期，`POST /api/report/share`（须教师令牌，可指定 `reportId` 归档报告或当前已固化报告）冻结深拷贝快照生成随机令牌与 7 天有效期，`GET /api/report/shared?token=` 任何持链接者只读查看（无需登录、不含任何写入口）。 |
| `05-实施成果/demo/mock-cloud.js` | 修改 | 单机模式同口径：`buildMockParticipation()` 与 `buildReport` 挂 `participation`；`listPastReports(room, name)` 带姓名附 `mine`；`reportShares` 状态与 `createReportShare(room, reportId)`（仅教师、冻结快照、7 天过期、最多 50 份）、`fetchSharedReport(token)`；`clearAll()` 重置含 `reportShares`。 |
| `05-实施成果/demo/lan-cloud.js` | 修改 | `listPastReports(room, name)` 透传姓名；新增并导出 `createReportShare(room, reportId)`（`POST /api/report/share`，附教师令牌）与 `fetchSharedReport(token)`（`GET /api/report/shared?token=`）。 |
| `05-实施成果/classflow.js` | 修改 | ① 趋势对比：`trendSeries/trendSvg/trendDeltaText/renderTrendBlock` 在往期报告弹窗顶部绘制「班级总正确率 vs 我的正确率」折线图（纯 SVG，无外部库），并给出最近一次/平均/最高最低与「较上次提升/下降 N 个百分点」摘要；`loadPastReports` 传姓名、`renderPastReportList` 渲染趋势块；② 导出：`csvCell` 防公式注入（`=+@` 前缀加单引号）、`reportCsv(report, kind)` 生成带 UTF-8 BOM 的 CSV（教师版含总览/每题统计/学生个人统计与参与画像；学生版含总览/每题统计/我的表现），`downloadTextFile/exportReportCsv` 触发下载；③ 只读分享：`buildShareUrl(token)` 生成 `?rshare=` 链接、`shareBoxHtml/showTeacherReportView` 展示可复制链接、`shareCurrentReport` 调用云端生成快照、`showSharedReport/openSharedFromUrl` 打开只读分享页（顶部标明「只读快照，不能进入课堂也不能修改数据」）；教师报告与分享弹窗含「导出 CSV / 生成只读分享」，学生报告与往期回看含「导出我的报告 CSV」；④ 参与画像：`renderParticipation(r)` 在教师详细报告展示四维分档卡片、沉默学生名单与参与排名表，学生个人统计表追加「参与度 / 画像」两列；⑤ `dispatch` 增 `exportReport / shareReport`，导出 `reportCsv/renderTeacherReport/renderStudentReport/buildShareUrl`。 |
| `index.html` | 修改 | 「上课三步」③补充课后回看趋势、导出 CSV 与只读分享说明。 |
| `05-实施成果/demo/classflow-demo.css` | 修改 | 新增 `.cf-trend*`（折线图/图例/摘要）、`.cf-share-box/.cf-share-input/.cf-share-banner`、`.cf-prof-card`、`.cf-silent-box/.cf-silent-list`、`.cf-lv(.active/.normal/.quiet)` 样式，全部沿用主题变量。 |
| `05-实施成果/demo/verify-demo.js` | 修改 | 断言 122→140：接口齐备、前端函数与样式、服务端接口/画像函数；单机运行断言往期趋势按姓名附本人正确率且不泄露他人、无记录姓名返回空摘要、报告参与画像四维评分与分档排序、学生投影不含参与画像、仅教师可生成只读分享、持链接可读冻结快照、无效链接报错、生成分享后学生仍不能进入、重置后分享失效。 |
| `05-实施成果/demo/verify-lan.js` | 修改 | 断言 179→192：教师详细报告参与画像（总人数/分档相加/降序/字段范围）、学生投影与往期投影均不含 `participation`、往期列表按姓名附 `mine` 且不泄露他人、查无此人 `mine=null`、无令牌不能分享 403、教师生成只读分享 200（带有效期）、持链接无需登录可读冻结报告含参与画像、无效令牌 404、分享令牌不能用于教师写操作 403、`/api/reset` 后分享失效；`lan-cloud.js` 接口齐备。 |
| `04-详细设计.md` / `06-测试报告.md` / `07-部署交付.md` / `08-AI交互过程证明.md` / `server/README.md` | 修改 | 同步 §4.6 创新点设计落点、REG-07/08 断言数字（140/140、192/192）、交付版本与说明、D8 I-34 与 §5.22、服务端接口与使用步骤。 |

### 关键实现说明

- **趋势对比**：不改归档结构，只在摘要列表里按姓名追加本人 `mine`（仍不含他人姓名与答卷），前端以两段折线（班级/个人）呈现多次课堂变化；不填姓名只看班级趋势。
- **导出**：前端生成 CSV 并触发浏览器下载（含 BOM 便于 Excel 打开），对 `= + @` 开头单元格前置单引号防公式注入；学生导出的 CSV 仅含班级汇总与本人作答投影。
- **只读分享**：教师端生成的是冻结深拷贝快照 + 随机令牌，存 `db.reportShares`，7 天过期、上限 50 份；`/api/report/shared` 不需要任何身份、只返回只读报告，所有写接口仍校验教师令牌与课堂状态，分享令牌无法用于设码等写操作；重置数据即失效。
- **参与画像**：口径公式与分档明确写在报告里，仅教师详细报告/教师分享快照包含，学生投影与导出均不含他人画像。

### 验证

- `npm test` → 7/7 组通过（12 个 JS 语法、12/12、15/15、140/140、192/192、数据入仓校验、9 个交付文件红线检查），证据见 `05-实施成果/tests/evidence/all-tests-output.txt`。

---

## [1.12.0-w16] - 2026-12-25 — 非开课时间学生可回看往期课堂报告（独立回看入口，仍不能进入上课页面）

用户要求：「非开课时间学生可以查看往期课堂报告，但不能进入上课页面。」

### 改动文件

| 文件 | 改动类型 | 改动原因 |
| --- | --- | --- |
| `server/lan-server.js` | 修改 | `emptyDb()` 增 `reportHistory: []`；新增 `archiveReport(room, record)` 与 `reportBrief(entry)`：`/api/report/end` 固化报告时同步归档一份到 `db.reportHistory`（最多 30 份，跨课堂保留，仅 `/api/reset` 清空）；新增 `GET /api/reports`：`?room=` 返回往期报告摘要列表（只含结束时间/题目数/作答人数/总正确率/签到/弹幕数，不含姓名与答卷），`?room=&id=&name=` 返回该份报告的学生个人投影 `studentReport()`（带有效教师令牌才返回详细报告），按课堂号隔离、不存在返回 404。 |
| `05-实施成果/demo/mock-cloud.js` | 修改 | `state.data` 增 `reportHistory: []`（读取旧数据自动补齐、`clearAll()` 清空）；`endClass()` 固化报告时同步归档一份；新增并导出 `listPastReports(room)`（摘要列表）与 `fetchPastReport(id, name, room)`（本人投影），与局域网服务端口径一致。 |
| `05-实施成果/demo/lan-cloud.js` | 修改 | 新增并导出 `listPastReports(room)`（`GET /api/reports?room=`）与 `fetchPastReport(id, name, room)`（`GET /api/reports?room=&id=&name=`）。 |
| `05-实施成果/classflow.js` | 修改 | 新增往期报告回看：`openPastReports(room?, name?, autoQuery?)` 弹窗（课堂号 + 姓名查询）、`loadPastReports()` 读取摘要列表、`renderPastReportList()` 渲染列表（结束时间/题目数/作答人数/总正确率/签到/弹幕/查看报告）、`viewPastReport(id)` 展示学生投影；`wireFoot` 拦截 `data-cf-modal="pastView"` 读取 `data-rpt-id`；`dispatch` 增 `pastQuery` / `pastBack`；导出 `openPastReports`。回看过程不调用 `enterRoom/enterAs`，不改变学生身份，也不进入课堂页面。 |
| `index.html` | 修改 | 学生端卡片下新增独立入口「查看往期课堂报告（非上课时间可回看，不能进入上课页面）」，点击调用 `CF.openPastReports()`；「上课三步」③补充课后回看说明。 |
| `05-实施成果/demo/classflow-demo.css` | 修改 | 新增 `.past-report-link`、`.cf-past-query`、`.cf-past-list`、`.cf-past-item`、`.cf-past-main`、`.cf-past-time` 样式。 |
| `05-实施成果/demo/verify-demo.js` | 修改 | 新增断言（104→122）：首页入口与开窗绑定、往期报告函数与样式、服务端归档接口；单机模式归档列表摘要且不含姓名、按姓名回看投影且不泄露他人姓名、不填姓名仅班级汇总、不存在报错、回看后仍不能进入课堂、新课堂开始后往期报告仍保留、`clearAll` 后清空。 |
| `05-实施成果/demo/verify-lan.js` | 修改 | 新增断言（164→179）：`/api/reports` 摘要列表、列表与投影不泄露他人姓名、按姓名回看投影、不填姓名仅汇总、不存在 404、按课堂号隔离、回看后 `/api/enter` 仍 403；沿用原码开新课后往期报告保留、再次结束累积且最新在前、新码设定不清空归档、`/api/reset` 清空归档；`lan-cloud.js` 接口齐备。 |
| `04-详细设计.md` / `06-测试报告.md` / `07-部署交付.md` / `08-AI交互过程证明.md` / `server/README.md` | 修改 | 同步 §4.6 往期报告归档机制、REG-07/08 数字、版本与使用说明、D8 I-33 与 §5.21。 |

### 关键实现说明

- **课堂进行中与往期报告解耦**：`db.reports[room]` 仍表示「本节课已结束、尚未开始新课堂」，会在新课堂验证课堂码/恢复教师端/重新开放时清理；`db.reportHistory` 是跨课堂的归档，不清空。因此新课堂开始后学生仍能回看上一节（及更早）的报告，但课堂页面依旧无法进入。
- **隐私边界**：往期列表只返回聚合摘要；单份报告默认走 `studentReport()` 投影（只含班级汇总、每题正确率/分布与本人作答），只有持有效教师令牌才返回详细报告；列表与投影均断言不含其他学生姓名。
- **不改变进入限制**：回看入口在首页学生卡片，只是弹窗查询，不写学生身份、不调用 `enterRoom`；`/api/enter` 对非课堂期间学生仍返回 403。

### 验证

- `npm test` → 7/7 组通过（12 个 JS 语法、12/12、15/15、122/122、179/179、数据入仓校验、9 个交付文件红线检查），证据见 `05-实施成果/tests/evidence/all-tests-output.txt`。
- 往期报告归档：结束课堂后 `/api/reports` 返回 1 条摘要（不含姓名），按姓名回看投影 `me.accuracy=50` 且不泄露他人；沿用原码开新课后归档仍为 1 条可回看，再次结束变为 2 条且最新在前；设新码不清空归档；`/api/reset` 后清空。

---

## [1.0.0-w15] - 2026-12-18 — A1 名单健壮性 + A3 教师身份改进

### 范围说明

任务书 4.5 规定 A 项"任选两项、每项 8 分，合计 16 分"。本期选取现场演示可见性最强的 **A1（名单导入健壮性）** 与 **A3（教师身份改进）** 两项；A2（云端互动可靠性）降为 Could，本期不实施、需求保留。方向 1 由 C 项的"数据留存说明"承载（非 A 项改进）。三份上游文档（D1/D2/D3）已同步回改范围表述，保持文档与成果一致。

### 改动文件

| 文件 | 改动类型 | 改动原因 |
| --- | --- | --- |
| `05-实施成果/classflow.js` | 修改（基于 v1.0） | A1：新增 `validateRoster()` 统一校验，`renderPreview()` 渲染问题行高亮与"成功/跳过"汇总，`confirmImport()` 按校验跳过非法/重复行、专业空填"未填写"，`showImportSuccess()` 显示汇总；A3：`enterLive()` 改为异步调用哈希校验，拆出 `enterLiveAs()`；测试接口暴露 `validateRoster`。 |
| `05-实施成果/classflow-cloud.js` | 修改（基于 v1.0） | A3：移除明文 `teacherCode`，改存 `teacherHash`（SHA-256）与 `teacherHashFallback`（FNV-1a）；`checkTeacherCode()` 改为异步哈希比对 + 会话内一次性消费；`state.usedTeacherCodes` 记录已用码哈希（不落盘）。 |
| `05-实施成果/classflow-a1a3.css` | 新增 | A1 校验高亮与汇总条的样式；A3 安全边界提示样式；375px 下按钮触控区 ≥40px（NFR-04）。独立文件，不改动原 `style.css`。 |
| `05-实施成果/tests/run-tests.js` | 新增 | 自动化验收脚本：验证 A1 校验规则与 A3 哈希/一次性行为；演示码经环境变量 `ISAD_DEMO_CODE` 注入，不硬编码。 |
| `05-实施成果/tests/evidence/` | 新增 | 两次测试运行输出（默认模式/注入模式）作为实测证据。 |
| `data/2026-12-18/ISAD-2026-roster.json` | 新增 | 方向 1 过程化课堂数据入仓示例（初稿 3 条虚构数据，后于 [1.0.2-w15] 替换为教师公开授权的真实名单 75 条）。 |

### 关键实现说明

**A1 名单健壮性**（对应 FR-01~FR-04）
- 校验规则集中在 `validateRoster(parsed, mapping)`：学号须匹配 `/^\d{8,12}$/`；同批内学号重复检出并标注首次行号；专业空填"未填写"；空行忽略。
- 预览阶段 `renderPreview()` 用 `guessMapping()` 的映射做校验，问题行加 `cf-row-invalid`（致命：格式非法/重复）或 `cf-row-warn`（警告：专业空/学号空）class，并在"校验"列标出源文件行号；映射下拉框变更时汇总实时刷新。
- 导入阶段 `confirmImport()` 复查校验：致命行跳过并计数，专业空统一填"未填写"，弹窗显示"成功 N 行 / 跳过 N 行"。
- 未破坏 v1.0 的追加/替换模式、六字段 JSON 生成与下载流程。

**A3 教师身份改进**（对应 FR-05/FR-06）
- 源码不再含明文口令比对；`CFG.teacherHash` 为 SHA-256（64 位十六进制），`CFG.teacherHashFallback` 为 FNV-1a（8 位）。
- `checkTeacherCode(code)` 返回 `Promise<boolean>`：优先 Web Crypto SHA-256，不可用降级 FNV-1a；比对通过后以**哈希本身**作为一次性标识写入 `state.usedTeacherCodes`，同一码会话内二次使用被拒；明文仅存在于调用实参，不入状态、不入控制台。
- UI 文案由"教师口令"改为"一次性课堂码"，并明示"源码与控制台不含明文、同一码会话内仅用一次、**不构成服务端身份鉴权**"的安全边界。
- 演示课堂码线下发放；测试脚本通过环境变量注入，仓库内任何文件均不含可通过校验的明文串。

### 验证命令与结果

| 验证项 | 命令 | 结果 |
| --- | --- | --- |
| 语法检查（双文件） | `node --check 05-实施成果/classflow.js`<br>`node --check 05-实施成果/classflow-cloud.js` | 均退出码 0，PASS |
| 明文口令残留 | `grep -rn "isad-teacher-2026\|teacherCode:" 05-实施成果/` | 无匹配（仅注释说明"已移除"），PASS |
| 自动化测试（默认） | `node 05-实施成果/tests/run-tests.js` | PASS 12 / FAIL 0（A1 七项 + A3 拒绝路径五项 + 脚本洁净） |
| 自动化测试（注入演示码） | `ISAD_DEMO_CODE=<线下发放码> node 05-实施成果/tests/run-tests.js` | PASS 14 / FAIL 0（增加"正确码通过"与"一次性拒绝"两项） |
| 入仓示例 JSON 字段 | `node -e '校验六字段与每行字段齐全'` | 六字段口径一致、每行齐全；初稿 3 条虚构记录 PASS，[1.0.2-w15] 改为 75 条真实记录后复验 PASS |

> 自动化脚本与原始输出保存在 `05-实施成果/tests/`（含 `evidence/` 两次运行输出），供判卷人复核。

### 过程化课堂数据如何纳入仓库（C 项必答）

| 要素 | 说明 |
| --- | --- |
| 路径 | `data/<上课日期>/` 分区，如 `data/2026-12-18/ISAD-2026-roster.json`（名单/考勤）、后续扩展 `ISAD-2026-attendance.json`（考勤变更）。 |
| 格式 | UTF-8 JSON，UTF-8 无 BOM，可阅读、可版本化、可 `git diff`。 |
| 字段 | 课程、课堂号、更新时间、字段口径、学生[]；每生六字段：序号/学号/姓名/专业/状态/备注（详见 `04-详细设计.md` §1.3）。 |
| 提交频率 | 每次确认导入或考勤变更后生成/覆盖当天分区文件；一节课一份，跨日不覆盖。冲突时以 `getOnlineSha()/putOnline()` 条件更新，冲突提示人工合并而非强推。 |
| 隐私处理 | 入仓示例 `data/` 下文件采用教师公开授权的真实名单 75 条（[1.0.2-w15] 起，初稿为虚构数据），仅本地/自动化验证、不作真实考勤评分；答卷用昵称而非学号，不含身份证/联系方式等敏感项。A1 异常校验测试仍用构造脱敏样例。来源、授权与 AI 协助声明见下节「真实名单测试夹具」与 `08-AI交互过程证明.md`。 |

### 已知限制 / 未做项（如实声明）

- A2（去重/降级/补拉/防叠加）本期不实施，相关设计与测试用例编号保留供 Week 16 及后续迭代。
- A3 为前端安全边界增强，不构成服务端鉴权；课堂码前端可达，理论上有被逆向绕过的残余风险（详见 `04-详细设计.md` §4.5）。
- P5 硬编码仓库地址（`DSDH-Python/ISAD`）本期未改；数据入仓以"规范 + 示例 JSON + 本地目录写入"路径交付，不依赖远程写入成功。

---

## [1.0.1-w15] - 2026-12-18 — 教师真实名单测试夹具

### 背景

教师在课程仓库公开发布提交 `422684c2`（消息「选课名单测试数据」，签名已验证），附上 `学生记分册639320056861959366.xls`，明确供课程上机测试使用。经项目所有者授权，将其纳入本仓库作为 A1 导入功能的**真实数据夹具**，用于现场演示与自动化验收。

### 改动文件

| 文件 | 改动类型 | 改动原因 |
| --- | --- | --- |
| `05-实施成果/tests/fixtures/选课名单-真实数据.xls` | 新增 | 教师原始工作簿逐字节复制，用于现场演示"直接选文件"路径（前端 SheetJS 读取）。 |
| `05-实施成果/tests/fixtures/选课名单-真实数据.csv` | 新增 | 由原始 xls 无损导出（UTF-8 BOM），供自动化脚本喂给解析器，避免依赖浏览器库。 |
| `05-实施成果/tests/fixtures/来源说明.md` | 新增 | 记录数据来源、授权范围、数据特征与隐私合规说明，保证证据可追溯。 |
| `05-实施成果/tests/real-roster-test.js` | 新增 | 真实名单全链路导入验收脚本（15 项断言）。 |
| `05-实施成果/tests/evidence/real-roster-test-output.txt` | 新增 | 测试运行原始输出，作为实测证据。 |

### 验证命令与结果

| 验证项 | 命令 | 结果 |
| --- | --- | --- |
| 脚本语法 | `node --check 05-实施成果/tests/real-roster-test.js` | 退出码 0，PASS |
| 真实名单全链路 | `node 05-实施成果/tests/real-roster-test.js` | PASS 15 / FAIL 0 |

15 项断言覆盖：75 行识别、表头/分隔符检测、学号/姓名/专业列映射、额外「班级」列不被误映射、75 行全部可导入、0 跳过、无数据问题、每行字段齐全、JSON 合法且含学生数组、每名学生六字段口径（班级不在其中）。

### 发现与结论

- 教师名单为**干净数据**（10 位学号、无重复、无缺失），恰好验证 A1 增强**不会误伤正常数据**——与 `run-tests.js` 中故意构造的带坑名单形成互补的两类测试。
- 名单含系统六字段之外的「班级」列；测试证明 `guessMapping()` 不会将其误映射到任何系统字段，导入时该列被忽略、不干扰其余列。这是"真实数据列比预期多"场景的实证。
- 「班级」信息按入仓六字段口径不写入 JSON，属既定设计（详见 `04-详细设计.md` §1.3），非缺陷；现场演示若被问及，按此口径说明。

### 隐私与合规声明

- 该名单由教师在**公开仓库**主动以测试数据名义发布；本项目所有者明确授权后纳入仓库。数据仅用于本课程上机的本地/自动化验证，不写入线上云端生产数据表、不用于真实考勤评分。
- 本次在 AI 协助下完成夹具制作与测试脚本编写，交互过程如实记录于 `08-AI交互过程证明.md`（I-12）。真实名单未接触任何云端互动功能；其作为测试夹具使用。入仓示例改用真实名单见下节 [1.0.2-w15]。

---

## [1.0.2-w15] - 2026-12-18 — 入仓示例改用教师真实名单

### 背景与决策

用户明确要求「直接用真实名单，不用再加虚构数据了」。据此把过程数据入仓示例从 3 条虚构记录替换为教师公开授权的真实名单 75 条；用户此前已授权真实姓名/学号可入库（见 I-12）。

### 改动文件

| 文件 | 改动类型 | 改动原因 |
| --- | --- | --- |
| `data/2026-12-18/ISAD-2026-roster.json` | 修改 | 学生数组由 3 条虚构记录改为 75 条真实记录（与测试夹具逐条一致）；`_说明` 改为真实来源/授权/用途边界；`更新时间` 同步。六字段口径不变。 |
| `01-规划与可行性.md` | 修改 | §2.3 边界声明、§3 隐私可行性：区分"A1 异常测试用构造样例"与"入仓示例用授权真实名单"，如实说明后者为 1.2 第 4 条的授权例外。 |
| `02-需求分析.md` | 修改 | US-01 验收标准改用脱敏构造样例 / 真实名单两类表述，避免与入仓示例混淆。 |
| `04-详细设计.md` | 修改 | §1.3 字段表隐私列、示例 JSON（改为真实名单前 2 条 + 指向全文）、隐私边界段、线框说明、小结同步。 |
| `08-AI交互过程证明.md` | 修改 | 新增 I-13，更新核验记录与采纳表，如实记录本次决策。 |

### 数据口径（保持不变）

- 六字段：序号/学号/姓名/专业/状态/备注，与 `classflow.js:rosterJson()` 输出及 D4 §1.3 一致。
- 原始名单的「班级」列按六字段口径不写入 JSON（非缺陷，见 [1.0.1-w15] 结论）。
- 状态/备注为导入默认值（正常/空）；学号、姓名、专业、序号与教师原始名单逐条一致。

### 边界（两类数据严格分开）

- **入仓示例**：教师公开授权的真实名单 75 条，仅本地/自动化验证，不写线上云端、不作真实考勤评分。
- **A1 异常测试**：`run-tests.js` 仍用构造的脱敏样例（重复学号/非法学号/空专业），因为真实名单是干净数据，无法验证"检出异常"能力。两类数据用途不同，不构成对 1.2 第 4 条的规避。

### 验证命令与结果

| 验证项 | 命令 | 结果 |
| --- | --- | --- |
| JSON 与夹具逐条一致 | Python 逐条比对 75 行四字段 + 六字段齐全 | 75/75 一致、六字段齐全、口径一致，PASS |
| 全链路导入回归 | `node 05-实施成果/tests/real-roster-test.js` | 15/15 PASS（不受入仓示例改动影响） |
| A1 异常测试回归 | `node 05-实施成果/tests/run-tests.js` | PASS（构造样例仍在，行为不变） |

---

## [1.1.0-w16] - 2026-12-18 — Week16 测试与交付文档

### 背景与决策

按任务书第三部分完成阶段六（系统测试 12 分）与阶段七（部署交付 8 分）。用户拍板：缺陷报告用"源码里真发现的"三个缺陷；现场演示与 GitHub Issue 提交由用户本人完成，AI 不代做、不代填。

### 改动文件

| 文件 | 改动类型 | 改动原因 |
| --- | --- | --- |
| `06-测试报告.md` | 新增 | D6：17 条用例（五类覆盖）、9 个 RTM 编号回填、10 条执行记录、3 个源码真实缺陷、6 条回归检查。 |
| `07-部署交付.md` | 新增 | D7：交付流程、数据入仓六要素、sharecode 线下传递、回滚方案、5 项监控、时间日志、AI 归档；演示记录留待填占位。 |
| `08-AI交互过程证明.md` | 修改 | 追加 §2.2、I-14~I-17、采纳表 6 条、§5.4 核验，状态改为全周期完成。 |
| `02-需求分析.md` / `04-详细设计.md` | 修改 | 三处"D6 将……"改为"D6 已……"，使时间线与 Week16 成果一致。 |

### 验证命令与结果

| 验证项 | 命令 | 结果 |
| --- | --- | --- |
| 双文件语法 | `node --check` 两个 JS | 通过 |
| 三套测试回归 | `run-tests.js` / 注入模式 / `real-roster-test.js` | 12/12、14/14、15/15，FAIL=0 |
| 边界性能 | `node -e` 构造 500 行计时解析 | 1 ms ≤ 1000 ms（NFR-01），PASS |
| TC 编号对照 | `grep` D2 与 D6 的 `TC-*` | 9 个编号全出现、无断链，PASS |
| 明文凭据 | 全仓库 `grep`（排除检测规则） | 无赋值式明文凭据，PASS |

### 边界（如实声明）

- 现场演示记录与 GitHub Issue 提交**留待用户本人完成**：任务书要求课堂现场验证，事后补造按学术不端处理，故 D7 §1.4 留待填表、D8 §6 留待办清单，均非遗漏。
- 云端相关回归只做静态检查，未写线上生产数据；课堂码仍走环境变量注入，不入库。

---

## [1.2.0-w16] - 2026-12-25 — Week16 可运行演示网页

### 背景与决策

用户要求「完成 Week16 的部分，形成最后能运行的网页」。Week16 的 D6/D7/D8 文档此前已完成，本次补齐可直接双击运行的演示入口。

关键约束：任务书 1.2 第 3 条禁止对线上云端生产数据执行写入/删除；同时课程组已于 2026-12-22（commit `52d6eafa`「清除classflow」）从课程仓库移除 v1.0 的 `classflow.js` 等文件。因此演示页**不加载真实 `classflow-cloud.js`**，改为提供接口完全一致的本地模拟云端 `mock-cloud.js`，让原封不动的 `05-实施成果/classflow.js` 在浏览器本地跑通全流程，零外网写入。

### 改动文件

| 文件 | 改动类型 | 改动原因 |
| --- | --- | --- |
| `index.html` | 新增 | 仓库根目录可运行演示首页：四步演示引导、一键载入 A1 异常样例 / 75 条真实名单、现场设定一次性课堂码（仅存哈希）、方案速览与复核命令；直接加载 `05-实施成果/classflow.js`。 |
| `05-实施成果/demo/mock-cloud.js` | 新增 | 本地模拟云端，提供与 `classflow-cloud.js` 一致的 15 个接口；数据仅存内存与 localStorage，不发起 fetch/XHR；A3 课堂码只存哈希、一次性消费；学生端题目投影不含答案列。 |
| `05-实施成果/demo/classflow-demo.css` | 新增 | 演示首页排版 + `classflow.js` 所需全部 `.cf-*` 组件样式（含 A1/A3 增量样式），保证离线打开即可正常渲染。 |
| `05-实施成果/demo/roster-sample.js` | 新增 | 由 `data/2026-12-18/ISAD-2026-roster.json` 生成的 75 条真实名单 CSV，以及构造脱敏的 A1 异常样例。 |
| `05-实施成果/demo/verify-demo.js` | 新增 | 演示页自检脚本：资源完整性、无真实云端脚本加载、无明文凭据、15 接口齐备、A3 一次性校验、答案列隔离与互动闭环。 |
| `07-部署交付.md` / `08-AI交互过程证明.md` / `06-测试报告.md` | 修改 | 同步可运行网页的入口、复核命令、I-18 交互记录与自检结论；现场演示与 Issue 仍留待用户本人完成。 |

### 验证命令与结果

| 验证项 | 命令 | 结果 |
| --- | --- | --- |
| 双文件语法 | `node --check 05-实施成果/classflow.js`、`classflow-cloud.js` | 退出码 0，PASS |
| 演示页资源语法 | `node --check 05-实施成果/demo/*.js` | 全部退出码 0，PASS |
| 演示页自检 | `node 05-实施成果/demo/verify-demo.js` | 41 通过 / 0 失败 |
| 原有测试回归 | `run-tests.js`、`real-roster-test.js` | 12/12、15/15，FAIL=0 |
| 红线复核 | 自检脚本校验 `<script src>` 不含真实云端脚本与 SDK | PASS，演示期间零外网写入 |

### 边界（如实声明）

- 演示网页的云端为本地模拟（接口与线上一致），仅用于课堂演示与复核；真实云端功能仍以 `05-实施成果/classflow-cloud.js` 交付，按红线未做线上写入实测。
- 课堂码由演示者现场输入，源码与仓库均不含任何可通过校验的明文课堂码。
- 现场演示与验证记录、课程仓库 Issue 提交仍由用户本人完成后据实填写，AI 不代填。

---

## [1.3.0-w16] - 2026-12-25 — 独立设计的交付台页面 + 可选局域网课堂模式

### 背景与决策

用户给出参考同学仓库 `djy-ar/ClassFlow0` 与局域网访问地址 `http://10.140.133.42:8080/index.html`，要求「页面优化一下，不用和他一模一样」「我让你改，有自己的设计」。据此完成两件事：① 对 `index.html` 与演示页样式做**独立设计的整体改版**（成果台风格，不照搬参考仓库 UI）；② 在保留原页面与三周成果的前提下，增补**可选局域网课堂模式**，让同一份 `classflow.js` 与 15 个云端接口在三种形态下通用。另：用户已在 GitHub Settings → Pages 开启 `main`/(root)，官方固定网址 `https://qxy1201.github.io/isad-classflow--2503408052-/` 实测可访问。

### 改动文件

| 文件 | 改动类型 | 改动原因 |
| --- | --- | --- |
| `index.html` | 重做 | 独立设计的「期末上机成果台」：深色顶栏 + 运行模式徽章、不对称 Hero 与指标区、左侧四步演示时间轴 + 右侧操作台、A1/A3/方向 1 三栏亮点、三种运行形态对比表、命令与文档索引；保留全部交互 id 与 `classflow.js` 加载顺序。 |
| `05-实施成果/demo/classflow-demo.css` | 重做首页部分 | 新增交付台视觉体系（靛青/青绿/琥珀三色语义、时间轴、指标卡、模式表、响应式），完整保留 `.cf-*` 组件与 A1/A3 增量样式。 |
| `server/lan-server.js` | 新增 | 零外部依赖局域网课堂服务（内置 http/fs/path/os/crypto），静态服务 + 返回首页时注入替换云端适配层 + REST API + `lan-db.json` 原子持久化；A3 课堂码服务端只存 SHA-256 哈希并一次性消费；学生端题目投影不含答案列；路径穿越防护。 |
| `05-实施成果/demo/lan-cloud.js` | 新增 | 局域网共享云端适配层，15 个方法与 `mock-cloud.js` 一致，通过 fetch 调用服务端 API。 |
| `ClassFlow.cmd` / `server/README.md` | 新增 | Windows 一键启动脚本与使用说明（含 AP 隔离/防火墙排查、与参考方案差异、安全边界）。 |
| `.gitignore` | 新增 | 排除 `server/lan-db.json` 等运行时数据，防止课堂信息入库。 |
| `05-实施成果/demo/verify-lan.js` | 新增 | 局域网端到端测试：静态注入、路径穿越、多端共享、教师权限、答案列隔离、A3 一次性、重置、15 接口齐备。 |
| `03-总体设计.md` / `06-测试报告.md` / `07-部署交付.md` / `08-AI交互过程证明.md` | 修改 | 增补 D3 §4.3 部署形态对比、D6 REG-08、D7 局域网入口与清单、D8 I-19 与 §5.6。 |

### 验证命令与结果

| 验证项 | 命令 | 结果 |
| --- | --- | --- |
| 语法检查 | `node --check server/lan-server.js`、`lan-cloud.js`、`verify-lan.js` | 退出码 0，PASS |
| 局域网端到端 | `node 05-实施成果/demo/verify-lan.js` | 42 通过 / 0 失败 |
| 演示页自检与回归 | `verify-demo.js`、`run-tests.js`、`real-roster-test.js` | 41/41、12/12、15/15，FAIL=0 |
| 线上 Pages | `https://qxy1201.github.io/isad-classflow--2503408052-/` | HTTP 200，5 个静态资源全部 200 |

### 边界（如实声明）

- 局域网模式以教师机安装 Node.js 18+ 为前置，不随仓库附带 80MB 以上二进制；HTTP 无 TLS，课堂码防随手冒充、不防抓包伪造，仅限可信 Wi-Fi 课堂。
- 与参考仓库 `djy-ar/ClassFlow0` 无代码复用，页面与文档全部沿用本项目自己的设计与 D1–D8 追溯链。

---

## [1.3.1-w16] - 2026-12-25 — 仓内一键测试入口

用户要求「所有测试在我的仓库内运行」，据此补齐统一入口并消除唯一的仓库外临时文件。

### 改动文件

| 文件 | 改动类型 | 改动原因 |
| --- | --- | --- |
| `run-all-tests.js` | 新增 | 纯 Node 内置模块的一键复核入口：全量 JS 语法 + 四套自动化测试 + 明文凭据/真实云端 SDK 红线检查；确定性输出写入 `05-实施成果/tests/evidence/all-tests-output.txt`，重复运行不产生无意义 diff；透传 `ISAD_DEMO_CODE` 支持 A3 注入模式。 |
| `package.json` | 新增 | 零 dependencies，提供 `npm test`（全量）、`npm start`（局域网服务）与四个单项测试脚本。 |
| `05-实施成果/demo/verify-lan.js` | 修改 | 临时数据库由 `os.tmpdir()` 改为仓库内 `05-实施成果/tests/.tmp-lan-db-<pid>.json`，测试结束即删，保证测试产物不离开仓库。 |
| `.gitignore` | 修改 | 排除 `05-实施成果/tests/.tmp-lan-db-*.json`。 |
| `06-测试报告.md` / `07-部署交付.md` / `08-AI交互过程证明.md` | 修改 | 复核命令改为一键入口优先，补充"三种使用方式"表与 I-20 归档。 |

### 验证结果

`npm test` → 6/6 组通过（11 个 JS 语法、12/12、15/15、41/41、42/42、9 个交付文件红线检查），证据文件位于仓内 `05-实施成果/tests/evidence/all-tests-output.txt`。

---

## [1.4.0-w16] - 2026-12-25 — 落地实际课堂应用：教师端名单权限与移除页面异常样例

用户明确「名单由教师端导入，不要再放个异常在这了。学生端不需要导入名单这个功能」「要实际能用的网站，落入实际使用！」。据此把首页从成果展示台改为实际课堂应用，并收紧名单权限边界。

### 改动文件

| 文件 | 改动类型 | 改动原因 |
| --- | --- | --- |
| `index.html` | 重做 | 教师端 / 学生端双入口实际课堂首页：教师端设码或验码进入，学生端填课堂号与昵称即可互动；移除异常样例按钮、异常数据与成果介绍长文；模式徽章按 `ClassFlowCloud.mode` 自动识别单机/局域网；移除外部统计 CDN 依赖。 |
| `05-实施成果/demo/classflow-demo.css` | 重做首页部分 | 新增双入口应用样式，保留全部 `.cf-*` 组件与 A1/A3 样式，补 `.cf-tool[hidden]{display:none}` 确保学生端隐藏名单按钮生效。 |
| `05-实施成果/classflow.js` | 修改 | 新增 `isTeacher/syncDockByRole/requireTeacher/openTeacherGate/verifyGate/unlockTeacher/enterAs`；学生端隐藏「名单」「上传」按钮，名单导入/查看/写操作统一经 A3 一次性课堂码门禁；移除首页自动弹出导入窗；教师工作台补「导入名单」「查看名单」；导出对应接口。 |
| `05-实施成果/demo/roster-sample.js` | 修改 | 删除 `anomaly` 异常样例字段，仅保留 75 条教师授权真实名单。 |
| `server/lan-server.js` | 修改 | `POST /api/code` 仅允许教师本机回环地址调用，防止学生端重设课堂码；移除旧文案替换（徽章自动识别）。 |
| `05-实施成果/demo/verify-demo.js` | 修改 | 去掉异常样例断言，新增首页形态、权限运行时闭环（学生隐藏+门禁拦截、教师验码后可导入）、服务端设码限制等断言，共 54 项。 |
| `02-需求分析.md` / `04-详细设计.md` / `06-测试报告.md` / `07-部署交付.md` / `08-AI交互过程证明.md` | 修改 | 补 NFR-08 与 D4 §1.5 名单权限边界、D6 REG-07 54/54、D7 实际课堂使用说明、D8 I-21 与 §5.9。 |

### 验证结果

`npm test` → 6/6 组通过（11 个 JS 语法、12/12、15/15、54/54、42/42、9 个交付文件红线检查）。A1 构造异常样例仅保留在 `05-实施成果/tests/run-tests.js` 作为自动化校验输入，页面不再展示。

---

## [1.5.0-w16] - 2026-12-25 — 发布在线共享网站（全班不限网络一起参与）

用户要求「不要单机，可以发布给大家参与进来一起使用」「就像老师的那个网址一样，能做到吗」。将零外部依赖的课堂服务发布为公网单端口 HTTP 服务，实现多人访问同一网址共享数据。

### 改动文件

| 文件 | 改动类型 | 改动原因 |
| --- | --- | --- |
| `server/lan-server.js` | 修改 | `/api/code/check` 成功返回教师会话令牌；已设课堂码后重设需凭令牌或本机回环；新增 `GET/POST /api/roster`（写需教师令牌，名单服务端共享）；`emptyDb()` 增加 `sessions`/`roster`。 |
| `05-实施成果/demo/lan-cloud.js` | 修改 | 保存/读取教师令牌，新增 `getTeacherToken/saveRoster/loadRoster`；`api()` 自动附加分享平台 `sharecode`。 |
| `05-实施成果/demo/mock-cloud.js` | 修改 | 增加同名 `getTeacherToken/saveRoster/loadRoster` 以保持接口一致，单机模式名单跨刷新保留。 |
| `05-实施成果/classflow.js` | 修改 | 确认导入后调用 `saveRoster()`；教师进入时 `restoreTeacherRoster()` 恢复名单；教师工作台新增「重设课堂码」。 |
| `index.html` | 修改 | 样式与核心脚本按当前访问码自动附加 `sharecode`；文档链接同步；按钮与说明改为在线共享三步流程。 |
| `05-实施成果/demo/verify-demo.js` / `verify-lan.js` | 修改 | 新增分享码适配、名单共享、教师令牌断言（56/56、46/46）。 |
| `04-详细设计.md` / `06-测试报告.md` / `07-部署交付.md` / `08-AI交互过程证明.md` | 修改 | 补在线共享架构、REG-07/08、在线地址与 I-22/§5.10。 |

### 在线地址与验证

- 在线共享网址：`https://classflow-demo.app.workbuddy.host/?sharecode=TBPLQZ6FNU`（教师先打开设定课堂码 → 教师端导入名单 → 发同一网址给学生参与）。
- 线上实测：首页、中文路径 CSS/JS 资源、设码、验码令牌、名单共享、弹幕、发题、作答、统计全部 HTTP 200；联调数据已 `/api/reset` 清空。
- 仓内回归：`npm test` → 6/6 组通过（11 个 JS 语法、12/12、15/15、56/56、46/46、红线检查）。

---

## [1.5.1-w16] - 2026-12-25 — 修复课堂码死锁，教师退出可一键恢复

用户反馈「为什么课堂码错误或本会话已使用，请重新设定」「教师不小心退出来了怎么办呢？不能再进去了」。根因是 A3 课堂码验证成功后 `usedCodes` 已消费但 `db.code` 未清空，首页持续要求输入已作废的旧码，且首页无重设入口、工作台重设需先进入教师端，形成死锁。

### 改动文件

| 文件 | 改动类型 | 改动原因 |
| --- | --- | --- |
| `server/lan-server.js` | 修改 | `/api/code/check` 成功后将 `db.code` 置空（用过即作废）；`/api/hello` 返回 `hasTeacherSession`；`/api/code` 去掉 `remoteAddress=127.0.0.1` 信任，已有码或已有教师会话时一律凭教师令牌重设，防止在线代理转发误判。 |
| `05-实施成果/demo/lan-cloud.js` | 修改 | 新增 `hasTeacherSession()`，首页据此判断恢复态。 |
| `05-实施成果/demo/mock-cloud.js` | 修改 | 课堂码验证成功后清除待验证码，与服务端行为一致。 |
| `index.html` | 修改 | 教师端状态机改为「设定 / 验证 / 已有教师在线 / 凭令牌恢复教师端」四态；验证失败自动刷新状态；自动回填上次教师姓名。 |
| `05-实施成果/demo/verify-demo.js` / `verify-lan.js` | 修改 | 新增课堂码用过即作废、令牌恢复、防无令牌重设等断言（59/59、51/51）。 |
| `04-详细设计.md` / `06-测试报告.md` / `07-部署交付.md` / `08-AI交互过程证明.md` / `server/README.md` | 修改 | 同步权限边界、REG-07/08、使用步骤与 I-23/§5.11。 |

### 验证

- 线上旧码已清空，重新打开即可由教师设定新码；线上实测「设码→验证→hasCode=false→旧码拒绝→无令牌重设 403→凭令牌重设→新码验证→首页恢复入口」全部通过，联调数据已 `/api/reset` 清空。
- 仓内回归：`npm test` → 6/6 组通过（11 个 JS 语法、12/12、15/15、59/59、51/51、红线检查）。

## [1.6.0-w16] - 2026-12-25 — 课堂实用功能增强与教师卡顿优化

用户反馈五项实际课堂体验问题：弹幕缺少彩色底色飘过效果、页面说明过多、教师端卡顿、学生端缺签到签退且教师端看不到考勤、同设备可换多名签到；并进一步要求发布题目先选题型再显示对应表单。

### 改动文件

| 文件 | 改动类型 | 改动原因 |
| --- | --- | --- |
| `05-实施成果/demo/classflow-demo.css` / `05-实施成果/classflow.js` | 修改 | 六色胶囊底色横向飘过弹幕（按昵称固定配色、同屏限 24 条 + 超时清理）；教师端单一定时器调用 `/api/sync` 聚合增量、并发锁、页面隐藏暂停与 DOM 签名去重消除卡顿；题型表单与学生端题干/选项/主观题作答区、考勤名单与时间渲染。 |
| `index.html` | 修改 | 精简为「上课三步」，删除成果介绍、异常样例与作业材料链接，仅保留实际使用指导。 |
| `server/lan-server.js` | 修改 | 新增 `/api/attendance/in|out|?room=`，按浏览器持久 `deviceId` 去重绑定姓名，同设备换名签到返回 403；题目支持 `choice/judge/subjective` 三种类型并过滤空选项；新增 `/api/sync` 聚合增量接口，学生端题目投影剔除答案列。 |
| `05-实施成果/demo/mock-cloud.js` / `lan-cloud.js` | 修改 | 单机与在线共享两端补齐考勤、同步、提交作答接口，保持 15+ 核心接口一致并自动透传分享码。 |
| `05-实施成果/demo/verify-demo.js` / `verify-lan.js` | 修改 | 新增彩色弹幕、精简首页、聚合增量、签到签退与防同设备多姓名、三种题型与主观题作答断言（72/72、66/66）。 |
| `06-测试报告.md` / `07-部署交付.md` / `08-AI交互过程证明.md` | 修改 | 同步 REG-07/08、使用说明与 I-24 / §5.12 核验记录。 |

### 验证

- 仓内回归：`npm test` → 6/6 组通过（11 个 JS 语法、12/12、15/15、72/72、66/66、9 个交付文件红线检查），证据见 `05-实施成果/tests/evidence/all-tests-output.txt`。
- 在线共享服务保持同一代码形态，课堂联调数据已清空，教师可设新码后直接上课使用。

## [1.6.1-w16] - 2026-12-25 — 原教师反复进出不再误报「已有教师在线」

用户反馈教师退出再进时总弹出「已有教师在线」，实际是原教师本人反复进入。根因是会话仅凭浏览器 localStorage 令牌识别，令牌未读到就把原教师也当成外人挡住。

### 改动文件

| 文件 | 改动类型 | 改动原因 |
| --- | --- | --- |
| `server/lan-server.js` | 修改 | 设码/验码时绑定教师设备 `teacherDevices`；`/api/hello` 增 `teacherSessionValid`；新增 `POST /api/session/resume`（认教师令牌或原教师设备，成功后轮换令牌作废旧令牌，其他设备 403）。 |
| `05-实施成果/demo/lan-cloud.js` / `mock-cloud.js` | 修改 | 设码/验码透传 `deviceId`；新增 `canResumeTeacher()`、`resumeTeacher()`，保持两种形态接口一致。 |
| `05-实施成果/classflow.js` | 修改 | 新增 `resumeTeacher()`；已核验教师「切换身份」后免重输已作废课堂码即可回到教师端。 |
| `index.html` / `05-实施成果/demo/classflow-demo.css` | 修改 | 首页改为「原教师身份已验证 → 恢复教师端」；非原设备改为内联可读提示 +「刷新课堂状态」按钮，不再弹窗死锁；加状态就绪保护。 |
| `04-详细设计.md` / `06-测试报告.md` / `07-部署交付.md` / `08-AI交互过程证明.md` / `server/README.md` | 修改 | 同步身份恢复设计、REG-07/08、73/73 与 72/72、I-25 / §5.13。 |

### 验证

- 仓内回归：`npm test` → 6/6 组通过（11 个 JS 语法、12/12、15/15、73/73、72/72、9 个交付文件红线检查），证据见 `05-实施成果/tests/evidence/all-tests-output.txt`。
- 安全边界不变：一次性课堂码仍只存 SHA-256 哈希、验证成功即作废，不可重放；非原教师设备无法恢复教师端。

## [1.7.0-w16] - 2026-12-25 — 独立主页面、答题确认、教师时段、学生历史恢复与同姓名单设备在线

用户反馈：教师端/学生端仍像悬浮窗且容易退出；教师标注学生请假/缺勤不够简洁迅速、不能第一时间回显到教师主页面；学生答题容易误触需要确认按钮；发布弹幕后教师与学生都要能看到；教师需要发布签到/签退允许时间段，非该时间段学生不能签到/签退；学生退出后历史丢失；不同设备可用同一姓名进入，要求同一姓名只能一台设备在线。

### 改动文件

| 文件 | 改动类型 | 改动原因 |
| --- | --- | --- |
| `05-实施成果/classflow.js` | 修改 | 教师端/学生端改为独立主页面 `#cfLivePage`（`openLivePage/closeLivePage/ensureLivePage`），进入即全屏主视图、头部显示角色与「返回首页」，替代悬浮窗；首页角标按主页面可见性显示「教师端在线 / 学生端在线」；教师面板新增「签到/签退时段」发布与清除；新增一键考勤标注（`renderQm*`/`renderQuickMark`/`setAttendanceStatus`）即时回显；学生端显示时段提示；答题改为「先点选 → 确认提交」防误触，提交后禁用；学生历史记录 `HISTORY_KEY` 本地存档 + 服务端按姓名补回（`myHistory/refreshStudentHistoryFromServer`）；弹幕层 `ensureDanmakuLayer()` 在共享模式自动显示，教师弹幕同样飘屏；进入/切换身份调用 `enterRoom/leaveRoom` 校验在线占位。 |
| `server/lan-server.js` | 修改 | 新增 `GET/POST /api/attendance/window`（写需教师令牌、HH:MM 校验、起止成对、支持跨零点），`/api/attendance/in|out` 在开放时段外返回 403；新增 `POST /api/enter`（同一姓名仅一台设备在线，其他设备 409）与 `POST /api/leave`（切换身份释放），`/api/sync` 心跳续期但不抢占他人占位；`/api/answers?room=&name=` 支持按姓名取回本人答卷；`/api/reset` 同步清空内存占位；`/api/hello` 返回 `teacherSessionValid`。 |
| `05-实施成果/demo/lan-cloud.js` | 修改 | 新增 `enterRoom/leaveRoom/fetchAttendanceWindow/saveAttendanceWindow/fetchMyAnswers`，`sync()` 透传角色/姓名/设备；请求自动附加 `sharecode`。 |
| `05-实施成果/demo/mock-cloud.js` | 修改 | 单机模式补齐同名接口与内存 `presence`、签到/签退时段校验、按姓名取答卷，保持三种运行形态接口一致。 |
| `05-实施成果/demo/classflow-demo.css` | 修改 | 新增独立主页面、角标、时段发布、一键考勤、答题确认、学生历史与弹幕层样式。 |
| `index.html` | 修改 | 教师端/学生端入口改为进入独立主页面；内联提示与「刷新课堂状态」；原教师一键恢复。 |
| `05-实施成果/tests/export-classroom-data.js` | 新增 | 零依赖导出器：自动启动临时 `lan-server.js` 跑设码→验码→名单→签到/签退→弹幕→选择/判断/主观三类题→作答全流程，导出 `data/<日期>/` 5 份 JSON。 |
| `data/2026-12-25/` | 新增 | 四类过程数据入仓：`ISAD-2026-roster.json`、`ISAD-2026-attendance.json`、`ISAD-2026-danmaku.json`、`ISAD-2026-questions.json`、`ISAD-2026-answers.json` 与 `README.md`（路径、字段口径、提交频率、冲突处理与隐私边界）；沿用教师授权的 75 条真实名单。 |
| `run-all-tests.js` | 修改 | 扩为 7 组：新增第 6 组过程化课堂数据完整入仓校验，红线检查顺延为第 7 组。 |
| `05-实施成果/demo/verify-lan.js` | 修改 | 新增在线占位 409/释放、教师发布与清除签到签退时段、时段外 403、按姓名恢复答卷、接口齐备扩展等断言（96/96）。 |
| `04-详细设计.md` / `06-测试报告.md` / `07-部署交付.md` / `08-AI交互过程证明.md` / `server/README.md` | 修改 | 补 §4.6 课堂秩序与公平性补强、REG-08 96/96、D7 版本与 I-26、D8 §5.14、教师设备恢复说明。 |

### 验证

- 仓内回归：`npm test` → 7/7 组通过（12 个 JS 语法、12/12、15/15、73/73、96/96、数据入仓校验、9 个交付文件红线检查），证据见 `05-实施成果/tests/evidence/all-tests-output.txt`。
- 数据导出：`node 05-实施成果/tests/export-classroom-data.js` → `data/2026-12-25/` 5 份 JSON + README。
- 在线共享链接仍为历史发布版本，需用户明确同意后再覆盖发布。

## [1.7.1-w16] - 2026-12-25 — 修复 .xlsx 名单无法读取与一键考勤列表只显示 6 人

用户反馈「名单怎么上传不了，到底要勾选什么」「本地目录选哪里」以及「总75但只显示这几个」。根因有二：① `classflow.js` 读取 `.xlsx` 时动态加载 `../vendor/xlsx.full.min.js`，本仓库独立部署没有该外部库，导致 `.xlsx` 一律报「解析库加载失败」；② 一键考勤 `renderQmList()` 对无搜索关键词的情况写死 `.slice(0, 6)`，且 `.cf-qm-list` 限制 `max-height:220px`，75 人只露出约 5–6 行。另外在线课堂模式下仍显示「写入本地目录 / 上传到线上仓库」旧按钮，让教师误以为还要选本地目录或填 GitHub 令牌。

### 改动文件

| 文件 | 改动类型 | 改动原因 |
| --- | --- | --- |
| `05-实施成果/classflow.js` | 修改 | 内置零依赖 `.xlsx` 读取 `parseXlsxBuffer()`（ZIP 中央目录 + `DecompressionStream("deflate-raw")` + XML 解析 sharedStrings/首个工作表，输出 CSV）；导入弹窗选择 `.xlsx` 后自动读取并生成预览，并显示内联状态 `#cfFileMsg`；格式化提示说明「先选文件或粘贴 → 预览确认列对应 → 确认导入」，无需勾选额外选项；`renderQmList()` 去掉 `.slice(0,6/8)` 改为列出全部符合条件的学生并显示「共 N 人」；在线共享模式隐藏「写入本地目录 / 上传到 GitHub 仓库」，改为自动同步说明；教师名单状态/备注/一键考勤改动同步调用 `saveRoster()`。 |
| `05-实施成果/demo/classflow-demo.css` | 修改 | `.cf-qm-list` 去掉 `max-height/overflow`，改为自适应两列网格（窄屏单列），新增 `.cf-qm-count` 计数行。 |
| `05-实施成果/demo/verify-demo.js` | 修改 | 新增「xlsx 读取内置零外部依赖」「内置读取真实 `.xlsx` 名单并自动匹配列 75 行全部可导入」「一键考勤列表不再截断为 6 人」3 条断言（76/76）。 |
| `06-测试报告.md` / `07-部署交付.md` / `08-AI交互过程证明.md` | 修改 | 同步 REG-07 76/76、版本标签与 I-27 / §5.15。 |

### 验证

- 内置解析真实 `学生名单-ISAD-2026.xlsx`：首行表头正确映射为 序号/学号/姓名/专业/状态/备注，75 行全部通过校验、0 跳过。
- `npm test` → 7/7 组通过（12 个 JS 语法、12/12、15/15、76/76、96/96、数据入仓校验、红线检查）。

## [1.8.0-w16] - 2026-12-25 — 弹幕单次飘过且仅课堂内可见、每节课答题正确率与课后课堂报告

用户反馈：弹幕不要循环播放，发完直接飘过去就没了；登录页不应看到弹幕，进入这节课才看到这节课的弹幕；统计每节课答题正确率，结束后形成课堂报告，教师端要十分详细，学生端也能看到。

### 改动文件

| 文件 | 改动类型 | 改动原因 |
| --- | --- | --- |
| `05-实施成果/classflow.js` | 修改 | 弹幕层只在进入独立课堂主页面后显示（`openLivePage` 调 `ensureDanmakuLayer`，`closeLivePage` 调 `hideDanmakuLayer`），首次同步只记录游标不重播进入前的旧弹幕；`applyDmDelta` 按 `id > lastDm` 去重，同一弹幕只飘一次；删除原本地弹幕的随机种子定时循环（`SEEDS` interval），弹幕发送后单次飘过并自动移除；新增课堂报告界面：教师端 `#cfReportBox` 显示课堂状态、总正确率、题目平均正确率与「查看详细报告 / 结束课堂并生成报告 / 重新开放课堂」，`renderTeacherReport` 输出总览卡片、每题正确率/选项分布/答错学生/未作答学生、学生个人统计表、弹幕统计；学生端显示课堂报告入口，`renderStudentReport` 输出个人作答/正确率、班级总览与每题正确率/我的作答/解析。 |
| `server/lan-server.js` | 修改 | 新增 `buildReport`/`studentReport`；`GET /api/report`（教师令牌返回详细报告，学生仅课堂结束后按姓名返回本人投影，不含他人姓名与答卷）、`POST /api/report/end`（需教师令牌，固化报告到 `db.reports[room]`）、`POST /api/report/reopen`（需教师令牌，重新开放）；`/api/sync` 增加 `dmMax` 与 `ended`。 |
| `05-实施成果/demo/lan-cloud.js` | 修改 | 新增 `fetchReport/endClass/reopenClass`（学生投影带姓名不带教师令牌，避免同设备教师令牌误取详细报告）。 |
| `05-实施成果/demo/mock-cloud.js` | 修改 | 单机模式补齐同名报告接口与本地统计、`reports` 持久化、`sync` 返回 `dmMax` 与 `ended`，与局域网服务端口径一致。 |
| `05-实施成果/demo/classflow-demo.css` | 修改 | 弹幕层仅 `body.cf-live-active` 显示（`body:not(.cf-live-active) .cf-danmaku{display:none}`）、修正弹幕层叠；新增 `.cf-rpt-*` 课堂报告样式（卡片、表格、个人/题目块）。 |
| `05-实施成果/demo/verify-demo.js` | 修改 | 新增弹幕单次飘过/仅课堂可见、课堂报告界面断言；新增单机模式课堂报告闭环（未结束学生不可见、仅教师可结束、实时统计 50%、结束后学生投影、重新开放）7 条（85/85）。 |
| `05-实施成果/demo/verify-lan.js` | 修改 | 新增课堂报告 13 条断言：实时报告正确率 50%、按题正确率与错答/未作答名单、学生个人统计、非教师不可结束、教师结束固化、`sync` 返回 `ended/dmMax`、学生投影与隐私隔离、重新开放、接口齐备扩展（110/110）。 |
| `04-详细设计.md` / `06-测试报告.md` / `07-部署交付.md` / `08-AI交互过程证明.md` | 修改 | 补 §4.6 弹幕单次与课堂报告设计、REG-07 85/85、REG-08 110/110、D7 版本与 I-28、D8 §5.16。 |

### 验证

- 仓内回归：`npm test` → 7/7 组通过（12 个 JS 语法、12/12、15/15、85/85、110/110、数据入仓校验、9 个交付文件红线检查），证据见 `05-实施成果/tests/evidence/all-tests-output.txt`。
- 课堂报告口径：仅统计已发布题目；同一学生对同一题多次提交取最后一次；选项/判断题按 `answer_index` 判正确；主观题只统计提交数不计正确率；正确率 = 答对人数 / 作答人数（无作答显示 —）。
- 线上分享链接待用户确认后重新发布覆盖。

## [1.8.1-w16] - 2026-12-25 — 修复签退后可反复签到、学生每条弹幕颜色不同

用户反馈：学生端可以反复签到后签退，修复这个 bug；改成学生每次发送的弹幕颜色都不同。

### 改动文件

| 文件 | 改动类型 | 改动原因 |
| --- | --- | --- |
| `server/lan-server.js` | 修改 | `/api/attendance/in` 在幂等检查后新增「已签退设备不可再次签到」：若 `attendanceLog` 存在该 `deviceId` 的 `out` 记录，返回 403 `repeated: true`「本设备已完成签到与签退，本节课不能重复签到」，避免签到→签退→再签到循环抬高考勤计数。 |
| `05-实施成果/demo/mock-cloud.js` | 修改 | 单机模式 `checkIn()` 同步相同校验，三种运行形态行为一致。 |
| `05-实施成果/classflow.js` | 修改 | 新增 `dmColorFor(dmId, nick)`：按弹幕消息 `id` 对六色色板取模轮换，同一学生连续发送的弹幕颜色各不相同，且教师端与学生端显示同一条弹幕颜色一致；`shoot(text, nick, dmId)` 接收消息 id，`applyDmDelta` 传 `r.id`，`sendLive` 从发送响应取 `row.id`；签退后学生端状态显示「本节课签到签退已完成」，重复签到由服务端拒绝并提示。 |
| `05-实施成果/demo/verify-lan.js` | 修改 | 新增「签退后同设备同名不能重复签到（403 repeated）」「重复签到被拒后考勤计数不变」2 条断言（112/112）。 |
| `05-实施成果/demo/verify-demo.js` | 修改 | 新增「学生每条弹幕颜色不同（按消息 id 轮换六色）」静态断言与单机模式签退后重复签到被拒、计数不变 2 条运行时断言（88/88）。 |
| `04-详细设计.md` / `06-测试报告.md` / `07-部署交付.md` / `08-AI交互过程证明.md` | 修改 | 同步 §4.6 签退后禁重复签到与弹幕变色、REG-07 88/88、REG-08 112/112、D7 版本与 I-29、D8 §5.17。 |

### 验证

- `npm test` → 7/7 组通过（12 个 JS 语法、12/12、15/15、88/88、112/112、数据入仓校验、9 个交付文件红线检查）。

## [1.9.0-w16] - 2026-12-25 — 签到签退时段防冲突且默认开启时间限制、结束课堂刷新课堂码并清空互动数据

用户反馈：① 教师设置签到/签退时间段时不能有冲突，默认开启时间限制，非时间内学生不能签到；② 结束课堂后仍停留在原页面，应该直接刷新课堂码。

### 改动文件

| 文件 | 改动类型 | 改动原因 |
| --- | --- | --- |
| `05-实施成果/classflow.js` | 修改 | 新增 `attWindowError()`：HH:MM 格式、起止成对、开始≠结束、签到与签退两段不得重叠/包含/跨越次日签到（按分钟环形距离计算，兼容跨零点），冲突时「发布时段」拦截并 toast + 内联红字 `#cfWinErr`；移除「启用时间段限制」勾选框，界面固定提示「时间限制默认开启」，保存一律 `enabled: true`；`renderAttWindow` 输入时实时校验；结束课堂动作先二次确认，成功后停止同步、关闭页面、清除身份并 `location.reload()` 回到首页重新设定新课堂码，按钮文案改为「结束课堂并刷新课堂码」。 |
| `server/lan-server.js` | 修改 | 新增 `attWindowError()`，`POST /api/attendance/window` 强制校验冲突/相同/成对并始终写入 `enabled: true`；`inAttWindow()` 去掉 `enabled` 关闭旁路，已发布时段即强制校验，未设签到时段时签到返回 403「教师尚未设置签到时段」；`POST /api/report/end` 固化报告后清空本房间题目/答卷/弹幕/考勤/时段与在线占位，并作废旧课堂码（`code/usedCodes/sessions/teacherDevices` 清空），返回 `codeRefreshed/sessionCleared`；`POST /api/code` 新课堂首次设码时清理上节课固化报告。 |
| `05-实施成果/demo/mock-cloud.js` | 修改 | 单机模式同步 `attWindowError/inWindow/saveAttendanceWindow`（冲突拒绝、默认 `enabled: true`、非时段签到拒绝、未设签到时段拒绝）；`endClass()` 固化报告后清空本机互动数据并作废旧课堂码；`setDemoCode()` 首次设新码时清理上节课报告，三种形态口径一致。 |
| `05-实施成果/demo/classflow-demo.css` | 修改 | 新增 `.cf-win-note` 说明与 `.cf-win-err` 内联校验错误样式。 |
| `05-实施成果/demo/verify-lan.js` | 修改 | 时段断言扩为 12 条：重叠冲突 400、包含冲突 400、起止相同 400、不传 enabled 仍默认开启、非时段签到 403、不冲突时段发布、当前时段签到 200、清除时段；结束课堂新增断言：旧教师会话失效 403、课堂码与会话清空、互动数据清空、新课堂可无令牌直接设新码、新码生效后旧报告清理（120/120）。 |
| `05-实施成果/demo/verify-demo.js` | 修改 | 新增单机断言：结束课堂返回 `codeRefreshed`、旧课堂码作废、互动数据清空；时段冲突被拒、默认开启时间限制、非时段签到被拒（93/93）。 |
| `index.html` | 修改 | 首次设码提示补充「结束课堂后将自动回到这里重新设码」。 |
| `04-详细设计.md` / `06-测试报告.md` / `07-部署交付.md` / `08-AI交互过程证明.md` | 修改 | 同步 §4.6 时段默认开启与防冲突、结束课堂刷新课堂码（I-30）、REG-07 93/93、REG-08 120/120、D7 版本与 D8 §5.18。 |

### 验证

- `npm test` → 7/7 组通过（12 个 JS 语法、12/12、15/15、93/93、120/120、数据入仓校验、9 个交付文件红线检查），证据见 `05-实施成果/tests/evidence/all-tests-output.txt`。
- 时段规则：签到与签退任一段重叠/包含/跨越次日签到均拒绝；只填一段允许；开始=结束拒绝；发布后默认 `enabled: true`，非时段签到/签退 403。
- 结束课堂：固化报告供课后查看，清空本房间互动数据并作废旧课堂码与教师会话，前端自动返回首页重新设码；设新码后上节课报告清理，全新一节课开始。


## [1.10.0-w16] - 2026-12-25 — 优化「已有教师在线」判定：TTL 活跃心跳、离线释放与旧设备解绑

用户反馈：已有教师在线的判定需要优化（此前只要有历史教师会话就永久判为在线，教师关闭页面后仍阻塞新课堂设码）。

### 改动文件

| 文件 | 改动类型 | 改动原因 |
| --- | --- | --- |
| `server/lan-server.js` | 修改 | `emptyDb()` 增 `sessionSeen`；新增 `TEACHER_TTL`（默认 150000ms，可用 `CLASSROOM_TEACHER_TTL_MS` 覆盖）、`sessionExists/touchSession/teacherOnline`；`/api/hello` 改以 TTL 内活跃会话计算 `hasTeacherSession/teacherOnline`，状态查询不续期，`teacherSessionValid` 按会话存在或绑定设备判定（离线仍可恢复）；`validTeacherToken` 续期；新增 `GET /api/teacher/ping` 心跳、`POST /api/teacher/offline` 主动离线（仅置 `sessionSeen=0` 保留恢复凭据）；`/api/sync` 教师身份带令牌时续期；`POST /api/code` 首次设码条件改为 `!db.code && !teacherOnline()`，成功后清空 `sessions/sessionSeen/teacherDevices` 并重新绑定当前设备；`/api/session/resume`、`/api/code/check` 维护 `sessionSeen`；结束课堂清空 `sessionSeen`。 |
| `05-实施成果/demo/lan-cloud.js` | 修改 | 新增 20 秒教师在线心跳（独立于页面可见性与聚合轮询，切到 PPT/其他标签页仍在线）、`pagehide` 离线上报；`sync()` 教师身份附带令牌；`canResumeTeacher()` 改看 `teacherSessionValid`（与是否在线解耦）；`setDemoCode/resumeTeacher/checkTeacherCode/clearAll/leaveRoom` 同步心跳与离线状态。 |
| `index.html` | 修改 | `canResume()` 只认本设备可恢复标记，不再要求教师当前在线；「已有教师在线」文案说明自动刷新，阻塞态每 3 秒刷新状态；原教师离线超时后自动切换为「设定本次课堂码」。 |
| `05-实施成果/demo/verify-lan.js` | 修改 | 新增心跳续期、无效令牌心跳 403、主动离线、离线仍可恢复、聚合轮询续期、新课堂设码清旧设备绑定等 9 条断言；新增独立短 TTL 服务（`CLASSROOM_TEACHER_TTL_MS=2000`）15 条断言验证真实超时：持续心跳不再误判离线、超时自动离线、离线新教师可设码、旧设备/旧令牌失效、新教师在线期间仍禁止无令牌设码（120 → 144）。 |
| `04-详细设计.md` / `06-测试报告.md` / `07-部署交付.md` / `08-AI交互过程证明.md` | 修改 | 同步 §4.6 教师在线判定（I-31）、REG-08 144/144、D7 版本与说明、D8 I-31 与 §5.19。 |

### 验证

- `npm test` → 7/7 组通过（12 个 JS 语法、12/12、15/15、93/93、144/144、数据入仓校验、9 个交付文件红线检查）。
- 在线判定口径：会话最近活跃（写接口/心跳/sync）在 TTL 内才算在线；`/api/hello` 查询不续期；教师关闭/刷新页面立即上报离线，异常断开由 TTL 兜底；离线会话保留凭据供原设备恢复，新教师设码或结束课堂后旧会话/旧设备全部失效。
- 课堂号与课堂码语义：课堂号是数据分区标识（默认 `ISAD-2026`），不需要每次不同；课堂码是教师进入的一次性口令，结束课堂后清空需重新设定，但也不要求每次不同（仅存哈希且一次性使用）。


## [1.11.0-w16] - 2026-12-25 — 课堂码可沿用、非课堂期间学生无法进入（课堂进行状态 + 教师在线宽限）

用户要求：① 发布到线上；② 课堂码可以沿用；③ 非课堂期间学生无法进入。

### 改动文件

| 文件 | 改动类型 | 改动原因 |
| --- | --- | --- |
| `server/lan-server.js` | 修改 | `emptyDb()` 增 `lastCode`、`classActive`、`classSeenAt`；新增 `classOpen(room)`：`classActive` 为真且存在教师有效在线（或在 `TEACHER_TTL` 宽限内）且该课堂无固化结束报告才算课堂进行中；`/api/code/check` 与 `/api/session/resume`、`/api/report/reopen` 置 `classActive:true` 并更新 `classSeenAt`、清理上节固化报告；`/api/code/check` 记住 `lastCode`；`/api/report/end` 置 `classActive:false` 并恢复 `db.code = lastCode`（课堂码沿用，结束期间原码保留可再次验证）、清空会话/教师设备/互动数据；`/api/code` 设码条件改为 `!teacherOnline() && !classOpen()`，非课堂期间可直接设新码（覆盖沿用码）；`/api/enter`、`/api/danmaku`、`/api/answers`、`/api/attendance/in|out` 对学生校验 `classOpen` 否则 403；`/api/sync` 学生身份非课堂期间只返回 `classActive:false` 与 `ended` 不下发数据，正常响应增 `classActive`；`/api/teacher/offline` 记录离线时刻作为宽限起点；`/api/hello` 增 `classActive`。 | 非课堂期间（未开课、已结束、教师离开超过 TTL）学生端无法进入、不能发弹幕/答题/签到；课堂码结束课堂后保留可沿用；教师刷新页面/短暂离线不打断课堂，离开超时后课堂自动失效，新教师仍可设新码。 |
| `05-实施成果/demo/mock-cloud.js` | 修改 | 新增 `LAST_CODE_KEY`、`classOpen()`；`checkTeacherCode` 成功后置 `classActive:true`、记住 `lastCode`、清上节报告；`endClass` 置 `classActive:false`、恢复课堂码 `CODE_KEY`（沿用）、清空 `usedTeacherCodes`；`setDemoCode` 非课堂期间设新码清上节报告；`enterRoom` / `sendDanmaku` / `submitAnswer` / `checkIn` / `checkOut` 对非课堂期间学生拒绝；`sync` 学生非课堂期间返回 `classActive:false` 与 `ended`；`reopenClass` 置 `classActive:true`；`clearAll` 重置 `classActive/reports` 并清 `LAST_CODE_KEY`。 | 单机模式与在线共享同口径：课堂码沿用、非课堂期间学生无法进入与互动。 |
| `05-实施成果/classflow.js` | 修改 | 新增 `handleStudentClassClosed(d)` 与 `applyStudentEndedUI(ended)`：学生端同步收到 `classActive:false` 即停止轮询——若在课堂主页面则切换只读结束态（题目区提示、禁用弹幕输入、刷新报告区可继续看课堂报告），若仅残留身份（刷新后在首页）则清除身份返回首页；`startLiveSync` 重置 `state.live.ended`；`sendLive`/签到/签退在结束态拦截；`openStudentPanel` 结束态直接呈现只读态；结束课堂确认/提示文案改为「停止学生端进入与互动、课堂码保留可沿用」；`endClass` 按钮文案改「结束课堂并生成报告」；重设码提示改为可沿用原码或另设。 | 学生端非课堂期间不再停留互动；教师结束课堂后明确提示课堂码沿用。 |
| `index.html` | 修改 | 首页提示更新：验证开课后学生才能进入、结束课堂后学生端停止进入、原课堂码仍可沿用；学生端提示「仅在教师开课期间可进入」；「上课三步」第②③步同步说明。 | 让教师/学生一眼看懂课堂期间与课堂码沿用规则。 |
| `05-实施成果/demo/verify-lan.js` | 修改 | 新增断言：未开课/结束课堂后/仅设新码未验证/教师离开超时后学生不能进入、不能发弹幕签到、学生端同步只返回 `classActive:false`；结束课堂后课堂码沿用（`hasCode:true`）、原码可重新验证开课并清理上节报告；新教师无令牌设新码后须验证才开课；TTL 场景下课堂自动失效与新教师开课后学生恢复可进入（164/164）。 | 覆盖课堂码沿用与非课堂期间限制。 |
| `05-实施成果/demo/verify-demo.js` | 修改 | 新增断言：单机模式未开课/结束课后学生无法进入、非课堂期间学生同步无数据、不能发弹幕/签到；结束课堂后课堂码沿用（`hasDemoCode:true`）、原码可重新开课并清理上节报告；前端含 `handleStudentClassClosed/applyStudentEndedUI` 与首页沿用说明文案（104/104）。 | 覆盖单机模式与首页文案。 |
| `04-详细设计.md` / `06-测试报告.md` / `07-部署交付.md` / `08-AI交互过程证明.md` | 修改 | 同步 §4.6 课堂进行状态与课堂码沿用（I-32）、REG-07 104/104、REG-08 164/164、D7 版本与说明、D8 I-32 与 §5.20。 | 文档与实现、测试、部署一致。 |

### 验证

- `npm test` → 7/7 组通过（12 个 JS 语法、12/12、15/15、104/104、164/164、数据入仓校验、9 个交付文件红线检查），证据见 `05-实施成果/tests/evidence/all-tests-output.txt`。
- 课堂码沿用：结束课堂后原课堂码保留为待验证码（`hasCode:true`，旧会话/旧教师设备仍清空），教师回首页输入原码即可验证开下一节课并清理上节报告；无教师在线且非课堂期间也可直接另设新码。
- 非课堂期间学生无法进入：教师未验证开课、已结束课堂、或教师离线超过 TTL（默认 150s，刷新页面/切标签有约 150s 宽限不打断课堂）时，`/api/enter`、弹幕、作答、签到签退均返回 403，`/api/sync` 学生端只收到 `classActive:false` 并停止互动。

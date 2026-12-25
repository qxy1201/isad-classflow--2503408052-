# 过程化课堂数据入仓示例（2026-12-25）

本目录是任务书 2.4「方向 1：过程化课堂数据保存在 GitHub 仓库」的**完整四类数据**入仓示例，由零依赖导出器 `05-实施成果/tests/export-classroom-data.js` 在本地自托管服务上跑一遍完整课堂流程后生成，可被判卷人直接阅读与复现。

## 1. 文件路径与格式

| 文件 | 内容 | 核心字段口径 |
| --- | --- | --- |
| `ISAD-2026-roster.json` | 名单（75 条授权真实名单） | `序号 / 学号 / 姓名 / 专业 / 状态 / 备注`（六字段，与 `classflow.js:rosterJson()`、D4 §1.3 一致） |
| `ISAD-2026-attendance.json` | 考勤状态、签到/签退名单与时间、考勤流水 | `deviceId（去重锚点）/ nickname / room / inTime / outTime` + `count` + `log` |
| `ISAD-2026-danmaku.json` | 弹幕与投稿 | `id / room / content / nickname / visible / created_at` |
| `ISAD-2026-questions.json` | 随堂题目（选择 / 判断 / 主观） | `id / room / type / stem / options / answer_index（教师端字段）/ explanation（教师端字段）/ published / created_at` |
| `ISAD-2026-answers.json` | 答卷与统计结果 | `id / question_id / room / display_name / choice / text / created_at` + `统计` |

每个文件均带 `课程 / 课堂号 / 数据日期 / 更新时间 / 来源 / 隐私边界 / 字段口径` 元数据，UTF-8 JSON，可读、可版本化、可追溯。第一阶段（2026-12-18）的仅名单示例保留在 `../2026-12-18/ISAD-2026-roster.json`，便于对比演进。

## 2. 提交频率与冲突处理

- **提交频率**：每次确认导入名单、考勤变更或一轮课堂互动结束后，按当天日期目录生成/覆盖对应文件；同日多次变更以文件内 `更新时间` 最新者为准（覆盖式提交，Git 历史可回溯）；跨日另建目录，不覆盖前一日数据。
- **冲突处理**：在线端沿用 `getOnlineSha()/putOnline()` 的 SHA 条件更新；若判卷人手工修改后与导出冲突，提示人工合并，不强推覆盖。本地归档由导出器整目录一次写入，无并发写冲突。
- **复现命令**（仓内运行、零外部依赖、不写课程组线上云端）：

```bash
node 05-实施成果/tests/export-classroom-data.js 2026-12-25
```

脚本在 `05-实施成果/tests/.tmp-export-db-<pid>.json` 启动临时服务端，跑完名单导入 → 签到/签退 → 弹幕 → 三类发题 → 作答后导出并删除临时库，所有产物不离开本仓库。

## 3. 隐私边界与安全说明

- 名单主体采用教师以「测试数据」名义公开发布（DSDH-ar/ISAD commit `422684c`，签名已验证）、并经项目所有者明确授权纳入的 75 条真实名单；来源与授权详见 `05-实施成果/tests/fixtures/来源说明.md`。
- 原始名单另有的「班级」列按六字段入仓口径**未写入**；弹幕与答卷使用真实姓名/昵称而非学号，不含身份证号、联系方式等敏感字段。
- **课堂码明文不入库**（线下发放、环境变量 `ISAD_DEMO_CODE` 注入，服务端仅存 SHA-256 哈希）。
- `ISAD-2026-questions.json` 为教师归档视图，含 `answer_index/explanation`；运行中的学生端 `GET /api/questions` 与 `/api/sync` 投影**仍剔除答案列**，两者边界不混淆。
- 本目录数据全部来自本地自托管服务自测，**未触碰课程组线上云端生产数据**。

# 接口与角色边界

所有接口位于 `/api` 下，除 `/health` 外均需 `Authorization: Bearer <角色令牌>`。
开发期令牌见 `src/domain/app.mjs` 的 `ROLE_TOKENS`：

| 令牌 | 角色 | 能做什么 |
| --- | --- | --- |
| `tok-school` | 校方 | 确认补贴资格、撤回重复申报、餐点结算、校方汇总 |
| `tok-worker` | 值班社工 | 接续核实、交接/归还/重派登记、备餐补偿审核、额外费用核准 |
| `tok-station` | 餐点 | 申报能力与停供、备餐进度、核销、离线凭据、备餐补偿申报 |
| `tok-student` | 学生 | 下单、授权代取、查看本人当日领餐信息、确认接续候选 |
| `tok-volunteer` | 校内志愿者 | 查看授权订单、交接确认 |

时间字段统一为 `YYYY-MM-DDTHH:mm`；窗口为含起点、不含终点。

## 端点清单

### 校方
- `POST /api/profiles` 写入学生当日资格（grant、diet、zones、substitution）
- `POST /api/withdrawals` 撤回重复核销申报
- `POST /api/settlements/:stationId` 餐点日结
- `GET  /api/school-report` 按补贴类别计数的隐私保护汇总

### 餐点
- `POST /api/stations` 申报时段、菜品、忌口 tags、考虑忌口后的余量、每份费用
- `GET  /api/stations/:stationId` 餐点工作台（隐私投影，无补贴类别/身份资料）
- `POST /api/stations/:stationId/prep` 备餐/封餐进度
- `POST /api/stations/:stationId/closure` 停供申报（含 deliverability 与不受影响订单）
- `POST /api/stations/:stationId/redeem` 在线核销（本人码或授权代取）
- `POST /api/stations/:stationId/offline-credentials` 签发离线凭据
- `POST /api/stations/:stationId/offline-delivery` 联网恢复后补传离线交付
- `POST /api/stations/:stationId/prep-claims` 申报单列备餐补偿

### 学生
- `POST /api/orders` 下单（自动校验范围、忌口、窗口、余量与当日补贴唯一）
- `POST /api/delegations` 指定志愿者代取与时间窗
- `POST /api/continuations` 申请接续（旧交付存疑时自动进入待核实）
- `POST /api/continuations/:id/confirm` 确认某一份候选餐（按确认时间先后占用）
- `GET  /api/students/:studentId` 今日去哪领、原码状态、联系人与候选

### 志愿者与社工
- `GET  /api/delegates/:delegate` 仅返回授权给该志愿者的订单
- `POST /api/handovers/confirm` 学生收到餐的交接确认
- `POST /api/returns` / `POST /api/redispatches` 归还与重派登记
- `GET  /api/worker` 待处理告警、blocked 补贴、待审核补偿
- `POST /api/worker/verify-not-consumed` / `verify-consumed` 不确定状态核实
- `POST /api/prep-claims/:id/review` 备餐补偿审核
- `POST /api/extra-fees` 核准接续额外费用（金额+原因）

## 错误约定

错误响应：`{ "ok": false, "error": { "code", "message", "details?" } }`。
竞争失败使用 `OPTION_TAKEN`，并在 `details.feasibleStations` 中返回仍可选择的餐点；
补贴状态冲突使用 `SUBSIDY_STATE` / `SUBSIDY_USED`，权限不足为 403。

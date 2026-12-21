# 六合彩预测系统 - 变更记录

## 当前架构（最新）

`scripts/predictor` 由前端「动态预测 → 一键推送」生成的 `config.json` **完全驱动**，使用与前端相同的 **14 个通用算法**（`hot/cold/cycle/markov/ma/condProb/bayes/apriori/rf/xgboost/lstm/genetic/rl/bandit`），**不再按号码/生肖/头/尾/五行分类型固定模型**，也不再包含旧的波色/单双/大小独立模型。

```text
config.json (types: 任意 号码/生肖/头/尾/五行/自定义 )
   └─ constants.cjs  EFFECTIVE_TYPES / FINAL_COUNT
        ├─ models.cjs     runGenericAlgo(14算法) + simulateTypeModel(按类型参数化)
        └─ predictor.cjs  fuseModels(按权重融合) + runPrediction
             └─ index.cjs  取数→预测→控制台→notifier.cjs 多渠道推送
```

关键行为：
- 每类型的算法勾选与权重 = 前端推送的 `selectedAlgorithms`（权重按总和归一化融合，TopN = `resultCount`；融合支持 `fusionMode`：`weighted` 概率融合默认 / `rank` 排名融合 Borda）
- **生肖/五行按记录日期动态映射**：生肖按立春/农历年（`getZodiacByRecord`），五行按开奖日历年（`getElementByYear`）；目标期号码范围由 `effectiveRanges(type, targetDate)` 动态生成
- **数据源**：kj1868.cc API（nam6 新澳门六合彩，仅 2026 年）+ 旧 HTML 源（123720c，2020-2025 历史数据）
- 数据不足 100 期则失败并推送通知
- 推送渠道：Telegram / Bark / 钉钉 / 飞书 / 企业微信（凭环境变量 `TELEGRAM_BOT_TOKEN`、`BARK_KEY`、`DINGTALK_WEBHOOK`/`SECRET`、`FEISHU_WEBHOOK`、`WEWORK_WEBHOOK_KEY`）
- **定时任务**：北京时间早上 6:30 自动执行

---

## 历史变更摘要

### [2026-12-16] 主码/辅码分层（新增）+ 精简无关功能，脚本侧移除算法自评
- **新增「主码/辅码分层」（仅前端人工查看）**：`DynamicPrediction.tsx` 新增 `computeSlotTiers()`，以「排名槽位」为统计单位，遍历已开奖记录累计各槽位特码命中；
  - 先剔除冷槽（`hitCount=0` 且样本 ≥ 30），剩余**保持融合概率顺序**收录 25 个 → 前 10 主码 + 后 15 辅码；护栏：样本 < 30 期 / 基础码数 < 25 / 无命中时不分层
  - 推荐卡片新增「主码/辅码分层」开关；预测记录写入分层快照 `slotTiers`（用当期之前历史统计），记录弹窗重启后仍可查看，并**保留原推荐码完整码组**
  - 该功能不写入 `config.json`、不影响脚本推送
- **前端移除**：「特码在推荐号码中的位置分布（前/中/后三段）」、「期际命中率趋势图」（同时移除 recharts 依赖引用与 `TREND_COLORS`）、**V1 经典穷举回测**（按钮 + 弹窗 + `runExhaustiveBacktest` 相关状态/记录，`lottery_backtest_history` 不再使用），保留 V2 Walk-Forward 回测（「回测验证」）
- **脚本侧移除算法自评（`typeHits`）**：`predictor.cjs` 不再计算/返回 `typeHits`，`index.cjs` 去除终端自评打印与记录字段，`notifier.cjs` 推送模板去掉「最近一期算法自评」段（此改动同 302c1be，本条补充归档；返回字段统一为 `typeResults / finalNumbers / finalCount / baseSeed / targetDate`）
- 文档 `SYSTEM_RECORD.md` 同步：删除已移除功能条目，新增 4.6「主码/辅码分层」，回测章节仅保留 V2，记录落盘对照表更新

### [2026-10-23] 对齐「范围命中」：排名融合 + 调权 TopN 夹紧 + 回测置信区间
- **新增排名融合（`fusionMode: 'rank'`）**：`predictor.cjs fuseModelsRaw` 与前端 `runPrediction` 同步支持 Borda 式排名融合（`rank_c = 1 + 概率严格更大的类别数`，分数 `(C-rank)/(C-1)` 再加权归一化）；`constants.cjs cleanPushedTypes` 透传并夹紧 `fusionMode`（非法值回落 `weighted`）；一致性自检新增场景 4 覆盖
- **自动调权目标夹紧**：`models.cjs evaluateAlgorithmOOS` 的 TopN 夹紧到 `[1, 分类数-1]`（与前端 `computeTopN` 一致），避免 resultCount ≥ 分类数时命中率恒为 1、权重无法区分算法优劣
- 前端同步：类型卡片新增「融合方式」切换（概率/排名）、自动调权使用夹紧 TopN、V2 回测新增 Wilson 95% 置信区间与 OOS 样本量、命中统计新增期际命中率趋势图

### [2026-10-19] 回测增强：V2 记录持久化 + V1 单类型回测 + 数值全自定义
- **V2 回测记录**：每次成功回测自动写入 `lottery_backtest_v2_history`（≤20 条，含完整 `BacktestResultV2` + 类型快照）；面板新增「历史回测记录」，可查看摘要（类型 / Top1 / 窗口数 / 过拟合 / 参数 / 时间）、恢复完整结果与参数、单条删除 / 清空；类型已被删除时用快照兜底展示
- **V1 支持单类型回测**：新增「回测类型」下拉（全部已启用 / 指定类型）；`runExhaustiveBacktest` 新增 `options.topN` 覆盖
- **数值参数全部可自定义**：V1 增加推荐个数 TopN（留空自动）；V2 高级参数新增窗口步长、最大模型数、最小样本、随机种子、TopN 评估列表，手动修改后模式自动标记为「自定义参数」
- 历史记录恢复时修正 `Infinity/NaN` 指标，避免 JSON 序列化后渲染异常

### [2026-10-16] 质量工具链 + 启动自清洗 + 预测 memo
- **新增 ESLint 9（flat config）/ Prettier 3 / Vitest 2**：`eslint.config.js`（区分 TS / CommonJS / ESM / backend）、`.prettierrc.json`、`.prettierignore`、`vitest.config.ts`；npm 脚本 `lint`/`lint:fix`/`format`/`format:check`/`test`/`test:watch`（Prettier 仅配置，不批量重排存量代码）
- 新增单元测试：`tests/fixtures.ts`（确定性 LCG 数据）、`tests/dynamic.test.ts`（前端引擎：`computeTopN` 夹紧、`runPrediction` 确定性、`autoTuneWeightsV2` 归一化）、`tests/script.test.ts`（脚本引擎，`createRequire` 加载 `.cjs`：`clampResultCount`/`clampFinalCount`、`autoTuneWeightsV2`、`runPrediction` 确定性）
- **`constants.cjs` 启动自清洗**：丢弃缺失/空 `categories` 的类型、`numberRanges` 与 `categories` 对齐、去重并剔除未知算法 id、夹紧 `resultCount`/`topN`/`FINAL_COUNT`(1–49)，仅内存修正，被修正时 console 提示
- **前端预测/调权结果 memo**：新增 `src/utils/memoize.ts`（`createArrayMemo`，WeakMap + 配置 key 缓存）；`DynamicPrediction` 的 `runPrediction` / `autoTuneWeightsV2` 按「数据引用 + 配置 key」缓存，数据数组换引用即自动失效，避免重复昂贵计算
- **CI 扩展**：`.github/workflows/consistency.yml` 增加 `npm run lint`、`npm run test`、`npm run build:frontend` 校验步骤
- 顺带修复：`electron.cjs` 将 `https`/`http` 的 `require` 提到模块级（原在 `crawlLotteryData` 内声明却被兄弟函数 `fetchUrl` 使用，运行时会 `ReferenceError`）；清理全部 ESLint 告警（未用变量/参数、`prefer-const`、`no-useless-escape`、`no-irregular-whitespace`、`no-unused-expressions`，并对 react-refresh 导出与两处挂载期 effect 做显式约定），**现 `npm run lint` 全绿（0 error / 0 warning）**

### [2026-10-16] 前后端自动调权/预测全面对齐 + 一致性自检
- **自动调权升级为 V2**：`models.cjs` 用 `autoTuneWeightsV2`（`bayesianPosteriorMean`/`smoothWeight`/`evaluateAlgorithmOOS`）替换旧 `evaluateAlgorithmsSampleOut`+`autoTuneWeights`，与前端 `src/engine/weight/autoWeight.ts` 逐行一致（Bayesian 后验 + 平滑 α=0.8 + 仅 OOS + 最小样本 20）
- `predictor.cjs`：`runPrediction` 改调 `autoTuneWeightsV2`
- **融合对齐**：`fuseModelsRaw` 算法集改为「`selectedAlgorithms ∩ 已知算法`」，缺省权重 `0.1`，不再按 `weight>0` 过滤（权重 0 的算法仍占位，避免 seed 偏移错位）
- **目标期日期对齐**：脚本 `estimateTargetDate` 由「最后一期 +2 天」改为 **+1 天**，与前端一致（影响生肖/五行号码段）
- 前端 `buildPushConfig`：推送 `selectedAlgorithms` 时按「全局启用」过滤，使脚本算法集与本地端一致
- **新增一致性自检** `scripts/predictor/consistency.cjs`（`npm run consistency`）：用 esbuild 打包前端引擎，与脚本引擎跑同一确定性数据 + 类型配置，逐字段比对预测与调权结果
- 新增 CI `.github/workflows/consistency.yml`（改动相关文件时自动 `npm run typecheck` + `npm run consistency`）

### [2026-09-23] 脚本 predictor 与前端动态预测全面对齐
- `models.cjs` 新增「样本外评估 `evaluateAlgorithmsSampleOut`」+「自动调权 `autoTuneWeights`」，与前端同名函数逐行一致
- `predictor.cjs` 重写：新增 `clampResultCount`/`clampFinalCount`（与前端夹紧规则一致）、`estimateTargetDate`/`getPredictionRanges`（生肖五行动态号码段对齐前端）、新接口 `runPrediction(data, finalCount, types, {useAutoWeight, print})`
- 返回字段统一为 `typeResults / typeHits / finalNumbers / finalCount / baseSeed / targetDate`（与前端同名），`types` 保留作为兼容别名
- 修复 `rl` 强化学习算法中多余的 `action = getCat(...)` 赋值
- 数据抓取起始年份统一为 2020：前端 `sync.ts` 由 `2023` 改为 `2020`，与脚本 `fetcher.cjs` 一致
- 脚本预测记录落盘：每次执行追加写入 `data/prediction-records.json`，结构与前端 `DynamicPredictionRecord` 相同，最多保留 1000 条
- CLI 增强：`--refresh`/`-r`、`--auto-weight-print`/`-v`、`--no-notify`/`--dry-run`
- 推送升级：新增 `getEnabledNotifiers()` 与统一入口 `sendNotifications(body)`（兼容 3 种传参）；`formatMessage(pred, data)` 模板改为目标期日期、新增「最近一期算法自评」段、`_metadata_` 增加数据范围/自动调权数/seed

### [2026-09-12] 自定义类型三个问题修复
- 修复回测 100% 命中率：`computeTopN` 限制 topN 不超过 categories.length-1
- 修复待开奖状态：`getActualCategory` 对自定义类型兜底返回第一个分类
- 修复综合推荐不含新类型：`RangeEditor` handleSave 同步过滤空行

### [2026-09-11] 推荐数量自定义输入
- 预设按钮 + 数字输入框，支持任意 1-49 推荐数量

### [2026-09-09] 自动脚本数据源修复
- fetcher.cjs 从 xg6（香港）→ nam6（新澳门六合彩）
- 添加旧 HTML 源获取 2020-2025 历史数据（API 仅 2026）

### [2026-09-07] 前端爬虫添加备用源
- crawler.ts + sync.ts 添加 kj1868.cc API 作为第三数据源
- 旧源失效时自动切换到 kj1868 API

### [2026-09-06] 脚本更新
- 数据源换 kj1868（新澳门六合彩 nam6）
- 去掉自适应权重（computeAdaptiveWeights）
- 开奖记录加波色五行
- 定时任务改为北京时间早上 6:30

### [2026-08-28] 回测 N+N 穷举
- 改为遍历 2^n-1 全部子集等权寻优全局最优
- 权重精调 + 三阶段进度条

### 后续大改造（现行）
- 删除分类型固定模型，改为统一 `GENERIC_ALGO_NAMES`（14 个）驱动的通用预测
- `models.cjs` 以 `runGenericAlgo` 实现 14 个通用算法；`simulateTypeModel` 按类型 `categories + numberRanges` 参数化运行
- `constants.cjs` 读取 `config.json` 得 `EFFECTIVE_TYPES`/`FINAL_COUNT`；无配置时回退 `defaultTypes()`（number/tail/head/element/zodiac 5 个内置类型）
- 生肖/五行映射改为 per-record 动态（立春年生肖、日历年五行），修复旧固定 2024 基准
- 移除「综合推荐」块，直接输出各类型 TopN 与综合 49 码

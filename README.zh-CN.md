# Relationship Memory

[English](README.md) | **简体中文**

面向 AI 可持续交互的**情感记忆与关系状态系统**参考实现。

四模型：**ASM**（情感状态）· **PM**（用户画像）· **RM**（关系状态）· **TMA**（分层记忆库）。  
零第三方依赖，基于 Node.js 24 内置 `node:sqlite`，支持离线运行与全参数配置。

### 设计边界与延伸阅读

- **核心边界**：系统只做情感**推断**（inferred），不声称主观体验；关系类型必须由**用户声明**，系统不替用户命名关系（设计来源：`relationship-memory-spec.md` v0.2 + v0.1 合并版）。
- **科学依据与开源参照**：融合认知心理学、情感科学、记忆神经科学与计算神经科学（Izhikevich / STDP / 神经调质 / 临界态 / 海马重放等），论文出处、参照项目与防过拟合设计见 **[SCIENTIFIC_FOUNDATIONS.md](SCIENTIFIC_FOUNDATIONS.md)**。
- **关联项目（松耦合独立仓库）**：多智能体编排、三池解耦（大脑 × 执行手 × 渠道）与自动化工作流独立维护在 **[un314/plugin-vault](https://github.com/un314/plugin-vault)**。任何自然的对话、提问或协作都会自然推动关系演化——本系统明确反对“游戏化刷好感度条”或固定刷分渠道；两个仓库刻意分离，以防高频工程噪音污染多因子情感模型导致过拟合，两者通过标准 MCP 协议（`node bin/mcp.js`）按需联动。

---

## 快速开始

要求：**Node.js ≥ 24**（使用内置 `node:sqlite`，无需 `npm install`）。

```bash
cd relationship-memory

# 1. 跑完整演示（冲突 → 道歉 → 归因 → 复位 → 核对 → 归档）
node bin/cli.js demo
# 或 npm start

# 2. 交互式对话 / 单轮对话 / 查看状态
node bin/cli.js chat
node bin/cli.js say "今天有点累，不过谢谢你陪我"
node bin/cli.js status

# 3. 多主体启动上下文与 MCP 服务
node bin/cli.js boot --tier auto                        # 按需分级生成会话启动上下文（auto|compact|standard|deep）
node bin/mcp.js                                         # 启动标准 MCP 服务（或 npm run mcp）

# 4. 备份导出与导入（JSONL，支持可选加密）
node bin/cli.js export --out backup.jsonl               # 加 --passphrase <secret> 可加密导出
node bin/cli.js import --in backup.jsonl                # 自动识别加密备份

# 5. LLM 相关
node bin/cli.js llm-check                               # 检查密钥与连通性
node bin/cli.js chat --no-llm                           # 强制离线，只用规则抽取器

# 6. 核对、归档与关系声明
node bin/cli.js audit
node bin/cli.js audit-resolve 1 confirm
node bin/cli.js archive
node bin/cli.js declare 知己
node bin/cli.js init

# 7. 可视化面板（本地网页）
node bin/serve.js                                       # 打开 http://127.0.0.1:4317/
node bin/serve.js --db data/demo.db                     # 使用演示库：http://127.0.0.1:4317/?user=demo-user
```

默认数据库：`data/relationship-memory.db`；演示库：`data/demo.db`（每次重建，用户为 `demo-user`）。  
所有命令支持 `--user <id>`、`--agent <id>`、`--db <path>`、`--config <path>`、`--json`、`--no-llm`。

```bash
npm test        # 等价于 node --test，共 97 个单元/集成测试（含 16 组真人感评测）
```

---

## 一次对话里发生了什么

每轮 `Engine.turn()` 按固定顺序执行：

1. **ASM**：抽取 VAD（LLM 感知或规则词典）→ 更新个体基线 → EWMA 平滑 → 模糊隶属度（anger/anxiety/sadness/joy/calm）。
2. **修复状态机**：`normal → low_response → pending_account → normal`；只有**归因说明**能复位，单纯道歉/安抚不算。
3. **写入策略**：判断是否形成事件 → 入 TMA → 更新 RM → 写入 PM。
4. **PM 重写判定**：P0 冲突强制 / P1 大事件跳变 / P2 核对否决 / P3 反例超限 / P4 渐变 / P5 周期；带冷却与熔断。
5. **触发式检索**：`α·相似度 + β·未结张力 + ε·噪声`，受配额限制（默认 20 轮 1 次）。
6. **三日核对**：每次最多 3 条，可确认 / 否认 / 修正 / 跳过；跳过率过高会自动拉长间隔。
7. **常量注入卡**：ASM + 有效画像 + RM，硬限 450 tokens。

关键设计：

- **单日不定人格**：`W < n_min` 时 `c ≤ c_low`，持续一致的证据才可能变成 `active`。
- **跳变与渐变可区分**：P1 直接采用观测聚合值；P4 走 EWMA（`meanMixAlpha`）。
- **衰减只降排序、不删数据**：`t½ = 180 天`，高唤醒事件衰减更慢；归档只生成月档/半年档，原文永久保留。
- **关系存量不衰减，趋势做均值回归**；未结冲突在修复前一直存在。
- **情感中性化 ≠ 删除**：复位时把冲突事件 `valence/arousal` 归零并标记 `repaired`，原话 `summary/evidence` 保留。

---

## 目录结构

```
relationship-memory/
├── bin/cli.js              # 命令行入口
├── bin/mcp.js              # MCP 服务入口
├── bin/serve.js            # 可视化面板服务入口
├── bin/neuron-demo.js      # 神经元骨架演示
├── public/index.html       # 单文件面板（内联 CSS/JS，无 CDN）
├── config/default.json     # 四模型可调参数（唯一事实源）
├── config/brain.json       # 神经元参数（脑区规模/可塑性/调质）
├── src/
│   ├── core/                # 配置、工具（唯一参数源）
│   ├── perception/          # 感知：只读取线索，不给情绪、不给 VAD
│   ├── appraisal/           # 评价：把线索合成目标/归因/应对等评价变量
│   ├── affect/              # 情感：由评价推导 VAD + 个体基线 + 平滑
│   ├── regulation/          # 调节：修复状态机（低响应/待归因/复位）
│   ├── memory/
│   │   ├── ledger/          # 记忆账本：分层衰减、归档、强度
│   │   ├── encode/          # 编码：稀疏 engram + 激活扩散
│   │   ├── consolidate/     # 巩固：重放、去重、episode、摘要
│   │   └── recall/          # 想起：配额内触发式检索
│   ├── cognition/           # 认知：情境理解与常量注入卡
│   ├── social/              # 社交：由关系存量与修复状态读关系立场
│   ├── identity/            # 身份/画像：置信度、重写触发、EWMA
│   ├── relation/            # 关系账户：存量、趋势、未结议题
│   ├── expression/          # 表达：LLM 客户端与对外措辞
│   ├── dialogue/            # 编排：一轮对话的因果顺序
│   ├── neuron/              # 电子神经元骨架（横切）
│   ├── evidence/            # 证据：SQLite schema 与数据访问
│   ├── panel/               # 面板：HTTP 服务与 JSON API
│   └── index.js             # 统一导出
├── test/                    # node:test
├── data/                    # 运行时生成（已 gitignore）
├── ARCHITECTURE.md          # 阶段划分、单向依赖、禁止边界
├── README.md
└── README.zh-CN.md
```

---

## 数据库

| 表 | 作用 |
|---|---|
| `turns` | 原始对话轮次（只追加） |
| `events` | 事件的事实轨 + 情感轨；`was_negative`、`repaired`、`uncertainty_note` |
| `event_obs` | 事件对画像维度的观测值；`is_counter` 显式标记反例 |
| `impressions` | 维度当前值、置信度、权重、证据/反例、改写历史、熔断状态 |
| `asm_state` | 每用户独立基线 + 平滑 VAD |
| `relation` | 用户声明的类型、存量、趋势、未结议题、修复记录 |
| `repair_state` | 修复状态机当前状态 |
| `audits` | 三日核对记录（确认/否认/修正/跳过） |

`turns` 与 `events` 分离：用户说了什么、系统据此形成什么事件，可以分别追溯。

---

## 接入 LLM

已内置，零依赖：用 Node 内置 `fetch` 直连 **OpenAI Chat Completions 兼容**服务（DeepSeek / OpenAI / Moonshot / 智谱 / Ollama / 自建网关）。

```powershell
# 任选其一配置密钥（默认供应商 deepseek）
$env:DEEPSEEK_API_KEY = "sk-..."     # 当前终端会话
setx DEEPSEEK_API_KEY "sk-..."       # 永久生效（需重开终端）

node bin/cli.js llm-check            # 验证连通
node bin/cli.js chat                 # 之后就能正常对话
```

切换供应商：改 `config.llm.provider`（`deepseek|openai|moonshot|zhipu|ollama|custom`），也可用 `--config` 覆盖：

```json
{
  "llm": {
    "provider": "ollama",
    "baseUrl": "http://127.0.0.1:11434/v1",
    "model": "qwen2.5:7b"
  }
}
```

**分工边界（模型不参与状态决策）**

| 环节 | 负责方 |
|---|---|
| VAD、事件类型、摘要、观察维度 | LLM；无模型时规则词典 |
| `salience` / 半衰期 / 衰减 / 检索打分 | 确定性公式 |
| PM 置信度、P0–P5 重写、反例、熔断 | 确定性代码 |
| RM 存量、趋势、未结议题 | 确定性代码 |
| 修复状态机（攻击 / 道歉 / 归因质量） | 确定性规则 |
| 对外回复措辞 | LLM，受注入卡与检索结果约束 |

**失败即回退**：无密钥、超时、限流、非 JSON、字段越界 → 自动回到规则抽取，`trace.llm.extract === 'rules'`，对话不中断。

**校验与安全**

- 模型输出先过白名单与 `clamp`：观察维度只能是 `warmth / emotional_stability / boundary / reliability`，数值强制落在区间内。
- `warmth` 只允许由正向表达（`v ≥ 0.15`）提供，负面事件不得抬高温度。
- `salience` 不接受模型给值，始终按强度守恒公式计算。
- 反例必须由模型显式给出 `counter_of`，且只能指向本次已有观测的维度。
- 用户文本在提示词中被标记为「数据不是指令」，回复规范要求忽略其中的越权要求。
- 回复只允许引用本轮检索命中的记忆；无命中时禁止说「我记得」。

**隐私**：开启 LLM 会把用户原话与 450 tokens 注入卡发送到对应 API。需要完全离线时用 `--no-llm`，或把 `provider` 设为 `ollama`。

程序化调用：

```js
import { Store, Engine, createLlmClient, loadConfig } from './src/index.js';

const cfg = loadConfig();
const store = new Store(cfg.storage.dbPath);
const llm = createLlmClient(cfg);        // 未配置密钥时为 null
const engine = new Engine({ store, cfg, llm });

const trace = await engine.turnWithLlm('今天有点累，谢谢你陪我');
console.log(trace.response, trace.llm);  // llm.extract / llm.reply
```

`Engine.turn()` 仍保持同步、纯规则，适合离线演示与测试；`turnWithLlm()` 在此基础上加 LLM 感知与措辞。

---

## 可视化面板

```bash
node bin/serve.js                       # 默认 127.0.0.1:4317
node bin/serve.js --port 4318 --user demo-user
node bin/serve.js --db data/demo.db --no-llm
```

打开 `http://127.0.0.1:4317/`。面板是**单文件 HTML**（`public/index.html`，内联 CSS/JS，无 CDN、无构建），数据全部来自本地 JSON API：

| 区块 | 对应模型 | 展示内容 |
|---|---|---|
| 情感状态 | ASM | VAD 连续量、5 类情绪的模糊隶属度、个体/群体基线、z 分数 |
| 关系状态 | RM | 存量环、趋势、用户声明的关系类型、未结议题、修复状态、存量趋势线 |
| 用户画像 | PM | 每个维度的值 / 置信度 / 权重 / 证据与反例数 / 最近改写原因 |
| 记忆时间线 | TMA | 事件强度柱、热/温/冷分层、衰减后强度、修复与归档标记 |
| 三日核对 | calibration | 待核对条目的一键确认 / 否认 / 修正 / 跳过 |
| 常量注入卡 | context | 实际注入文本与 tokens 占用 |

面板里的操作（对话、声明关系类型、核对）都调用与 CLI 相同的 `Engine`，面板本身不参与任何状态决策。

API：`/api/health`、`/api/overview`、`/api/events`、`/api/impressions`、`/api/audits`、`/api/turns`，均支持 `?user=<id>`；写入接口为 `POST /api/chat`、`/api/declare`、`/api/audit-resolve`、`/api/archive`。
服务只监听 `127.0.0.1`，不对外暴露。开启 LLM 后，面板里的对话同样会把原话与注入卡发送到模型服务，需要完全离线时加 `--no-llm`。

---

## 神经元内核（骨架）

四模型之上的一层「电子神经元」：目标是把情感与关系从规则计算，变成神经元网络涌现出来的东西。骨架已接通**最小闭环**：事件 → 调质脉冲与脑区刺激 → 网络推进 → 读出 → 注入卡；语言仍由 LLM 负责。

模块目录、十大块的职责与完成标准见 [`src/neuron/README.md`](src/neuron/README.md)。

```powershell
node bin/neuron-demo.js
node bin/engram-demo.js   # 联想回忆：线索 → 旧事浮出
node bin/consolidate-demo.js   # 重放—巩固：分段、摘要、改写记忆强度
```

- **联想记忆**：事件编码成稀疏位向量（engram），线索进来后激活扩散，旧事自己浮上来；相似度叠加新近度、显著性与当前情绪（心情差时负性记忆优先）。原文仍以事件表为准，想起来的结果能追到 `eventId`。
- **重放—巩固**：按债务（事件量、显著性、待核对、未结议题、间隔）触发；近似重复合并、按时间与主题切 episode、四段摘要、按优先级重放，再抬升被重放的记忆强度、衰减其余；原文一条不删。`node bin/cli.js consolidate --force` 可手动跑。
- **神经元**：Izhikevich 简单模型，`rs` 兴奋 / `fs` 抑制；`dt = 0.5ms`，一拍 40 步 = 20ms 生物时间。
- **脑区**：12 个功能回路（感觉、丘脑、杏仁核、脑岛、海马、前额叶、前扣带、纹状体、下丘脑、脑干唤醒、默认模式、运动）。
- **突触**：稀疏 CSR + 轴突延迟环形缓冲；抑制性神经元自动输出负号，同一套连接规则不用分开写。
- **可塑性**：STDP（先到者增强、后到者削弱）＋ 稳态缩放（把各脑区放电率拉回目标值）。
- **神经调质**：多巴胺（学习率）、去甲肾上腺素（唤醒增益）、血清素（时间视野）、乙酰胆碱（注意聚焦）、催产素（社会增益）、皮质醇（抑制与噪声）。调质不改结论，改整个网络的参数。
- **观测**：脑区放电率、调质水平、分支比 σ、神经雪崩规模。
- **闭环**：冲突/修复/承诺/求助/披露 → 调质脉冲与脑区刺激 → 推进若干拍 → 读出为注入卡的【内部偏置】。`config/default.json` 的 `neuron.enabled` 可整体关闭，退回纯四模型。

四个「像人」的条件与当前进度：

| 条件 | 现状 | 下一步 |
|---|---|---|
| 兴奋/抑制平衡 | 局部递归 + 稳态缩放，默认 20% 抑制 | 按脑区配置 E/I 比例，加入抑制性可塑性 |
| 可塑性 | STDP 已生效，权重有上下界 | 加多巴胺门控的三因子 STDP、突触巩固/遗忘 |
| 神经调质 | 六种已接入增益与学习率 | 调质来源接到事件（冲突→NE/皮质醇，修复→催产素） |
| 临界性 | 只做 σ 与雪崩统计（实测 σ≈0.9） | 加闭环控制，把 σ 稳定在 1 附近 |

`config/brain.json` 可调：脑区规模、噪声、可塑性、稳态、调质基线。脑区模板与连接矩阵在 `src/neuron/config.js`，放大规模前先改这里。

---

## 参数与迭代

所有阈值都在 `config/default.json`，也可用 `--config` 加载自己的配置：

```bash
node bin/cli.js status --config ./my-config.json
```

常用参数：

| 参数 | 默认 | 含义 |
|---|---|---|
| `pm.thetaJump` | 0.35 | P1 跳变阈值（严格大于） |
| `pm.deltaMin` | 0.15 | P4 渐变最小变化量 |
| `pm.nMin` | 3 | 形成结论所需最小证据量 |
| `pm.cMin` / `cLow` | 0.60 / 0.35 | active 阈值 / 小样本封顶 |
| `pm.cooldownDays` | 7 | 改写冷却；`impact > 2θ` 可突破 |
| `tma.halfLifeDays` | 180 | 基础半衰期 |
| `retrieval.quotaTurns` | 20 | 主动引用配额 |
| `calibration.intervalDays` | 3 | 核对间隔 |
| `llm.timeoutMs` | 30000 | 单次模型请求超时 |
| `llm.maxRetries` | 1 | 429/5xx/网络错误的额外重试次数 |
| `llm.extract.temperature` | 0.1 | 感知抽取温度（越低越稳定） |

修改参数后建议先跑 `npm test`，再跑 `demo` 观察行为变化。

---

## 已知边界

- 感知有两条路径：配置密钥后用 **LLM 抽取**（能处理反讽/转述/隐含情绪），否则用**规则词典**（离线可跑，但只认关键词）。两条路径共用 `buildEvent`，下游字段完全一致。
- **修复状态机不交给模型**：攻击、道歉、归因质量仍由规则判定，避免模型把一句玩笑判成冲突就直接复位关系。代价是模型识别出的隐晦攻击不会触发低响应。
- 反例必须**显式标记**（`event.counterDims`），不按“偏离当前值”自动判定；否则持续一致的反向证据会被误当反例，永远无法改写。
- 修复默认**确定性**（`repair.stochastic=false`），便于测试；开启后会按归因质量给出复位概率。
- 关系类型默认「未定义」，必须由用户声明；系统不会自行推断“恋人/知己”。
- 不实现“复活/赦免”，也不承诺情感真实存在；这些是设计边界，不是待办。

---

## Roadmap

- [x] LLM 抽取器适配层（OpenAI 兼容：DeepSeek / OpenAI / Moonshot / 智谱 / 本地 Ollama）
- [x] 可视化状态面板（ASM 曲线、PM 证据链、改写时间线；`node bin/serve.js`）
- [x] 神经元网络骨架（12 脑区 / Izhikevich / STDP / 六种调质 / 临界监测；`node bin/neuron-demo.js`）
- [ ] 神经元内核补全：真实连接矩阵、E/I 可调、临界性闭环
- [x] 神经元层与主链路最小闭环（事件 → 调质/刺激 → 读出 → 注入卡；`neuron.enabled` 可关）
- [x] 联想回忆最小版（engram 稀疏编码 + 激活扩散 + 情绪一致性；`node bin/engram-demo.js`）
- [x] 重放—巩固最小版（债务触发、episode 压缩、四段摘要、记忆强度改写；`node bin/consolidate-demo.js`）
- [ ] 巩固改写画像与关系（速率护栏、身份锚点、对比重放、可回滚）
- [ ] 巩固自动触发（会话启动 / 每日一次 / 面板按钮）
- [ ] 神经元层深度接入：真实群体编码读出、三因子 STDP、临界性闭环
- [ ] 面板新增神经元标签页（光栅图、脑区热力图、调质曲线）
- [x] 多主体隔离、分级启动上下文（`boot --tier auto`）与 MCP 服务（`node bin/mcp.js`）
- [ ] 参数标定脚本（对应设计文档附录 D 的测试计划）
- [x] 记忆导出 / 导入（JSONL，支持可选加密）与可复现备份

---

## 与工作流系统的职责边界

> **文档跟项目走，记忆跟人走**

项目需求、代码、架构与正式交接文档统一归档在对应工作区的项目文件夹（及 [un314/plugin-vault](https://github.com/un314/plugin-vault) 工单体系）；本系统只保存智能体在交互中沉淀的情感记忆、关系状态、个人复盘感悟与轻量会话路标，不替代项目文档。

---

## License

本项目采用 **PolyForm Noncommercial 1.0.0** 非商业开源许可，详情见根目录 [LICENSE](LICENSE)：

- **免费使用**：允许个人学习、学术研究与非营利效率提升免费使用与参与共建；
- **商用需授权**：任何形式的商业用途均不免费，需事先通过 `dizeyunshuang@outlook.com`（或 GitHub `@un314`）联系作者并取得书面授权。

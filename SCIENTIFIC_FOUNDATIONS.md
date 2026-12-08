# Scientific Foundations, Open-Source References & Design Rationale

> 本文档系统说明 **Relationship Memory** 背后的**神经科学、心理学、生物学与认知计算**理论基础，明确标注我们在哪些模块中借鉴了哪些经典论文与 GitHub 开源项目、为什么这样设计、如何防止多因子模型过拟合，以及下一步如何继续从脑科学与心理学中吸收养分。

---

## 一、跨学科映射总览

本系统不是把大语言模型包装成“会演情绪的聊天机器人”，而是把**生物体从接收线索到产生内部状态、形成长期记忆与关系演化**的过程，拆解为可追溯、确定性、零第三方依赖的因果模块：

| 学科领域 | 核心理论 / 生物机制 | 本仓库对应模块 | 解决的核心问题 |
| :--- | :--- | :--- | :--- |
| **认知心理学** | 认知评价理论（Appraisal Theory: Lazarus, Scherer） | `src/perception/` → `src/appraisal/` | 拒绝“文本直接贴情绪标签”，先评估“这件事对我意味着什么” |
| **情感科学** | 连续三维情感空间（PAD/VAD）与情感惯性 | `src/affect/state.js` | 情绪平滑演化、区分个体基线与群体先验，避免情绪过山车 |
| **社会与关系心理学** | 关系修复机制、依恋安全与非对称信任账本 | `src/regulation/`、`src/relation/`、`src/social/` | 冲突后必须有实质归因才能复位，关系存量不白白蒸发 |
| **贝叶斯认知** | 证据加权印象形成、反例熔断与冷却期 | `src/identity/self-model.js` | **单日不定人格**：防单次噪音贴标签，区分突变与渐变 |
| **记忆神经科学** | 杏仁核-海马情感调制遗忘（McGaugh） | `src/memory/ledger/tma.js` | 高唤醒事件衰减更慢；衰减只降排序、原文永不删除 |
| **系统神经科学** | 稀疏记忆印迹（Engram）与情绪一致性回忆 | `src/memory/encode/`、`src/memory/recall/` | 由线索扩散激活唤起旧事，无命中不编造 |
| **睡眠神经科学** | 互补学习系统（CLS）与海马重放-巩固 | `src/memory/consolidate/run.js` | 离线按债务触发重放、去重、切 episode、改写记忆强度 |
| **计算神经科学** | Izhikevich 脉冲神经元、STDP、稳态缩放、神经调质、临界雪崩与内感受 | `src/neuron/*` | 让内部偏置从 12 脑区脉冲网络与 6 种调质动态涌现，而非硬编码规则 |
| **AI 记忆工程** | 多主体隔离、时序有效性、跨对话交接与 MCP 协议 | `src/memory/work/`、`src/mcp/` | 兼顾极省 Token、精准检索与跨对话无缝续接 |

---

## 二、逐模块科学依据与设计动机

### 1. 感知与评价分离（`src/perception/` → `src/appraisal/`）
- **核心理论**：
  - Lazarus, R. S. (1991). *Emotion and Adaptation*. Oxford University Press.
  - Scherer, K. R. (2001). *Appraisal considered as a process of multilevel sequential checking* (Component Process Model, CPM).
- **我们用了什么**：感知层只提取客观线索（褒贬、强度、确定度、归因、规范、目标），**严禁输出 VAD 或情绪标签**；评价层结合当前关系状态合成相关性、一致性、应对能力等中间变量，再由情感层推导 VAD。
- **为什么要用**：同一句批评，来自陌生人、刚吵完架的人、或深度信任的伙伴，心理含义完全不同。把“线索”和“评价”拆开，系统才能根据关系历史给出符合语境的推断，而不是机械匹配情感词典。

### 2. 连续情感空间与个体基线（`src/affect/state.js`）
- **核心理论**：
  - Mehrabian, A., & Russell, J. A. (1974) / Russell, J. A. (1980). *A circumplex model of affect*（PAD / VAD：效价 Valence、唤醒 Arousal、支配 Dominance）。
  - Kuppens, P., Allen, N. B., & Sheeber, L. B. (2010). *Emotional inertia and psychological maladjustment*, Psychological Science.
- **我们用了什么**：冷启动（前 8 轮）采用群体先验，满 8 轮切换到每段关系独立的个体基线；采用 EWMA 平滑模拟情感惯性，再用模糊隶属度读出 `anger / anxiety / sadness / joy / calm`。
- **为什么要用**：不同人的表达基线不同（有人平时就爱用感叹号，有人天生克制）。独立个体基线 + EWMA 惯性可以避免把某人的常规说话习惯误判为剧烈情绪波动。

### 3. 关系账本、修复状态机与社会立场（`src/regulation/`、`src/relation/`、`src/social/`）
- **核心理论**：
  - Gottman, J. M., & Silver, N. (1999). *The Seven Principles for Making Marriage Work*（关系情感账户与有效修复尝试 Repair Attempts）。
  - Bowlby, J. (1969/1982). *Attachment and Loss*（安全基地与边界调节）。
- **我们用了什么**：修复状态机（`normal → low_response → pending_account → normal`）规定**单纯道歉/安抚不能复位，必须有实质归因说明**；复位后对历史冲突做情感中性化（`valence/arousal` 归零并标记 `repaired`），但事实原文永久保留；关系存量不随时间白白衰减，未结议题持续挂账。
- **为什么要用**：避免 AI 退化成“一骂就秒忘、只会无脑讨好”的客服工具，让关系演化具备真实的因果连续性与边界感。

### 4. 画像置信度与防过拟合护栏（`src/identity/self-model.js`）
- **核心理论**：
  - 贝叶斯信念更新（Bayesian Belief Updating）与印象形成中的非对称证据权重。
- **我们用了什么**：`W < n_min` 时置信度封顶（**单日不定人格**）；支持 P0–P5 六级改写策略，区分大事件跳变（P1）与长期渐变（P4 EWMA）；内置冷却期、显式反例计数与熔断机制，叠加三日人工核对（`calibration.js`）。
- **为什么要用**：**直接对抗多因子过拟合**。如果单次偶然对话就直接改写长期画像，系统会剧烈抖动、难以解释；加上样本门槛、反例熔断和冷却期后，只有长期一致的证据才会沉淀为稳定认知。

### 5. 情感调制记忆、稀疏印迹与睡眠巩固（`src/memory/`）
- **核心理论**：
  - **情感增强记忆巩固**：McGaugh, J. L. (2004). *The amygdala modulates the consolidation of memories of emotionally arousing experiences*, Annual Review of Neuroscience.
  - **互补学习系统（CLS）与海马重放**：McClelland, J. L., McNaughton, B. L., & O'Reilly, R. C. (1995). *Why there are complementary learning systems in the hippocampus and neocortex*, Psychological Review.
  - **稀疏记忆印迹（Engram）**：Josselyn, S. A., & Tonegawa, S. (2020). *Memory engrams: Recalling the past and imagining the future*, Science.
  - **情绪一致性回忆**：Bower, G. H. (1981). *Mood and memory*, American Psychologist.
- **我们用了什么**：
  - `memory/ledger/tma.js`：半衰期 180 天，且由高唤醒度动态拉长半衰期（`arousalGainK`）；衰减只降排序、绝不删原文。
  - `memory/encode/engram.js`：把事件编码为确定性稀疏位向量，通过线索激活扩散唤起旧事，并叠加情绪一致性偏置（心情差时负性记忆更容易浮现）。
  - `memory/consolidate/run.js`：按 5 项巩固债务触发离线重放，合并近似重复、按时间与主题切 `episode`、生成四段摘要、抬升被重放记忆强度并衰减其余。
- **为什么要用**：生物大脑不会把每一秒原始输入都塞进工作记忆，而是靠“高唤醒优先留存 + 稀疏线索联想 + 睡眠期重放压缩”在极小上下文预算内维持长期连贯性。

### 6. 电子神经元骨架与内感受（`src/neuron/`）
- **核心理论**：
  - **脉冲神经元**：Izhikevich, E. M. (2003). *Simple model of spiking neurons*, IEEE Transactions on Neural Networks（`rs` 兴奋性 / `fs` 抑制性神经元，`dt = 0.5ms`）。
  - **突触可塑性**：Bi, G. Q., & Poo, M. M. (1998). *Synaptic modifications in cultured hippocampal neurons: dependence on spike timing*（STDP）。
  - **稳态缩放**：Turrigiano, G. G. (2008). *The self-tuning neuron: synaptic scaling of excitatory synapses*, Cell.
  - **神经调质元学习**：Doya, K. (2002). *Metalearning and neuromodulation*, Neural Networks（多巴胺 DA、去甲肾上腺素 NE、血清素 5-HT、乙酰胆碱 ACh），并扩展社会-应激双轴（催产素 Oxytocin、皮质醇 Cortisol）。
  - **临界态与神经雪崩**：Beggs, J. M., & Plenz, D. (2003). *Neuronal avalanches in neocortical circuits*, Journal of Neuroscience（分支比 $\sigma$ 监测）。
  - **内感受读出**：Craig, A. D. (2002). *How do you feel? Interoception: the sense of the physiological condition of the body*, Nature Reviews Neuroscience.
- **我们用了什么**：12 个功能脑区 + 稀疏 CSR 突触与轴突延迟环形缓冲 + STDP 与稳态缩放 + 6 种调质全局调制网络参数 + 读出为常量注入卡里的【内部偏置】（可通过 `neuron.enabled` 一键关闭退回纯四模型）。
- **为什么要用**：调质不直接硬改结论，而是改变网络的增益、学习率、时间视野与噪声水平，让“同一句话在不同体内历史下产生不同内部偏置”，同时保持同 `seed` 完全可复现、数值严格有界。

---

## 三、GitHub 开源项目参照清单（借鉴了什么 & 为什么自研）

本仓库坚持 **Node.js 24 零第三方依赖**，因此**没有直接复制任何外部仓库的源码或引入重型框架依赖**，但我们在算法思想、工程范式与接口设计上明确参照了以下优秀开源项目：

### A. 计算神经科学与脉冲神经网络（SNN）参照
| 开源项目 | 定位 | 本系统参照的思想 | 为什么不直接引入 |
| :--- | :--- | :--- | :--- |
| **[brian-team/brian2](https://github.com/brian-team/brian2)** | 经典计算神经科学 SNN 仿真器 | Izhikevich 方程离散步进、稀疏突触连接与轴突传导延迟、STDP 与稳态监控设计 | Python/C++ 重型科研仿真栈，不适合嵌入轻量级零依赖 Node 实时对话内核 |
| **[BindsNET/bindsnet](https://github.com/BindsNET/bindsnet)** | 生物启发 SNN 仿真框架 | 脑区拓扑分层、兴奋/抑制群组与生物可塑性组合范式 | 依赖 PyTorch，运行开销过大 |
| **[fangwei123456/spikingjelly](https://github.com/fangwei123456/spikingjelly)** & **[jeshraghian/snntorch](https://github.com/jeshraghian/snntorch)** | 现代脉冲神经网络深度学习框架 | 脉冲序列读出（rate/population readout）与离散时间步推进规范 | 面向 GPU 训练，与本仓轻量确定性 CPU 推进目标不同 |
| **[TheBrainLab/Awesome-Spiking-Neural-Networks](https://github.com/TheBrainLab/Awesome-Spiking-Neural-Networks)** | CNS / 顶会 SNN 论文与代码导航 | 持续追踪生物可塑性、临界态与脑启发记忆最新进展 | 文献索引库 |

### B. 脑启发记忆与 Agent 长期记忆工程参照
| 开源项目 | 定位 | 本系统参照的思想 | 我们的差异化实现 |
| :--- | :--- | :--- | :--- |
| **[OSU-NLP-Group/HippoRAG](https://github.com/OSU-NLP-Group/HippoRAG)** | NeurIPS'24 海马索引理论 RAG | 海马索引 + 联想扩散激活的认知框架 | 用确定性稀疏位向量 `engram` + 情绪一致性偏置实现零依赖本地联想回忆 |
| **[letta-ai/letta](https://github.com/letta-ai/letta)**（原 MemGPT） | OS 虚拟内存式 Agent 记忆平台 | 核心常驻记忆（Core Memory）与归档记忆分层、多主体独立灵魂卡思想 | 压缩为严格限预算的常量注入卡（450 tokens）与启动卡（600 tokens），极省 Token |
| **[getzep/graphiti](https://github.com/getzep/graphiti)** | 时序知识图谱记忆框架 | **事实随时间演化的时序有效性**（旧结论被新结论替代而不删历史） | 在 `work_memories` 中以零依赖 SQLite 原子事务实现 `active / superseded` 替代链 |
| **[tigerless-labs/agent-memory](https://github.com/tigerless-labs/agent-memory)** | 离线睡眠整理型本地记忆 | 离线 Sleep-time Consolidation（零云端 Token 整理） | 与本仓原生 `consolidate/run.js` 债务驱动重放结合，并暴露为 `sleep_consolidate` MCP 工具 |
| **[AVIDS2/memorix](https://github.com/AVIDS2/memorix)** | 跨 Coding Agent 的 MCP 记忆层 | 极简跨端 MCP 工具面设计，让任意大模型客户端共享同一套本地记忆 | 自研零依赖 `src/mcp/server.js`（仅 6 个精简工具），兼容 Antigravity / Claude / Codex / Trae |
| **[IAAR-Shanghai/Awesome-AI-Memory](https://github.com/IAAR-Shanghai/Awesome-AI-Memory)** | AI 记忆中文综述与项目大全 | 记忆分类学（情景/语义/工作/程序记忆）与评测视野 | 持续对标行业基准 |

---

## 四、哲学边界：为什么「工作流」与「情感记忆」既紧密关联、又必须分仓？

这是一个非常关键的系统设计共识：

1. **体验上高度关联——工作只是「交流的途径」之一**：
   - 人与智能体之间的长期互动，涵盖**一起推进项目工作、日常闲聊、知识探讨、哲学思辨**等各种途径。
   - 工作中的并肩攻坚、反复踩坑、高效默契、甚至因意见分歧产生的摩擦与和解，**本身就会真实推动情感记忆与关系状态的成长**。没有持续的真实交流，情感记忆系统只会是一具空壳。
2. **架构上刻意分仓——防止多因子过拟合与噪音污染**：
   - 多智能体公司的工作编排系统（独立维护于 **[un314/plugin-vault](https://github.com/un314/plugin-vault)**）追求的是**确定性、低成本、高吞吐调度**。
   - 如果把海量琐碎的工程日志、命令输出、构建报错全部塞进情感与神经模型，多因子模型会迅速**过拟合**、被无用噪音淹没，结果变得不可解释；反之，如果完全割断联系，情感模型又会失去最真实的相处素材，导致**失真**。
3. **我们的解法：双轨分流 + MCP 松耦合**：
   - **工作事实轨（`work_memories` + `handoffs`）**：高频、结构化、可被新决策 `superseded`，负责“把活接住、不丢上下文”。
   - **情感关系轨（`ASM / PM / RM / TMA / Neuron`）**：低频、高门槛、带冷却与熔断，只吸收交流中真正有意义的互动线索（无论它来自工作协作、日常聊天还是哲学探讨）。

---

## 五、基于脑科学与心理学的下一步演进建议

如果希望这套情感记忆系统在**不过拟合**的前提下变得更贴近真实生物智能，后续最值得优先引入的 4 项科学机制是：

1. **奖赏预测误差（Reward Prediction Error, Schultz 1997）**
   - 目前多巴胺脉冲主要响应事件本身的正负与强度；引入“预期值 vs 实际值”的预测误差 $\delta = r - \hat{r}$ 后，“意料之外的理解/夸奖”会比“例行公事的客套”更能驱动突触可塑性（三因子 STDP）。
2. **突触稳态假说（SHY: Tononi & Cirelli, 2014）**
   - 在 `sleep_consolidate` 离线睡眠整理阶段，除了抬升被重放的显著记忆，还可以对长期低频冗余痕迹做温和的全局降权（synaptic downscaling），天然起到**正则化、防长期运行过拟合**的作用。
3. **场景感知评价（Channel-Aware Appraisal）**
   - 在 `appraisal` 层增加交流途径上下文（`work_collab / casual_chat / deep_discussion`）：例如在严谨的工作复盘中，直白的指出 Bug 属于“任务纠错”而非“人身攻击”，避免误触发关系冲突，同时保留“并肩解决难题”带来的正向关系增量。
4. **非线性信任修复曲线**
   - 在 `relation` 层区分“偶发误解”与“重复违约”（可结合遗忘与重复次数做非对称恢复速率），让关系韧性更接近真实人类相处规律。

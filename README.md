<div align="center">

<img src="./logo.png" alt="更好的TTS" width="88" />

# 更好的TTS

**单轮双语直出 · 智能发声 · 多方案管理 · 音频克隆 · KV 缓存保护**

同一轮聊天里，机器人可以用中文回「晚安，明天见」，再用日语说「おやすみ、また明日」。只需一个聊天模型和一个语音服务。

[![Version](https://img.shields.io/github/v/release/doubleyr/astrbot_plugin_bilingual_tts?label=version&color=6366f1&style=flat-square)](https://github.com/doubleyr/astrbot_plugin_bilingual_tts/releases)
[![AstrBot](https://img.shields.io/badge/AstrBot-Plugin-8b5cf6?style=flat-square)](https://github.com/Soulter/AstrBot)
[![Protocols](https://img.shields.io/badge/TTS%20%E5%8D%8F%E8%AE%AE-13%20%E7%A7%8D-0ea5e9?style=flat-square)](#没有-api语音服务选型)
[![License](https://img.shields.io/badge/license-MIT-10b981?style=flat-square)](LICENSE)

[核心特性](#核心特性) · [快速开始](#快速开始) · [没有 API？](#没有-api语音服务选型) · [功能详解](#功能详解) · [音频克隆](#音频克隆) · [管理员指令](#管理员指令) · [支持平台](#支持平台) · [常见问题](#常见问题)

</div>

> **旧版用户请先阅读[升级说明](CHANGELOG.md)。**

在 AstrBot 插件管理页上传下载的 ZIP，无需解压。使用前请关闭 AstrBot「配置 → AI → 语音回复」，避免重复发送语音。

---

## 核心特性

| 能力 | 说明 |
| --- | --- |
| **单轮双语直出** | 同一聊天模型单轮输出正文与目标语种台词，无需翻译模型 |
| **智能发声** | 支持五档场景评分、按概率触发与群聊合成间隔 |
| **KV 缓存保护** | 固定系统提示词与工具定义，历史消息剥离语音标签 |
| **13 种协议** | 内置 Edge TTS（免费免 Key）及 12 家国内外主流/自建 TTS 服务 |
| **多平台方案** | 按人格、会话或发言人分方案分配声音、语言与策略 |
| **音频克隆与面板** | 网页端上传录音克隆、跨服务选音色、试听历史与运行诊断 |

<div align="center">
  <img src="./docs/workflow.svg" alt="双语单轮直出流程图" width="600" />
</div>

---

## 快速开始

侧栏打开 **「更好的TTS」**，三步启用：

1. 点 **「+ 新建方案」**，选目标（人格 / 会话 / 发言人）。
2. 在 **「2 声音」** 选声音（无 API 可直接加免费免 Key 的 **Edge TTS**）。
3. 确认语言、输出方式和策略，点右上角 **「启用」**。

---

## 没有 API？语音服务选型

新手推荐免费免 Key 的 **Edge TTS** 或免费额度高的 **Fish Audio**。

### 快速推荐与国内直连

| 服务 | 特点 · 音色与克隆 | 入口 |
| --- | --- | --- |
| **Edge TTS** | **免费免 Key**，内置 39 音色，不支持克隆；直连异常填 HTTP 代理 | [项目页](https://github.com/rany2/edge-tts) |
| **Fish Audio** | **免费额度高 · 支持免费转发**，海量社区音色，10–30 秒即时克隆 | [官网](https://fish.audio) |
| **硅基流动** | **国内直连**，CosyVoice2（OpenAI 兼容），8 音色，3–10 秒即时克隆 | [官网](https://cloud.siliconflow.cn) |
| **MiniMax** | **国内直连**（国际站支持转发），189 音色，支持调参与云端复刻 | [官网](https://platform.minimaxi.com) |
| **小米 MiMo** | **国内直连**，8 音色 + 自动，免原文即时克隆 | [官网](https://platform.xiaomimimo.com) |
| **阿里云百炼** | **国内直连**，`CosyVoice` / `Qwen-Audio-TTS` 支持调参复刻，`Qwen3-TTS` 固定 WAV 无克隆 | [控制台](https://bailian.console.aliyun.com) |
| **阶跃星辰** | **国内直连**，73 音色，支持云端复刻（Step Plan 填专属地址） | [官网](https://platform.stepfun.com) |
| **DeepSeek** | **国内直连**，内置 `stella` / `tide`，不支持变速与克隆 | [官网](https://platform.deepseek.com) |

### 海外官方与进阶 / 自建服务

| 服务 | 特点 · 注意事项与克隆 | 入口 |
| --- | --- | --- |
| **OpenAI** | **支持免费转发**，`gpt-4o-mini-tts` 13 音色，支持云端复刻 | [官网](https://platform.openai.com) |
| **ElevenLabs** | **有免费额度 · 支持免费转发**，填 `xi-api-key`，Starter+ 支持云端复刻 | [官网](https://elevenlabs.io) |
| **Gemini** | **支持免费转发**，30 音色，24 kHz WAV，高级参数支持双人对话，无克隆 | [AI Studio](https://aistudio.google.com) |
| **微软 Azure** | **F0 免费月额度**，14 音色，无克隆；地址中 `eastus` 改实际区域 | [门户](https://portal.azure.com) |
| **火山豆包** | 支持单密钥或 `AppID:AccessKey`；复刻需先在控制台拿 `S_` ID 并选 `seed-icl-2.0` | [控制台](https://console.volcengine.com/speech/app) |
| **GPT-SoVITS** | 需自建 `api_v2`（默认 `127.0.0.1:9880`），无默认音色。远程部署请填写服务端参考音频路径 | [项目页](https://github.com/RVC-Boss/GPT-SoVITS) |

<details>
<summary><strong>海外语音免费转发 · Cloudflare Workers 模板（6 家服务）</strong></summary>

1. [Cloudflare](https://dash.cloudflare.com/) → **Workers 和 Pages → 创建应用程序 → Hello World → 部署**。
2. 点 **「编辑代码」**，粘贴 [Worker 代码](docs/tts-worker.mjs) 并部署；访问 `workers.dev` 看到 `TTS Worker OK` 即成。
3. 在插件填 **Worker 地址 + 下表后缀** 作为 API 地址，「代理地址」留空，填 API Key 后点「测试连接」。

| 服务 | 后缀 |
| --- | --- |
| Fish Audio | `/fish` |
| OpenAI | `/openai` |
| ElevenLabs | `/elevenlabs` |
| Google Gemini | `/gemini` |
| MiniMax 国际站 | `/minimax` |
| 微软 Azure | `/azure/eastus`（`eastus` 换实际区域；仅转发合成，不提供目录） |

**不想手动操作？** 把 [Worker 代码](docs/tts-worker.mjs) 和下面指令发给任意 AI：

```text
请帮我把这份 Cloudflare Worker 代码（tts-worker.mjs）部署到我的 Cloudflare 账号：
1. 有终端或 Cloudflare 工具权限就直接用 Wrangler 部署；否则按当前 Cloudflare 网页后台一步步带我操作。
2. 原样保留代码与路由，不要把任何 API Key 写进代码或环境变量（密钥由插件请求头传入）。
3. 部署后验证根路径返回「TTS Worker OK」；若 workers.dev 无法直连，提醒我绑定自定义域名。
4. 最后问我用的是哪家服务（后缀：/fish、/openai、/elevenlabs、/gemini、/minimax、/azure/<区域>），把可直接填进「更好的TTS」插件的「API 地址」完整拼好给我（提醒我「代理地址」留空）。
```

- `workers.dev` 不可达时在 Cloudflare 绑定自定义域名，后缀不变。
- 模板自动中转 Fish Audio / ElevenLabs 官方样音（不带密钥、不耗额度；旧版 Worker 播不了样音请更新代码重搜）。建议在 Worker 可观测性设置中隐藏查询参数。
- Fish Audio 遇到 `*.r2.cloudflarestorage.com` 签名样音直连超时时，核实域名归属后在 Worker 环境变量添加 `FISH_R2_HOST`（只填纯主机名）并重新部署。

</details>

<details>
<summary><strong>特殊地址说明（MiniMax 国际站 / 阶跃 Step Plan / 火山旧版 v1）</strong></summary>

- **MiniMax 国际站**：`https://api.minimax.io/v1`
- **阶跃星辰 Step Plan**：`https://api.stepfun.com/step_plan/v1`
- **火山引擎旧版 v1**：`https://openspeech.bytedance.com/api/v1/tts`，密钥格式 `AppID:AccessKey:Cluster`

</details>

---

## 功能详解

### 工作方式

- **语音模式**：默认 **工具模式**（`send_voice_message` 一次交正文和台词；AstrBot 选 `full` 模式才能单轮完成，`skills_like` 会多一轮）；模型不支持工具则切 **简单模式**（隐藏标签 `<voice>`）。
- **单轮不重试**：跳过、合成失败或发送失败都直接用现成正文，不重问模型。合成超时 15 秒，不自动重试。
- **语音方案**：新建/复制先存草稿，启用后才生效。三分组（人格 / 会话 / 发言人）**留空不限、已填分组同时满足**，从上往下首个命中生效（可拖动排序）：

<div align="center">
  <img src="./docs/plan-matching.svg" alt="语音方案从上往下匹配流程图" width="624" />
</div>

- **共用机制**：声音和规则按引用共用，保存会同步更新所有关联方案（单改一个方案请新建或复制）。语音服务单独保存，取消调音不撤销服务改动。

### 发声策略与输出

命中有效方案、平台支持且不在冷却内时，模型会同时生成正文和台词（耗少量输出 Token），由插件决定是否合成；未触发发声只发文字，**不调语音服务、不耗额度**（彻底停用请关总开关）。聊天口头说“发/别发语音”不改方案。

- **智能判断**：模型给场景打 1–5 分，达到档位才合成：
  - `极少 (5)` 强烈情绪/撒娇 · `偶尔 (4)` 明显情绪/安慰/吐槽 · `日常 (3)` 问候/闲聊 · `主动 (2)` 简短问答/确认 · `频繁 (1)` 信息说明/长回答
- **按概率**：0–100% 触发（0% 只发文字，100% 台词有效即合成）。与智能档位各自保存，切换不覆盖。
- **输出方式**：**文字优先**（合成后先文后音） · **语音优先**（合成后先音后文） · **独立发送**（各发各的） · **仅发语音**（确认发出后省正文，失败或不确定时保留文字）。

### 高级设置与声音库

- **群聊合成间隔**：从同 Bot 在该群上次**开始合成**计时（失败也计入），`0` 不限，私聊不受影响。
- **台词清洗顺序**：跳过代码/链接 → 自定义文本处理 → 文本清洗（去格式符号和动作描写）。自定义规则每行一条，`#` 注释，正则用 `/.../`，留空右侧即删除：

```text
TTS => 语音合成
不必朗读 =>
/编号[0-9]+/ => 单号
```

- **测试连接**：只查连通性和目录，不合成语音——🟢 已获取目录 / 🟡 已连通无目录（如不支持查目录或无权限）/ 🔴 失败（含代理 407 认证失败）。验证发声请手动试听（可能计费）。
- **音色库**　在「探索音色」搜索或手动添加 ID，点「筛选」按服务、语言等缩小范围。改动立即生效，关闭筛选后保留。支持在线目录的服务可点「在线搜索」查询。
- **克隆音色**　同一段录音可供多个服务使用。即时克隆按需填写原文，合成时会向所选服务发送录音。云端创建可能另收费。同一服务、地址、密钥和模型下，重复提交同一录音会复用已成功保存的 ID。更换密钥后不会自动沿用旧关联。旧 ID 仍保留在「探索音色」，可在确认账号有权使用后手动选用。
- **试听历史**　选中音色只切换详情。电脑在右侧、手机在底部点「合成试听」才请求合成，可能计费。按原文直读，支持最多 4 段拼接（单段 ≤ 300 字 / 2 分钟，总长 ≤ 3 分钟）。手机展开试听栏可改台词。历史仅保留在当前页面，可直接回放和下载，不重新合成。
- **我的声音**　点「创建声音」可直接填写名称、服务、源音色和参数。一个音色能创建多个声音。保存后点「用于方案」选用，或用它新建草稿。调音会更新所有引用这个声音的方案，单独调整时可先创建副本。

---

## 音频克隆

音色页上传清晰无配乐的单人 MP3/WAV（≤ 4 MiB），录音存 AstrBot 主机，仅使用获准录音。

| 方式 | 支持服务 | 时长与要求 |
| --- | --- | --- |
| **即时克隆** | **Fish Audio** | 10–30 秒，**需填原文** |
| | **硅基流动 CosyVoice2** | 3–10 秒，**需填原文**（`FunAudioLLM/CosyVoice2-0.5B`） |
| | **小米 MiMo** | 无需原文 |
| | **GPT-SoVITS (`api_v2`)** | 3–10 秒，原文选填。本机（`127.0.0.1`、`localhost` 或 `::1`）可直接选用录音，远程需填写 GPT-SoVITS 服务器上的文件路径 |
| **云端创建** | **MiniMax** | 10 秒–5 分钟，无需原文；首次使用可能收取克隆费 |
| | **OpenAI** | ≤ 60 秒，须按[官方指南](https://developers.openai.com/api/docs/guides/custom-voices)提供本人声明录音或 ID |
| | **ElevenLabs** | 10 秒–3 分钟，无需原文；需 Starter+ 订阅 |
| | **阿里云百炼** | 5–60 秒（推荐 10–20 秒，≥ 16 kHz），音色与模型绑定；仅 `CosyVoice` / `Qwen-Audio-TTS` 支持 |
| | **阶跃星辰 StepFun** | 5–10 秒（2.5 最短 3 秒），原文选填 |
| **其他** | **火山豆包** | 控制台获取 `S_` 开头 Speaker ID，选 `seed-icl-2.0` |
| | **不支持** | Edge TTS、Azure、Gemini、DeepSeek |

托管服务切到不支持克隆的模型时，录音保留、关联方案改只发文字。百炼提示“处理中”先记音色 ID 等后台就绪，别重复创建。手动试听和云端克隆不受聊天总开关限制。

---

## 管理员指令

仅管理员可用，总开关影响全部会话。

| 指令 | 作用 |
| --- | --- |
| `/btts status` | 查看总开关、当前人格、命中方案与运行状态 |
| `/btts global on` | 全局开启语音回复 |
| `/btts global off` | 全局关闭语音回复 |

---

## 常见问题

- **保存失败或冲突**：保存失败/未确认别关页，点「重试」；「保存暂停」表示别处改过配置，记下改动再重载。改了服务地址、协议，或给 HTTP 服务换代理时，需重填或清除原密钥。
- **测试连接成功但试听失败**：连通只说明服务器有响应，试听失败查密钥、模型和音色权限；提示跳转则直接填最终接口地址（带密钥不自动跳转）。
- **试听正常但聊天没声音**：发 `/btts status` 查总开关和命中方案，再看「运行诊断」。命中方案缺配置会直接只发文字，不往下匹配。
- **正文发了语音没来**，打开「运行诊断」的「仪表盘」，先看回复概况、发声判断和接口耗时。点环形图旁的分类可直接进入对应的「回复记录」，点整条记录查看发声步骤、耗时和日志。
  - 两页独立筛选。「仪表盘」按 Bot、会话和方案统计最近保留的记录，最多 200 轮。点结果分类、评分柱或达标轮数可临时查看对应记录，返回后原来的列表筛选仍会保留。
  - 「回复记录」可按结果分类快速切换。点「筛选」还可选具体结果、评分、概率判断或是否含正文或台词，确认后生效。导出会先刷新，覆盖当前列表的全部匹配记录。
  - 手机上「回复记录」每次显示 12 轮，点「轮次」可定位最近 12 轮。在详情里点「上一条」「下一条」可连续查看。正文和台词默认不记录，在高级运行设置开启后可在单轮详情中单独展开。
  - 点「未调用语音工具」可只看这些轮次。展开后查看准备请求和启动运行器时的工具清单状态。工具缺失或停用时，先检查插件和人格的工具权限。工具在列只代表宿主当时有该工具，无法确认模型实际收到。检查模型是否支持工具调用，并确认 AstrBot 使用 `full` 模式。漏调时保留正文，不追问或补读。
  - 仪表盘按所选范围内的历史记录显示「智能评分」或「概率发声」。两种模式都有记录时可点标题切换图表，不会修改发声设置。
  - 「智能评分」按每轮当时的门槛统计。有效评分达到或超过门槛算达标，低于门槛算未达标。漏交台词和无效评分单独统计，概率模式不计入。评分后清洗、合成或发送失败仍保留评分结果。
  - 「概率发声」的实际抽中率为抽中轮数 ÷（抽中轮数 + 未抽中轮数）。漏交台词和其他未判断的轮次单列，抽中后合成或发送失败仍算抽中。紫线标出当时的设定，绿色条表示实际抽中率。有多个设定时分组显示，点某组可查看该组参与判断的记录。
  - **仅文字**：模型没按模式交台词；**正常跳过**：评分/概率未通过或群聊间隔内。
  - 单连接默认并发 4，排队上限 30 秒。队列已满记为「繁忙」，排队超时记为「已过期」。
  - **文字优先**需等正文全部发完并收到回调，正文失败、转图、被 `/stop` 中断或超时 10 分钟都不会补发。
  - **仅发语音**失败或超时不确定时保留正文且不重发；「接口已返回」不代表客户端已播放，以聊天端为准。
- **QQ 官方机器人没声音**：仅支持群聊与 C2C 私聊；需装 `silk-python`（`pysilk`），非 WAV 格式另需 `ffmpeg`。
- **找不到群或发言人**：先在该会话发一句，再回「选择目标」点刷新。手填发言人格式 `@实例ID/用户ID`（未指定会话时，裸数字仅匹配 OneBot）。
- **Edge TTS 缺依赖**：`pip install edge-tts` 后重启。

---

## 支持平台

按 AstrBot v4.30.5 适配器源码适配：

| 平台 | 适配器 ID | 状态与注意事项 |
| --- | --- | --- |
| **QQ (OneBot v11)** | `aiocqhttp` | **已实机验证**；群聊与私聊全功能 |
| **QQ 官方机器人** | `qq_official`、`qq_official_webhook` | **已适配待实测**；仅群聊与 C2C 私聊，需 `silk-python`（非 WAV 另需 `ffmpeg`） |
| **Telegram** | `telegram` | **已适配待实测**；对方关语音权限时自动转文档并附字幕 |
| **Discord** | `discord` | **已适配待实测**；WAV 附件发送，拒收保留正文，需 `ffmpeg` |
| **飞书 / Lark** | `lark` | **已适配待实测**；Opus 语音，需 `ffmpeg` |
| **钉钉** | `dingtalk` | **已适配待实测**；OGG/AMR 语音，需 `ffmpeg` |
| **KOOK** | `kook` | **已适配待实测**；音频卡片，自动带台词标题 |
| **Slack** | `slack` | **已适配待实测**；上传音频文件，失败保留正文 |
| **WebChat** | `webchat` | **已适配待实测**；等待本轮独立语音结束 |
| **Satori** | `satori` | **已适配待实测**；`<audio>` 发送，需可确认频道与账号，超时或无回执不重发 |
| **企业微信 / 微信客服** | `wecom` | **已适配待实测**；AMR 语音，需 `ffmpeg` |
| **企业微信智能机器人** | `wecom_ai_bot` | 固定 Webhook 无法确认目标群，暂不支持语音 |
| **微信公众号** | `weixin_official_account` | **已适配待实测**；仅主动模式发语音，需 `ffmpeg` |
| **LINE** | `line` | **已适配待实测**；需 `ffmpeg`、公网 HTTPS `callback_api_base`（M4A 有效 300 秒）；回复令牌限用一次，后续需推送权限 |
| **Mattermost / Misskey** | `mattermost`、`misskey` | **已适配待实测**；Misskey 需开文件上传 |
| **个人微信** | `weixin_oc` | AstrBot v4.30.5 不支持出站语音，自动只发文字 |

---

## 其他信息

- [更新日志](CHANGELOG.md) · [维护与自测](docs/maintenance.md) · [问题反馈](https://github.com/doubleyr/astrbot_plugin_bilingual_tts/issues) · [MIT License](LICENSE)

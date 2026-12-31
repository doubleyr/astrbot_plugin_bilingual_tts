<div align="center">

<img src="./logo.png" alt="更好的TTS" width="88" />

# 更好的TTS

在 AstrBot 里用中文回「晚安，明天见」，用日语说「おやすみ、また明日」。同一个聊天模型在一轮回复中生成正文和台词。

[![Version](https://img.shields.io/github/v/release/doubleyr/astrbot_plugin_bilingual_tts?label=version&color=6366f1&style=flat-square)](https://github.com/doubleyr/astrbot_plugin_bilingual_tts/releases)
[![AstrBot](https://img.shields.io/badge/AstrBot-Plugin-8b5cf6?style=flat-square)](https://github.com/Soulter/AstrBot)
[![Protocols](https://img.shields.io/badge/TTS%20%E5%8D%8F%E8%AE%AE-13%20%E7%A7%8D-0ea5e9?style=flat-square)](#没有-api语音服务选型)
[![License](https://img.shields.io/badge/license-MIT-10b981?style=flat-square)](LICENSE)

[快速开始](#快速开始) · [语音服务](#没有-api语音服务选型) · [语音方案](#功能详解) · [声音库](#声音库) · [音频克隆](#音频克隆) · [管理员指令](#管理员指令) · [常见问题](#常见问题) · [支持平台](#支持平台)

</div>

## 快速开始

在 AstrBot 插件市场搜索「更好的TTS」或在管理页上传 ZIP。
使用前必须关闭Astrbot原本的语音回复，「配置 → AI → 语音回复」，避免重复发声。

1. 打开侧栏「更好的TTS」→「新建方案」，选择人格、会话或发言人。
2. 点「选择声音 → 创建声音」，添加语音服务并选音色。日语可用 **Edge TTS** 的 `Nanami`。
3. 设置语音语言、输出方式和发声策略，点「启用」。

[从 1.x 升级到 2.x](CHANGELOG.md) 需要重装并重新配置。卸载时只勾选「同时删除插件配置文件」，保留持久化数据。

## 没有 API？语音服务选型

### 免密钥与自建

- [Edge TTS](https://github.com/rany2/edge-tts) 免费，免密钥，内置 39 个音色，不支持克隆。可在高级设置中配置 HTTP 代理。
- [GPT-SoVITS](https://github.com/RVC-Boss/GPT-SoVITS) 使用自建的 `api_v2`（默认 `127.0.0.1:9880`），以[参考录音](#音频克隆)作为音色。

### 国内直连

| 服务 | 音色与模型 | 克隆 |
| --- | --- | --- |
| [硅基流动](https://cloud.siliconflow.cn) | CosyVoice2，8 个音色，使用 OpenAI 兼容协议 | 即时 |
| [小米 MiMo](https://platform.xiaomimimo.com) | 8 个音色，支持自动选择 | 即时 |
| [MiniMax](https://platform.minimaxi.com) | 189 个音色，支持调音 | 云端 |
| [阿里云百炼](https://bailian.console.aliyun.com) | CosyVoice、Qwen-Audio-TTS 支持调音。Qwen3-TTS 固定输出 WAV | 云端（Qwen3-TTS 除外） |
| [阶跃星辰](https://platform.stepfun.com) | 各模型共 73 个音色，Step Plan 使用专属地址 | 云端 |
| [火山豆包](https://console.volcengine.com/speech/app) | 支持单密钥或 `AppID:AccessKey` | 控制台复刻 |
| [DeepSeek](https://platform.deepseek.com) | `stella`、`tide`，固定语速 | — |

### 海外服务

| 服务 | 音色与连接 | 克隆 |
| --- | --- | --- |
| [Fish Audio](https://fish.audio) | 社区音色，有免费额度 | 即时 |
| [OpenAI](https://platform.openai.com) | `gpt-4o-mini-tts`，13 个音色 | 云端 |
| [ElevenLabs](https://elevenlabs.io) | 使用 `xi-api-key`，有免费额度 | 云端（Starter+） |
| [Gemini](https://aistudio.google.com) | 30 个音色，24 kHz WAV，高级参数支持双人对话 | — |
| [微软 Azure](https://portal.azure.com) | 14 个音色，F0 有免费额度。地址中的 `eastus` 换成资源所在区域 | — |

<details>
<summary><strong>Cloudflare Workers 转发</strong></summary>

1. 在 [Cloudflare](https://dash.cloudflare.com/) 打开「Workers 和 Pages → 创建应用程序」，部署 Hello World。
2. 在「编辑代码」中粘贴 [Worker 模板](docs/tts-worker.mjs) 并部署。访问根路径应返回 `TTS Worker OK`。`workers.dev` 不可达时可绑定自定义域名。
3. 插件的「API 地址」填 Worker 地址加下表后缀，密钥填在插件里，「代理地址」留空。

| 服务 | 后缀 |
| --- | --- |
| Fish Audio | `/fishaudio` |
| OpenAI | `/openai` |
| ElevenLabs | `/elevenlabs` |
| Gemini | `/gemini` |
| MiniMax 国际站 | `/minimax` |
| 微软 Azure | `/azure/eastus`（按实际区域替换 `eastus`，支持测试连接和合成） |

模板也转发 Fish Audio 和 ElevenLabs 样音。Fish Audio 签名样音超时，可将核实过的 `*.r2.cloudflarestorage.com` 主机名填入 Worker 环境变量 `FISH_R2_HOST` 后重新部署。可在 Worker 可观测性设置中隐藏查询参数。

**AI 部署指令**（附上 [Worker 模板](docs/tts-worker.mjs)）

```text
用 Wrangler 将 tts-worker.mjs 原样部署到我的 Cloudflare 账号。没有部署权限时给出网页操作步骤。
密钥由插件通过请求头传入。验证根路径返回 TTS Worker OK，确认我使用的语音服务，给出带对应路由后缀的完整 API 地址。
```

</details>

<details>
<summary><strong>MiniMax 国际站、阶跃 Step Plan 和火山旧版 v1 地址</strong></summary>

| 服务 | API 地址 |
| --- | --- |
| MiniMax 国际站 | `https://api.minimax.io/v1` |
| 阶跃星辰 Step Plan | `https://api.stepfun.com/step_plan/v1` |
| 火山引擎旧版 v1 | `https://openspeech.bytedance.com/api/v1/tts`，密钥格式为 `AppID:AccessKey:Cluster` |

</details>

## 功能详解

### 方案匹配

新建或复制的方案默认为草稿。启用后，按列表顺序采用第一个匹配的方案，拖动可调整优先级。

人格、会话、发言人至少选一组。组内匹配任一项即可，已填的组要同时满足。例如，给群主单独配音时，同时选中该群和群主，把这条方案排在全群方案之前。

复制方案会共用原来的声音和规则，修改后对所有引用它们的方案生效。只改一个方案时，可另建声音或复制规则。语音服务单独保存。

<details>
<summary>查看方案匹配示例</summary>

<div align="center">
  <img src="./docs/plan-matching.svg" alt="语音方案从上往下匹配流程图" width="624" />
</div>

</details>

### 工作方式

- **工具模式**（默认）通过 `send_voice_message` 一次提交正文和台词。AstrBot 选 `full` 可单轮完成，`skills_like` 会多一轮工具选择。
- **简单模式**通过隐藏的 `<voice>` 标签传递台词，适用于不支持工具调用的模型。切换入口在方案的「高级设置 → 语音模式」。

调整档位或概率时，系统提示词和工具定义保持不变，便于复用 KV 缓存。

### 发声策略与输出

- **智能判断**由模型给场景打 1–5 分，达到所选档位的门槛才合成。极少 5 分、偶尔 4 分、日常 3 分（默认）、主动 2 分、频繁 1 分。
- **按概率**在收到正文和台词后抽取，每轮最多一次。设为 0% 时仍生成台词，只发文字。
- **群聊合成间隔**从该机器人在该群上次开始合成时算起，失败也计入。设为 `0` 可取消间隔。

评分不足或未抽中时只发文字。每轮最多请求一次语音合成，超时为 15 秒。合成或发送失败时直接使用已有正文。

| 输出方式 | 发送顺序 |
| --- | --- |
| 文字在前 | 等语音合成后，先发文字，再发语音 |
| 语音在前 | 等语音合成后，先发语音，再发文字 |
| 独立发送（默认） | 文字和语音互不等待，谁先准备好就先发谁 |
| 仅发语音 | 只发语音，失败时自动回退到文字 |

<details>
<summary>查看发声流程图</summary>

<div align="center">
  <img src="./docs/workflow.svg" alt="双语单轮直出流程图" width="600" />
</div>

</details>

### 语音规则

在「高级设置 → 语音规则」中，三项都可单独填写，清空即可恢复默认。

- **智能判断**默认按场景打 1–5 分。填写后改用自定义评分标准，方案的发声门槛不变。按概率发声时无需评分。
- **双语提示词**默认要求模型用自然口语写台词，省略动作、链接和代码。指定语音语言时可自定义措辞，`{lang}` 代表目标语种。
- **文本处理**默认原样使用模型提交的台词。需要二次处理时，每行一条，按顺序执行，只影响台词。旧版的自动清洗和跳过开关不再生效，已写的替换和删除规则保留。

下面的示例可按需选用。`#` 开头为注释，`/…/` 表示正则，右侧留空表示删除。

```text
@跳过代码
@跳过链接
@清理格式和动作
TTS => 语音合成
不必朗读 =>
/编号[0-9]+/ => 单号
```

## 声音库

在「探索音色」按服务、语言或性别筛选，点「更多」查看其他语言。部分内置音色的详情会注明风格、支持的模型或地域限制。缺少语言或性别标注时，把对应条件设为「全部」，再按名称或 ID 搜索。

选中音色或手动添加音色 ID 后，点「创建声音」。同一音色可以保存多套调音参数。在「我的声音」点「源音色」可回到原音色，点「用于方案」可选用这个声音。

调音滑块的中点是各项默认值。点「恢复默认」只重置语速、音量和音调，保留音频格式、采样率和高级参数。

电脑上，焦点在列表时可用上下方向键切换音色，按 Home 或 End 跳到首尾。手机上点「详情」查看关联的声音或方案，点底部试听栏的名称或箭头展开台词和历史。搜索和筛选只改变列表，试听会继续。

点进「探索音色」的搜索框，输入时只筛选本地列表。要查在线音色，在搜索框下方选择服务，再点「在线搜」。留空时点「浏览在线音色」。每次最多展示 5 条新结果，点「加载更多」继续浏览。Edge TTS 和 MiniMax 会先取回所选目录，再在本地筛选和分批展示。

点「返回本地」会保留原搜索词、筛选和选中音色，点「选用音色」才会切换。即使搜到了当前音色的新样音，正在播放或等待合成的试听也会继续。

更换密钥或服务地址后，需主动重新搜索。面板会丢弃旧连接返回的结果，即使查询失败或超时也会清除失效的选择。连接未变时，「加载更多」失败会保留已有结果和选择。

选用临时在线音色后，合成试听、重新合成、保存声音和保存到音色库都会核对版本。即使另一页只换了密钥，旧页面也不能用新密钥合成之前选中的临时音色。已保存的声音和预设会保留。

在线查询或试听发现版本冲突时，面板会取消已失效的选择。直连服务共用一个配置版本，冲突时会清除所有直连服务的临时在线结果。托管服务按各自的版本单独处理。改选可用音色后，仍可回放或下载试听历史，无需检查账号。请先下载要保留的录音，再刷新页面重新搜索。

打开设置页时加载本地音色库，保存、删除或导入后直接使用更新后的列表。重新进入音色库或回到该浏览器标签页时，距离上次检查满 60 秒才会检查本地列表。此操作不下载音频，也不查询在线服务。播放或编辑期间收到更新，可在方便时点「音色库有更新」应用。

Fish Audio 或 ElevenLabs 的在线结果带有样音时，点音色详情里的「播放样音」可听服务商提供的录音。这个操作不会合成你输入的台词。对于已保存或已有声音使用的音色，本页会在切换搜索时暂存样音链接，每个服务最多保留 128 条。刷新页面或链接过期后，需要重新在线搜索。

「加入 ElevenLabs 账号并保存」会把公共音色加入当前密钥对应的 ElevenLabs 账号，再将返回的 ID 存入插件。手动添加 ID 只保存本地预设，不会改动云端账号。即使本地已有相同 ID，仍可主动加入云端账号。

「合成试听」按输入的台词朗读，每次最多 300 字。台词留空时使用当前示例。当前页面有匹配的音频时，按钮会变成「回放」。点「回放」或「试听历史」里的播放按钮只播放本页已有的音频，不会请求服务或产生合成费用。

本页保留最多 10 条试听历史，音频合计不超过 24 MiB，超限时先移除最早的记录。相同服务版本、音色、参数和台词共用一条，重新合成成功后更新这条录音。点历史记录播放会保留正在编辑的台词。刷新页面会清空历史，需要保留的音频请先下载。

如果在 AstrBot 后台改了模型，原来的录音仍可回放。要听最新设置的效果，点「重新合成」并确认。首次合成和重新合成都可能计费。

## 音频克隆

在「声音库 → 克隆音色」点「导入录音」选择单人干声（MP3 或 WAV，最大 4 MiB），也可以拖入文件。可选填录音原文，试听后点「确认上传」。录音保存在 AstrBot 主机，可跨服务复用。

在录音详情点原文旁的铅笔，可以边听原声边校对原文。关闭时若有未保存的修改，页面会先提醒。展开「服务关联」可切换服务，查看各服务的克隆要求。「已关联」表示有已保存的声音通过该服务引用这段录音。云端创建返回的独立音色 ID 在「探索音色」里管理。

- **即时克隆**在合成时把录音和所需原文发给所选服务。编辑声音时填写的原文只用于该声音，不会覆盖录音库的原文。GPT-SoVITS 使用服务端文件路径。
- **云端创建**将录音上传给服务商，返回的音色 ID 保存在「探索音色」。每次创建都可能单独计费。

| 方式 | 服务 | 录音要求 |
| --- | --- | --- |
| 即时 | Fish Audio | 10–30 秒，必填原文 |
| 即时 | 硅基流动 | 3–10 秒，必填原文，模型选 `FunAudioLLM/CosyVoice2-0.5B` |
| 即时 | 小米 MiMo | 无需原文 |
| 即时 | GPT-SoVITS | 3–10 秒，原文选填。本机（`127.0.0.1`、`localhost` 或 `::1`）可直接选录音，远程需填服务端路径 |
| 云端 | MiniMax | 10 秒–5 分钟，无需原文，首次使用可能收取克隆费 |
| 云端 | OpenAI | 最长 60 秒，另需按[官方指南](https://developers.openai.com/api/docs/guides/custom-voices)提供本人声明录音或 ID |
| 云端 | ElevenLabs | 建议 10 秒–3 分钟，无需原文，需 Starter+ 订阅 |
| 云端 | 阿里云百炼 | 5–60 秒（推荐 10–20 秒，≥ 16 kHz），音色与模型绑定 |
| 云端 | 阶跃星辰 | 5–10 秒（2.5 最短 3 秒），原文选填 |

火山豆包在控制台复刻，使用 `S_` 开头的 Speaker ID 和 `seed-icl-2.0` 模型。

## 管理员指令

| 指令 | 作用 |
| --- | --- |
| `/btts status` | 查看总开关、当前人格、命中方案与运行状态 |
| `/btts global on` | 开启全部会话的语音回复 |
| `/btts global off` | 关闭全部会话的语音回复，仍可手动试听和克隆 |

## 常见问题

### 试听正常，聊天只收到文字

在目标会话发 `/btts status` 查看总开关和命中方案，再到「运行诊断 → 回复记录」查看该轮结果。

| 诊断结果 | 排查方向 |
| --- | --- |
| 方案缺少配置 | 补齐命中方案的声音、服务、音色或规则。插件不会继续匹配下一条方案 |
| 仅文字 | 模型未提交有效台词。若显示「未调用语音工具」，检查人格的工具权限、模型的工具调用能力和 AstrBot 的 `full` 模式 |
| 正常跳过 | 查看该轮评分和门槛、概率判断或群聊合成间隔 |
| 繁忙 | 队列已满。每个连接默认并发 4 个请求 |
| 已过期 | 排队超过 30 秒，检查语音服务的响应耗时 |
| 等待正文回调 | 检查正文是否分段发送失败、转成图片或被 `/stop` 中断 |
| 发送异常 | 核对[平台依赖](#支持平台)和发送权限 |
| 语音发送结果未知 | 请在聊天中核对。插件不会重发语音，选择「仅发语音」时也会发送文字 |

「仪表盘」汇总最近 200 轮，点分类可查看对应记录。导出范围为当前筛选结果。正文和台词默认不记录，可在「高级运行设置」中为本次运行开启。

### 配置与连接

| 现象 | 处理 |
| --- | --- |
| 找不到群或发言人 | 在该会话发消息后，回「选择目标」刷新。发言人可填 `@实例ID/用户ID`。未指定会话时，纯数字 ID 仅匹配 OneBot |
| 保存暂停 | 配置已在别处更新。记下本页改动，重新加载后再保存 |
| 提示重填密钥 | 更改服务地址、协议或 HTTP 服务的代理后，重新填写或清除原密钥 |
| 测试连接成功，试听失败 | 「测试连接」只查连通性和目录。核对密钥、模型和音色权限，遇到重定向时填最终接口地址 |
| 云端创建后显示「待确认的音色 ID」 | 复制 ID，等服务商后台显示就绪后，在「探索音色」手动添加 |
| GPT-SoVITS 缺少参考音频 | 在「我的声音 → 调音」里选择本机录音，或填写远程服务端的音频路径 |
| Edge TTS 缺依赖 | 在 AstrBot 环境中运行 `pip install edge-tts` 后重启 |

## 支持平台

基于 AstrBot v4.30.5 适配，QQ（OneBot v11）已实机验证。

| 平台 | 适配器 ID | 发送方式与依赖 |
| --- | --- | --- |
| QQ（OneBot v11） | `aiocqhttp` | 群聊与私聊 |
| QQ 官方机器人 | `qq_official`、`qq_official_webhook` | 群聊与 C2C 私聊，需 `silk-python`（`pysilk`），非 WAV 另需 `ffmpeg` |
| Telegram | `telegram` | 对方禁收语音时转为文档并附字幕 |
| Discord | `discord` | WAV 附件，需 `ffmpeg` |
| 飞书 / Lark | `lark` | Opus 语音，需 `ffmpeg` |
| 钉钉 | `dingtalk` | OGG/AMR 语音，需 `ffmpeg` |
| KOOK | `kook` | 音频卡片，台词作为标题 |
| Slack | `slack` | 音频文件 |
| WebChat | `webchat` | 本轮语音发送结束后关闭回复通道 |
| Satori | `satori` | 通过 `<audio>` 发送，需能确定频道和账号 |
| 企业微信 / 微信客服 | `wecom` | AMR 语音，需 `ffmpeg` |
| 微信公众号 | `weixin_official_account` | 仅主动模式，需 `ffmpeg` |
| LINE | `line` | 需 `ffmpeg` 和公网 HTTPS `callback_api_base`。M4A 有效期 300 秒，首条回复后需推送权限 |
| Mattermost / Misskey | `mattermost`、`misskey` | Misskey 需开启文件上传 |

企业微信智能机器人（`wecom_ai_bot`）和个人微信（`weixin_oc`）仅支持文字回复。

---

[更新日志](CHANGELOG.md) · [维护与自测](docs/maintenance.md) · [问题反馈](https://github.com/doubleyr/astrbot_plugin_bilingual_tts/issues) · [MIT License](LICENSE)

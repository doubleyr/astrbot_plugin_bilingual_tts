<div align="center">

<img src="./logo.png" alt="更好的TTS" width="88" />

# 更好的TTS

**双语单轮直出 · 音频克隆 · 情绪路由 · 多 Bot 方案管理**

同一聊天模型一次回复同时生成正文与不同语言的语音台词，无需额外翻译模型。例如文字回复「晚安，明天见」，语音说出「おやすみ、また明日」。

[![Version](https://img.shields.io/github/v/release/doubleyr/astrbot_plugin_bilingual_tts?label=version&color=6366f1&style=flat-square)](https://github.com/doubleyr/astrbot_plugin_bilingual_tts/releases)
[![AstrBot](https://img.shields.io/badge/AstrBot-Plugin-8b5cf6?style=flat-square)](https://github.com/Soulter/AstrBot)
[![Protocols](https://img.shields.io/badge/TTS%20%E5%8D%8F%E8%AE%AE-13%20%E7%A7%8D-0ea5e9?style=flat-square)](#没有-api语音服务选型)
[![License](https://img.shields.io/badge/license-MIT-10b981?style=flat-square)](LICENSE)

[核心特性](#核心特性) · [安装与上手](#安装与快速上手) · [没有 API？](#没有-api语音服务选型) · [功能详解](#功能详解) · [音频克隆](#音频克隆) · [管理员指令](#管理员指令) · [常见问题](#常见问题)

</div>

> **使用前必读**：请先前往 AstrBot「配置 → AI → 语音回复」关闭原版语音回复，避免同一条消息发出两条语音。本插件可完全替代原版语音功能。

---

## 核心特性

| 能力 | 说明 |
| --- | --- |
| **双语单轮直出** | 聊天模型一次输出正文与目标语种台词，无需额外翻译模型或二次请求，更省 Token、语气更连贯 |
| **13 种 TTS 协议** | 内置 Edge TTS（免费免 Key）、Fish Audio、硅基流动、MiniMax、小米 MiMo、ElevenLabs、火山豆包、阿里云百炼、阶跃星辰、OpenAI、Gemini、Azure、DeepSeek 与 GPT-SoVITS |
| **可视化管理面板** | 内嵌于 AstrBot 插件页面，可视化管理声音库、在线试听、录音质检、拖拽排序语音方案与运行诊断 |
| **多 Bot / 多方案发声** | 适合多 QQ 小号与多角色场景，按人格、会话或 QQ 号独立分配声音、语言、发声频率与输出顺序 |
| **智能发声与情绪路由** | 支持五档智能判断或概率触发；工具模式下模型可随语境自动调节情绪与语速 |
| **音频克隆** | 直接在界面上传参考音频完成即时克隆或云端复刻，内置时长与音量检查 |

```mermaid
flowchart LR
    A["收到群聊或私聊消息"] --> B["按顺序匹配语音方案 (人格 / 会话 / QQ 号)"]
    B --> C["模型单轮直出 (正文 + 语音台词 + 情绪语速)"]
    C --> D["调用声音库 TTS 服务 (13 种协议 / 克隆音色)"]
    D --> E["按方案顺序发送文字与语音"]
```

---

## 安装与快速上手

### 1. 安装插件

- **插件市场（推荐）**：在 AstrBot WebUI 的「插件市场」搜索 `更好的TTS` 或 `astrbot_plugin_bilingual_tts` 一键安装。
- **Git 链接安装**：在 AstrBot WebUI「插件 → 从 Git 安装」填入仓库地址 `https://github.com/doubleyr/astrbot_plugin_bilingual_tts`。
- **手动安装**：下载源码解压至 AstrBot 的 `data/plugins/astrbot_plugin_bilingual_tts` 目录，执行 `pip install -r requirements.txt` 后重启 AstrBot。

### 2. 三步配置发声

安装后在 AstrBot 插件管理中打开 **「更好的TTS」设置页面**，按以下三步即可完成配置：

1. **添加语音服务**：点顶部 **「声音库」→「+ 新建声音」→「+ 添加语音服务」**。零门槛体验直接选顶部的 **Edge TTS**（完全免费、无需 API Key）点「确定」即可；使用其他服务则填好 API Key 后点「确定」（没有 API 或需要免费中转海外服务，见下方[没有 API？语音服务选型](#没有-api语音服务选型)）。
2. **选音色并试听保存**：点 **「参考音频或音色 ID」**，从 **「官方内置音色」** 中挑选声音（或上传参考音频克隆），点 **「播放试听」** 确认满意后，点右下角 **「保存声音」**。
3. **建方案绑定人格、群聊或私聊**：切到顶部 **「语音方案」→「+ 新建方案」**，勾选要启用语音的人格、群聊、私聊或 QQ 号，点「创建方案」；展开新方案，在 **「2 声音」** 中选中刚保存的声音（修改会自动保存生效）。

> **马上测试**：在已绑定的群或私聊里直接对机器人说「用语音说晚安」，或发送管理员测试指令 `/btts say 你好`。

---

## 没有 API？语音服务选型

不知道选哪家？下面按上手门槛整理了全部内置协议，**新手推荐先用 Edge TTS 跑通，再按需切换 Fish Audio 或国内直连服务**：

### 快速推荐与国内直连

| 服务 | 特点 · 音色与克隆 | 入口 |
| --- | --- | --- |
| **Edge TTS** | **免费免 Key**，开箱即用；内置 21 个官方音色，不支持克隆；国内连不上微软时填 HTTP 代理即可 | [项目页](https://github.com/rany2/edge-tts) |
| **Fish Audio** | **免费额度高 · 支持免费转发**；社区海量热门角色音色，支持 10–30 秒即时克隆 | [官网](https://fish.audio) |
| **硅基流动 CosyVoice2** | **国内直连**，OpenAI 兼容预设；内置 8 个官方音色，支持 3–10 秒即时克隆 | [官网](https://cloud.siliconflow.cn) |
| **MiniMax** | **国内直连**（国际站支持转发）；内置 12 个系统音色，支持调参、情绪映射与云端复刻 | [官网](https://platform.minimaxi.com) |
| **小米 MiMo** | **国内直连**，小米账号登录；内置 5 个官方音色，支持原生情绪提示与免原文即时克隆 | [官网](https://platform.xiaomimimo.com) |
| **阿里云百炼** | **国内直连**；`CosyVoice` / `Qwen-Audio-TTS` 支持调参与云端复刻，`Qwen3-TTS` 固定 WAV 且不支持克隆 | [控制台](https://bailian.console.aliyun.com) |
| **阶跃星辰 StepFun** | **国内直连**；内置 8 个官方音色，支持多情绪与云端复刻（Step Plan 填专属地址） | [官网](https://platform.stepfun.com) |
| **DeepSeek TTS** | **国内直连**；内置 `stella`（女声）/ `tide`（男声），不支持变速、情绪与克隆 | [官网](https://platform.deepseek.com) |

### 海外官方与进阶 / 自建服务

| 服务 | 特点 · 注意事项与克隆 | 入口 |
| --- | --- | --- |
| **OpenAI 官方 TTS** | **海外官方 · 支持免费转发**；内置全部官方音色，`gpt-4o-mini-tts` 支持语气指令，支持云端复刻 | [官网](https://platform.openai.com) |
| **ElevenLabs** | **海外官方 · 有免费额度 · 支持免费转发**；拟真度高，填 `xi-api-key`，Starter+ 支持云端复刻 | [官网](https://elevenlabs.io) |
| **Google Gemini TTS** | **海外官方 · 支持免费转发**；内置 12 个预置音色，24 kHz WAV，高级参数支持双人对话，不支持克隆 | [AI Studio](https://aistudio.google.com) |
| **微软 Azure** | **有 F0 免费月额度**；内置 14 个多情绪音色，不支持克隆；需建语音资源并将 API 地址中 `eastus` 改为实际区域 | [门户](https://portal.azure.com) |
| **火山引擎豆包** | **需控制台配置**；支持单密钥或 `AppID:AccessKey`；复刻需先在控制台获取 `S_` 开头 Speaker ID 并选 `seed-icl-2.0` | [控制台](https://console.volcengine.com/speech/app) |
| **GPT-SoVITS (`api_v2`)** | **需自备显卡自建**；无默认音色，默认本机 `127.0.0.1:9880`，支持即时克隆（远程部署需填服务端路径） | [项目页](https://github.com/RVC-Boss/GPT-SoVITS) |

<details>
<summary><strong>海外语音免费转发 · 用 Cloudflare Workers 免费中转 6 家服务</strong></summary>

如果你在国内服务器连不上 Fish Audio、OpenAI、ElevenLabs、Gemini、MiniMax 国际站或 Azure，可以用 Cloudflare Workers **完全免费**搭一个中转地址。

> 不懂操作也没关系：直接把下方代码发给 AI，对它说「帮我免费部署到 Cloudflare Workers，并告诉我各家服务在插件里要填的地址」即可。

**手动三步部署：**

1. 免费注册并登录 [Cloudflare](https://dash.cloudflare.com/)，进入 **「Workers 和 Pages」→「创建应用程序」→「从 Hello World 开始」**，随便起个名字后点「部署」。
2. 点 **「编辑代码」**，把下方代码整段粘贴替换原内容，再点「部署」。浏览器打开系统分配的 `workers.dev` 地址，看到 `TTS Worker OK` 即成功。
3. 回到插件「声音库」添加对应服务，把 **Worker 地址 + 下表后缀** 填到 **「API 地址 / 转发反代地址」**；API Key 照常填在插件里，「代理地址」留空，点「测试连接」并试听即可。

例如你的 Worker 地址是 `https://tts.demo.workers.dev`，使用 Fish Audio 就填 `https://tts.demo.workers.dev/fish`。

| 服务 | 地址后缀 |
| --- | --- |
| Fish Audio | `/fish` |
| OpenAI 官方 | `/openai` |
| ElevenLabs | `/elevenlabs` |
| Google Gemini | `/gemini` |
| MiniMax 国际站 | `/minimax` |
| 微软 Azure | `/azure/eastus`（将 `eastus` 替换为你的资源区域） |

*注：Edge TTS 无需填 API 地址，连不上时在「代理地址」填 HTTP 代理即可。如果服务器所在网络仍无法访问默认的 `workers.dev`，再在 Cloudflare 后台绑定自定义域名，后缀保持不变。*

**Worker 代码（整段复制）：**

```js
const routes = [
  ['fish', 'api.fish.audio', /^POST \/v1\/tts$/, 'authorization', 'model'],
  ['openai', 'api.openai.com', /^(GET \/v1\/models|POST \/v1\/audio\/(speech|voices|voice_consents))$/, 'authorization'],
  ['elevenlabs', 'api.elevenlabs.io', /^(GET \/v1\/models|POST \/v1\/(voices\/add|text-to-speech\/[\w.-]+))$/, 'xi-api-key'],
  ['gemini', 'generativelanguage.googleapis.com', /^(GET \/v1beta\/models|POST \/v1beta\/models\/[\w.-]+:generateContent)$/, 'x-goog-api-key'],
  ['minimax', 'api.minimax.io', /^POST \/v1\/(t2a_v2|get_voice|files\/upload|voice_clone)$/, 'authorization'],
  ['azure', 'tts.speech.microsoft.com', /^POST \/cognitiveservices\/v1$/, 'ocp-apim-subscription-key', 'x-microsoft-outputformat']
];

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const method = request.method;
    if (method === 'GET' && url.pathname === '/') {
      return new Response('TTS Worker OK');
    }
    const missing = () => new Response('Not found', { status: 404 });
    const parts = url.pathname.slice(1).split('/');
    const service = parts.shift();
    const route = routes.find(r => r[0] === service);
    if (!route) return missing();
    let [, host, allowed, key, extra] = route;
    if (service === 'azure') {
      const region = parts.shift() || '';
      if (!/^[a-z][a-z0-9]{1,39}$/.test(region)) return missing();
      host = region + '.' + host;
    }
    let path = '/' + parts.join('/');
    if (service === 'openai' && /^\/v1\/(voices|voice_consents)$/.test(path)) {
      path = path.replace('/v1/', '/v1/audio/');
    }
    if (!allowed.test(method + ' ' + path)) return missing();
    const headers = new Headers();
    for (const name of ['content-type', 'accept', key, extra]) {
      if (name && request.headers.has(name)) headers.set(name, request.headers.get(name));
    }
    if (!headers.get(key)) return new Response('Missing API key', { status: 401 });
    const target = new URL('https://' + host + path);
    if (service === 'elevenlabs' && url.searchParams.has('output_format')) {
      target.searchParams.set('output_format', url.searchParams.get('output_format'));
    }
    const response = await fetch(target, {
      method, headers, body: request.body, redirect: 'manual'
    });
    if (response.status >= 300 && response.status < 400) {
      return new Response('Unexpected redirect', { status: 502 });
    }
    return response;
  }
};
```

</details>

<details>
<summary><strong>个别服务补充说明（MiniMax 国际站 / 阶跃 Step Plan / 火山旧版 v1）</strong></summary>

- **MiniMax 国际站**：API 地址改填 `https://api.minimax.io/v1`（国内连不上可配合上方 Cloudflare 免费转发 `/minimax`）。
- **阶跃星辰 Step Plan 订阅用户**：API 地址改填 `https://api.stepfun.com/step_plan/v1`。
- **火山引擎旧版 v1 接口**：API 地址改为 `.../api/v1/tts`，密钥格式填 `AppID:AccessKey:Cluster`。

</details>

---

## 功能详解

### 双语回复与单轮直出

在 **「语音方案 → 语音语言」** 中选择目标语言（或自定义方言），即可让文字与语音分语种输出；选「跟随正文」则与文字同语种。

聊天模型在**同一轮回复内**直接输出正文与语音台词，省去额外翻译模型和二次请求，响应更快、更省 Token、语气更连贯。

- **工具模式**：模型通过语音工具按当前语境自动调整情绪和语速（具体支持项取决于所选服务），并优先单轮直出。
- **简单模式**：适合不支持工具调用的模型，同样支持双语与单轮直出，按声音库固定参数朗读。

### 语音方案

如果你在 AstrBot 里挂了多个 Bot（对应多个 QQ 小号），或想给不同角色、不同群聊分配各自的声音与语言，可以通过多方案分开管理。每个方案支持按 **人格**、**会话**（群聊 / 私聊 / 全部）和 **QQ 号**（群内触发仍发到该群）指定生效范围；列表**从上往下匹配，只用第一个命中的方案**，支持拖动调整顺序：

```mermaid
flowchart TB
    Start(["收到一条消息"]) --> P1

    subgraph Priority["按列表从上往下检查，只用第一个命中的方案（可拖动排序）"]
        direction TB
        P1["方案 1 · 工作群 · 仅发文字"]
        P2["方案 2 · 小号 A 人格「或」好友群"]
        P3["方案 3 · 小号 B 人格「与」A 群"]
        None(["都未命中 · 仅发文字"])

        P1 -- "命中" --> R1["此群只发文字，不再往下看"]
        P1 -- "未命中" --> P2
        P2 -- "满足任意一项即命中" --> R2["用小号 A 的专属声音发语音"]
        P2 -- "未命中" --> P3
        P3 -- "两项同时满足才命中" --> R3["仅小号 B 在 A 群时用此声音"]
        P3 -- "未命中" --> None
    end
```

**常见配法速查：**

| 场景 | 怎么设置 | 效果 |
| --- | --- | --- |
| **多 QQ 小号各用各的声音**（最常用） | 给每个小号建方案，目标勾选它对应的 **「人格」** | 每个小号自动绑定专属音色、语种与规则，互不串音，换群或私聊都跟着人格走 |
| **多个目标共用同一套声音** | 保持默认 **「或」**（满足任意一项就行），例如同时勾「小号 A 人格」和「好友群」 | 小号 A 说话 **或者** 好友群里有对话，都会用这套声音（同类多选也是满足任意一个即可） |
| **限定小号只在某群 / 对某人开口** | 切到 **「与」**（必须同时满足），例如同时勾「小号 B 人格」和「A 群」（或某 QQ 号） | 只有小号 B 在 A 群说话时才触发；去到别的群或换别的小号都不会生效 |
| **让某个群彻底禁语音** | 新建该群的「仅发文字」方案，拖到列表最上面 | 该群会先命中“仅发文字”，所有小号在这个群里都只发文字 |

每个方案均可独立配置：

- **智能发声**：支持 **智能判断**（应邀 / 偶尔 / 日常 / 主动 / 总是五档，其中「应邀」仅在明确要求语音时开口）或 **按概率触发**（0–100%，0% 仍响应明确请求）；群冷却期间仅发文字。
- **情绪路由**：工具模式下由模型自动决定情绪与语速，插件自动映射为当前服务参数；声音库若已锁定固定情绪则保持不变。
- **输出方式**：支持「语音在前」（默认，合成后先语音再文字）、「文字在前」（等语音合成后先文字再语音）、「正文不等语音」（正文秒发，语音随后送达）、「仅发语音」与「仅发文字」。
- **语音规则**：可独立或批量配置判断条件、文本清洗与跳过正则；点规则旁的笔只改当前方案，批量修改请去规则列表。

### 声音库

同一服务下可保存多个声音，常用音色 ID 可存为本地预设，内置固定音色的服务可直接从「官方内置音色」点选。调好语速、音量、音调、情绪、格式及高级参数后，点 **「播放试听」** 验证再保存。

- 界面中**灰色选项**表示当前服务或模型不支持该参数。
- 方案与规则自动保存；修改声音会同步生效到所有关联方案；删除本地预设不影响云端音色。

---

## 音频克隆

编辑声音时点 **「参考音频或音色 ID → 参考音频 → 上传音频」**，选择清晰、无背景音乐的单人 MP3/WAV 文件（最大 4 MiB），可点 **「检查录音」** 自动排查时长与音量问题。

| 方式 | 支持服务 | 推荐时长与要求 |
| --- | --- | --- |
| **即时克隆** | **Fish Audio** | 10–30 秒，**需填原文** |
| | **硅基流动 CosyVoice2** | 3–10 秒，**需填原文**（`FunAudioLLM/CosyVoice2-0.5B`） |
| | **小米 MiMo** | 无需原文，直接选用 |
| | **GPT-SoVITS (`api_v2`)** | 3–10 秒，原文选填；仅本机部署可直接上传，远程服务需填服务端路径 |
| **云端创建** | **MiniMax** | 10 秒–5 分钟，无需原文；首次使用可能产生克隆费用 |
| | **OpenAI** | ≤ 60 秒，须按[自定义音色指南](https://developers.openai.com/api/docs/guides/custom-voices)提供同一人的声明录音或记录 ID |
| | **ElevenLabs** | 建议 10 秒–3 分钟，无需原文；需 Starter 及以上订阅 |
| | **阿里云百炼** | 推荐 10–20 秒（5–60 秒内，≥ 16 kHz）；仅 `CosyVoice` / `Qwen-Audio-TTS` 支持，音色与模型绑定（`Qwen3-TTS` 不支持） |
| | **阶跃星辰 StepFun** | 5–10 秒（2.5 最短 3 秒），原文选填 |
| **其他说明** | **火山豆包** | 需先在控制台复刻获取 `S_` 开头 Speaker ID，并选择 `seed-icl-2.0` |
| | **不支持克隆** | Edge TTS、微软 Azure、Google Gemini、DeepSeek 仅支持官方音色 |

---

## 管理员指令

### 全局与测试指令

| 指令 | 说明 |
| --- | --- |
| `/btts status` | 查看当前人格、命中的语音方案与运行状态 |
| `/btts say 你好` | 跳过聊天模型，直接用当前方案合成测试语音 |
| `/btts on` / `/btts off` | 开启或关闭全局语音回复 |

### 快速调整当前方案（共用该方案的会话同步生效）

| 指令 | 说明 |
| --- | --- |
| `/btts lang 日语` | 切换语音语言（填 `跟随正文` 恢复同语种） |
| `/btts adv on` / `off` | 切换工具模式 / 简单模式 |
| `/btts smart on` / `off` | 切换智能判断 / 按概率触发 |
| `/btts tendency 50` | 调整发声频率（智能判断填 `0/25/50/75/100`，按概率填 `0–100`） |

---

## 常见问题

**Q：试听正常，但聊天时不发语音？**
发送 `/btts status` 检查开关和命中的方案。若方案缺少目标、声音、服务、音色或规则，插件会只发文字且不再继续往下匹配其他方案。

**Q：正文发出来了，语音一直没来？**
打开插件页面的 **「运行诊断」** 点「刷新」，查看具体的跳过原因和合成状态；如果开了流式回复，可先关闭测试。插件直接发送语音最多等待 15 秒，超时后平台仍可能送达，插件不会重复补发。

**Q：新建方案时找不到想选的群？**
先在那个群里和机器人说一句话，再回到「选择目标 → 会话」点「刷新列表」。

**Q：Edge TTS 提示缺少依赖？**
通过插件市场或 WebUI 安装会自动安装 `edge-tts`；若是手动解压覆盖，请在 AstrBot 运行环境中执行 `pip install edge-tts` 并重启。

---

## 其他信息

- **适用平台**：QQ 群聊与私聊（NapCat / OneBot v11，`aiocqhttp`）
- **更新日志**：查看 [CHANGELOG.md](CHANGELOG.md)
- **问题反馈**：前往 [GitHub Issues](https://github.com/doubleyr/astrbot_plugin_bilingual_tts/issues) 提交，建议附上**插件版本、AstrBot 版本与复现步骤**
- **开源协议**：本项目基于 [MIT License](LICENSE) 开源

<div align="center">

如果这个插件让你的机器人开口说话更自然，欢迎点一颗 **Star** 支持一下。

[回到顶部](#更好的tts)

</div>

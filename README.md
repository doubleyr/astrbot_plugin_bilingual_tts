<div align="center">

<img src="./logo.png" alt="更好的TTS" width="88" />

# 更好的TTS

**独立重构分支 · 待审核**（沿用 v1.7.1 版本号，尚未发布）

**单轮双语直出 · 智能发声 · KV 缓存保护 · 音频克隆**

同一轮聊天里，机器人可以用中文回「晚安，明天见」，再用日语说「おやすみ、また明日」。只需一个聊天模型和一个语音服务。

[![Version](https://img.shields.io/github/v/release/doubleyr/astrbot_plugin_bilingual_tts?label=version&color=6366f1&style=flat-square)](https://github.com/doubleyr/astrbot_plugin_bilingual_tts/releases)
[![AstrBot](https://img.shields.io/badge/AstrBot-Plugin-8b5cf6?style=flat-square)](https://github.com/Soulter/AstrBot)
[![Protocols](https://img.shields.io/badge/TTS%20%E5%8D%8F%E8%AE%AE-13%20%E7%A7%8D-0ea5e9?style=flat-square)](#没有-api语音服务选型)
[![License](https://img.shields.io/badge/license-MIT-10b981?style=flat-square)](https://github.com/doubleyr/astrbot_plugin_bilingual_tts/blob/main/LICENSE)

[核心特性](#核心特性) · [快速开始](#快速开始) · [没有 API？](#没有-api语音服务选型) · [功能详解](#功能详解) · [音频克隆](#音频克隆) · [聊天指令](#聊天指令) · [支持平台](#支持平台) · [常见问题](#常见问题)

</div>

> 使用前请在 AstrBot「配置 → AI → 语音回复」关闭原版语音回复，避免重复发送。
>
> 这里是供审核的 `refactor` 分支。请在单独的测试环境体验，现有机器人可继续使用[已发布版本](https://github.com/doubleyr/astrbot_plugin_bilingual_tts/releases/latest)。

---

## 核心特性

| 能力 | 说明 |
| --- | --- |
| **单轮双语直出** | 同一聊天模型单轮输出正文与目标语种台词，无需额外翻译模型 |
| **智能发声** | 按对话语境自动评估发声时机，支持五档智能判断、按概率触发与群聊发声间隔 |
| **KV 缓存保护** | 固定系统提示词与工具定义，动态状态走临时上下文并剥离历史标签，不破坏服务端提示词缓存 |
| **13 种协议** | 内置 Edge TTS（免费免 Key）、Fish Audio、硅基流动、MiniMax、小米 MiMo、ElevenLabs、火山豆包、阿里云百炼、阶跃星辰、OpenAI、Gemini、Azure、DeepSeek、GPT-SoVITS |
| **多平台方案** | 支持 QQ OneBot、QQ 官方机器人（WS/Webhook）及 Telegram / Discord / 飞书 / 钉钉 / KOOK / Slack / WebChat 等多平台，按人格、会话或发言人 ID 独立分配声音、语言与策略 |
| **音频克隆** | 界面直接上传参考音频完成即时克隆或云端复刻，内置录音质检 |
| **管理面板** | 内嵌于 AstrBot 插件页面，可视化管理方案、声音库、A/B 对比试听与运行诊断 |

<div align="center">
  <img src="./docs/workflow.svg" alt="双语单轮直出流程图" width="600" />
</div>

---

## 快速开始

从 AstrBot 侧栏打开 **「更好的TTS」**，在「语音方案」完成三步即可让机器人开口。

1. 点 **「+ 新建方案」**，选一个人格、会话或发言人作为目标，点「创建草稿」。
2. 展开方案，在 **「2 声音」** 点「选择声音」。第一次使用可以直接添加免费的 **Edge TTS**，选一个内置音色，试听后点「添加并选用」。
3. 确认**语音语言、输出方式和发声策略**。新方案默认用中文、文字优先。若提示缺少规则，先选择或新建一条。点方案右上角的 **「启用」**。等页面显示「已保存」，在刚选的会话里说声「晚安」。

想仔细调音，可以到「声音库」修改并点「保存声音」。如果试听有声音、聊天时没声音，到「运行诊断」查看刚才那轮对话的原因。

---

## 没有 API？语音服务选型

按上手门槛整理了全部 13 种内置协议（含硅基流动预设），**新手推荐先用免费免 Key 的 Edge TTS 或免费额度高的 Fish Audio**：

### 快速推荐与国内直连

| 服务 | 特点 · 音色与克隆 | 入口 |
| --- | --- | --- |
| **Edge TTS** | **免费免 Key**，内置 21 个官方音色，不支持克隆；直连异常时填 HTTP 代理即可 | [项目页](https://github.com/rany2/edge-tts) |
| **Fish Audio** | **免费额度高 · 支持免费转发**；社区海量角色音色，支持 10–30 秒即时克隆 | [官网](https://fish.audio) |
| **硅基流动** | **国内直连**，CosyVoice2（OpenAI 兼容预设）；内置 8 个官方音色，支持 3–10 秒即时克隆 | [官网](https://cloud.siliconflow.cn) |
| **MiniMax** | **国内直连**（国际站支持转发）；内置 12 个系统音色，支持调参与云端复刻 | [官网](https://platform.minimaxi.com) |
| **小米 MiMo** | **国内直连**，小米账号登录；内置 5 个官方音色，支持免原文即时克隆 | [官网](https://platform.xiaomimimo.com) |
| **阿里云百炼** | **国内直连**；`CosyVoice` / `Qwen-Audio-TTS` 支持调参与云端复刻，`Qwen3-TTS` 固定 WAV 且不支持克隆 | [控制台](https://bailian.console.aliyun.com) |
| **阶跃星辰** | **国内直连**（StepFun）；内置 8 个官方音色，支持云端复刻（Step Plan 填专属地址） | [官网](https://platform.stepfun.com) |
| **DeepSeek** | **国内直连**；内置 `stella`（女声）/ `tide`（男声），不支持变速与克隆 | [官网](https://platform.deepseek.com) |

### 海外官方与进阶 / 自建服务

| 服务 | 特点 · 注意事项与克隆 | 入口 |
| --- | --- | --- |
| **OpenAI** | **海外官方 · 支持免费转发**；内置全部官方音色，`gpt-4o-mini-tts` 支持语气指令，支持云端复刻 | [官网](https://platform.openai.com) |
| **ElevenLabs** | **海外官方 · 有免费额度 · 支持免费转发**；拟真度高，填 `xi-api-key`，Starter+ 支持云端复刻 | [官网](https://elevenlabs.io) |
| **Gemini** | **海外官方 · 支持免费转发**；内置 12 个预置音色，24 kHz WAV，高级参数支持双人对话，不支持克隆 | [AI Studio](https://aistudio.google.com) |
| **微软 Azure** | **有 F0 免费月额度**；内置 14 个音色，不支持克隆；需建语音资源并把地址中 `eastus` 改为实际区域 | [门户](https://portal.azure.com) |
| **火山豆包** | **需控制台配置**；支持单密钥或 `AppID:AccessKey`；复刻需先拿 `S_` 开头 Speaker ID 并选 `seed-icl-2.0` | [控制台](https://console.volcengine.com/speech/app) |
| **GPT-SoVITS** | **需自建服务**（`api_v2`）；无默认音色，默认本机 `127.0.0.1:9880`，支持即时克隆（远程填服务端路径） | [项目页](https://github.com/RVC-Boss/GPT-SoVITS) |

<details>
<summary><strong>海外语音免费转发 · 用 Cloudflare Workers 免费中转 6 家服务</strong></summary>

国内服务器连不上 Fish Audio、OpenAI、ElevenLabs、Gemini、MiniMax 国际站或 Azure 时，可用 Cloudflare Workers **免费**搭一个中转地址。

> 不会操作也没关系：直接把下方代码发给 AI，让它帮你免费部署到 Cloudflare Workers 并给出各家服务在插件里要填的地址。

**手动三步部署：**

1. 注册登录 [Cloudflare](https://dash.cloudflare.com/)，进入 **「Workers 和 Pages」→「创建应用程序」→「从 Hello World 开始」**，起个名字点「部署」。
2. 点 **「编辑代码」**，把下方代码整段粘贴替换后点「部署」。打开分配的 `workers.dev` 地址，看到 `TTS Worker OK` 即成功。
3. 回到插件添加对应语音服务，把 **Worker 地址 + 下表后缀** 填到 **「API 地址 / 转发反代地址」**（官方预设请展开「高级设置」）。先核对地址，再填 API Key，「代理地址」留空。可点「测试连接」查目录，再按需试听。

例如 Worker 地址是 `https://tts.demo.workers.dev`，Fish Audio 就填 `https://tts.demo.workers.dev/fish`。

| 服务 | 地址后缀 |
| --- | --- |
| Fish Audio | `/fish` |
| OpenAI 官方 | `/openai` |
| ElevenLabs | `/elevenlabs` |
| Google Gemini | `/gemini` |
| MiniMax 国际站 | `/minimax` |
| 微软 Azure | `/azure/eastus`（将 `eastus` 替换为资源区域） |

*注：Edge TTS 无需填地址，连不上时在「代理地址」填 HTTP 代理即可。若服务器仍无法访问默认的 `workers.dev`，在 Cloudflare 后台绑定自定义域名，后缀不变。*

**Worker 代码（整段复制）：**

```js
const routes = [
  ['fish', 'api.fish.audio', /^(GET \/model(\/[\w-]+)?|POST \/v1\/tts)$/, 'authorization', 'model'],
  ['openai', 'api.openai.com', /^(GET \/v1\/models|POST \/v1\/audio\/(speech|voices|voice_consents))$/, 'authorization'],
  ['elevenlabs', 'api.elevenlabs.io', /^(GET \/v1\/(models|shared-voices)|GET \/v2\/voices|POST \/v1\/(voices\/add(\/[\w-]+\/[\w-]+)?|text-to-speech\/[\w.-]+))$/, 'xi-api-key'],
  ['gemini', 'generativelanguage.googleapis.com', /^(GET \/v1beta\/(models|voices)|POST \/v1beta\/models\/[\w.-]+:generateContent)$/, 'x-goog-api-key'],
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
    if (method === 'GET' && /\/(model|shared-voices|voices)$/.test(path)) {
      target.search = url.search;
    } else if (service === 'elevenlabs' && url.searchParams.has('output_format')) {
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

- **MiniMax 国际站**：API 地址改填 `https://api.minimax.io/v1`（直连失败可配合上方免费转发 `/minimax`）。
- **阶跃星辰 Step Plan 订阅用户**：API 地址改填 `https://api.stepfun.com/step_plan/v1`。
- **火山引擎旧版 v1 接口**：API 地址改填 `.../api/v1/tts`，密钥格式填 `AppID:AccessKey:Cluster`。

</details>

---

## 功能详解

### 双语回复与单轮直出

在 **「语音方案 → 语音语言」** 选目标语种或自定义方言，即可文字与语音分语种输出；选「跟随正文」则同语种。聊天模型单轮同时生成正文和台词，无需额外翻译模型。

- **工具模式（默认）**：模型通过语音工具提交完整正文和语音台词。智能判断时附带 1–5 分，由插件按门槛决定是否发声。
- **简单模式**：模型通过隐藏标签输出台词，无需工具调用，适合不支持工具的模型。
- **KV 缓存保护**：固定系统提示词与工具定义不变，每轮的发声指令和群聊间隔状态走临时上下文（不写入历史），简单模式也会在写入历史前剥离语音标签，避免破坏服务端提示词缓存，省 Token、降延迟。

在 AstrBot 4.30.5 原生 Agent 中，模型单独调用语音工具并给出完整正文时，插件直接使用这份正文。语音被跳过、合成失败或发送失败时，插件清理标签并保留正文，无需模型再写一遍。同一轮重复提交相同参数只处理一次。未调工具但已有完整语音标签时，自动按简单模式处理。已尝试过工具的回复不会再用标签重试。若同时调用查询等其他工具，插件会跳过当次语音，等运行器继续完成任务。

需要一次请求同时取得正文和台词时，请使用宿主的 `full` 工具模式。`skills_like` 会先选择工具，再请求工具参数。模型只给了过场白、没有提供可用正文时，运行器也可能继续请求答案。

每轮聊天独立合成，即使台词相同也可能再次计费。聊天历史保留一份可读正文，工具参数由宿主管理。引用已有语音时，仅用同一账号、同一会话的出站消息编号找回台词。

方案弹窗和「我的声音」在当前页面共用单句台词、语言和试听结果。多段台词单独保留。在声音库调整停顿或段落顺序时，已有的片段会在本地拼接。刷新页面会清空试听缓存。

### 语音方案

新建和复制的方案都会自动保存为**草稿**。草稿和已停用的方案不参与匹配。选好目标、可用的声音和规则后，点「启用」并等页面确认保存。

修改目标可能扩大适用范围。例如，原来只对「助手人格 + 工作群」生效，移除工作群后，助手人格在其他群和私聊也可能命中。页面会让你核对前后范围，取消后保留原设置。

启用的方案按以下规则匹配。

1. **三分组定范围**（**人格** / **会话** / **发言人**）：**留空 = 不限**，已填分组 **须同时满足**（同组多选命中其一即可；三组全空不生效）。
2. **越上面优先级越高，先中先生效**：从上往下依次匹配，条件越细放越上面，通用兜底放下面，可拖动排序。

<div align="center">
  <img src="./docs/plan-matching.svg" alt="语音方案从上往下匹配流程图" width="624" />
</div>

**常见配法速查：**

| 需求 | 方案怎么填 | 实际效果 |
| --- | --- | --- |
| **角色配音** | 只选 **人格**「猫娘」，其余留空（最常用） | 所有用「猫娘」人格的小号，群聊私聊都用 **猫娘音色** |
| **特定的人** | **人格**「助手」+ **会话**「朋友群」+ **发言人**「群主」 | 只有助手在朋友群回复群主时，用 **专属音色** |
| **其余兜底** | 放在上一条下方：**人格**「助手」+ **会话**「朋友群」（发言人留空） | 朋友群里除群主外的其他人自动用 **默认音色** |
| **按群配音** | 只选 **会话**「工作群」，选择沉稳音色，拖到最上面 | 工作群优先使用沉稳音色 |

#### 怎样只改一个方案

在方案里点声音旁的耳机试听和调音，或展开「高级设置」点语音规则旁的笔。复制方案时会沿用原声音和规则。多人共用同一个方案时，修改对这个方案覆盖的所有人都生效。

| 操作 | 保存后会怎样 |
| --- | --- |
| 在方案内修改共用声音或规则 | 自动另存一份并切换当前方案。其他方案、草稿和默认规则保持原样 |
| 再次修改当前方案独用的声音或规则 | 直接更新这一份。只试听、取消或原样保存都不会多出副本 |
| 在声音库保存声音，或在规则列表点「编辑共用规则」 | 编辑器列出会同步更新的方案。保存后一起生效 |
| 修改语音服务 | 服务单独保存。使用它的声音和方案都会受影响，取消调音也不会撤销服务修改 |

例如，甲乙两个方案共用同一个声音。想只让甲说慢一点，在甲的方案里把语速调到 0.9× 并保存即可。另存的声音仍引用原服务和音色，不会重复创建云端音色或复制参考录音。

#### 什么时候发声

- **智能判断**按场景选档。「极少」主要用于强烈情绪或撒娇，「偶尔」包括明显的安慰或吐槽，「日常」覆盖问候和闲聊，「主动」也考虑简短问答，「频繁」还包括信息说明和长回答。模型没有给出有效评分时保留文字。
- **按概率**每轮最多抽一次。0% 只发文字，50% 约有一半机会，100% 每轮都尝试。两种策略都需要有效台词，聊天里说“发语音”或“别发语音”不会改变方案或留下个人设置。

#### 文字和语音怎么发

| 输出方式 | 文字需要等语音吗 | 发送顺序 |
| --- | --- | --- |
| 文字优先（默认） | 不用等 | 发文字的同时合成语音，确认发完全部正文后再发语音 |
| 语音优先 | 等合成完成并尝试发送 | 先语音，后文字 |
| 独立发送 | 不用等 | 谁先准备好就先发谁，语音可能先到 |
| 仅发语音 | 等发送结果 | 台词可独立回答且发送成功时只发语音，否则保留文字 |

「文字优先」会尽早提交正文。即使合成先完成，语音也要等正文的发送接口全部返回并收到匹配回调。发送失败会取消尚未完成的合成，已提交的请求仍可能计费。

「仅发语音」遇到代码、链接、多行列表、表格、数字不一致或台词明显过短时会保留正文。插件无法判断两种语言的意思是否完全一致，重要信息建议同时保留文字。

#### 高级设置

这里可以切换工具模式与简单模式、选择语音规则、设置字数上限和群聊发声间隔。新方案会选用默认规则。缺少默认规则时请自行选择或新建，已有方案缺少规则也会提示。

- **群聊发声间隔**从语音发送成功时开始计时。同一机器人在该群有语音正在合成、等待正文确认或发送时，设有间隔的回复会保留文字。填 0 不限，其他方案仍会看到这次发声，并按各自的间隔等待。各群和各机器人分开计算，私聊不受影响。
- **语音规则**控制自定义判断、文本清洗、跳过条件和提示词。「跳过代码和链接」只过滤语音台词，「仅发语音」仍会保护正文。「文本清洗」处理格式、动作和替换规则。清洗后只剩标点、没有台词或超出字数上限时保留文字。

**从旧版升级**　原「应邀」档改为「极少」，强烈情绪也可能触发。原「仅发文字」方案保留顺序和目标，所选声音会清空，声音库里的音色保留。重新选择声音之前，这些会话仍收到文字。

旧方案的动态演绎设置和按情绪微调的参数留在原配置中，暂不参与聊天和试听。声音的固定调音与服务原生参数继续生效。升级后请刷新设置页。

### 声音库

#### 语音服务

在「声音库 → 语音服务」可以先配好服务，再创建声音。展开服务卡片可查看关联的声音和方案。服务单独保存，取消调音不会撤销服务修改。

- **插件直连**可添加、编辑、删除服务，管理地址、密钥和模型。官方预设沿用默认地址，使用中转时请先核对实际地址。更换接口需要清空原音色时，页面会要求确认。录音仍保留，重新选好音色后相关方案才能发声。
- **AstrBot 托管**由宿主管理地址和密钥。点「模型设置」可指定本插件共用的模型，勾选「跟随 AstrBot 的模型」可恢复跟随。
- **测试连接**只查询模型或音色目录，不提交合成任务。GPT-SoVITS、百炼、火山豆包等服务需选好声音后主动试听才能验证，合成可能计费。

#### 我的声音

同一服务下可保存多个声音，支持按名称、音色 ID 或服务搜索。点「保存声音」会更新所有关联方案。只想改一个方案时，请用该方案里的耳机按钮。

- **调音**只显示当前模型可调的语速、音量和音调。音频格式、采样率、服务专属参数及旧声音的固定语气在「高级设置」里。直连和托管的百炼服务临时更换模型时，会按新模型能力播放。未改写的偏好在切回后恢复。
- **音色**可以从列表选择，也可手动输入音色 ID。删除本地预设不会删除云端音色。使用录音前请查看下方的克隆说明。
- **单句试听**可直接用未保存的参数。台词、语言和设置相同且有可用记录时，点「回放」不会发起合成。托管服务先核对当前配置。需要新结果时展开「重新合成」并确认，可能计费。
- **分段试听**：最多编排 4 段（每段 300 字内），每段独立选语言，按输入台词原文朗读（不翻译），段间停顿可调 0–2 秒（默认 0.3 秒）。浏览器内拼接为 44.1 kHz 单声道 WAV（单段 ≤ 2 分钟、总长 ≤ 3 分钟），优先复用仍有缓存的片段。
- **A/B 对比与下载**：有试听结果后可展开「A/B 对比」，两条录音以统一时间与振幅刻度展示，可固定 A 或 B 作基准，分别定位回放与下载（合成可能计费，切换声音前请先下载保留）。
- **手机端操作**：底栏可切换声音与一键试听，点左侧箭头或上滑展开「A/B 对比」与下载，顶部按钮保存；方案弹窗中编辑声音时参数改为数字框。

---

## 音频克隆

编辑声音时点 **「音色」**，按服务能力进入「参考录音」或「云端克隆」，点「上传音频」，选清晰无配乐的单人 MP3/WAV（最大 4 MiB），可点 **「检查录音」** 排查时长与音量问题。上传后录音保存在 AstrBot 主机，取消调音不会删除文件。即时克隆会在合成时把录音发给语音服务，云端创建则由服务商保存音色。

| 方式 | 支持服务 | 推荐时长与要求 |
| --- | --- | --- |
| **即时克隆** | **Fish Audio** | 10–30 秒，**需填原文** |
| | **硅基流动 CosyVoice2** | 3–10 秒，**需填原文**（`FunAudioLLM/CosyVoice2-0.5B`） |
| | **小米 MiMo** | 无需原文，直接选用 |
| | **GPT-SoVITS (`api_v2`)** | 3–10 秒，原文选填；仅本机部署可直接上传，远程需填服务端路径 |
| **云端创建** | **MiniMax** | 10 秒–5 分钟，无需原文；首次使用可能产生克隆费用 |
| | **OpenAI** | ≤ 60 秒，须按[自定义音色指南](https://developers.openai.com/api/docs/guides/custom-voices)提供本人声明录音或记录 ID |
| | **ElevenLabs** | 建议 10 秒–3 分钟，无需原文；需 Starter 及以上订阅 |
| | **阿里云百炼** | 推荐 10–20 秒（5–60 秒内，≥ 16 kHz）；仅 `CosyVoice` / `Qwen-Audio-TTS` 支持，音色与模型绑定（`Qwen3-TTS` 不支持） |
| | **阶跃星辰 StepFun** | 5–10 秒（2.5 最短 3 秒），原文选填 |
| **其他说明** | **火山豆包** | 需先在控制台获取 `S_` 开头 Speaker ID 并选 `seed-icl-2.0` |
| | **不支持克隆** | Edge TTS、微软 Azure、Google Gemini、DeepSeek 仅支持官方音色 |

只使用获准的录音。关闭聊天总开关会阻止尚未提交的聊天合成、重试和语音发送。插件直连的 HTTP 合成请求在等待连接期间仍可取消。已发出的请求或已交给外部 SDK 的操作无法撤回。手动试听和云端创建仍可独立使用。百炼提示“处理中”时，请保留音色 ID，等服务确认可用再选用，避免重复创建。

---

## 管理员指令

这些指令仅管理员可用。所有人格和会话共用一个总开关。语言、模式和发声频率统一在「语音方案」里调整，修改共用方案会影响它覆盖的所有会话。

| 指令 | 作用 |
| --- | --- |
| `/btts status` | 查看全局开关、当前人格、命中方案与运行状态 |
| `/btts global on` | 全局开启语音回复，保持各方案原有启用状态 |
| `/btts global off` | 全局关闭语音回复，保留各方案设置 |

---

## 常见问题

**修改没有保存怎么办？**

看到「保存未确认」或「保存失败」时，请保留当前页面，恢复网络后点「重试」。页面会先核对上一次保存的结果，再处理最新选择。如果显示「保存暂停」，说明其他页面或管理员已更新设置。本页修改仍在，先记下需要保留的内容，再加载最新设置。

关闭总开关时，插件先单独保存停用操作，再处理其他修改。看到「全局语音已关闭」表示停用已确认，其他设置仍可能需要重试。重载插件后请刷新设置页。更改服务地址、协议或明文 HTTP 连接的代理时，请重新填写对应的密钥，或明确清除原密钥。

**为什么能看到模型列表，试听却失败了？**

读取目录只能确认目录接口可访问。模型或音色还可能需要单独授权。请检查所选模型、音色与账号权限，再主动试听。试听可能计费。

**测试连接时提示服务要求跳转怎么办？**

请向服务商确认最终接口地址，直接填入「API 地址」。插件会阻止携带密钥的请求自动跳转，避免把密钥交给其他地址。

**Q：试听正常，但聊天时不发语音？**
发 `/btts status` 检查开关、平台场景和命中方案。确认方案已启用且目标正确。命中的方案如果缺少声音、服务、音色或规则，会保留文字，不再往下匹配。

**Q：QQ 官方机器人收不到语音？**
QQ 官方语音依赖 AstrBot 4.30.5 内部发送接口，缺少接口或 pysilk 时仅发文字。只有取得出站消息 ID 且引用 ID 一致时才能尝试还原台词。QQ 官方机器人（`qq_official` / `qq_official_webhook`）仅支持 **QQ 群聊与 C2C 私聊** 发送语音（官方频道与频道私信不支持语音，插件会自动回退纯文字）；同时 AstrBot 运行环境需要安装 `silk-python`（`pysilk`）与 `ffmpeg`（可在插件「运行诊断」或 `/btts status` 中查看就绪状态）。

**Q：正文发出来了，语音一直没来？**
打开 **「运行诊断」** 点刷新，先看最近一轮的结果和原因。「仅文字」表示没有收到语音台词，无法推断模型给了几分。「正常跳过」包括已提交的评分低于门槛、没有抽中概率等情况。「需要关注」会提示缺少有效评分或待核对的发送结果。展开详情可以查看当时的方案、判断、清洗、合成、发送和正文回调记录。统计、环境检查和高级运行设置在列表下方。

列表分别显示从本轮开始到文字、语音发送接口正常返回的时间，分段文字取最后一段。详情保留完整记录时长，单列文字返回到 AstrBot 回调之间的间隔。并行步骤的耗时不能直接相加。平台是否送达仍需在聊天端核对。

成功匹配引用语音时，列表会显示语音来自第几轮。原记录已清空或超出最近 200 轮时，只显示匹配结果。引用记录不会额外保存原台词。

最近 200 轮可按 Bot、会话、方案和结果筛选。「运行统计」分别计算当前列表中文字和语音的返回轮数、中位数和 P95。本次加载以来的累计次数不受筛选影响。可复制单轮，导出时自动刷新，只下载匹配当前筛选条件的记录。刷新失败或筛选已无匹配时不会导出旧数据。

正文与台词默认不记录。在「高级运行设置」中开启后，从下一轮开始记录，纯文字回复也会记录正文。每轮单独显示当时的记录状态。开启后不补录历史，关闭后已有内容仍保留至清空或重载。分享前请检查隐私。

- 「文字优先」要等每段正文的发送接口正常返回，并收到匹配回调。只有附件成功、正文被转成图片或无法确认文字是否发出时，语音不会发出。等待回调超过 10 分钟，插件会清理待发语音并释放群聊占位。迟到的回调不会补发。「独立发送」不依赖正文回调。
- 「仅发语音」遇到上传失败、平台拒收或发送结果未知时会保留正文，语音不重发，也不开始计算群聊发声间隔。超时时平台可能已经受理，这时你可能同时收到文字和语音。
- 「接口已返回」仅说明发送调用已结束。OneBot 返回有效语音消息编号后，可据此核对平台日志或在原会话引用语音。若未取得编号，展开详情可查看原因。插件不会为获取编号重发语音。WebChat 回传队列关闭时按拒收处理。客户端收到或播放仍需在聊天端确认。
- 可调整每个语音连接的并发上限，默认 4，范围 1–32。每个连接独立排队，最长 30 秒，合成时间另算。同一会话的后台语音按顺序处理。

命中方案时插件申请关闭本轮流式输出。运行器若忽略该设置，正文或标签可能提前显示。插件直接调用发送接口时，OneBot / WebChat / Satori 超时为 15 秒，远端上传类平台为 25 秒。交由宿主发送的消息受宿主控制。插件主动发送时，超时后不重发。

**Q：新建方案时找不到想选的群或发言人？**
先在该会话里和机器人说一句话，再回「选择目标」点「刷新列表」；列表选择会绑定平台实例，手填可用 `@实例ID/用户ID`（实例 ID 特殊字符用 URL 编码）。旧裸数字默认匹配 OneBot。其他平台使用旧裸 ID 时请重新选择发言人或限定具体会话。

**Q：Edge TTS 提示缺少依赖？**
通过市场或 WebUI 安装会自动装好 `edge-tts`；手动覆盖安装请在运行环境执行 `pip install edge-tts` 并重启。

---

## 支持平台

按 AstrBot v4.30.5 官方适配器源码适配（下表区分**已实测**与**已适配可尝试**平台）：

| 平台 | 适配器 ID | 状态与注意事项 |
| --- | --- | --- |
| **QQ (OneBot v11)** | `aiocqhttp` | **已实机验证**；NapCat / Lagrange 等群聊与私聊全功能 |
| **QQ 官方机器人** | `qq_official`、`qq_official_webhook` | **已适配待实测**；支持 QQ 群聊与 C2C 私聊；频道/频道私信不支持语音自动回退文字；需 `silk-python` + `ffmpeg` |
| **Telegram** | `telegram` | **已适配待实测**；原生语音消息，对方关闭语音权限时自动转文档并附台词字幕 |
| **Discord** | `discord` | **已适配待实测**；以 WAV 附件发送，拒收时保留完整正文。需要 `ffmpeg` |
| **飞书 / Lark** | `lark` | **已适配待实测**；自动转 Opus 语音消息发送，需 `ffmpeg` |
| **钉钉** | `dingtalk` | **已适配待实测**；自动转 OGG/AMR 语音发送，需 `ffmpeg` |
| **KOOK** | `kook` | **已适配待实测**；音频卡片发送，自动携带台词作为标题 |
| **Slack** | `slack` | **已适配待实测**；上传音频文件，上传失败时保留完整正文 |
| **WebChat** | `webchat` | **已适配待实测**；内置网页聊天会等待本轮独立语音处理结束 |
| **Satori** | `satori` | **已适配待实测**。需要可确认的频道和登录账号。以 `<audio>` 发送，未确认成功时保留正文。超时或回执缺失时不重发语音 |
| **企业微信 / 微信客服** | `wecom` | **已适配待实测**；自动转 AMR 语音发送，需 `ffmpeg` |
| **企业微信智能机器人** | `wecom_ai_bot` | 固定 Webhook 无法核实目标群，暂停语音。宿主若强制全部消息走 Webhook，请另核对文字路由 |
| **微信公众号** | `weixin_official_account` | **已适配待实测**；仅在收到主动模式事件时尝试发送，被动或未知模式仅文字，需 `ffmpeg` |
| **LINE** | `line` | **已适配待实测**。需要 ffmpeg、明确的收件目标和可公网访问的 HTTPS 文件服务地址 `callback_api_base`，M4A 取件链接有效 300 秒。回复令牌只能用一次，后续消息、独立语音及超长正文的后续批次需要推送权限 |
| **Mattermost / Misskey** | `mattermost`、`misskey` | **已适配待实测**。Misskey 须开启文件上传 |
| **个人微信** | `weixin_oc` | 暂不支持出站语音（AstrBot v4.30.5 未实现），插件自动回退纯文字不浪费 TTS 额度 |

---

## 其他信息

- [本分支更新日志](CHANGELOG.md) · [维护与自测](docs/maintenance.md)
- **问题反馈**：前往 [GitHub Issues](https://github.com/doubleyr/astrbot_plugin_bilingual_tts/issues) 提交，请附插件版本、AstrBot 版本、平台适配器与复现步骤
- **开源协议**：[MIT License](https://github.com/doubleyr/astrbot_plugin_bilingual_tts/blob/main/LICENSE)

<div align="center">

如果这个插件让你的机器人开口说话更自然，欢迎点一颗 **Star** 支持一下。

[回到顶部](#更好的tts)

</div>

# 更好的TTS

支持双语回复、音频克隆、智能发声、情绪路由与多音色管理；按人格、会话或 QQ 号分方案发声，内置 13 种 TTS 协议（Fish Audio、OpenAI 兼容、MiniMax、小米 MiMo、ElevenLabs、火山豆包、阿里云百炼、GPT-SoVITS、Edge TTS、微软 Azure、Google Gemini、阶跃星辰、DeepSeek）。

**同一聊天模型直接写出正文和不同语言的台词，无需额外翻译模型。** 比如文字回「晚安，明天见」，语音说「おやすみ、また明日」。

## 目录

[快速开始](#快速开始) · [双语回复](#双语回复) · [语音方案](#语音方案) · [声音库](#声音库) · [音频克隆](#音频克隆) · [管理员指令](#管理员指令) · [常见问题](#常见问题) · [没有 API？](#没有-api)

## 快速开始

> **重点：开始前请先去 AstrBot「配置 → AI → 语音回复」关掉原版语音回复，防止同一条消息发两次语音。** 本插件可完全取代原版功能。

1. **添加语音服务**：点顶部「声音库」→ 右上角「+ 新建声音」→「+ 添加语音服务」。新手直接用顶部的 **Edge TTS**（免费免 Key）点「确定」即可；用其他服务则填好 API Key 后点「确定」（没有 API 或国内连 Fish Audio 请看末尾「没有 API？」）。
2. **选音色并保存**：点「参考音频或音色 ID」，从「官方内置音色」点选喜欢的声音（或上传参考音频），可点「播放试听」验证效果，满意后点右下角「保存声音」。
3. **建方案绑定群或私聊**：点顶部「语音方案」→「+ 新建方案」，勾好要发语音的群聊、私聊、人格或 QQ 号后点「创建方案」；展开新方案，在「2 声音」里选中刚保存的声音，修改会自动保存生效（已有方案直接改「2 声音」即可）。

配置完成后，在对应的群或私聊里对机器人说「用语音说晚安」，或发 `/btts say 你好` 即可直接测试。

## 双语回复

在「语音方案 → 语音语言」里选目标语言（或自定义方言），即可让文字与语音分语言输出；选「跟随正文」则与文字同语种。

**单轮直出**：聊天模型在一次回复内同时输出正文与语音台词（工具模式由参数一并提交，简单模式用隐藏标签带出），省去翻译模型和工具调用后的二次请求，响应更快、更省 Token、语气更连贯。

- **工具模式**：模型通过调用语音工具，按当前语境自动调整情绪和语速（支持项取决于语音服务），并优先单轮直出。
- **简单模式**：适合不支持工具调用的模型，同样支持双语与单轮直出，但模型不会根据语境自动调整语速、音量和情绪，固定按声音库参数朗读。

## 语音方案

方案从上往下匹配，只用第一个启用且命中的方案，可拖动排序。目标支持**人格**、**会话**（群/私聊/全部会话）和 **QQ 号**（群里触发仍发到群）。

- **只想在指定群回复指定的人，就选「与」，然后同时选中该群和此人的 QQ 号。**（默认「或」命中任一类即生效。）
- 想让某个群只收文字？设置一个该群「仅发文字」的方案放在其他方案上面。

每个方案可独立配置：

- **智能发声**：支持「智能判断」（应邀 / 偶尔 / 日常 / 主动 / 总是五档，「应邀」仅在明确要语音时开口）或「按概率」（0–100%，0% 仍响应明确请求）；群冷却期间仅发文字。
- **情绪路由**：工具模式下由模型按语境决定情绪和语速，插件自动映射为当前语音服务的协议参数；声音库若已指定固定情绪则保持不变。
- **输出方式**：默认「语音在前」（合成后先语音再文字）；「文字在前」为等语音合成后，先发文字再发语音；「正文不等语音」为正文生成好了直接输出，语音可能会延迟数秒；另可选「仅发语音」或「仅发文字」。
- **语音规则**：点规则旁的笔仅改当前方案，批量修改请去规则列表，可配置判断条件、文本清洗和跳过正则。

## 声音库

同一服务可保存多个声音；常用音色 ID 可存为本地预设，内置官方固定音色的服务可直接从「官方内置音色」点选。调好语速、音量、音调、情绪、格式及展开的「高级协议参数」后点「播放试听」验证，再保存声音。**灰色选项表示当前服务或模型不支持。**

方案和规则自动保存；修改声音会同步到关联方案；删本地预设不影响云端音色。

## 音频克隆

编辑声音时点「参考音频或音色 ID → 参考音频 → 上传音频」，选清晰无配乐的单人 MP3/WAV（最大 4 MiB），点「检查录音」可查看时长与音量问题。各模型限制如下：

- **即时克隆**：
  - **Fish Audio**：10–30 秒，**需填原文**，直接选用。
  - **硅基流动 CosyVoice2**（`FunAudioLLM/CosyVoice2-0.5B`）：3–10 秒，**需填原文**，直接选用。
  - **小米 MiMo**：无需原文，直接选用。
  - **GPT-SoVITS (`api_v2`)**：3–10 秒，原文选填；仅本机部署可直接选用，远程服务需将服务端音频路径填到「音色 ID」。
- **云端创建**（创建后自动存为预设再选用 ID）：
  - **MiniMax**：10 秒–5 分钟，无需原文；首次使用克隆音色可能收取克隆费。
  - **OpenAI**：不超过 60 秒，须按[自定义音色指南](https://developers.openai.com/api/docs/guides/custom-voices)提供同一人的声明录音或记录 ID。
  - **ElevenLabs**：需 Starter 及以上订阅，建议 10 秒–3 分钟（超时可能降质），无需原文。
  - **阿里云百炼**：CosyVoice / Qwen-Audio-TTS 支持（音色与当前模型绑定），推荐 10–20 秒（5–60 秒内，≥16 kHz）；Qwen3-TTS 不支持。
  - **阶跃星辰 StepFun**：5–10 秒（2.5 最短 3 秒），原文选填。
- **不支持克隆**：Edge TTS、微软 Azure、Google Gemini、DeepSeek 仅支持官方音色；火山豆包需先在控制台获取 `S_` 开头的 Speaker ID 并选 `seed-icl-2.0`。

## 管理员指令

- `/btts status` 查看当前人格、命中方案和语音状态。
- `/btts say 你好` 跳过聊天模型，直接测试当前方案语音。
- `/btts on` / `/btts off` 开关全局语音回复。

以下指令修改当前方案（共用会话同步生效）：

- `/btts lang 日语` 切换语音语言（可填「跟随正文」）。
- `/btts adv on` / `off` 切换工具模式 / 简单模式。
- `/btts smart on` / `off` 切换智能判断 / 按概率触发。
- `/btts tendency 50` 调发声频率（智能判断填 0/25/50/75/100，按概率填 0–100）。

## 常见问题

- **试听正常，聊天没语音？** 用 `/btts status` 查开关和命中方案；方案缺少目标、声音、服务、音色或规则时只发文字，不继续往下匹配。
- **正文发了，语音一直没来？** 打开「运行诊断」点「刷新」看跳过原因和合成状态；开流式回复时可先关闭测试。插件直接发送语音时最多等 15 秒，超时后平台仍可能送达，插件不会自动重发该条语音。
- **找不到群？** 先在群里和机器人聊一句，再回「选择目标 → 会话」点「刷新列表」。
- **Edge TTS 提示缺依赖？** 市场或 WebUI 安装本插件会自动安装 `requirements.txt` 中的 `edge-tts`；若手动解压覆盖，请在 AstrBot 运行环境执行 `pip install edge-tts` 并重启。

适用于 QQ 群聊与私聊（NapCat / OneBot v11，aiocqhttp）。[反馈问题](https://github.com/doubleyr/astrbot_plugin_bilingual_tts/issues)请附插件版本、AstrBot 版本与复现步骤。

## 没有 API？

不知道选哪个语音服务？下面按上手难度整理了本插件内置的全部 13 种协议（含硅基流动预设）的用法与官网入口：

<details>
<summary>海外语音转发 · 一个 Cloudflare Worker 接 6 家服务，无需购买域名</summary>

可以直接把下面的代码发给 AI，告诉它「帮我部署到 Cloudflare Workers，用默认域名，给我各家服务在插件里要填的地址。」

1. 登录 [Cloudflare](https://dash.cloudflare.com/)，进入「Workers 和 Pages」→「创建应用程序」→「从 Hello World 开始」，取名后点「部署」。
2. 点「编辑代码」，用下方代码替换全部内容，再点「部署」。打开分配的 `workers.dev` 地址，看到 `TTS Worker OK` 就部署好了。
3. 在插件「声音库」添加对应服务，把 Worker 地址加上下表后缀，填到「API 地址 / 转发反代地址」。API Key 只填在插件里。「代理地址」留空，点「测试连接」，再试听。

例如，Worker 地址是 `https://tts.demo.workers.dev`，用 Fish Audio 就填 `https://tts.demo.workers.dev/fish`。

| 服务 | 地址后缀 |
| --- | --- |
| Fish Audio | `/fish` |
| OpenAI 官方 | `/openai` |
| ElevenLabs | `/elevenlabs` |
| Google Gemini | `/gemini` |
| MiniMax 国际站 | `/minimax` |
| 微软 Azure | `/azure/eastus` |

Azure 请把 `eastus` 换成语音资源的区域代码。Edge TTS 无需填 API 地址，连接不上时在「代理地址」填 HTTP 代理。

如果 AstrBot 所在服务器连不上 `workers.dev`，可给 Worker 绑定自定义域名，后缀不变。

**Worker 代码（整段复制）**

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

### 免费 & 低门槛推荐

- **Fish Audio（免费额度高 · 支持转发）**：注册即有免费额度，社区自带海量热门角色音色 ID，也支持直接上传 10–30 秒参考音频即时克隆。直连失败时可用上方的 Worker 教程，地址后缀为 `/fish`。官网：https://fish.audio
- **Edge TTS（免费免 Key）**：无需注册与 API Key，插件已在 `requirements.txt` 声明 `edge-tts` 由 AstrBot 自动安装（手动解压请先 `pip install edge-tts`）；选「Edge TTS」预设即可用，已内置 21 个常用官方音色；国内服务器直连微软异常时在服务「代理地址」填代理（留空自动跟随系统代理）。项目页：https://github.com/rany2/edge-tts

### 国内直连（注册填 Key 即用）

- **硅基流动 CosyVoice2（OpenAI 兼容）**：国内直连、注册简单，预设选「硅基流动 CosyVoice2」填 API Key 即可；内置 8 个官方音色，也支持上传 3–10 秒音频即时克隆。官网：https://cloud.siliconflow.cn
- **MiniMax**：国内直连，填 API Key 即可（国际站改填 `https://api.minimax.io/v1`）；支持语速/音量/音调、情绪映射、12 个内置系统音色与云端声音复刻。官网：https://platform.minimaxi.com
- **小米 MiMo**：用小米账号登录开放平台创建 API Key，预设选「小米 MiMo TTS」填入即可；内置 5 个官方音色，支持原生情绪提示与参考音频即时克隆。官网：https://platform.xiaomimimo.com
- **阿里云百炼 DashScope**：登录百炼控制台开通并创建 API Key；`CosyVoice` / `Qwen-Audio-TTS` 支持完整调参与云端复刻，`Qwen3-TTS` 固定输出 WAV，均已内置常用官方音色。官网：https://bailian.console.aliyun.com
- **阶跃星辰 StepFun**：国内直连，创建 API Key 填入即可（Step Plan 订阅用户改填 `https://api.stepfun.com/step_plan/v1`）；内置 8 个官方音色，支持多情绪与云端复刻。官网：https://platform.stepfun.com
- **DeepSeek TTS**：国内直连，填 DeepSeek API Key 即可；已内置官方仅有的 `stella`（女声）/ `tide`（男声），不支持变速与情绪。官网：https://platform.deepseek.com

### 海外官方接口（直连失败可用上方转发教程）

- **OpenAI 官方 TTS（OpenAI 兼容）**：获取 OpenAI API Key，选「OpenAI 官方 TTS」填入；已内置全部官方音色，`gpt-4o-mini-tts` 支持语气指令。官网：https://platform.openai.com
- **ElevenLabs**：拟真度高且有免费体验额度，填 `xi-api-key` 即可；云端复刻需 Starter 及以上订阅。官网：https://elevenlabs.io
- **Google Gemini TTS**：在 Google AI Studio 创建 API Key，输出固定 24 kHz WAV，已内置 12 个预置音色，支持高级参数双人对话。官网：https://aistudio.google.com

### 配置较复杂 / 需自建服务（无法开箱即用）

- **火山引擎豆包（需控制台配置）**：需先在火山引擎语音控制台开通豆包语音合成；API Key 支持单密钥或 `AppID:AccessKey`（旧版 v1 需改为 `.../api/v1/tts` 并填 `AppID:AccessKey:Cluster`）；复刻需先在控制台获取 `S_` 开头的 Speaker ID 并选 `seed-icl-2.0`。官网：https://console.volcengine.com/speech/app
- **微软 Azure AI Speech（需建资源并改区域）**：有 F0 免费月额度，已内置 14 个多情绪官方音色；但需先在 Azure 门户创建语音资源获取订阅密钥，并务必将 API 地址中的默认区域 `eastus` 改为你的实际资源区域。官网：https://portal.azure.com
- **GPT-SoVITS (`api_v2`)（需自建服务 · 较麻烦）**：无云端官方 API，须自行准备显卡/运行环境并启动官方 `api_v2.py` 服务（默认本机 `http://127.0.0.1:9880`），且不支持默认音色；仅本机部署可直接上传参考音频，远程或跨 Docker 容器部署需在「音色 ID」手填服务端本地音频路径。项目页：https://github.com/RVC-Boss/GPT-SoVITS

# LM Studio 动态模型发现与加载机制

## 目标

让 oh-my-opencode-slim 插件在初始化时自动发现 LM Studio 中的所有模型，支持用户选择启用哪些模型、设置别名，避免手动在 `opencode.jsonc` 中逐条列举。

## 用户需求

1. **列出 LM Studio 所有模型** — 区分已加载（loaded）和未加载（not-loaded）
2. **用户选择模型** — 可选择只暴露部分模型
3. **用户可设别名** — 给长模型 ID 取短名，方便在模型选择器中使用

## 背景

### OpenCode 插件 `provider` 钩子

`@opencode-ai/plugin@1.4.3` 类型定义已包含 `provider` 钩子接口：

```typescript
// @opencode-ai/plugin 类型定义（已确认可用）
type ProviderHook = {
  id: string;  // Provider ID，需与 opencode.jsonc 中的 key 一致
  models?: (provider: ProviderV2, ctx: ProviderHookContext) => Promise<Record<string, ModelV2>>;
};
```

OpenCode 在初始化流程中调用此钩子，返回值**替换** provider 的全部模型列表。此后，opencode.jsonc 中 `provider.<id>.models` 里定义的模型会**合并覆盖**到发现结果之上（同 key 覆写，新增 key 追加）。

### ModelV2 类型（来自 `@opencode-ai/sdk/v2`）

```typescript
type Model = {
  id: string;                // 模型选择器中的标识符，也作为 HTTP 请求的 model 参数
  providerID: string;
  api: {
    id: string;              // 实际发给 provider API 的 model ID
    url: string;             // 实际 API 端点 URL
    npm: string;             // AI SDK 包名
  };
  name: string;              // 显示名称
  family?: string;
  capabilities: {
    temperature: boolean;
    reasoning: boolean;
    attachment: boolean;
    toolcall: boolean;
    input: { text, audio, image, video, pdf: boolean };
    output: { text, audio, image, video, pdf: boolean };
    interleaved: boolean | { field: ... };
  };
  cost: { input, output, cache: { read, write }: number };
  limit: { context: number; input?: number; output: number };
  status: "alpha" | "beta" | "deprecated" | "active";
  options: Record<string, unknown>;
  headers: Record<string, string>;
  release_date: string;
  variants?: Record<string, Record<string, unknown>>;
};
```

### 初始化流程中的合并顺序

```
1. ModelsDev 目录加载（内置 provider）
2. 用户 config provider + models 加载（写入 database）
3. 插件 provider.models 钩子运行（替换 database[provider].models）
4. 用户 config provider.models 再次合并（同 key 覆写，新增 key 追加）
```

确认：config 中定义的模型在插件钩子之后合并，因此用户仍可通过 config 覆写发现结果（别名、费用、限制等）。

## LM Studio API

### 端点

```
GET /api/v1/models
```

基于 provider `options.baseURL` 构造。如果 baseURL 是 `http://127.0.0.1:1234/v1`（带 `/v1` 后缀），需替换为 `http://127.0.0.1:1234/api/v1/models`。

### 响应结构（已通过 curl 验证）

顶级字段 `models` 为模型数组，每项包含（无关字段省略）：

```json
{
  "models": [
    {
      "key": "huihui-qwythos-9b-claude-mythos-5-1m-abliterated",
      "display_name": "Huihui Qwythos 9B Claude Mythos 5 1M Abliterated",
      "type": "llm",
      "architecture": "qwen35",
      "format": "gguf",
      "max_context_length": 1048576,
      "quantization": { "name": "Q4_K", "bits_per_weight": 4 },
      "size_bytes": 6701796224,
      "params_string": "9B",
      "capabilities": {
        "vision": true,
        "trained_for_tool_use": true
      },
      "loaded_instances": [
        {
          "id": "huihui-qwythos-9b-...",
          "config": {
            "context_length": 256000,
            "eval_batch_size": 2048,
            "parallel": 4,
            "flash_attention": true,
            "offload_kv_cache_to_gpu": true
          }
        }
      ]
    }
  ]
}
```

### 关键字段

| 字段 | 说明 | 示例 |
|------|------|------|
| `key` | 模型唯一标识 | `huihui-qwythos-9b-claude-mythos-5-1m-abliterated` |
| `display_name` | 显示名 | `Huihui Qwythos 9B ...` |
| `type` | `"llm"` / `"embedding"` | `llm` |
| `max_context_length` | 模型支持的最大上下文 | `1048576` |
| `loaded_instances` | 加载实例数组；**空数组 = 未加载** | `[]` 或 `[{...}]` |
| `capabilities.vision` | 视觉能力 | `true` / `false` |
| `capabilities.trained_for_tool_use` | 工具调用能力 | `true`（始终为 true） |
| `params_string` | 参数量 | `9B` |
| `quantization` | 量化信息 | `Q4_K (4bit)` |
| `size_bytes` | 文件大小 | `6701796224` |

## 设计方案

### 总体架构

```
┌─────────────────────────────────────────────────────────────┐
│ src/hooks/lmstudio-provider/                                 │
│                                                              │
│  index.ts  ← createLmStudioModelDiscovery(config)            │
│    │                                                         │
│    ├─→ 返回 ProviderHook { id, models }                      │
│    │                                                         │
│    ├─→ client.ts  ← fetchLmStudioModels(baseURL)             │
│    │     GET /api/v1/models → 原始响应                       │
│    │                                                         │
│    ├─→ mapper.ts  ← mapToModelV2(raw, aliases, blacklist)    │
│    │     raw → ModelV2[], 过滤/别名映射                       │
│    │                                                         │
│    └─→ alias-store.ts ← AliasResolver 管理别名配置            │
│                                                              │
│  输出: Record<string, ModelV2>                               │
│        ┌──────────────┬───────────────────┬─────────────┐    │
│        │ key = alias  │ ModelV2.id = alias │ api.id = 原ID│   │
│        │ 或 原 ID     │ 显示在模型选择器    │ 发送给API    │    │
│        └──────────────┴───────────────────┴─────────────┘    │
└─────────────────────────────────────────────────────────────┘
```

### 分层设计

#### 1. 发现层（discovery）

调用 LM Studio `/api/v1/models`，返回所有模型的原始数据。

- **返回所有模型**（不限于已加载的），通过 `loaded_instances.length` 区分加载状态
- **过滤 embedding 模型**（`type === "embedding"` 不适合作为聊天模型，可另作处理）
- **错误处理**：LM Studio 离线 / 超时 / 返回非 JSON → 静默失败返回空

#### 2. 映射层（mapping）

将原始响应映射为 `Record<string, ModelV2>`。

**默认映射规则**（无别名配置时）：

```
ModelV2.id        = model.key               （原始长 ID）
ModelV2.name      = model.display_name
ModelV2.api.id    = model.key               （发给 LM Studio 的 model 参数）
ModelV2.api.url   = provider.options.baseURL
ModelV2.api.npm   = "@ai-sdk/openai-compatible"
ModelV2.status    = "active"
ModelV2.capabilities.toolcall = model.capabilities.trained_for_tool_use
ModelV2.capabilities.attachment = model.capabilities.vision
ModelV2.capabilities.input.image = model.capabilities.vision
ModelV2.capabilities.input.text = true
ModelV2.capabilities.output.text = true
ModelV2.limit.context = model.max_context_length
ModelV2.limit.output = 0 （LM Studio 无限制）
ModelV2.options.lmstudioLoaded = loaded_instances.length > 0  （加载状态标记）
ModelV2.options.lmstudioArchitecture = model.architecture
ModelV2.options.lmstudioQuantization = model.quantization.name
ModelV2.options.lmstudioParams = model.params_string
ModelV2.options.lmstudioFormat = model.format
```

**别名映射规则**（用户配置了 `aliases` 时）：

```
用户的别名配置:
  "qwythos-9b" → "huihui-qwythos-9b-claude-mythos-5-1m-abliterated"

映射结果:
  ModelV2.id        = "qwythos-9b"          （短别名，显示在模型选择器）
  ModelV2.name      = "Huihui Qwythos 9B ..." （保留原始显示名）
  ModelV2.api.id    = "huihui-qwythos-9b-..."（原始长 ID，发送给 API）
```

**同时保留长 ID 条目还是只保留别名？** — 两种策略均可，需决策：

| 策略 | 优点 | 缺点 |
|------|------|------|
| **A: 别名替代原 ID** | 模型选择器干净 | 用户需为所有想用的模型配别名 |
| **B: 别名追加+原 ID 保留** | 不配置别名也能用 | 模型选择器可能有重复 |
| **C: 别名替代，其余保留原 ID** | 灵活，只用别名管理常用模型 | 稍微复杂 |

**推荐策略 C**：配置了别名的模型用别名，未配置的保留原 ID。用户可通过 `whitelist` 或 `blacklist` 过滤。

#### 3. 选择层（selection）

用户通过配置控制哪些模型出现在选择器中：

```jsonc
{
  "providerModelDiscovery": {
    "lm-studio": {
      "aliases": {
        "qwythos-9b": "huihui-qwythos-9b-claude-mythos-5-1m-abliterated",
        "gemma-4-12b": "google/gemma-4-12b-qat"
      },
      "blacklist": [
        "qwen2.5-0.5b-instruct-mlx",       // 太小，不想用
        "gemma-4-12b-it-qat-mtp-assistant", // 辅助模型
        "gemma-4-12b-it-qat-assistant"      // 辅助模型
      ],
      "whitelist": []                       // 如果非空，只显示此列表中的模型
    }
  }
}
```

**配置优先级**：`whitelist` > `blacklist` > 全部

### 添加/移除模型的设计

OpenCode 初始化后模型列表不可变。本设计不涉及运行时热更新，但通过以下机制覆盖大部分场景：

| 场景 | 操作 |
|------|------|
| 新增模型下载到 LM Studio | 重启 OpenCode，或在 opencode.jsonc 中手动添加 |
| 不想看到某模型 | 加入 `blacklist` |
| 只想要某几个模型 | 使用 `whitelist` |

### 加载状态展示

`loaded_instances` 信息通过 `options` 字段传递给 ModelV2，OpenCode 原生不展示此信息。未来可在自定义 UI 或 `/models` 命令中利用。

当前版本：加载状态仅影响是否显示，通过 `whitelist`/`blacklist` 由用户决定。

## 配置文件设计

### `opencode.jsonc` 新增配置

```jsonc
{
  "slim": {
    "providerModelDiscovery": {
      "lm-studio": {
        "enabled": true,                    // 默认 true
        "aliases": {
          "qwythos-9b": "huihui-qwythos-9b-claude-mythos-5-1m-abliterated"
        },
        "blacklist": [],
        "whitelist": []                     // 非空时只显示列表中的模型
      }
    }
  }
}

// 同时保留标准的 provider 配置（用于指定 baseURL 等）
"provider": {
  "lm-studio": {
    "npm": "@ai-sdk/openai-compatible",
    "name": "LM Studio",
    "options": {
      "baseURL": "http://127.0.0.1:1234/v1"
    },
    "models": {}  // 保持空，由发现机制填充
  }
}
```

### PluginConfig 新增字段

```typescript
// src/config/schema.ts
type PluginConfig = {
  // ... 现有字段
  providerModelDiscovery?: {
    [providerId: string]: {
      enabled?: boolean;       // 默认 true
      aliases?: Record<string, string>;   // 短名 → 原始 model key
      blacklist?: string[];    // 不显示的模型 key
      whitelist?: string[];    // 非空时仅显示这些 key
    };
  };
};
```

## ModelV2 映射表（完整）

```
LM Studio API                →  ModelV2 字段
──────────────────────────────────────────────────────────
model.key                    →  id（如无别名），api.id
model.display_name           →  name
provider 的 providerID       →  providerID
provider.options.baseURL     →  api.url
(固定)                      →  api.npm = "@ai-sdk/openai-compatible"
"active"                     →  status
model.max_context_length     →  limit.context
0                            →  limit.output
model.capabilities.vision    →  capabilities.attachment
                               capabilities.input.image
model.capabilities.trained_for_tool_use → capabilities.toolcall
true                         →  capabilities.input.text
true                         →  capabilities.output.text
false                        →  capabilities.temperature
false                        →  capabilities.reasoning
false                        →  capabilities.input.audio
false                        →  capabilities.input.video
false                        →  capabilities.input.pdf
false                        →  capabilities.input.audio
false                        →  capabilities.output.video
false                        →  capabilities.output.pdf
{ input:0, output:0, cache: { read:0, write:0 } } → cost
{}                           →  options（加载状态等放入此处）
{}                           →  headers
""                           →  release_date
```

## 实现步骤

### Step 1: 创建 `src/hooks/lmstudio-provider/` 模块

```
src/hooks/lmstudio-provider/
├── index.ts        — Factory + ProviderHook 返回
├── client.ts       — LM Studio API 调用
├── mapper.ts       — 响应 → ModelV2 映射
├── mapper.test.ts  — 映射单元测试
└── codemap.md      — 模块文档
```

### Step 2: 实现 `client.ts`

```typescript
// src/hooks/lmstudio-provider/client.ts

export interface LmStudioModel {
  key: string;
  display_name: string;
  type: string;                    // "llm" | "embedding"
  architecture?: string;
  format?: string;
  max_context_length: number;
  quantization?: { name?: string; bits_per_weight?: number };
  size_bytes?: number;
  params_string?: string;
  capabilities?: {
    vision?: boolean;
    trained_for_tool_use?: boolean;
  };
  loaded_instances: Array<{
    id: string;
    config?: Record<string, unknown>;
  }>;
}

export interface LmStudioResponse {
  models: LmStudioModel[];
}

/**
 * 从 LM Studio API 获取模型列表。
 * 如果 LM Studio 不可用（未运行、超时等），返回 null。
 */
export async function fetchLmStudioModels(
  baseURL: string,
  signal?: AbortSignal,
): Promise<LmStudioResponse | null> {
  try {
    // 从 provider baseURL（如 http://127.0.0.1:1234/v1）构造原生 API URL
    const apiUrl = baseURL
      .replace(/\/v1\/?$/, '')   // 去掉 /v1 后缀
      .replace(/\/+$/, '')       // 去掉尾部斜杠
      + '/api/v1/models';

    const res = await fetch(apiUrl, {
      signal: signal ?? AbortSignal.timeout(3000),
      headers: { Accept: 'application/json' },
    });

    if (!res.ok) {
      console.warn(`[lmstudio-provider] API returned ${res.status}`);
      return null;
    }

    return await res.json() as LmStudioResponse;
  } catch (err) {
    console.warn('[lmstudio-provider] fetch failed:', err);
    return null;
  }
}
```

### Step 3: 实现 `mapper.ts`

```typescript
// src/hooks/lmstudio-provider/mapper.ts
import type { ModelV2 } from '@opencode-ai/sdk/v2';  // 路径待确认

export interface DiscoveryConfig {
  aliases?: Record<string, string>;   // 短名 → 原始 key
  blacklist?: string[];               // 排除的 key
  whitelist?: string[];               // 非空时仅包含这些 key
}

/**
 * 将 LM Studio API 响应映射为 OpenCode ModelV2 记录。
 */
export function mapToModelV2(
  raw: LmStudioResponse,
  providerID: string,
  apiUrl: string,
  config?: DiscoveryConfig,
): Record<string, ModelV2> {
  const aliases = config?.aliases ?? {};
  const blacklist = new Set(config?.blacklist ?? []);
  const whitelist = config?.whitelist;

  const result: Record<string, ModelV2> = {};

  for (const model of raw.models) {
    // 跳过 embedding 类型
    if (model.type === 'embedding') continue;

    // 跳过黑名单
    if (blacklist.has(model.key)) continue;

    // 白名单过滤
    if (whitelist && whitelist.length > 0 && !whitelist.includes(model.key)) continue;

    // 决定最终 ID
    const finalId = aliases[model.key] ?? model.key;
    const isAliased = aliases[model.key] !== undefined;

    // 创建 ModelV2
    result[finalId] = {
      id: finalId,
      providerID,
      api: {
        id: model.key,              // 始终用原始 key 发请求
        url: apiUrl,
        npm: '@ai-sdk/openai-compatible',
      },
      name: model.display_name,
      status: 'active',
      capabilities: {
        temperature: false,
        reasoning: false,
        attachment: model.capabilities?.vision ?? false,
        toolcall: model.capabilities?.trained_for_tool_use ?? false,
        input: {
          text: true,
          audio: false,
          image: model.capabilities?.vision ?? false,
          video: false,
          pdf: false,
        },
        output: {
          text: true,
          audio: false,
          image: false,
          video: false,
          pdf: false,
        },
        interleaved: false,
      },
      limit: {
        context: model.max_context_length,
        output: 0,   // LM Studio 无输出限制
      },
      cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
      options: {
        lmstudioLoaded: model.loaded_instances.length > 0,
        lmstudioArchitecture: model.architecture ?? '',
        lmstudioQuantization: model.quantization?.name ?? '',
        lmstudioParams: model.params_string ?? '',
        lmstudioFormat: model.format ?? '',
      },
      headers: {},
      release_date: '',
    };

    // 如果用了别名，且别名与原 key 不同，原 key 条目默认不保留
    // （由策略 C 决定是否保留原 key 条目）
  }

  return result;
}
```

### Step 4: 实现 `index.ts`

```typescript
// src/hooks/lmstudio-provider/index.ts
import type { ProviderHook } from '@opencode-ai/plugin';
import type { PluginConfig } from '../../config';

export function createLmStudioModelDiscovery(
  config: PluginConfig,
): ProviderHook | undefined {
  const discoveryConfig = config.providerModelDiscovery?.['lm-studio'];
  if (discoveryConfig?.enabled === false) return undefined;

  return {
    id: 'lm-studio',   // 固定值，和被注入的 provider 一致
    models: async (provider, ctx) => {
      // 从 provider.options 中读 baseURL
      const baseURL =
        typeof provider.options?.baseURL === 'string'
          ? provider.options.baseURL
          : undefined;
      if (!baseURL) return {};   // 未配置 lm-studio provider

      const raw = await fetchLmStudioModels(baseURL);
      if (!raw) return {};

      return mapToModelV2(raw, 'lm-studio', baseURL, {
        aliases: discoveryConfig?.aliases,
        blacklist: discoveryConfig?.blacklist,
        whitelist: discoveryConfig?.whitelist,
      });
    },
  };
}
```

### Step 5: 接入 `src/index.ts`

```typescript
// 在 plugin 返回值中增加 provider 字段
return {
  name: 'oh-my-opencode-slim',
  agent: agents,
  tool: tools,
  mcp: mcps,
  provider: createLmStudioModelDiscovery(config),
  // ... 已有 hook
};
```

### Step 6: 添加配置 schema

在 `src/config/schema.ts` 的 `PluginConfig` 中添加：

```typescript
providerModelDiscovery?: Record<
  string,
  {
    enabled?: boolean;
    aliases?: Record<string, string>;
    blacklist?: string[];
    whitelist?: string[];
  }
>;
```

### Step 7: 测试

| 测试 | 内容 |
|------|------|
| **client.test.ts** | Mock fetch，测试成功响应、连接拒绝、超时、非 JSON |
| **mapper.test.ts** | 测试全部模型 / 过滤 embedding / 黑名单 / 白名单 / 别名映射 |
| **集成测试** | 对运行中的 LM Studio 验证端到端发现 |

## 分阶段路线

### Phase 1（当前设计）— 初始化发现 + 配置选择

- 插件启动时调用 LM Studio API
- 支持别名、黑名单、白名单
- 仅涉及 config 配置，无 UI

### Phase 2 — 命令式管理（后续可选）

```
/interview lmstudio-models    — 列出 LM Studio 所有模型（含加载状态）
/interview lmstudio-models select <key>   — 启用模型
/interview lmstudio-models alias <key> <短名>  — 设置别名
```

### Phase 3 — 泛化到其他本地 provider（后续可选）

```jsonc
{
  "providerModelDiscovery": {
    "lm-studio": { ... },
    "llama-1": { ... },
    "llama-2": { ... },
    "ollama": { ... }
  }
}
```

## 待决策

| 决策点 | 选项 | 建议 |
|--------|------|------|
| **已发现模型 key 存在重复时的策略** | 别名替代 vs 追加 | 策略 C：别名替代，其余保留原 ID |
| **`providerModelDiscovery` 配置位置** | 在 `slim` 下 vs 顶层 | `slim` 下，不污染 OpenCode 命名空间 |
| **embedding 模型处理** | 丢弃 vs 添加特殊标记 | 丢弃（不是聊天模型），未来可单独处理 |
| **加载状态的使用** | 仅 metadata vs 过滤 | 仅放 `options` 中，不过滤 |

## 风险

| 风险 | 缓解 |
|------|------|
| LM Studio API 版本升级 | 使用 `/api/v1/models`（稳定端点），异常时回退到空列表 |
| 插件 `provider` 钩子不支持 | `@opencode-ai/plugin@1.4.3` 已确认类型定义存在；若运行时缺失，静默降级 |
| 性能（启动时 fetch 阻塞） | 3s 超时 + 异常静默处理，不会阻塞启动 |
| 配置复杂度增加 | 别名为可选功能，不配别名时行为与发现前一致（只是多了一堆模型） |

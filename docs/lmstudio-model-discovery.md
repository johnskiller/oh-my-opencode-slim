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

从 `src/provider/provider.ts` 源码确认的实际顺序：

```
1. models.dev 目录加载
   └─ 内置模型定义写入 database（OpenCode 自带的模型数据库）

2. 插件 hooks 加载 + config() 通知
   │  plugin.list()             ← 获取所有插件 hooks
   │  hook.config?.(cfg)        ← 通知插件当前配置（插件可据此调整行为）
   └─ 此时 Config Service 已经就绪，cfg 可安全读取

3. 插件 provider.models 钩子运行
   │  hook.provider.models()    ← 替换 database[provider].models
   └─ 返回值完全替换该 provider 的模型列表（而非合并）
      例：lm-studio hook 返回动态发现的模型列表

4. 用户 config provider.models 合并覆盖
   │  cfg.provider[id].models   ← mergeDeep 合入最终结果
   └─ 同 key 覆写，新增 key 追加
      用户可通过此方式设置别名、覆写费用/限制等
```

**注意**：Config 全程只被读取一次（步骤 2/4 同一次读取），不存在"config 加载两次"的情况。步骤 4 是对步骤 3 输出结果的叠加覆写（overlay）。

确认：Config 中定义的模型在插件钩子之后合并，因此用户仍可通过 config 覆写发现结果（别名、费用、限制等）。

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

### 总体架构（Phase 1）

```
                    ┌─────────────────────────────────┐
                    │     src/commands/lmstudio/       │
                    │                                  │
                    │  index.ts — 命令注册 + 路由       │
                    │     │                            │
                    │     ├── sync.ts                  │
                    │     │   ├─→ client.ts            │
                    │     │   ├─→ mapper.ts            │
                    │     │   └─→ config.update()      │
                    │     │                            │
                    │     ├── list.ts                  │
                    │     │   └─→ client.ts + 本地对比  │
                    │     │                            │
                    │     ├── add.ts                   │
                    │     │   └─→ client.ts + 追加配置  │
                    │     │                            │
                    │     └── alias.ts                 │
                    │         └─→ 修改配置中的 id/api.id│
                    │                                  │
                    ├── client.ts (复用)                │
                    └── mapper.ts (复用)                │
                                                    │
  输出: client.config.update({ provider.lm-studio.models })
        ┌──────────────┬───────────────────┬─────────────┐
        │ key = alias  │ ModelV2.id = alias │ api.id = 原ID│
        │ 或 原 ID     │ 显示在模型选择器    │ 发送给API    │
        └──────────────┴───────────────────┴─────────────┘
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

### Step 5: 注册命令到 `src/index.ts`

在插件 `tools()` 或 `command()` 注册点添加 `/lmstudio` 命令 handler：

```typescript
// src/index.ts 中注册自定义命令
return {
  name: 'oh-my-opencode-slim',
  agent: agents,
  tool: tools,
  mcp: mcps,
  command: {
    'lmstudio': {
      description: '管理 LM Studio 模型发现与别名',
      handler: lmstudioCommandHandler,
    },
  },
  // ... 已有 hook
};
```

OpenCode 自定义命令机制将 `lmstudio` 暴露为 `/lmstudio` 命令，用户可在对话中输入。

**注意**：如果 OpenCode 插件不支持自定义 command 注册，可改用 `tool` 方式暴露为 agent 可直接调用的工具。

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

## `/lmstudio` 命令设计（Phase 1 核心）

### 设计思路

基于源码分析结论：**provider hook 无法热重载**，且命令模式能覆盖首次发现之外的全部交互场景。Phase 1 先做命令，provider hook 自动发现留到 Phase 2。

命令通过 `client.config.update()` 写入 `provider.lm-studio.models`（即步骤 4 的 mergeDeep 覆写层），修改后提示重启 OpenCode 生效。

### 命令列表

```
/lmstudio                              — 交互式界面（列出模型 + 操作提示）
/lmstudio list                         — 列出已配置的模型
/lmstudio list --all                   — 列出 LM Studio 所有模型（含加载状态）
/lmstudio list --available             — 列出 LM Studio 中已加载但未配置的模型
/lmstudio add <key> [别名]             — 添加模型到配置
/lmstudio remove <key>                 — 从配置移除模型
/lmstudio alias <key> <短名>           — 设置/修改别名
/lmstudio sync                         — 重新从 LM Studio API 获取模型列表，
                                         对比差异，更新配置
```

### 数据流

```
/lmstudio sync
  │
  ├─→ fetchLmStudioModels(baseURL)       ← GET /api/v1/models
  ├─→ 对比本地 provider.lm-studio.models
  ├─→ 输出差异报告（新增/移除/变更）
  └─→ client.config.update({
         provider: {
           "lm-studio": {
             models: { ...新的完整 models 表... }
           }
         }
       })
       └─→ 提示重启 OpenCode

/lmstudio add <key> [别名]
  │
  └─→ fetchLmStudioModels(baseURL)       ← 只获取该模型的信息
  └─→ 构造 ModelV2
  └─→ client.config.update({
         provider: {
           "lm-studio": {
             models: {
               [key]: { ... }
             }
           }
         }
       })

/lmstudio alias <key> <短名>
  │
  └─→ client.config.update({
         provider: {
           "lm-studio": {
             models: {
               [key]: { ... }       ← 修改 id 字段为短名
             }
           }
         }
       })
```

### 配置落地格式

`/lmstudio` 命令修改的是 `opencode.jsonc` 的 `provider.lm-studio.models` 字段：

```jsonc
{
  "provider": {
    "lm-studio": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "LM Studio",
      "options": {
        "baseURL": "http://127.0.0.1:1234/v1"
      },
      "models": {
        "qwythos-9b": {                              // id = 别名
          "id": "qwythos-9b",
          "api": {
            "id": "huihui-qwythos-9b-claude-mythos-5-1m-abliterated",  // 原始 key
            "url": "http://127.0.0.1:1234/v1",
            "npm": "@ai-sdk/openai-compatible"
          },
          "name": "Huihui Qwythos 9B Claude Mythos 5 1M Abliterated",
          "limit": { "context": 1048576, "output": 0 },
          "cost": { "input": 0, "output": 0, "cache": { "read": 0, "write": 0 } },
          "capabilities": {
            "toolcall": true, "attachment": true, "input": { "image": true, "text": true },
            "output": { "text": true }
          },
          "status": "active"
        },
        "gemma-4-12b": {                             // 无别名，id = 原始 key
          "id": "google/gemma-4-12b-qat",
          "api": {
            "id": "google/gemma-4-12b-qat",
            "url": "http://127.0.0.1:1234/v1",
            "npm": "@ai-sdk/openai-compatible"
          },
          ...
        }
      }
    }
  }
}
```

**优势**：格式完全复用 OpenCode 原生的 `provider.models` 声明式配置，无自定义机制，用户也可以手动编辑。

### 命令 handler 实现架构

```
src/commands/
└── lmstudio/
    ├── index.ts          — 注册 /lmstudio 命令，路由子命令
    ├── client.ts         — 复用 hooks/lmstudio-provider/client.ts
    ├── mapper.ts         — 复用 hooks/lmstudio-provider/mapper.ts
    ├── sync.ts           — /lmstudio sync 逻辑（API 调用 + config.update）
    ├── list.ts           — /lmstudio list 逻辑
    ├── add.ts            — /lmstudio add 逻辑
    └── alias.ts          — /lmstudio alias 逻辑
```

### 热重载策略

命令写入配置后，用户需要重启 OpenCode 才能生效。

| 策略 | 做法 | 体验 |
|------|------|------|
| **A: 直接写文件 + 提示重启** ✅ | `writeFileSync` 直接写 `opencode.jsonc` | 简单可靠，用户需手动重启 |
| **B: `config.update()` 热重载** | 通过 API 触发 instance 重建 | ❌ 不可行（见下文） |
| **C: 无操作** | 仅写入 config，下次启动生效 | 配置变更较多时不便 |

**实际实现（策略 A）**：直接用 `writeFileSync` 写配置文件，绕开 `config.update()` API。

### 热重载分析（源码已验证，但存在 re-entrancy 约束）

> ⚠️ 2026-07-03 通过 `~/Projects/opencode`（`anomalyco/opencode@dev`）完整源码验证。
> 热重载机制本身是正确的，但**不能从 `command.execute.before` hook 内部触发**。

#### 核心问题

`config.update()` → `markInstanceForDisposal` → `store.dispose()` 后，TUI 是否会
自动调用 `store.load()` 重建 instance？如果能，热重载就不需要用户手动重启。

#### 涉及的源码文件与路径

| 文件 | 角色 |
|------|------|
| `packages/opencode/src/effect/app-runtime.ts` | 主 Layer 组合，49 个 node 全部 `LayerNode.group` |
| `packages/opencode/src/effect/app-node-builder-v1.ts` | 在 `LayerNode.compile` 前替换 `bootstrap` node |
| `packages/core/src/effect/layer-node.ts` | `LayerNode.make` / `makeGlobalNode` / `compile` |
| `packages/core/src/effect/instance-state.ts` | `InstanceState.make`（内部使用 `ScopedCache`） |
| `packages/opencode/src/provider/provider.ts` | Provider 的 Effect Layer 定义 |
| `packages/opencode/src/project/instance-store.ts` | `store.load` / `store.dispose` / `store.reload` |
| `packages/opencode/src/project/bootstrap.ts` | `InstanceBootstrap`，instance 启动时的初始化 |
| `packages/opencode/src/project/lifecycle.ts` | `markInstanceForDisposal` / `markInstanceForReload` |
| `packages/opencode/src/config/config.ts` | `config.update` handler，调用 `markInstanceForDisposal` |

#### 架构：所有服务都是全局 singleton，但 Provider 状态是 per-instance 的

在 `app-runtime.ts` 中，所有 49 个 node 被 `LayerNode.group` 组合后一起编译：

```typescript
// app-runtime.ts
export const AppLayer = AppNodeBuilderV1.build(
  LayerNode.group([
    Plugin.node,           // LayerNode.make() → untagged
    Provider.node,         // LayerNode.make() → untagged
    Config.node,           // LayerNode.make() → untagged
    InstanceStore.node,    // makeGlobalNode() → tag: "global"
    // ... 49 nodes total
  ]),
)
```

`AppNodeBuilderV1.build` → `AppNodeBuilder.build` → `LayerNode.compile`：
compile 不做 tag 分离（无人调用 `hoist`），所有服务编译成一个 Effect Layer。
因此 **Provider Service 本身是全局 singleton**。

但 Provider 的内部状态通过 `InstanceState.make<State>()` 实现 per-instance 缓存：

```typescript
// provider.ts（简化）
const state = yield* InstanceState.make<State>(() =>
  Effect.gen(function* () {
    const cfg = yield* config.get()          // ← 每次都读当前 config
    // ...
    const [{ providers }, plugins] = yield* Effect.all([
      Effect.forEach(providers, (p) => p.init?.(dep)),
      plugin.list(),
    ])
    // 合并 config provider models：config.get() 的 provider 覆写 hook 结果
  })
)
```

`InstanceState.make` 的底层是 `ScopedCache`：

```typescript
// instance-state.ts（简化）
const cache = yield* ScopedCache.make<string, A, E, R>({
  lookup: () => init(yield* context),
})

const off = registerDisposer((directory) =>
  Effect.runPromise(ScopedCache.invalidate(cache, directory))
)
```

key 是 **directory**（项目路径）。instance 销毁时 `runDisposers` 清缓存。

#### 生命周期链路

```
instance-load
  → store.load(directory)                    ← 创建 InstanceContext
  → runBootstrap → Provider.get() 首次调用
  → ScopedCache.get(directory) → cache miss
  → init 重跑 → config.get() + plugin.list() → 状态就绪

/之后 config 发生变化/
client.config.update({ provider: { "lm-studio": { models: {...} } } })
  → configSvc.update(newConfig)              ← 写入内存 + 文件
  → markInstanceForDisposal(ctx)              ← 在响应后执行

/响应发回 TUI 后，middleware 执行 dispose/
store.dispose(ctx)
  → runDisposers(directory)
    → Provider 的 disposer 运行
    → ScopedCache.invalidate(cache, dir)     ← 清除 Provider 的缓存条目
  → emitDisposed                             ← 发出 server.instance.disposed 事件
  → EventV2Bridge 广播事件

/问题：TUI 收到 disposed 事件后是否自动重建？/
```

#### 验证确认（2026-07-03）

已通过 `~/Projects/opencode` 本地仓库源码确认：

**TUI 侧（`packages/tui/src/context/sync.tsx:172-173`）：**
```typescript
case "server.instance.disposed":
  void bootstrap()          // ← 自动重建！
  break
```

**Event 连接（`packages/tui/src/context/event.ts`）：**
```typescript
// 基于 SDK 级别的 WebSocket/SSE，不依赖 instance 层
sdk.event.on("event", (event) => { ... })
```
Event 连接是 server 级别的，instance dispose 不会断开。

**`bootstrap()` 重建流程（`sync.tsx:445-532`）：**
```typescript
async function bootstrap(input) {
  const projectPromise = project.sync()                // ← 重新连接实例
  const providersPromise = sdk.client.config.providers(...)  // ← 读取 provider
  const configPromise = sdk.client.config.get(...)     // ← 读取新配置
  // ... 全部数据刷新
}
```

**`project.sync()` 内部（`project.tsx:38-53`）：**
```typescript
async function sync() {
  const [instancePath, project] = await Promise.all([
    sdk.client.path.get({ workspace }),                // ← 触发 store.load
    sdk.client.project.current({ workspace }),
  ])
}
```

**完整的已确认热重载链路：**

```
/lmstudio sync
  → client.config.update({ provider: { "lm-studio": { models: {...} } } })
  → configSvc.update(newConfig)           ← 写入内存 + 文件
  → markInstanceForDisposal(ctx)          ← 注册 disposal middleware

响应发回 TUI

  → disposeMiddleware 执行（lifecycle.ts:43-54）
  → store.dispose(ctx)                    ← 销毁实例
  → runDisposers(directory)               ← 清 Provider 的 ScopedCache
  → emitDisposed                          ← 发出 server.instance.disposed

TUI 收到 server.instance.disposed（sync.tsx:172）
  → void bootstrap()                      ← 自动重建
  → project.sync()                        ← sdk.client.path.get() → REST API
  → 服务器端 path handler → store.load({ directory })
  → 新 InstanceContext 创建
  → Provider.get() → ScopedCache miss → init 重跑
  → config.get() 读到新配置（含 lm-studio models）
  → 新 provider models 生效！
  → bootstrap() 继续刷新 provider/config/agents 等全部 TUI 状态
```

**关键结论**：无需修改 OpenCode 源码，`markInstanceForDisposal` 路径已足。

#### 关键缺口（已确认）

**缺口 1：`config.update()` 用 `markInstanceForDisposal` 而非 `markInstanceForReload`**
→ ✅ **已经验证足够，不需要改。** TUI 收到 `server.instance.disposed` 后自动 `void bootstrap()`。

**缺口 2：`server.instance.disposed` 事件在 TUI 端的消费代码**
→ ✅ **已确认。** `packages/tui/src/context/sync.tsx:172-173`：
```typescript
case "server.instance.disposed":
  void bootstrap()
  break
```

#### 验证方法

已在 `~/Projects/opencode` 本地仓库中完成所有源码验证，无需额外搜索。
  await store.load({ directory })  // ← 自动重建
})


则热重载已就绪。否则将 config.update handler 改为 `markInstanceForReload` 即可。

#### 总结

| 项目 | 状态 |
|------|------|
| Provider 是否全局 singleton？ | ✅ 确认（LayerNode.compile 不做 tag 分离） |
| Provider 的 per-instance 状态机制？ | ✅ 确认（InstanceState + ScopedCache） |
| dispose 会清 Provider 缓存吗？ | ✅ 确认（runDisposers → ScopedCache.invalidate） |
| dispose 后会 emit disposed 事件？ | ✅ 确认（emitDisposed → EventV2Bridge） |
| TUI 收到事件后自动重建？ | ✅ **已确认**（`sync.tsx:172`: `void bootstrap()`） |
| 从 command hook 内部触发 config.update？ | ❌ **不可行**（re-entrancy 死锁：dispose 拆除正在执行命令的 instance） |
| 未来热重载方案 | 待探索（独立 MCP 工具 / 文件监听 / 延迟触发） |

### 与 provider hook 的关系

`/lmstudio` 命令写入 `provider.lm-studio.models` 后，如果后续也实现了 provider hook，**两者的模型会合并**：

- Hook（步骤 3）返回所有发现的模型
- Config models（步骤 4）mergeDeep 覆写
- 用户通过 `/lmstudio` 设置的别名/白名单覆写了 hook 的输出

两者共存时，配置层优先级高于 hook 层，不会冲突。

## 分阶段路线

### Phase 1（MVP）— `/lmstudio` 命令 + 配置写入 ✅

- 实现 `/lmstudio` 全部子命令（sync / list / add / alias）
- 模型映射使用 compact 配置格式（与 `opencode.jsonc` 一致）
- 配置写入：直接 `writeFileSync` 到磁盘，不触发热重载
- 修改后提示重启 OpenCode 生效
- 不实现 provider hook

### Phase 2（可选）— Provider hook 自动发现

- 在 `src/index.ts` 中注册 provider hook
- 启动时自动调用 LM Studio API
- 内存中注入模型列表
- 与 `/lmstudio` 写入的 config models 叠加（步骤 4 > 步骤 3）

### Phase 3（后续可选）— 泛化到其他本地 provider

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
| **热重载策略** | 提示重启 vs 自动重加载 vs 无操作 | ✅ **策略 A（直接写文件 + 提示重启）**：config.update 从 command hook 触发会导致 re-entrancy 死锁 |
| **`/lmstudio` 注册方式** | command vs tool | 优先 command，若插件不支持则用 tool |

## 风险

| 风险 | 缓解 |
|------|------|
| LM Studio API 版本升级 | 使用 `/api/v1/models`（稳定端点），异常时回退到空列表 |
| OpenCode 插件 command 注册不可用 | 降级为 tool 方式暴露 |
| 每次 config.update 触发 instance dispose | ✅ **已解决**：改为直接写文件（`writeFileSync`），不触发 dispose。需重启生效 |
| `client.config.update()` 写入 config 文件格式 | 确保只更新 `provider.lm-studio.models`，不破坏现有配置结构 |
| 配置复杂度增加 | 别名为可选功能，不配别名时行为与发现前一致 |

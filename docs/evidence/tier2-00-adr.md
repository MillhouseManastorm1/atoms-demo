# ADR：档位 2 四层 Provider 接口契约（T2-00a）

- 状态：Accepted（draft for review） · 日期：2026-12-17 · 卡：t_f4e20c09
- 依据：方案《Atoms_Demo_分档演进实施方案》§2.1 架构图（L65–80）、§2.2 硬边界（L82–86）
- 落位：`src/lib/providers/`（T2-01 落盘，本 ADR 只定契约，不动代码）

## 1. 依赖方向（总则，违规即退回）

```
工作台 UI → 控制平面(API/NDJSON) → AgentRuntime → WorkspaceProvider → ExecutionProvider
                                                          ↘ PreviewProvider
```

上层只依赖**下层接口**（TypeScript interface），禁止反向 import、禁止跨层直连实现。
控制平面持有全部 Provider 实例与配置；Provider 之间通过构造函数注入接口，不 import 彼此的具体类。

## 2. 四层接口定义

### 2.1 ExecutionProvider（第 2 层 · 最底层）

加固 Docker 沙箱生命周期；未来可平行扩展 E2B / gVisor 实现。

```ts
interface ExecutionProvider {
  acquire(taskLease: TaskLease, opts: { stack: 'fullstack' | 'static' }): Promise<Sandbox>; // 超限排队/429
  exec(sandboxId: string, cmd: string[], timeoutMs: number): Promise<ExecResult>;           // out: stdout/stderr/exitCode
  destroy(sandboxId: string, reason: 'task-done' | 'idle-reap' | 'quota'): Promise<void>;
  stats(): Promise<{ active: number; maxActive: number }>;
}
```

职责：容器启停、资源硬限（`--memory=2g --cpus=1.5 --pids-limit=256`）、网络隔离参数注入。
不做：不懂项目文件语义、不懂 URL、不懂 LLM。

### 2.2 WorkspaceProvider（第 3 层，依赖 ExecutionProvider 接口）

```ts
interface WorkspaceProvider {
  init(sandboxId: string, template: 'fullstack-base:v1' | 'static-inline'): Promise<Workspace>;
  writeFile(sandboxId: string, path: string, content: string): Promise<FileEnd>;
  readFile(sandboxId: string, path: string): Promise<string>;
  snapshot(sandboxId: string, label: string): Promise<VersionRef>;      // Git 快照 + 版本元数据回写
  exportStandalone(sandboxId: string): Promise<ZipPath>;                 // 可独立 docker compose up
}
```

职责：容器内工作目录、Git 快照、Standalone Export。
不做：进程执行（走 ExecutionProvider）、对外服务（走 PreviewProvider）。

### 2.3 PreviewProvider（第 3 层，依赖 ExecutionProvider 接口）

```ts
interface PreviewProvider {
  attach(sandboxId: string, ports: { vite: number; fastapi: number }): Promise<PreviewReady>; // 触发 preview.ready
  url(sandboxId: string): string;                        // https://<sandbox>.preview.<domain>
  detach(sandboxId: string): Promise<void>;
}
```

职责：Caddy Admin API 通配子域动态路由 `*.preview.<domain>` + HMR 反代；预览域与主站 Cookie 完全隔离。
不做：不持有 Provider Key、不进容器。

### 2.4 AgentRuntime（第 4 层 · 最上层，依赖 2/3 层接口）

OpenHands SDK Adapter；多轮工具循环 + 自愈。

```ts
interface AgentRuntime {
  run(req: RunRequest, emit: (e: RunEvent) => void): Promise<RunResult>;  // NDJSON 归一化输出
  stop(runId: string): Promise<void>;                                     // 取消：5s 停进程、30s 清容器
}
```

职责：LLM 对话循环、调用 Workspace/Preview 能力（读写代码、跑 build/pytest、读报错自动修复）、事件归一化。
不做：不直连 Docker、不持有真实 Key（只持控制面短时 Token）。

## 3. 档位 1 Static 通道包装兼容

- 现有静态通道包装为 Static 版 Provider：`StaticWorkspaceProvider` / `StaticPreviewProvider`（零容器、零冷启动，行为 = 现 v1.6 实现）。
- 项目建项可选 `runtime_tier: 'static' | 'fullstack'`（T2-01 加 additive 列，默认 `'static'`）。
- **回归约束（铁律）**：档位 1 行为 100% 兼容；现有 239+ 用例 **0 改动**全绿。Static 路径不引入任何新依赖与延迟。

## 4. 事件归一化（NDJSON 统一 Event Envelope）

沿用现有信封 `RunEvent = { type: string, [key: string]: unknown }`（`src/lib/types.ts` L125），新增事件**共用同一信封**，只加 type：

| 新增 type | 载荷 | 语义 |
|---|---|---|
| `tool.call` | `{ tool, args, runId }` | Agent 工具调用开始 |
| `terminal.delta` | `{ stream: 'stdout'\|'stderr', chunk }` | xterm.js 增量日志 |
| `preview.ready` | `{ url, sandboxId }` | 预览子域可访问 |

现有事件（plan / write / switch / version / note / failed / stopped）原样保留，前端按 `type` 分发，旧消费者零感知。

## 5. §2.2 铁律 → T2-01~T2-09 契约（逐条落字，验收对照表）

| # | 铁律 | 契约 |
|---|---|---|
| 1 | 独立测试端口/子域 + 独立库 `atoms_tier2_poc` + 独立 Docker 网络 | T2-01~T2-09 全程隔离环境；**绝不触碰 `http://119.28.7.15:80` 与 `atoms_demo` 库**（每卡验收必查） |
| 2 | `MAX_ACTIVE_SANDBOXES = 2`（16G 宿主硬锁） | 超限排队或明确 `429`；每沙箱 `--memory=2g --cpus=1.5 --pids-limit=256`；启动 <15s |
| 3 | 空闲 15 分钟 Reaper 自动回收 | Reaper 定时扫孤儿容器；取消 5s 停进程、30s 清容器 |
| 4 | 容器零逃逸 | 非 root、`--cap-drop=ALL`、`--security-opt=no-new-privileges`、禁挂 Docker Socket、自定义 bridge 封 `169.254.169.254` 与宿主机/RFC1918 网段 |
| 5 | Provider Key 永不进容器 | 控制面 `/internal/llm-proxy` 短时虚拟 Token（单任务有效）；单任务 Token/$ 硬熔断，超限 `429`，任务结束 Token 即失效 |
| 6 | 静态项目零回归 | 见 §3；静态项目不加载 Monaco/xterm 重资源 |

## 6. 域名前置门（Owner 供给项，不阻塞）

通配子域 `*.preview.<domain>` + DNS + 通配证书属 owner 供给项（确认件见 T2-00b）。未就绪前 PoC 用 `*.preview.127.0.0.1.nip.io` 或独立测试端口，**不阻塞 T2-01~T2-05 编码**；PreviewProvider 接口按 `url()` 抽象，域名就绪后仅换配置不换代码。

import { type ChildProcess, spawn } from "node:child_process";

// 启动和监视 worker 子进程（设计见 docs/install.md“统一的命令”）。用户和服务管理器只看到 Node 一个服务：
// - 启动后轮询健康检查，通过了才算就绪（ready）；定时采集只在就绪时进行。
// - worker 退出（崩溃、启动检查没通过）就按退避重启：从 minBackoffMs 起每次翻倍，最多 maxBackoffMs；
//   就绪后稳定跑满 stableMs 再退出的，从头算。
// - stop()：先 SIGTERM，等不到退出就 SIGKILL。worker 在自己的进程组里，终端的 Ctrl-C 只发给 Node，由 Node 收尾。
// - Node 自己被 kill -9 时来不及 stop()：worker 的标准输入接着一根管道，Node 一死管道就断，worker 读到结尾自己退出。
// worker 的输出直接接到 Node 的输出上（以后由服务写进家目录的 logs/）。

export interface WorkerProcessOptions {
  command: string;
  args: string[];
  cwd?: string;
  /** 健康检查，resolve 就算就绪（正式用 httpWorker(...).health）。 */
  health: () => Promise<unknown>;
  log?: (message: string) => void;
  readyTimeoutMs?: number;
  healthPollMs?: number;
  minBackoffMs?: number;
  maxBackoffMs?: number;
  stableMs?: number;
  stopTimeoutMs?: number;
}

export interface WorkerProcess {
  start(): void;
  /** 停下 worker，不再重启。可以重复调用。 */
  stop(): Promise<void>;
  /** worker 在运行，并且通过了健康检查。 */
  readonly ready: boolean;
  /** 当前子进程的 PID（测试和排查用）。 */
  readonly pid: number | undefined;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function superviseWorker(options: WorkerProcessOptions): WorkerProcess {
  const log = options.log ?? ((m: string) => console.error(m));
  const readyTimeoutMs = options.readyTimeoutMs ?? 60_000;
  const healthPollMs = options.healthPollMs ?? 200;
  const minBackoffMs = options.minBackoffMs ?? 1_000;
  const maxBackoffMs = options.maxBackoffMs ?? 60_000;
  const stableMs = options.stableMs ?? 60_000;
  const stopTimeoutMs = options.stopTimeoutMs ?? 5_000;

  let child: ChildProcess | undefined;
  let exited: Promise<void> = Promise.resolve();
  let ready = false;
  let stopping = false;
  let started = false;
  let backoffMs = minBackoffMs;
  let restartTimer: NodeJS.Timeout | undefined;

  function launch() {
    restartTimer = undefined;
    if (stopping) return;
    const proc = spawn(options.command, options.args, {
      cwd: options.cwd,
      stdio: ["pipe", "inherit", "inherit"],
      detached: true, // 自己的进程组：终端的 Ctrl-C 不直接打到 worker
    });
    child = proc;
    ready = false;
    let readyAt: number | undefined;
    let gone = false;
    exited = new Promise<void>((resolve) => {
      const onGone = (why: string) => {
        if (gone) return;
        gone = true;
        resolve();
        if (child === proc) child = undefined;
        ready = false;
        if (stopping) return;
        if (readyAt !== undefined && Date.now() - readyAt >= stableMs) backoffMs = minBackoffMs;
        log(`采集服务${why}，${Math.round(backoffMs / 1000)} 秒后重启。`);
        restartTimer = setTimeout(launch, backoffMs);
        backoffMs = Math.min(backoffMs * 2, maxBackoffMs);
      };
      proc.on("error", (e) => onGone(`没有启动起来（${(e as NodeJS.ErrnoException).code ?? e.message}：${options.command}）`));
      proc.on("exit", (code, signal) => onGone(signal ? `被信号 ${signal} 结束了` : `退出了（退出码 ${code}）`));
    });
    // 管道另一头（worker）先退出时写入会报 EPIPE，这里不写，只防止未处理的 error 事件。
    proc.stdin?.on("error", () => {});

    void (async () => {
      const deadline = Date.now() + readyTimeoutMs;
      while (!gone && !stopping && child === proc) {
        try {
          await options.health();
          if (gone || child !== proc) return;
          ready = true;
          readyAt = Date.now();
          return;
        } catch {
          if (Date.now() >= deadline) {
            log(`采集服务 ${Math.round(readyTimeoutMs / 1000)} 秒内没有就绪，结束它重来。`);
            proc.kill("SIGKILL");
            return;
          }
          await sleep(healthPollMs);
        }
      }
    })();
  }

  return {
    start() {
      if (started) return;
      started = true;
      launch();
    },
    async stop() {
      stopping = true;
      ready = false;
      if (restartTimer) clearTimeout(restartTimer);
      restartTimer = undefined;
      const proc = child;
      if (!proc || proc.exitCode !== null || proc.signalCode !== null) return exited;
      proc.kill("SIGTERM");
      const timer = setTimeout(() => {
        log(`采集服务 ${Math.round(stopTimeoutMs / 1000)} 秒内没有退出，强制结束。`);
        proc.kill("SIGKILL");
      }, stopTimeoutMs);
      await exited;
      clearTimeout(timer);
    },
    get ready() {
      return ready;
    },
    get pid() {
      return child?.pid;
    },
  };
}

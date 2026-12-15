import { request as httpRequest } from "node:http";

// 经 Unix socket 的 HTTP：Node 访问 worker（worker.ts）和查询运行中的服务（control.ts）共用。

/** 一次 HTTP 请求的结果：连上了就有状态码和响应体（不管状态码是什么）。 */
export interface RawResponse {
  status: number;
  text: string;
}

/**
 * 经 Unix socket 发一个 HTTP 请求（worker 和服务的控制 socket 都用它）。用 Node 自带的 node:http（原生支持 socketPath）；
 * 全局 fetch 要连 socket 得另装 undici，而它和 Node 内置的那份版本不一定一致。
 * 没收到完整响应（连不上、超时、中途断开）就 reject。
 */
export function sendOverSocket(socketPath: string, method: string, path: string, body: unknown, timeoutMs: number): Promise<RawResponse> {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        socketPath,
        method,
        path,
        headers: {
          host: "worker",
          ...(payload === undefined ? {} : { "content-type": "application/json", "content-length": Buffer.byteLength(payload) }),
        },
        signal: AbortSignal.timeout(timeoutMs),
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }));
        res.on("error", reject);
        res.on("close", () => {
          if (!res.complete) reject(new Error("响应没收完连接就断了"));
        });
      },
    );
    req.on("error", reject);
    req.end(payload);
  });
}

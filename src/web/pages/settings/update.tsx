import { AlertDialog } from "@base-ui/react/alert-dialog";
import { useEffect, useRef, useState } from "react";
import { FiExternalLink } from "react-icons/fi";
import { type InstallUpdateBody, type UpdateStatus, versionLabel } from "../../../shared/update";
import { errorMessage, getJson, sendJson } from "../../api";
import { formatDate, formatTime } from "../../format";
import { ReleaseNotes, useUpdateStatus } from "../../updateNotice";
import { Notice, SettingRow } from "./parts";

const POLL_MS = 2000;

/**
 * 版本和更新：有新的正式版时显示出来，点了由服务下载安装（设计见 docs/install.md“更新与回退”）。
 * 装成后台服务的装好后自动重启：重启期间请求会失败，等服务以新版本回来就刷新页面（前端也换了）。
 */
export function UpdateSetting() {
  // 和标题栏的“有新版本”共用一份：这里检查、安装后，那边跟着变。
  const { status, set: setStatus } = useUpdateStatus();
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [confirming, setConfirming] = useState(false);
  // 开始安装时运行的版本：之后哪次看到的版本变了（服务已经以新版本回来），就刷新页面。
  // 不能等看到“正在重启”才记：重启可能正好发生在两次查询之间。
  const restartingFrom = useRef<string | null>(null);

  useEffect(() => {
    getJson<UpdateStatus>("/update").then(setStatus, (e: unknown) => setError(errorMessage(e)));
  }, [setStatus]);

  const state = status?.state;
  const waiting = state?.kind === "installing" || (state?.kind === "installed" && state.restarting);
  useEffect(() => {
    if (!waiting) return;
    restartingFrom.current ??= status?.current ?? null;
    const timer = setInterval(() => {
      getJson<UpdateStatus>("/update").then(
        (next) => {
          if (restartingFrom.current && next.current !== restartingFrom.current) {
            window.location.reload();
            return;
          }
          setStatus(next);
        },
        // 重启期间连不上是正常的，接着等。
        () => {},
      );
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [waiting, state?.kind, status?.current, setStatus]);

  const check = async () => {
    setChecking(true);
    setError(null);
    try {
      setStatus(await sendJson<UpdateStatus>("POST", "/update/check"));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setChecking(false);
    }
  };

  const busy = state?.kind === "installing" || state?.kind === "installed";
  return (
    <SettingRow
      title="版本"
      description={status ? <VersionText status={status} /> : "正在读取…"}
      details={status?.current && <VersionDetails channel={status.channel} />}
      control={
        status?.current && (
          <button type="button" className="x-outline-button" disabled={checking || busy} onClick={() => void check()}>
            {checking ? "检查中…" : "检查更新"}
          </button>
        )
      }
    >
      {error && <p className="x-form-error x-update-error">{error}</p>}
      {status && <UpdateBody status={status} onInstall={() => setConfirming(true)} />}
      {status?.available && (
        <ConfirmUpdate
          status={status}
          open={confirming}
          onOpenChange={setConfirming}
          onStarted={(next) => {
            setConfirming(false);
            setStatus(next);
          }}
        />
      )}
    </SettingRow>
  );
}

/** 现在的版本、是不是最新、什么时候查的。 */
function VersionText({ status }: { status: UpdateStatus }) {
  const { current, available, checkedAt, checkError, channel } = status;
  if (current === null) return "开发环境，用 git pull 更新。";
  const latest = !available && checkedAt && !checkError;
  return (
    <>
      <strong>{versionLabel(current)}</strong>
      {latest && `，已经是最新${channel === "prerelease" ? "版本（包括预发布）" : "的正式版"}`}。每天检查一次{checkedAt && `，上次在 ${formatTime(checkedAt)}`}。
    </>
  );
}

function VersionDetails({ channel }: { channel: UpdateStatus["channel"] }) {
  return (
    <>
      <p>
        {channel === "prerelease" ? (
          <>
            现在也接收预发布版本。只要正式版时，把 config.env 里的 <code>UPDATE_CHANNEL</code> 改回 <code>stable</code>（或删掉）再重启服务。
          </>
        ) : (
          <>
            现在只提示正式版。要测预发布版本（rc），在 config.env 里设 <code>UPDATE_CHANNEL=prerelease</code> 再重启服务。
          </>
        )}
      </p>
      <p>
        退回旧版本或装指定的版本，在服务器上用 <code>tidemarx update --version</code>。
      </p>
    </>
  );
}

function UpdateBody({ status, onInstall }: { status: UpdateStatus; onInstall: () => void }) {
  const { current, available, state } = status;
  if (current === null) {
    return null;
  }
  return (
    <>
      {status.checkError && <p className="x-form-error x-update-error">检查失败：{status.checkError}</p>}

      {state.kind === "installing" && (
        <div className="x-update">
          <strong>正在更新到 {versionLabel(state.version)}…</strong>
          <p className="muted">下载并安装，需要一两分钟，这期间照常可用。</p>
          <UpdateLog lines={state.log} />
        </div>
      )}
      {state.kind === "installed" &&
        (state.restarting ? (
          <div className="x-update">
            <strong>{versionLabel(state.version)} 装好了，服务正在重启…</strong>
            <p className="muted">重启好以后页面会自动刷新。</p>
          </div>
        ) : (
          <Notice tone="warn" title={`${versionLabel(state.version)} 装好了，重启后生效`}>
            服务是在终端里运行的（不是后台服务），没有人负责重启它：停掉再执行 tidemarx start，才用上新版本。
          </Notice>
        ))}
      {state.kind === "failed" && (
        <>
          <Notice tone="danger" title={`更新到 ${versionLabel(state.version)} 没有成功`}>
            {state.message}。正在运行的还是 {versionLabel(current)}
            ，数据没有动。
          </Notice>
          <UpdateLog lines={state.log} />
        </>
      )}

      {available && (state.kind === "idle" || state.kind === "failed") && (
        <div className="x-update">
          <div className="x-update-head">
            <strong>有新版本 {versionLabel(available.version)}</strong>
            {available.publishedAt && <span className="muted">发布于 {formatDate(available.publishedAt)}</span>}
            <a href={available.url} target="_blank" rel="noreferrer" className="x-update-link">
              发布说明
              <FiExternalLink aria-hidden />
            </a>
          </div>
          {available.notes && <ReleaseNotes markdown={available.notes} />}
          <div>
            <button type="button" className="x-solid-button" onClick={onInstall}>
              {state.kind === "failed" ? "重试" : `更新到 ${versionLabel(available.version)}`}
            </button>
          </div>
        </div>
      )}
    </>
  );
}

function UpdateLog({ lines }: { lines: string[] }) {
  const ref = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [lines]);
  if (lines.length === 0) return null;
  return (
    <pre ref={ref} className="x-update-log x-mono">
      {lines.join("\n")}
    </pre>
  );
}

function ConfirmUpdate(props: { status: UpdateStatus; open: boolean; onOpenChange: (open: boolean) => void; onStarted: (status: UpdateStatus) => void }) {
  const { current, supervised, available } = props.status;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (props.open) setError(null);
  }, [props.open]);
  if (!available) return null;

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      props.onStarted(
        await sendJson<UpdateStatus>("POST", "/update/install", {
          version: available.version,
        } satisfies InstallUpdateBody),
      );
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AlertDialog.Root open={props.open} onOpenChange={(o) => props.onOpenChange(o)}>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="x-dialog-backdrop" />
        <AlertDialog.Popup className="x-dialog x-dialog-small">
          <AlertDialog.Title className="x-dialog-title">
            从 {current && versionLabel(current)} 更新到 {versionLabel(available.version)}？
          </AlertDialog.Title>
          <AlertDialog.Description className="muted" render={<div />}>
            <p>下载并安装需要一两分钟，这期间照常可用。</p>
            {supervised ? (
              <p>装好后服务会自动重启，正在进行的采集会中断（下次照常采集）。新版本第一次启动时先备份数据再升级。</p>
            ) : (
              <p>服务是在终端里运行的，装好后要你自己停掉再启动，才用上新版本。</p>
            )}
            <p>
              万一新版本起不来，网页也会打不开，要在服务器上运行 <code>tidemarx update --version {current}</code> 换回来，数据不会丢。
            </p>
          </AlertDialog.Description>
          {error && <p className="x-form-error">{error}</p>}
          <div className="x-dialog-actions">
            <AlertDialog.Close className="x-outline-button">取消</AlertDialog.Close>
            <button type="button" className="x-solid-button" disabled={busy} onClick={() => void start()}>
              更新
            </button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

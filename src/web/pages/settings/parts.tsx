import { Dialog } from "@base-ui/react/dialog";
import { Select } from "@base-ui/react/select";
import { type ReactNode, useMemo, useState } from "react";
import { FiAlertTriangle, FiCheck, FiChevronDown, FiX } from "react-icons/fi";
import { CookieParseError, normalizeProxy, parseXCookies, proxySchema, type XCookies } from "../../../shared/collector";
import { InfoPopover } from "../../components";

/** 粘贴 cookie 的输入框，边输入边解析，告诉用户认出了什么、缺什么。 */
export function CookieField({ text, onChange, parsed }: { text: string; onChange: (t: string) => void; parsed: XCookies | CookieParseError | null }) {
  return (
    <div className="x-field">
      <label htmlFor="x-cookie-input">cookie</label>
      <textarea
        id="x-cookie-input"
        className="x-textarea"
        rows={4}
        spellCheck={false}
        autoComplete="off"
        placeholder="auth_token=…; ct0=…"
        value={text}
        onChange={(e) => onChange(e.target.value)}
      />
      {parsed instanceof CookieParseError ? (
        text.trim() && <span className="x-field-hint x-text-danger">{parsed.message}</span>
      ) : parsed ? (
        <span className="x-field-hint x-text-ok">
          <FiCheck aria-hidden /> 认出了 auth_token 和 ct0，只上传这两项
        </span>
      ) : null}
      <span className="x-field-hint muted">只保存在采集服务里，之后页面上不会再显示。</span>
      <details className="x-help">
        <summary>怎么拿到 cookie</summary>
        <ol>
          <li>在浏览器里登录这个号，打开 x.com。</li>
          <li>
            开发者工具 → Application（Safari 是“存储”）→ Cookies → https://x.com，复制 <code>auth_token</code> 和 <code>ct0</code>，写成{" "}
            <code>auth_token=…; ct0=…</code>。
          </li>
          <li>也可以直接粘贴 Cookie-Editor 导出的 JSON，或者 cookies.txt。</li>
          <li>之后别在这个浏览器里退出登录，退出会让这份 cookie 失效。</li>
        </ol>
      </details>
    </div>
  );
}

export function useCookieInput() {
  const [text, setText] = useState("");
  const parsed = useMemo(() => {
    if (!text.trim()) return null;
    try {
      return parseXCookies(text);
    } catch (e) {
      if (e instanceof CookieParseError) return e;
      throw e;
    }
  }, [text]);
  return { text, setText, parsed, cookies: parsed instanceof CookieParseError ? null : parsed };
}

/** 对话框外壳：标题、右上角关闭、内容。 */
export function DialogFrame(props: { open: boolean; onOpenChange: (open: boolean) => void; title: string; children: ReactNode }) {
  return (
    <Dialog.Root open={props.open} onOpenChange={(o) => props.onOpenChange(o)}>
      <Dialog.Portal>
        <Dialog.Backdrop className="x-dialog-backdrop" />
        <Dialog.Popup className="x-dialog">
          <div className="x-dialog-head">
            <Dialog.Title className="x-dialog-title">{props.title}</Dialog.Title>
            <Dialog.Close className="x-icon-button" aria-label="关闭">
              <FiX />
            </Dialog.Close>
          </div>
          {props.children}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/**
 * 代理输入：空着就是不走代理（null）；格式不对时 value 为 undefined（不能提交）。
 * 完整的代理只发给 worker 存着，之后页面上只看得到遮住密码的版本，所以改代理时要整个重填。
 */
export function useProxyInput() {
  const [text, setText] = useState("");
  const normalized = normalizeProxy(text);
  const check = proxySchema.safeParse(normalized);
  const value: string | null | undefined = normalized === "" ? null : check.success ? normalized : undefined;
  return { text, setText, value, error: normalized !== "" && !check.success ? check.error.issues[0]?.message : undefined };
}

export function ProxyField({ input, optional }: { input: ReturnType<typeof useProxyInput>; optional?: boolean }) {
  return (
    <div className="x-field">
      <label htmlFor="x-proxy-input">{optional ? "代理（可选）" : "代理"}</label>
      <input
        id="x-proxy-input"
        className="x-input x-mono"
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="off"
        placeholder="socks5://127.0.0.1:1080 或 http://用户名:密码@主机:端口"
        value={input.text}
        onChange={(e) => input.setText(e.target.value)}
      />
      {input.error ? (
        <span className="x-field-hint x-text-danger">{input.error}</span>
      ) : (
        <span className="x-field-hint muted">
          这个号的所有请求都走这个代理，保存前试连的那一次也是；空着就从本机网络发出。支持 http、https、socks5，密码里的特殊字符按 URL 编码。
        </span>
      )}
    </div>
  );
}

export function Notice({ tone, title, children }: { tone: "warn" | "danger"; title: string; children: ReactNode }) {
  return (
    <div className={`x-notice is-${tone}`} role={tone === "danger" ? "alert" : "note"}>
      <FiAlertTriangle aria-hidden />
      <div>
        <strong>{title}</strong>
        <p>{children}</p>
      </div>
    </div>
  );
}

/**
 * 设置页的一项：左边名称和一句说明，右边是控件；细节（details，一段一个 <p>）收在名称旁边的 ⓘ 里；要管理的列表放在下面（SettingList）。
 * 几项合成一组（Section），分割线只画在组之间。
 */
export function SettingRow(props: { title: string; description: ReactNode; details?: ReactNode; control?: ReactNode; children?: ReactNode }) {
  return (
    <div className="x-setting">
      <div className="x-setting-head">
        <div className="x-setting-copy">
          <div className="x-setting-title">
            <h3>{props.title}</h3>
            {props.details && (
              <InfoPopover label={`${props.title}的说明`} align="start">
                <div className="x-info-notes">{props.details}</div>
              </InfoPopover>
            )}
          </div>
          <p>{props.description}</p>
        </div>
        {props.control}
      </div>
      {props.children}
    </div>
  );
}

/** 一项设置下面的列表，框起来，和同级的设置项区分开。 */
export function SettingList({ children }: { children: ReactNode }) {
  return <div className="x-setting-list">{children}</div>;
}

/** 下拉选择（采集设置的用哪个号、间隔、浮动，设置页的时区）。 */
export function ChoiceSelect<T extends number | string>(props: {
  label: string;
  items: { value: T; label: string; disabled?: boolean }[];
  value: T;
  disabled: boolean;
  onChange: (value: T) => void;
}) {
  const { items, onChange } = props;
  return (
    <Select.Root<T> items={items} value={props.value} onValueChange={(next) => next !== null && onChange(next)} disabled={props.disabled} modal={false}>
      <Select.Trigger className="x-overview-select x-auto-select" aria-label={props.label}>
        <Select.Value />
        <Select.Icon>
          <FiChevronDown aria-hidden />
        </Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Positioner className="x-overview-select-positioner" align="end" sideOffset={6} alignItemWithTrigger={false}>
          <Select.Popup className="x-overview-select-popup">
            <Select.List className="x-overview-select-list">
              {items.map((i) => (
                <Select.Item key={i.value} value={i.value} disabled={i.disabled} className="x-overview-select-item">
                  <Select.ItemText>{i.label}</Select.ItemText>
                  <Select.ItemIndicator className="x-overview-select-indicator">
                    <FiCheck aria-hidden />
                  </Select.ItemIndicator>
                </Select.Item>
              ))}
            </Select.List>
          </Select.Popup>
        </Select.Positioner>
      </Select.Portal>
    </Select.Root>
  );
}

import { Component, type ErrorInfo, type ReactNode } from "react";
import { errorMessage } from "./api";

// 渲染出错时的兜底。没有它，任何一处渲染时抛错 React 都会卸掉整个页面，只剩白屏。
// 接口报错不走这里：那是各页自己显示的 ErrorBox。事件处理函数里抛的错也不会到这里，页面还在。

interface Props {
  children: ReactNode;
  /** 变了就重新尝试显示（换页以后不该还停在上一页的错误上）。 */
  resetKey?: string;
  /** 兜底内容外面套的容器，默认没有。 */
  className?: string;
}

interface State {
  error: { value: unknown } | null;
  componentStack: string;
}

/** React 只有类组件能接住渲染错误。错误本身 React 会照常打到控制台，这里不重复打。 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, componentStack: "" };

  static getDerivedStateFromError(value: unknown): Partial<State> {
    return { error: { value } };
  }

  componentDidCatch(_error: unknown, info: ErrorInfo) {
    this.setState({ componentStack: info.componentStack ?? "" });
  }

  componentDidUpdate(prev: Props) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null, componentStack: "" });
  }

  render() {
    if (!this.state.error) return this.props.children;
    const crash = <Crash error={this.state.error.value} componentStack={this.state.componentStack} />;
    return this.props.className ? <div className={this.props.className}>{crash}</div> : crash;
  }
}

function Crash({ error, componentStack }: { error: unknown; componentStack: string }) {
  const stack = error instanceof Error ? error.stack : undefined;
  return (
    <div className="x-crash" role="alert">
      <h2>这里显示不出来</h2>
      <p className="muted">页面代码出错了，存下的数据不受影响。重新加载通常能恢复；还是这样的话，把下面的内容发给开发者。</p>
      <p className="x-crash-message">{errorMessage(error)}</p>
      <details>
        <summary>详细信息</summary>
        <pre>{[location.pathname, stack, componentStack.trim()].filter(Boolean).join("\n\n")}</pre>
      </details>
      <button type="button" className="x-solid-button" onClick={() => location.reload()}>
        重新加载
      </button>
    </div>
  );
}

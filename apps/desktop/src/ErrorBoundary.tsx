import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/**
 * Catches render/lifecycle errors so a bug in one panel surfaces as a readable
 * message instead of an empty black window (WebView2 has no default error UI).
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("Unhandled UI error", error, info.componentStack);
  }

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;

    return (
      <div className="crash">
        <div className="crash-card">
          <h1>Cutline hit an unexpected error</h1>
          <p className="crash-message">{error.message}</p>
          <pre className="crash-stack">{error.stack ?? "no stack available"}</pre>
          <div className="crash-actions">
            <button className="btn primary" onClick={() => this.setState({ error: null })}>
              Try again
            </button>
            <button className="btn" onClick={() => window.location.reload()}>
              Reload window
            </button>
          </div>
        </div>
      </div>
    );
  }
}

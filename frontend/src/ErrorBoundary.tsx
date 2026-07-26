import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props {
  children: ReactNode;
  fallback?: ReactNode;
  /** When any value changes, the boundary resets out of error state. */
  resetKeys?: unknown[];
  onReset?: () => void;
}

interface State {
  hasError: boolean;
}

export default class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("UI error boundary caught:", error, info);
  }

  componentDidUpdate(prevProps: Props): void {
    if (!this.state.hasError) return;
    const prev = prevProps.resetKeys ?? [];
    const next = this.props.resetKeys ?? [];
    if (
      prev.length !== next.length ||
      prev.some((value, index) => !Object.is(value, next[index]))
    ) {
      this.setState({ hasError: false });
    }
  }

  private handleRetry = () => {
    this.setState({ hasError: false });
    this.props.onReset?.();
  };

  render() {
    if (this.state.hasError) {
      return (
        this.props.fallback ?? (
          <div className="alert error" role="alert">
            Something went wrong rendering this section.
            <div className="alert-actions">
              <button type="button" onClick={this.handleRetry}>
                Try again
              </button>
            </div>
          </div>
        )
      );
    }
    return this.props.children;
  }
}

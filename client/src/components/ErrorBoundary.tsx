import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[ErrorBoundary] Uncaught UI error:', error, info.componentStack);
  }

  handleReload = () => {
    window.location.reload();
  };

  handleResetAndReload = () => {
    try {
      localStorage.clear();
      sessionStorage.clear();
    } catch {
      // ignore storage errors
    }
    window.location.href = '/auth';
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div
        style={{
          minHeight: '100dvh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '24px',
          background: '#0d0f18',
          color: '#f5efe6',
          textAlign: 'center',
        }}
      >
        <div
          style={{
            maxWidth: '360px',
            width: '100%',
            padding: '24px',
            borderRadius: '16px',
            background: 'rgba(255,255,255,0.06)',
            border: '1px solid rgba(255,255,255,0.12)',
          }}
        >
          <h2 style={{ margin: '0 0 10px', fontSize: '18px' }}>页面遇到了一点小意外</h2>
          <p style={{ margin: '0 0 20px', fontSize: '13px', opacity: 0.78, lineHeight: 1.6 }}>
            可以尝试刷新页面恢复；如果反复出现，可清除本地缓存后重新登录。
          </p>
          <div style={{ display: 'flex', gap: '10px', justifyContent: 'center' }}>
            <button
              type="button"
              onClick={this.handleReload}
              style={{
                padding: '10px 16px',
                borderRadius: '10px',
                border: 'none',
                background: '#d4a359',
                color: '#111',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              刷新页面
            </button>
            <button
              type="button"
              onClick={this.handleResetAndReload}
              style={{
                padding: '10px 16px',
                borderRadius: '10px',
                border: '1px solid rgba(255,255,255,0.2)',
                background: 'transparent',
                color: '#f5efe6',
                cursor: 'pointer',
              }}
            >
              清除缓存重试
            </button>
          </div>
        </div>
      </div>
    );
  }
}

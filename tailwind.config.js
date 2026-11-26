/** @type {import('tailwindcss').Config} */
export default {
  // Scan rendered UI only: server strings and test fixtures can resemble CSS utilities.
  content: ['./index.html', './src/client/**/*.{ts,tsx}', '!./src/client/**/__tests__/**'],
  theme: {
    extend: {
      fontFamily: {
        mono: ['"JetBrains Mono"', '"SF Mono"', '"Fira Code"', 'monospace'],
      },
      // Chat view sizes, relative to .chat-root's --chat-font-size.
      fontSize: {
        'chat-body': ['1em', { lineHeight: '1.6' }],
        'chat-meta': ['0.8em', { lineHeight: '1.4' }],
      },
      colors: {
        base: 'var(--bg-base)',
        elevated: 'var(--bg-elevated)',
        surface: 'var(--bg-surface)',
        hover: 'var(--bg-hover)',
        primary: 'var(--text-primary)',
        secondary: 'var(--text-secondary)',
        muted: 'var(--text-muted)',
        border: 'var(--border)',
        'border-subtle': 'var(--border-subtle)',
        working: 'var(--working)',
        approval: 'var(--approval)',
        waiting: 'var(--waiting)',
        danger: 'var(--danger)',
        accent: 'var(--accent)',
        'chat-danger': 'var(--chat-danger)',
        'chat-wire-out': 'var(--chat-wire-out)',
        'chat-wire-in': 'var(--chat-wire-in)',
        'chat-wire-stderr': 'var(--chat-wire-stderr)',
        // Team mode (team-workspace-redesign D8): set on the TeamShell root.
        'team-bg': 'var(--team-bg)',
        'team-panel': 'var(--team-panel)',
        'team-border': 'var(--team-border)',
        'team-text': 'var(--team-text)',
        'team-text-2': 'var(--team-text-2)',
        'team-attention': 'var(--team-attention)',
        'team-agent': 'var(--team-agent)',
        'team-done': 'var(--team-done)',
        'team-stopped': 'var(--team-stopped)',
        'team-focus': 'var(--team-focus)',
      },
    },
  },
  plugins: [],
}

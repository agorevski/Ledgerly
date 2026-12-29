/** The AI tools that can collect fund data, and how each takes its first prompt. Also run by plain Node, so this file imports nothing. */
export const CLIS = [
  { id: 'copilot', label: 'GitHub Copilot CLI', args: ['-i'] },
  { id: 'claude', label: 'Claude Code', args: [] },
  { id: 'opencode', label: 'OpenCode', args: ['--prompt'] },
] as const
export type Cli = (typeof CLIS)[number]
export type CliId = Cli['id']

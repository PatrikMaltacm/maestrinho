import type { ProviderKind } from '../types/workspace';

interface IconProps {
  className?: string;
}

const baseProps = {
  viewBox: '0 0 16 16',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.45,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true as const,
};

export function AgyIcon({ className = 'h-3.5 w-3.5' }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M8 2.2l1.6 3.7L13.3 7.5 9.6 9.1 8 12.8 6.4 9.1 2.7 7.5l3.7-1.6z" />
    </svg>
  );
}

export function ClaudeIcon({ className = 'h-3.5 w-3.5' }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M8 2.4v11.2M3.1 5.2l9.8 5.6M12.9 5.2l-9.8 5.6" />
    </svg>
  );
}

export function CodexIcon({ className = 'h-3.5 w-3.5' }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M5.6 4.4L2.6 8l3 3.6M10.4 4.4l3 3.6-3 3.6" />
      <path d="M9 3.6L7 12.4" />
    </svg>
  );
}

export function GeminiIcon({ className = 'h-3.5 w-3.5' }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M8 2c.6 3.2 2.8 5.4 6 6-3.2.6-5.4 2.8-6 6-.6-3.2-2.8-5.4-6-6 3.2-.6 5.4-2.8 6-6z" />
    </svg>
  );
}

export function OpenCodeIcon({ className = 'h-3.5 w-3.5' }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <rect x="2.4" y="2.8" width="11.2" height="10.4" rx="1.8" />
      <path d="M5.6 6.2L7.4 8l-1.8 1.8M8.8 9.8h2" />
    </svg>
  );
}

export function ChevronDownIcon({ className = 'h-3 w-3' }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M4.2 6.2L8 10l3.8-3.8" />
    </svg>
  );
}

export function ProviderIcon({
  kind,
  className = 'h-3.5 w-3.5',
}: {
  kind: ProviderKind | undefined;
  className?: string;
}) {
  switch (kind) {
    case 'agy':
      return <AgyIcon className={className} />;
    case 'claudeCode':
      return <ClaudeIcon className={className} />;
    case 'codex':
      return <CodexIcon className={className} />;
    case 'geminiCli':
      return <GeminiIcon className={className} />;
    case 'openCode':
      return <OpenCodeIcon className={className} />;
    case 'shell':
    case 'custom':
    default:
      return <TerminalIcon className={className} />;
  }
}

export function TerminalIcon({ className = 'h-3.5 w-3.5' }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M3.2 4.8l3.2 3.2-3.2 3.2" />
      <path d="M8.5 11.2h4.3" />
    </svg>
  );
}

export function NoteIcon({ className = 'h-3.5 w-3.5' }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M3.8 2.3h5.4L12.5 5.6v8.1H3.8z" />
      <path d="M9 2.3v3.4h3.5" />
      <path d="M5.8 8.3h4.4M5.8 10.8h2.8" />
    </svg>
  );
}

export function FolderSwitchIcon({ className = 'h-3.5 w-3.5' }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M2.2 4.3a1 1 0 0 1 1-1h2.9l1.2 1.5h5.5a1 1 0 0 1 1 1v5.9a1 1 0 0 1-1 1H3.2a1 1 0 0 1-1-1z" />
    </svg>
  );
}

export function SidebarToggleIcon({ className = 'h-3.5 w-3.5' }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <rect x="2.2" y="2.6" width="11.6" height="10.8" rx="1.6" />
      <path d="M6 2.8v10.4" />
    </svg>
  );
}

export function PlusIcon({ className = 'h-3.5 w-3.5' }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M8 3.2v9.6M3.2 8h9.6" />
    </svg>
  );
}

export function MinusIcon({ className = 'h-3.5 w-3.5' }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M3.5 8h9" />
    </svg>
  );
}

export function FitIcon({ className = 'h-3.5 w-3.5' }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M2.8 5.6V3.2h2.4M10.8 3.2h2.4v2.4M13.2 10.4v2.4h-2.4M5.2 12.8H2.8v-2.4" />
      <rect x="5.8" y="5.8" width="4.4" height="4.4" rx="0.6" />
    </svg>
  );
}

export function ResetViewIcon({ className = 'h-3.5 w-3.5' }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M3.4 8a4.6 4.6 0 1 1 1.4 3.3" />
      <path d="M3.4 4.8v3.2h3.2" />
    </svg>
  );
}

export function RefreshIcon({ className = 'h-3.5 w-3.5' }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M12.8 8a4.8 4.8 0 1 1-1.4-3.4" />
      <path d="M12.8 2.6v2.6h-2.6" />
    </svg>
  );
}

export function CloseIcon({ className = 'h-3.5 w-3.5' }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6" />
    </svg>
  );
}

export function LiftIcon({ className = 'h-3.5 w-3.5' }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M9.6 2.8h3.6v3.6M13.2 2.8L9 7" />
      <path d="M6.4 13.2H2.8V9.6M2.8 13.2L7 9" />
    </svg>
  );
}

export function RestoreIcon({ className = 'h-3.5 w-3.5' }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M9.5 6.5h3.5M9.5 6.5V3M9.5 6.5L13 3" />
      <path d="M6.5 9.5H3M6.5 9.5V13M6.5 9.5L3 13" />
    </svg>
  );
}

export function DockIcon({ className = 'h-3.5 w-3.5' }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <rect x="2.2" y="2.6" width="11.6" height="10.8" rx="1.6" />
      <path d="M10 2.8v10.4" />
    </svg>
  );
}

export function UndockIcon({ className = 'h-3.5 w-3.5' }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <rect x="2.2" y="2.6" width="11.6" height="10.8" rx="1.6" />
      <path d="M9.2 8H5.5M7 6.5L5.5 8 7 9.5" />
    </svg>
  );
}

export function EditIcon({ className = 'h-3.5 w-3.5' }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M11.3 2.7l2 2-7.8 7.8-2.6.6.6-2.6z" />
    </svg>
  );
}

export function PreviewIcon({ className = 'h-3.5 w-3.5' }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M1.8 8s2.3-4.2 6.2-4.2S14.2 8 14.2 8s-2.3 4.2-6.2 4.2S1.8 8 1.8 8z" />
      <circle cx="8" cy="8" r="1.7" />
    </svg>
  );
}

export function BranchIcon({ className = 'h-3 w-3' }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <circle cx="4.5" cy="3.8" r="1.5" />
      <circle cx="4.5" cy="12.2" r="1.5" />
      <circle cx="11.5" cy="5.5" r="1.5" />
      <path d="M4.5 5.3v5.4M11.5 7c0 2.5-7 1.3-7 3.7" />
    </svg>
  );
}

export function RoleIcon({ className = 'h-3.5 w-3.5' }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M8 2l5 2v4c0 3.2-2.2 5.4-5 6.4C5.2 13.4 3 11.2 3 8V4l5-2z" />
      <path d="M6.2 8l1.2 1.3 2.5-2.6" />
    </svg>
  );
}

export function BandIcon({ className = 'h-3.5 w-3.5' }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <rect x="2" y="2.5" width="12" height="11" rx="1.8" strokeDasharray="2.5 1.8" />
      <path d="M2 5.8h12" />
    </svg>
  );
}

export function ChevronRightIcon({ className = 'h-3 w-3' }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M6.2 4.2L10 8l-3.8 3.8" />
    </svg>
  );
}

export function PaletteIcon({ className = 'h-3.5 w-3.5' }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <circle cx="8" cy="8" r="5.5" />
      <circle cx="6" cy="6.5" r="0.8" fill="currentColor" stroke="none" />
      <circle cx="9.8" cy="6.2" r="0.8" fill="currentColor" stroke="none" />
      <circle cx="10.4" cy="9.4" r="0.8" fill="currentColor" stroke="none" />
      <circle cx="6.8" cy="10.2" r="0.8" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function MembersIcon({ className = 'h-3.5 w-3.5' }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <circle cx="6" cy="5.5" r="2" />
      <path d="M2.5 12.6a3.6 3.6 0 0 1 7 0" />
      <circle cx="11.2" cy="6.2" r="1.5" />
      <path d="M10.4 10a2.8 2.8 0 0 1 3.1 2.6" />
    </svg>
  );
}

export function TargetIcon({ className = 'h-3.5 w-3.5' }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <circle cx="8" cy="8" r="4.6" />
      <circle cx="8" cy="8" r="1.3" fill="currentColor" stroke="none" />
      <path d="M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6" />
    </svg>
  );
}

export function MergeIcon({ className = 'h-3.5 w-3.5' }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <circle cx="4.2" cy="3.6" r="1.5" />
      <circle cx="4.2" cy="12.4" r="1.5" />
      <circle cx="11.8" cy="10.2" r="1.5" />
      <path d="M4.2 5.1v5.8" />
      <path d="M4.2 5.4c0 2.6 2.6 4.8 6.1 4.8" />
    </svg>
  );
}

export function PullRequestIcon({ className = 'h-3.5 w-3.5' }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <circle cx="4.2" cy="3.8" r="1.5" />
      <circle cx="4.2" cy="12.2" r="1.5" />
      <circle cx="11.8" cy="12.2" r="1.5" />
      <path d="M4.2 5.3v5.4" />
      <path d="M11.8 10.7V6.1a2.2 2.2 0 0 0-2.2-2.2H8" />
      <path d="M9.5 2.4L7.8 3.9l1.7 1.5" />
    </svg>
  );
}

export function DiffIcon({ className = 'h-3.5 w-3.5' }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M5.5 3.2v5.4M2.8 5.9h5.4" />
      <path d="M10.5 9.8h2.8" />
      <rect x="1.8" y="1.8" width="12.4" height="12.4" rx="2" />
    </svg>
  );
}

export function FolderIcon({ className = 'h-3.5 w-3.5' }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M2 4.2a1 1 0 0 1 1-1h3l1.3 1.5H13a1 1 0 0 1 1 1v6.1a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z" />
    </svg>
  );
}

export function FolderOpenIcon({ className = 'h-3.5 w-3.5' }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M2 5.2V4.2a1 1 0 0 1 1-1h3l1.2 1.4H12a1 1 0 0 1 1 1v1" />
      <path d="M2 6.8h12l-1.2 5.5a1 1 0 0 1-1 .8H3.8a1 1 0 0 1-1-.8z" />
    </svg>
  );
}

export function FileIcon({ className = 'h-3.5 w-3.5' }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M4 2.2h5.2l3 3v8.6H4z" />
      <path d="M9 2.2v3.2h3.2" />
    </svg>
  );
}

export function FileTreeIcon({ className = 'h-3.5 w-3.5' }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M2.5 3.5h4.2l1 1.2h5.8v7.8h-11z" />
      <path d="M5.5 7.5h5M5.5 9.8h3.5" />
    </svg>
  );
}

export function DownloadIcon({ className = 'h-3.5 w-3.5' }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M8 2.4v7.6M5 7.2l3 3 3-3" />
      <path d="M2.8 11.4v1.4a1 1 0 0 0 1 1h8.4a1 1 0 0 0 1-1v-1.4" />
    </svg>
  );
}

export function SettingsIcon({ className = 'h-3.5 w-3.5' }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <circle cx="8" cy="8" r="2.2" />
      <path d="M8 1.9v1.5M8 12.6v1.5M1.9 8h1.5M12.6 8h1.5M3.7 3.7l1.1 1.1M11.2 11.2l1.1 1.1M12.3 3.7l-1.1 1.1M4.8 11.2l-1.1 1.1" />
    </svg>
  );
}

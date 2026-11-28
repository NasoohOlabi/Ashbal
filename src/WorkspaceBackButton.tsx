import { ArrowLeft } from 'lucide-react'

export function WorkspaceBackButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      className="icon-button workspace-page-back"
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      <ArrowLeft className="icon-directional" size={20} aria-hidden="true" focusable="false" />
    </button>
  )
}

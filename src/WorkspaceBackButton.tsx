import { ArrowLeft } from 'lucide-react'
import { IconButton, localizedDynamic } from './ui'

export function WorkspaceBackButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <IconButton
      icon={ArrowLeft}
      directional
      className="workspace-page-back"
      label={localizedDynamic(label)}
      onClick={onClick}
    />
  )
}

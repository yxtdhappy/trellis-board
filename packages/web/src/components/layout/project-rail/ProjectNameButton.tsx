import { Badge } from '@/components/ui/badge'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { taskCountView } from '@/lib/project-task-counts.js'
import { StatusDot } from './StatusDot'

type ProjectNameButtonProps = {
  name: string
  count: unknown
  showCount: boolean
  detail?: string | null
  dotClassName: string
  onSelect: () => void
}

export function ProjectNameButton({
  name,
  count,
  showCount,
  detail,
  dotClassName,
  onSelect,
}: ProjectNameButtonProps) {
  const view = taskCountView(count, showCount)
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            onClick={onSelect}
            aria-label={[name, view?.description].filter(Boolean).join('，')}
            className="flex w-full min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        }
      >
        <StatusDot className={dotClassName} />
        <span className="min-w-0 flex-1 truncate">{name}</span>
        {view ? (
          <Badge size="xs" variant="secondary" className="shrink-0 tabular-nums" aria-hidden="true">
            {view.label}
          </Badge>
        ) : null}
      </TooltipTrigger>
      <TooltipContent
        side="right"
        align="start"
        className="max-w-[min(24rem,calc(100vw-2rem))] flex-col items-start whitespace-normal [overflow-wrap:anywhere]"
      >
        <span className="font-medium">{name}</span>
        {view ? <span>{view.description}</span> : null}
        {detail ? <span className="text-xs font-normal">{detail}</span> : null}
      </TooltipContent>
    </Tooltip>
  )
}

import type { ApplicationView } from '@/api/management'
import { appLifecycle } from '@/lib/app-lifecycle'
import { Badge } from '@/components/ui/badge'
import StatusBadge from '@/components/StatusBadge'
import { useManagementLocale } from '@/i18n'

export default function AppLifecycleStatus({ app }: { app: ApplicationView }) {
  const { t } = useManagementLocale()
  const { stream } = appLifecycle(app)
  if (!stream || (stream === 'running' && app.status === 'running')) {
    return <StatusBadge status={app.status} />
  }
  return <Badge variant={stream === 'running' ? 'success' : 'warning'}>
    {t(`lifecycle.${stream}`)}
  </Badge>
}

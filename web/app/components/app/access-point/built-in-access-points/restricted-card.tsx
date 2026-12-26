import { useTranslation } from 'react-i18next'
import { AccessPointCard, AccessPointEmptyContent } from '@/app/components/base/access-point/card'

type RestrictedAccessPointCardProps = {
  description: string
  highlighted?: boolean
  icon: string
  title: string
}

/** Stands in for an access point whose configuration the viewer is not allowed to read. */
export function RestrictedAccessPointCard({
  description,
  highlighted,
  icon,
  title,
}: RestrictedAccessPointCardProps) {
  const { t } = useTranslation(['app'])
  const message = t(($) => $.noAccessResourcePermission, { ns: 'app' })

  return (
    <AccessPointCard
      title={title}
      description={description}
      icon={icon}
      status="unavailable"
      statusLabel={message}
      showStatus={false}
      highlighted={highlighted}
    >
      <AccessPointEmptyContent>{message}</AccessPointEmptyContent>
    </AccessPointCard>
  )
}

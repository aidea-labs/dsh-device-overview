/** 用同一个面板 ID 把 DSH 左侧入口与主体页绑定。 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { Laptop } from 'lucide-react'
import { HostOverview } from './overview.js'
import { dictionaries, namespace } from './locales.js'
import styles from './overview.css'

const panelId = 'device-overview' as MainPanelId

export const name = 'device-overview-client'
export const inject = ['slots', 'locale']

function HostIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return <Laptop size={size} strokeWidth={1.75} aria-hidden="true" />
}

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(namespace, dictionaries))
  const t = ctx.locale.bind(namespace)

  ctx.effect(() => {
    const style = document.createElement('style')
    style.textContent = styles
    document.head.append(style)
    return () => style.remove()
  })

  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: panelId,
    locale: namespace,
  }, HostOverview))

  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: panelId,
    order: 1, // 官方「插件」为 0，「定时任务」为 10。
    label: () => t('page'),
    locale: namespace,
  }, HostIcon))
}

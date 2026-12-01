import { Link, useLocation } from 'react-router'
import { useEffect, type ReactNode } from 'react'
import { ArrowUp, CheckCircle2, CircleHelp } from 'lucide-react'
import { Card } from '@/components/ui/card'
import { Page } from '@/components/layout/Page'
import { useManagementLocale } from '@/i18n'

const sections = [
  ['overview', 'docs.overviewTitle'],
  ['quick-start', 'docs.quickStartTitle'],
  ['dashboard', 'docs.dashboardTitle'],
  ['components', 'docs.componentsTitle'],
  ['apps', 'docs.appsTitle'],
  ['sessions', 'docs.sessionsTitle'],
  ['input', 'docs.inputTitle'],
  ['audio', 'docs.audioTitle'],
  ['settings', 'docs.settingsTitle'],
  ['operations', 'docs.troubleshootTitle'],
] as const

export default function Docs() {
  const { t } = useManagementLocale()
  const { hash } = useLocation()
  useEffect(() => {
    const anchor = hash.slice(1)
    if (sections.some(([id]) => id === anchor)) document.getElementById(anchor)?.scrollIntoView()
  }, [hash])
  return (
    <Page title={t('docs.title')} eyebrow={t('docs.eyebrow')} description={t('docs.description')}>
      <div className="docs-layout">
        <aside className="docs-toc panel" aria-label={t('docs.toc')}>
          <h2 className="panel-title">{t('docs.toc')}</h2>
          <nav>
            {sections.map(([id, key]) => <Link key={id} to={`#${id}`}>{t(key)}</Link>)}
          </nav>
        </aside>
        <div className="docs-content">
          <p className="docs-screenshot-note">{t('docs.screenshotNote')}</p>
          <DocSection id="overview" title={t('docs.overviewTitle')}>
            <p>{t('docs.overviewBody')}</p>
            <h3 className="docs-subtitle">{t('docs.serverUsageTitle')}</h3>
            <p>{t('docs.serverUsageBody')}</p>
            <div className="docs-role-grid">
              <Card><span className="docs-role-icon"><CheckCircle2 size={17} /></span><strong>{t('brand.serverConsole')}</strong><p>{t('docs.serverRole')}</p></Card>
              <Card><span className="docs-role-icon"><CircleHelp size={17} /></span><strong>{t('brand.client')}</strong><p>{t('docs.clientRole')}</p></Card>
            </div>
          </DocSection>

          <DocSection id="quick-start" title={t('docs.quickStartTitle')}>
            <p>{t('docs.quickStartBody')}</p>
            <ol className="docs-steps">
              <li><b>1</b><span>{t('docs.stepApps')}</span></li>
              <li><b>2</b><span>{t('docs.stepStart')}</span></li>
              <li><b>3</b><span>{t('docs.stepShare')}</span></li>
            </ol>
          </DocSection>

          <DocSection id="dashboard" title={t('docs.dashboardTitle')}>
            <p>{t('docs.dashboardBody')}</p>
            <GuideFigure src="/docs/screenshots/dashboard.png" alt={t('docs.dashboardFigure')} caption={t('docs.dashboardFigure')} />
          </DocSection>

          <DocSection id="components" title={t('docs.componentsTitle')}>
            <p>{t('docs.componentsBody')}</p>
            <GuideFigure src="/docs/screenshots/components.png" alt={t('docs.componentsFigure')} caption={t('docs.componentsFigure')} />
          </DocSection>

          <DocSection id="apps" title={t('docs.appsTitle')}>
            <p>{t('docs.appsBody')}</p>
            <p>{t('docs.applicationWindows')}</p>
            <GuideFigure src="/docs/screenshots/apps.png" alt={t('docs.appsFigure')} caption={t('docs.appsFigure')} />
            <GuideFigure src="/docs/screenshots/upload.png" alt={t('docs.uploadFigure')} caption={t('docs.uploadFigure')} />
            <p>{t('docs.uploadStorage')}</p>
          </DocSection>

          <DocSection id="sessions" title={t('docs.sessionsTitle')}>
            <p>{t('docs.sessionsBody')}</p>
            <ol className="docs-steps">
              <li><b>1</b><span>{t('docs.controlStepFind')}</span></li>
              <li><b>2</b><span>{t('docs.controlStepAssign')}</span></li>
              <li><b>3</b><span>{t('docs.controlStepConfirm')}</span></li>
            </ol>
            <div className="docs-links"><Link to="/stream-sessions">{t('nav.sessions')} →</Link></div>
            <GuideFigure src="/docs/screenshots/sessions.png" alt={t('docs.sessionsFigure')} caption={t('docs.sessionsFigure')} />
          </DocSection>

          <DocSection id="input" title={t('docs.inputTitle')}>
            <p>{t('docs.touchMode')}</p>
            <p>{t('docs.inputForeground')}</p>
            <p>{t('docs.exampleBorder')}</p>
          </DocSection>

          <DocSection id="audio" title={t('docs.audioTitle')}>
            <p>{t('docs.audioBody')}</p>
            <h3 className="docs-subtitle">{t('docs.clientUsageTitle')}</h3>
            <p>{t('docs.clientUsageBody')}</p>
            <ol className="docs-steps">
              <li><b>1</b><span>{t('docs.clientStepOpen')}</span></li>
              <li><b>2</b><span>{t('docs.clientStepPermission')}</span></li>
              <li><b>3</b><span>{t('docs.clientStepControl')}</span></li>
            </ol>
            <GuideFigure src="/docs/screenshots/client.png" height={900} alt={t('docs.clientFigure')} caption={t('docs.clientFigure')} />
            <div className="docs-note"><CircleHelp size={17} /><span>{t('docs.audioNote')}</span></div>
          </DocSection>

          <DocSection id="settings" title={t('docs.settingsTitle')}>
            <p>{t('docs.settingsBody')}</p>
          </DocSection>

          <DocSection id="operations" title={t('docs.troubleshootTitle')}>
            <p>{t('docs.troubleshootBody')}</p>
            <GuideFigure src="/docs/screenshots/logs.png" alt={t('docs.logsFigure')} caption={t('docs.logsFigure')} />
            <div className="docs-links">
              <Link to="/components">{t('nav.components')}</Link>
              <Link to="/apps">{t('nav.apps')}</Link>
              <Link to="/logs">{t('nav.logs')}</Link>
            </div>
          </DocSection>
          <Link className="docs-top-link" to="#overview"><ArrowUp size={14} /> {t('docs.backToTop')}</Link>
        </div>
      </div>
    </Page>
  )
}

function DocSection({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return <section id={id} className="docs-section"><h2>{title}</h2>{children}</section>
}

function GuideFigure({ src, height = 1000, alt, caption }: { src: string; height?: number; alt: string; caption: string }) {
  return <figure className="docs-figure"><a href={src} target="_blank" rel="noreferrer"><img src={src} width={1440} height={height} alt={alt} loading="lazy" /></a><figcaption>{caption}</figcaption></figure>
}

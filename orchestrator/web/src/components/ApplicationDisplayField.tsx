import { useCallback } from 'react'
import { api } from '@/api/client'
import type { DisplayRequirement } from '@/api/management'
import { managementKeys } from '@/api/query-client'
import { Input, Label, Select } from '@/components/ui/input'
import { useQuery } from '@/hooks/useQuery'
import { useManagementLocale } from '@/i18n'

export default function ApplicationDisplayField({ value, disabled, onChange }: {
  value: DisplayRequirement
  disabled: boolean
  onChange: (value: DisplayRequirement) => void
}) {
  const { t } = useManagementLocale()
  const { data, error } = useQuery({
    queryKey: managementKeys.displayOutputs,
    queryFn: useCallback((signal: AbortSignal) => api.displayOutputs(signal), []),
    pollInterval: false,
  })
  if (!data?.supported && !value.output) return null
  const outputs = data?.outputs ?? []
  const selected = outputs.find(output => output.name === value.output)
  return <fieldset disabled={disabled} className="space-y-3 border-t border-border pt-3">
    <legend className="text-sm font-medium">{t('appDisplay.title')}</legend>
    <div className="space-y-2">
      <Label htmlFor="application-display-output">{t('appDisplay.output')}</Label>
      <Select id="application-display-output" value={value.output} aria-describedby="application-display-help"
        onChange={event => onChange({ output: event.target.value, resolution: event.target.value ? value.resolution : '' })}>
        <option value="">{t('appDisplay.anyOutput')}</option>
        {value.output && !selected && <option value={value.output}>{value.output}</option>}
        {outputs.map(output => <option key={output.name} value={output.name}>
          {output.name} · {output.resolution ?? t(output.connected ? 'appDisplay.inactive' : 'appDisplay.disconnected')}
        </option>)}
      </Select>
      <p id="application-display-help" className="text-xs text-muted-foreground">
        {error || data?.available === false ? t('appDisplay.inventoryUnavailable') : t('appDisplay.outputHelp')}
      </p>
    </div>
    {value.output && <div className="space-y-2">
      <Label htmlFor="application-display-resolution">{t('appDisplay.resolution')}</Label>
      <Input id="application-display-resolution" value={value.resolution ?? ''} list="application-display-resolutions"
        placeholder={t('appDisplay.anyResolution')} aria-describedby="application-display-resolution-help"
        onChange={event => onChange({ ...value, resolution: event.target.value })} />
      <datalist id="application-display-resolutions">
        {[...new Set(['1920x1080', '2560x1440', '3840x2160', ...(selected?.resolution ? [selected.resolution] : [])])].map(mode =>
          <option key={mode} value={mode} />)}
      </datalist>
      <p id="application-display-resolution-help" className="text-xs text-muted-foreground">
        {t('appDisplay.resolutionHelp')}
      </p>
    </div>}
  </fieldset>
}

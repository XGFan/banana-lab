import type { ModelInfo } from '../lib/api'
import { NativeSelect } from './NativeSelect'

interface ModelSelectProps {
  value: string
  onChange: (next: string) => void
  models: ModelInfo[]
}

export function ModelSelect({ value, onChange, models }: ModelSelectProps) {
  return (
    <NativeSelect
      id="model-select"
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      {models.map((m) => (
        <option key={m.id} value={m.id}>
          {m.label}
        </option>
      ))}
    </NativeSelect>
  )
}

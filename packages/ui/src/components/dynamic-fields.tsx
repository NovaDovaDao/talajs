import { useId } from "react"

import { Field, FieldDescription, FieldLabel, FieldLegend, FieldSet } from "./field"
import { Input } from "./input"
import { Switch } from "./switch"

/**
 * Forms described as data (e.g. by a tax-document adapter): each field's `key` is a dot path
 * into the value, e.g. `issuer.nit`. Fields sharing a `section` are grouped under it.
 */
export interface DynamicField {
  key: string
  label: string
  type: "text" | "secret" | "file" | "select" | "boolean" | "number" | "email"
  required?: boolean
  options?: { value: string; label: string }[]
  help?: string
  placeholder?: string
  section?: string
}

export type DynamicValue = Record<string, unknown>

export function getPath(value: DynamicValue, path: string): unknown {
  return path.split(".").reduce<unknown>(
    (v, k) => (v && typeof v === "object" ? (v as DynamicValue)[k] : undefined),
    value
  )
}

export function setPath(value: DynamicValue, path: string, next: unknown): DynamicValue {
  const [head, ...rest] = path.split(".") as [string, ...string[]]
  if (rest.length === 0) return { ...value, [head]: next }
  const child = value[head]
  return {
    ...value,
    [head]: setPath(child && typeof child === "object" ? (child as DynamicValue) : {}, rest.join("."), next),
  }
}

/** Required fields left empty, by label. Secrets and files are only required when `fresh`. */
export function missingFields(fields: DynamicField[], value: DynamicValue, fresh = true) {
  return fields
    .filter((f) => f.required && (fresh || (f.type !== "secret" && f.type !== "file")))
    .filter((f) => {
      const v = getPath(value, f.key)
      return v === undefined || v === null || (typeof v === "string" && !v.trim())
    })
    .map((f) => f.label)
}

function FieldInput({
  field,
  value,
  onChange,
  size,
}: {
  field: DynamicField
  value: unknown
  onChange: (next: unknown) => void
  size: "default" | "touch"
}) {
  const id = useId()
  const height = size === "touch" ? "h-12 text-base" : ""
  const label = `${field.label}${field.required ? "" : " (optional)"}`
  if (field.type === "boolean") {
    return (
      <Field orientation="horizontal">
        <Switch id={id} checked={value === true} onCheckedChange={(v) => onChange(v)} />
        <FieldLabel htmlFor={id}>{field.label}</FieldLabel>
        {field.help && <FieldDescription>{field.help}</FieldDescription>}
      </Field>
    )
  }
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      {field.type === "select" ? (
        <select
          id={id}
          className={`border-input bg-background w-full rounded-md border px-3 py-2 text-sm ${height}`}
          value={typeof value === "string" || typeof value === "number" ? String(value) : ""}
          onChange={(e) => onChange(e.target.value || undefined)}
        >
          <option value="">Choose…</option>
          {field.options?.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      ) : field.type === "file" ? (
        <Input
          id={id}
          type="file"
          className={height}
          onChange={async (e) => {
            const file = e.target.files?.[0]
            onChange(file ? await file.text() : undefined)
          }}
        />
      ) : (
        <Input
          id={id}
          className={height}
          type={field.type === "secret" ? "password" : field.type === "number" ? "number" : field.type === "email" ? "email" : "text"}
          autoComplete={field.type === "secret" ? "new-password" : "off"}
          placeholder={field.placeholder}
          value={typeof value === "string" || typeof value === "number" ? String(value) : ""}
          onChange={(e) =>
            onChange(field.type === "number" && e.target.value ? Number(e.target.value) : e.target.value)
          }
        />
      )}
      {field.help && <FieldDescription>{field.help}</FieldDescription>}
    </Field>
  )
}

export function DynamicFields({
  fields,
  value,
  onChange,
  size = "default",
}: {
  fields: DynamicField[]
  value: DynamicValue
  onChange: (next: DynamicValue) => void
  size?: "default" | "touch"
}) {
  const sections: { title: string | undefined; fields: DynamicField[] }[] = []
  for (const f of fields) {
    const last = sections.at(-1)
    if (last && last.title === f.section) last.fields.push(f)
    else sections.push({ title: f.section, fields: [f] })
  }
  return (
    <div className="flex flex-col gap-6">
      {sections.map((s, i) => {
        const inputs = s.fields.map((f) => (
          <FieldInput
            key={f.key}
            field={f}
            size={size}
            value={getPath(value, f.key)}
            onChange={(next) => onChange(setPath(value, f.key, next))}
          />
        ))
        return s.title ? (
          <FieldSet key={`${s.title}-${i}`}>
            <FieldLegend>{s.title}</FieldLegend>
            <div className="flex flex-col gap-4">{inputs}</div>
          </FieldSet>
        ) : (
          <div key={`s-${i}`} className="flex flex-col gap-4">
            {inputs}
          </div>
        )
      })}
    </div>
  )
}

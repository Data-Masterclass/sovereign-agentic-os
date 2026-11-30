{{- /*
  Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
  SPDX-License-Identifier: Apache-2.0

  CONFIGURABLE BRANDING (`osUI.branding`, docs/ops/branding.md, design docs/superpowers/specs/2026-11-30-branding-design.md).
  Renders NOTHING while every branding value is empty: no ConfigMap, no mount, no volume, no annotation, so the os-ui
  pod template of a default install is byte-identical (scripts/check-branding-chart.mjs proves it).
  When something is set: ConfigMap `os-ui-branding` (branding.json + logo.svg + favicon.svg) mounted READ-ONLY at
  /etc/os-branding on the os-ui container only (the worker sends no mail and renders no user-facing text), and a
  `checksum/branding` pod annotation so a change rolls the pod. SVG never travels as an env var. os-ui validates
  and sanitises at load (core/kernel/branding.ts) and falls back to the built-in brand on any problem.
  `logo.configMapRef {name, key}` projects a key of an operator-managed ConfigMap as logo.svg instead of inlining
  it (its content is not in the checksum: roll the pod after changing that ConfigMap).
*/}}
{{- define "soa.osUI.branding.on" -}}
{{- $b := .Values.osUI.branding | default dict -}}
{{- $c := $b.colors | default dict -}}
{{- $p := $c.primary | default dict -}}
{{- $a := $c.accent | default dict -}}
{{- $l := $b.logo | default dict -}}
{{- $f := $b.favicon | default dict -}}
{{- if or $b.productName $b.shortName $b.tagline $b.loginText $l.svg $l.configMapRef $f.svg $p.light $p.dark $a.light $a.dark $b.locked -}}on{{- end -}}
{{- end }}

{{- define "soa.osUI.branding.json" -}}
{{- $b := .Values.osUI.branding | default dict -}}
{{- $out := dict -}}
{{- range $k := list "productName" "shortName" "tagline" "loginText" -}}
{{- with (get $b $k) }}{{ $_ := set $out $k . }}{{ end -}}
{{- end -}}
{{- if $b.locked }}{{ $_ := set $out "locked" true }}{{ end -}}
{{- $c := $b.colors | default dict -}}
{{- $colors := dict -}}
{{- range $role := list "primary" "accent" -}}
{{- $pair := (get $c $role) | default dict -}}
{{- $o := dict -}}
{{- range $mode := list "light" "dark" -}}
{{- with (get $pair $mode) }}{{ $_ := set $o $mode . }}{{ end -}}
{{- end -}}
{{- if $o }}{{ $_ := set $colors $role $o }}{{ end -}}
{{- end -}}
{{- if $colors }}{{ $_ := set $out "colors" $colors }}{{ end -}}
{{- toJson $out -}}
{{- end }}

{{- define "soa.osUI.branding.checksum" -}}
{{- if include "soa.osUI.branding.on" . -}}
{{- $b := .Values.osUI.branding | default dict -}}
{{- $l := $b.logo | default dict -}}
{{- $f := $b.favicon | default dict -}}
{{- list (include "soa.osUI.branding.json" .) ($l.svg | default "") ($f.svg | default "") (toJson ($l.configMapRef | default dict)) | toJson | sha256sum -}}
{{- end -}}
{{- end }}

{{- define "soa.osUI.branding.mounts" -}}
{{- if include "soa.osUI.branding.on" . }}
- name: os-branding
  mountPath: /etc/os-branding
  readOnly: true
{{- end }}
{{- end }}

{{- define "soa.osUI.branding.volumes" -}}
{{- if include "soa.osUI.branding.on" . }}
{{- $l := (.Values.osUI.branding | default dict).logo | default dict }}
- name: os-branding
  projected:
    defaultMode: 0444
    sources:
      - configMap:
          name: os-ui-branding
      {{- with $l.configMapRef }}
      - configMap:
          name: {{ required "osUI.branding.logo.configMapRef.name is required" .name | quote }}
          items:
            - key: {{ required "osUI.branding.logo.configMapRef.key is required" .key | quote }}
              path: logo.svg
      {{- end }}
{{- end }}
{{- end }}

{{- define "openrole.image" -}}
{{ .root.Values.image.repository }}/{{ default .name .w.image }}:{{ default .root.Values.image.tag .w.tag }}
{{- end }}

{{- define "openrole.workload" -}}
{{- $d := .root.Values.defaults -}}
{{- mergeOverwrite (deepCopy $d) .w | toYaml -}}
{{- end }}

{{- define "openrole.labels" -}}
app.kubernetes.io/name: {{ .name }}
app.kubernetes.io/instance: {{ .root.Release.Name }}
app.kubernetes.io/part-of: openrole
{{- end }}

{{- define "openrole.dbUrl" -}}
postgres://{{ .Values.postgres.user }}:{{ .Values.postgres.password }}@{{ .Values.postgres.host }}:{{ .Values.postgres.port }}/{{ . }}
{{- end }}

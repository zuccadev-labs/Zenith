{{/*
Expand the name of the chart.
*/}}
{{- define "zenith.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{/*
Create a default fully qualified app name.
*/}}
{{- define "zenith.fullname" -}}
{{- if .Values.fullnameOverride -}}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- $name := default .Chart.Name .Values.nameOverride -}}
{{- if contains $name .Release.Name -}}
{{- .Release.Name | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
Common labels.
*/}}
{{- define "zenith.labels" -}}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{ include "zenith.selectorLabels" . }}
{{- if .Chart.AppVersion }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
{{- end }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
app.kubernetes.io/part-of: zenith
{{- end -}}

{{/*
Selector labels.
*/}}
{{- define "zenith.selectorLabels" -}}
app.kubernetes.io/name: {{ include "zenith.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{/*
Service account name.
*/}}
{{- define "zenith.serviceAccountName" -}}
{{- if .Values.serviceAccount.create -}}
{{- default (include "zenith.fullname" .) .Values.serviceAccount.name -}}
{{- else -}}
{{- default "default" .Values.serviceAccount.name -}}
{{- end -}}
{{- end -}}

{{/*
Image reference.
*/}}
{{- define "zenith.image" -}}
{{- $registry := .Values.image.registry -}}
{{- $repository := .Values.image.repository -}}
{{- $tag := .Values.image.tag | default .Chart.AppVersion -}}
{{- $ref := printf "%s:%s" $repository $tag -}}
{{- /* A digest pins the exact (signed) image; the tag stays for readability. */ -}}
{{- if .Values.image.digest -}}
{{- $ref = printf "%s@%s" $ref .Values.image.digest -}}
{{- end -}}
{{- if $registry -}}
{{- printf "%s/%s" $registry $ref -}}
{{- else -}}
{{- $ref -}}
{{- end -}}
{{- end -}}

{{/*
Image pull secrets.
*/}}
{{- define "zenith.imagePullSecrets" -}}
{{- if .Values.imagePullSecrets -}}
imagePullSecrets:
{{ toYaml .Values.imagePullSecrets }}
{{- end -}}
{{- end -}}

{{/*
The most pods that can run at once.
*/}}
{{- define "zenith.maxReplicas" -}}
{{- if .Values.autoscaling.enabled -}}{{ .Values.autoscaling.maxReplicas }}{{- else -}}{{ .Values.replicaCount }}{{- end -}}
{{- end -}}

{{/*
Where the uploaded files live: "bucket", "volume", "shared" (the user says so) or empty, the pod's own emptyDir.
*/}}
{{- define "zenith.sharedFiles" -}}
{{- range .Values.env -}}
{{- if and (eq .name "ZENITH_FILES_S3_BUCKET") .value }}bucket{{ end -}}
{{- end -}}
{{- if .Values.persistence.existingClaim }}volume{{ end -}}
{{- if .Values.persistence.shared }}shared{{ end -}}
{{- end -}}

{{/*
Refuses several pods with a /data each: a file uploaded to one is missing in the others and lost with it.
*/}}
{{- define "zenith.checkSharedFiles" -}}
{{- if and (gt (int (include "zenith.maxReplicas" .)) 1) (not (include "zenith.sharedFiles" .)) -}}
{{- fail (printf "\n\nUp to %s replicas, and each would keep the uploaded files in its own emptyDir: a file uploaded to one is missing in the others and lost when its pod goes. Choose one:\n  - a bucket: ZENITH_FILES_S3_BUCKET in env (k8s/helm/zenith/README.md, Several replicas)\n  - a ReadWriteMany volume: persistence.existingClaim\n  - one replica: replicaCount=1 and autoscaling.enabled=false\n  - persistence.shared=true, if the bucket is named in the Secret or the app keeps no files\n" (include "zenith.maxReplicas" .)) -}}
{{- end -}}
{{- end -}}

{{/*
Egress to the cluster services that the values of `env` name by URL: http://name:port (this namespace) or
http://name.namespace.svc[.cluster.local]:port. The rule opens that port of that namespace, as a Service name says
nothing of its pods' labels. The policy sees the pod's port: a Service with another targetPort needs a rule in
networkPolicy.egress.extra.
*/}}
{{- define "zenith.envEgress" -}}
{{- $url := `^([a-z][a-z0-9+.-]*)://(?:[^/?#@]*@)?([a-z0-9-]+)(?:\.([a-z0-9-]+)\.svc(?:\.[a-z0-9.-]+)?)?(?::([0-9]+))?(?:[/?#].*)?$` -}}
{{- $ports := dict "http" "80" "https" "443" "redis" "6379" "rediss" "6379" "mongodb" "27017" -}}
{{- $seen := dict -}}
{{- $release := .Release.Namespace -}}
{{- range .Values.env -}}
{{- $value := toString .value -}}
{{- if and (regexMatch $url $value) (ne (regexReplaceAll $url $value "${2}") "localhost") -}}
{{- $namespace := regexReplaceAll $url $value "${3}" | default $release -}}
{{- $port := regexReplaceAll $url $value "${4}" | default (get $ports (regexReplaceAll $url $value "${1}")) -}}
{{- if $port }}{{ $_ := set $seen (printf "%s:%s" $namespace $port) (list $namespace $port) }}{{ end -}}
{{- end -}}
{{- end -}}
{{- range $seen }}
- to:
    - namespaceSelector:
        matchLabels:
          kubernetes.io/metadata.name: {{ index . 0 }}
  ports:
    - port: {{ index . 1 }}
      protocol: TCP
{{- end }}
{{- end -}}

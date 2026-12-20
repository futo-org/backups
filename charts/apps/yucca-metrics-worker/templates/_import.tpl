{{- define "restic-import.gateway" -}}
{{- $cfg := .Values.resticImports }}
name: import-gateway
image: {{ required "resticImports.gatewayImage must specify the Michael image" $cfg.gatewayImage | quote }}
command: ["/usr/local/bin/import-gateway"]
ports:
  - { name: import-mtls, containerPort: 8443 }
securityContext:
  allowPrivilegeEscalation: false
  readOnlyRootFilesystem: true
  capabilities:
    drop: [ALL]
resources:
  requests: { cpu: 100m, memory: 256Mi }
  limits: { cpu: "3", memory: 3Gi }
volumeMounts:
  - { name: import-tls, mountPath: /etc/import, readOnly: true }
env:
  - name: IMPORT_CLUSTER
    value: {{ $cfg.cluster | quote }}
  - name: IMPORT_RPC_TOKEN
    valueFrom:
      secretKeyRef: { name: {{ $cfg.rpcSecret }}, key: token }
  - name: IMPORT_NODES
    value: {{ required "allow at least one agent" (join "," $cfg.nodes) | quote }}
  - name: IMPORT_RGW_ENDPOINT
    value: {{ required "set a private HTTPS RGW endpoint" $cfg.rgwEndpoint | quote }}
  - name: IMPORT_RGW_REGION
    value: {{ $cfg.rgwRegion | quote }}
  - name: IMPORT_RGW_ACCESS
    valueFrom:
      secretKeyRef: { name: {{ $cfg.storageSecret }}, key: AccessKey }
  - name: IMPORT_RGW_SECRET
    valueFrom:
      secretKeyRef: { name: {{ $cfg.storageSecret }}, key: SecretKey }
  - { name: IMPORT_CLIENT_CA, value: /etc/import/clients.crt }
  - { name: IMPORT_TLS_CERT, value: /etc/import/tls.crt }
  - { name: IMPORT_TLS_KEY, value: /etc/import/tls.key }
  - { name: IMPORT_RGW_CA, value: /etc/import/rgw.crt }
{{- end }}

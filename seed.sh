#!/usr/bin/env sh
# Loads demo users and groups into the LDAP directory (idempotent).
set -e
cd "$(dirname "$0")"
if docker compose version >/dev/null 2>&1; then DC="docker compose"; else DC="docker-compose"; fi
$DC exec -T \
  -e LLDAP_URL=http://localhost:17170 \
  -e LLDAP_ADMIN_USERNAME=admin \
  -e LLDAP_ADMIN_PASSWORD="${LDAP_ADMIN_PASSWORD:-LabAdmin#2026}" \
  -e USER_CONFIGS_DIR=/bootstrap/users \
  -e GROUP_CONFIGS_DIR=/bootstrap/groups \
  -e DO_CLEANUP=false \
  lldap /app/bootstrap.sh
# Pull the new users into Keycloak right away instead of waiting for the periodic sync
./kc-sync.sh

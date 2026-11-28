#!/usr/bin/env sh
# Triggers a full LDAP -> Keycloak user sync and a group -> role sync.
set -e
cd "$(dirname "$0")"
# Use the same secrets as docker compose when a .env file exists
if [ -f .env ]; then set -a; . ./.env; set +a; fi
KC=http://localhost:8180
TOKEN=$(curl -s -X POST "$KC/realms/master/protocol/openid-connect/token" \
  --data-urlencode client_id=admin-cli --data-urlencode grant_type=password \
  --data-urlencode username=admin --data-urlencode "password=${KC_ADMIN_PASSWORD:-LabAdmin#2026}" \
  | sed -n 's/.*"access_token":"\([^"]*\)".*/\1/p')
[ -n "$TOKEN" ] || { echo "Could not get a Keycloak admin token" >&2; exit 1; }
LDAP_ID=$(curl -s -H "Authorization: Bearer $TOKEN" \
  "$KC/admin/realms/acme/components?type=org.keycloak.storage.UserStorageProvider" \
  | sed -n 's/^\[{"id":"\([^"]*\)".*/\1/p')
echo "User sync:  $(curl -s -X POST -H "Authorization: Bearer $TOKEN" "$KC/admin/realms/acme/user-storage/$LDAP_ID/sync?action=triggerFullSync")"
ROLE_MAPPER_ID=$(curl -s -H "Authorization: Bearer $TOKEN" \
  "$KC/admin/realms/acme/components?parent=$LDAP_ID&name=ldap-groups-to-roles" \
  | sed -n 's/^\[{"id":"\([^"]*\)".*/\1/p')
echo "Role sync:  $(curl -s -X POST -H "Authorization: Bearer $TOKEN" "$KC/admin/realms/acme/user-storage/$LDAP_ID/mappers/$ROLE_MAPPER_ID/sync?direction=fedToKeycloak")"

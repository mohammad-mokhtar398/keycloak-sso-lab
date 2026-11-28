# Add "Sign in with Microsoft" (Entra ID) to the lab

This step federates Keycloak with Microsoft Entra ID, so Microsoft 365 users can sign in to every Keycloak-protected app with their work account. Keycloak becomes the **broker**: apps only talk to Keycloak, and Keycloak trusts Entra ID.

You need a Microsoft 365 / Entra ID tenant you control. The free **Microsoft 365 Developer Program** sandbox works. Never use a production tenant for a lab.

```
Browser ──► Demo app ──► Keycloak (acme realm) ──► Entra ID (OIDC)
                              │                        │
                              └── LDAP users ◄─────────┘ first-login: link or create account
```

## 1. Register Keycloak in Entra ID

1. Entra admin center → **Identity → Applications → App registrations → New registration**
2. Name: `Keycloak ACME lab`
3. Supported account types: **Accounts in this organizational directory only**
4. Redirect URI (Web): `http://localhost:8180/realms/acme/broker/entra/endpoint`
5. Register, then copy the **Application (client) ID** and **Directory (tenant) ID**.
6. **Certificates & secrets → New client secret** (6 months). Copy the **Value**, not the ID.
7. **Token configuration → Add optional claim → ID token**: `email`, `family_name`, `given_name`, `upn`.
8. **API permissions**: `openid`, `profile`, `email` (Microsoft Graph, delegated). Grant admin consent.

## 2. Add Entra ID as an identity provider in Keycloak

Admin console `http://localhost:8180/admin` → realm **acme** → **Identity providers → OpenID Connect v1.0**:

| Field | Value |
|---|---|
| Alias | `entra` (must match the redirect URI above) |
| Display name | `Microsoft` |
| Discovery endpoint | `https://login.microsoftonline.com/<TENANT_ID>/v2.0/.well-known/openid-configuration` |
| Client authentication | Client secret sent as post |
| Client ID / Secret | from step 1 |
| Default scopes | `openid profile email` |
| Trust email | On |
| Sync mode | Force (refresh name/email from Entra on every login) |

Then **Mappers → Add mapper**:
- `given_name` → `firstName` (Attribute importer)
- `family_name` → `lastName` (Attribute importer)
- Optional: claim `groups` → hardcoded/advanced role mapper, to turn an Entra group into a Keycloak role

## 3. Test it

1. Open `http://localhost:3180` → **Sign in with ACME SSO**
2. The Keycloak login page now shows a **Microsoft** button.
3. Sign in with a tenant user → you land back in the demo portal with claims from Entra ID.

To send users straight to Microsoft without the Keycloak page: realm **Authentication → browser-with-conditional-mfa → Identity Provider Redirector → ⚙ → Default identity provider = `entra`**.

## Hardening checklist (what I deliver to clients)

- [ ] Client secret stored in a vault and on a rotation calendar (or a certificate instead of a secret)
- [ ] Conditional Access in Entra applies MFA to the Keycloak app registration
- [ ] "First broker login" flow decides: link to existing LDAP user by email vs. create new
- [ ] Only the needed Graph permissions, admin consent recorded
- [ ] Keycloak behind HTTPS with a real hostname (never `start-dev` in production)
- [ ] Sign-in logs reviewed on both sides: Entra sign-in logs + Keycloak events

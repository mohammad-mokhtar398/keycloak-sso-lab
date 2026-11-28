# Keycloak SSO Lab: LDAP + Role-Based MFA + OpenID Connect

A complete single sign-on setup that runs on one laptop with one command. Users live in an **LDAP directory**, **Keycloak** handles every login, and a **web app** has no passwords of its own. IT admins must use a second factor; everyone else signs in with just a password. Optionally, users can sign in with their **Microsoft Entra ID** work account.

![Admin signed in with MFA](docs/screenshots/03-portal-admin-mfa.jpg)

## What this shows

| Capability | How it's done here |
|---|---|
| Central identity source | LDAP directory (lldap), Keycloak federation in **read-only** mode, periodic + on-demand sync |
| Groups → access | LDAP groups become Keycloak **realm roles** (`role-ldap-mapper`), sent to apps as a `roles` claim |
| Conditional MFA | Custom browser flow: OTP **only for the `it-admins` role**, enrollment forced on first login |
| Proof of MFA in the token | `amr` claim (`["pwd","otp"]`) so apps can make their own decisions |
| Secure app login | OIDC **Authorization Code + PKCE (S256)**, confidential client, ID token signature checked against JWKS, `state` + `nonce` |
| Single logout | RP-initiated logout ends the Keycloak session, not just the app's |
| Password policy and lockout | 10+ chars, upper/digit/special, brute-force protection after 5 failures |
| Microsoft 365 users | [Entra ID federation guide](docs/entra-id-federation.md): Keycloak brokers "Sign in with Microsoft" |
| Infrastructure as code | The whole realm is one JSON file (`keycloak/acme-realm.json`), imported on start |

## Architecture

```mermaid
flowchart LR
    U([User browser])
    subgraph Lab["docker compose"]
        APP["Demo Portal<br/>(Node, OIDC client)<br/>:3180"]
        KC["Keycloak 26<br/>realm: acme<br/>:8180"]
        LDAP[("LDAP directory<br/>dc=acme,dc=lab<br/>:17170 UI")]
    end
    ENTRA["Microsoft Entra ID<br/>(optional)"]

    U -- "1. open app" --> APP
    APP -- "2. redirect + PKCE" --> KC
    U -- "3. password (+ OTP if admin)" --> KC
    KC -- "verify password, read groups" --> LDAP
    KC -. "Sign in with Microsoft" .-> ENTRA
    KC -- "4. code" --> APP
    APP -- "5. code + secret + verifier → tokens<br/>(back channel)" --> KC
```

### Login sequence

```mermaid
sequenceDiagram
    participant B as Browser
    participant A as Demo Portal
    participant K as Keycloak
    participant L as LDAP
    B->>A: GET /login
    A->>B: 302 to Keycloak (state, nonce, code_challenge)
    B->>K: username + password
    K->>L: bind as user (password check), load groups
    alt user has it-admins role
        K->>B: ask for one-time code
        B->>K: OTP
    end
    K->>B: 302 to /callback?code=…
    B->>A: GET /callback
    A->>K: POST /token (code, client secret, code_verifier)
    K->>A: ID token + access token
    A->>A: verify signature (JWKS), iss, aud, exp, nonce
    A->>B: session cookie, show claims
```

## Run it

Needs Docker (Docker Desktop, Colima or OrbStack).

> **Security:** the lab binds every port to `127.0.0.1`, so it's reachable only from your own machine. The default passwords below are public demo values. To use your own, run `cp .env.example .env` and edit it before starting. See [SECURITY.md](SECURITY.md).

```bash
docker compose up -d
./seed.sh            # creates demo users/groups in LDAP and syncs them to Keycloak
```

| What | URL | Login |
|---|---|---|
| Demo portal | http://localhost:3180 | see users below |
| Keycloak admin console | http://localhost:8180/admin | `admin` / `LabAdmin#2026` |
| LDAP admin UI | http://localhost:17170 | `admin` / `LabAdmin#2026` |

Demo users (all from LDAP):

| User | Password | LDAP group → role | MFA |
|---|---|---|---|
| `alice` | `Alice#2026` | it-admins | **Required** (set up on first login with any authenticator app) |
| `bob` | `Bob#2026` | sales | No |
| `carol` | `Carol#2026` | finance | No (sees the finance-only section) |

Try it:
1. Sign in as **bob**: you land in the portal, role `sales`, no second factor.
2. **Sign out everywhere**, then sign in as **alice**: Keycloak asks you to scan a QR code. On the next login it asks for the 6-digit code, and the portal shows *Second factor used: Yes (OTP)*.
3. In the LDAP UI, add bob to the `finance` group, then run `./kc-sync.sh` (or wait for the 5-minute sync). Bob's next login shows the finance section.

Stop and clean up: `docker compose down` (everything is in-memory, so the next `up` starts fresh).

## Project layout

```
docker-compose.yml          3 services: lldap, keycloak, demo-app
keycloak/acme-realm.json    realm as code: client, roles, MFA flow, LDAP federation, mappers
ldap/users, ldap/groups     seed data for the directory
seed.sh / kc-sync.sh        load LDAP data, trigger Keycloak sync via Admin REST API
app/server.js               OIDC client in plain Node (no libraries, so every protocol step is visible)
docs/entra-id-federation.md add Microsoft Entra ID as an identity provider
```

## Lab vs. production

This lab trades security for convenience. In a real deployment:

- Run Keycloak with `start` (not `start-dev`), behind HTTPS, on a real hostname, with PostgreSQL
- Use LDAPS (636) or StartTLS to the directory, and a dedicated read-only bind account
- Keep secrets in a vault or `.env` that isn't committed, and rotate client secrets
- Store app sessions in Redis or a DB, not in memory
- Turn on Keycloak event logging and send it to your SIEM
- Use WebAuthn / passkeys as well as (or instead of) TOTP for admins

---

Built by **Mohamed Mokhtar**: Microsoft 365, Entra ID and Keycloak identity specialist.

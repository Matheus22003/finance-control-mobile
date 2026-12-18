# Finance Control Mobile

**English** | [Português (Brasil)](README.pt-BR.md)

[![Mobile CI](https://github.com/Matheus22003/finance-control-mobile/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Matheus22003/finance-control-mobile/actions/workflows/ci.yml)

A React Native and Expo app for managing personal finances and shared expenses. Track income, plan spending, follow goals and record who owes whom through a native interface built for touch.

This repository is the mobile client of Finance Control. Business operations use only the public **Backend for Frontend (BFF)** over HTTPS at `/api/v1`. Android is the initial distribution target, with internal APK `1.0.1` (`versionCode 6`) physically validated on 2026-12-18 at zero cost; iOS identifiers and platform code are configured, while signed iOS builds, APNs delivery and store releases remain pending or deferred.

## Implemented flows

The following flows are implemented in the client and call real BFF contracts:

- **Account:** registration, confirmation email resend, login, session restoration and logout. Email delivery depends on the backend and its provider.
- **Personal finance:** dashboard, income and expense creation/editing/deletion, and income ↔ expense conversion through a single BFF operation.
- **Planning:** monthly budgets, goals and contributions, recurring transactions and cash flow projections.
- **Reports:** period selection, overview and CSV export through native sharing when available.
- **Shared expenses:** friends, invitations, groups, custom participant shares and group member management with owner controls.
- **Debt tracking:** payment records, confirmation/rejection, simplified settlement suggestions and transfer recording. These are records of obligations and payments, not bank transfers initiated by the app.

Sources: [API clients](core/api), [screens and routes](app), [authentication](core/auth), and [screen revalidation](core/refresh/refresh-context.tsx). Implemented flows do not by themselves establish validation on every platform or future deployment; the current device validation scope is detailed below.

## Screenshots

Real Android captures taken on a physical Galaxy M30 running the Portuguese mobile UI with fictional demonstration data and no personal or production information.

<p>
  <img src="docs/screenshots/login.png" alt="Login screen with empty credentials form" width="210" />
  <img src="docs/screenshots/dashboard.png" alt="Dashboard screen showing available balance and quick actions" width="210" />
  <img src="docs/screenshots/finance.png" alt="Planning screen with monthly expenses summary and transactions" width="210" />
  <img src="docs/screenshots/debts.png" alt="Debts screen with owed and receivable balances and open debts" width="210" />
</p>

## Architecture

```mermaid
flowchart LR
    Mobile[React Native / Expo Mobile] -->|HTTPS /api/v1| BFF[Public BFF]
    Web[Angular Web] -->|HTTPS /api/v1| BFF
    BFF --> Finance[Finance Service]
    BFF --> Debt[Debt Service]
```

The BFF owns the public API boundary and coordinates the domain services. The mobile app does not call Finance Service, Debt Service or databases directly. In the current zero-cost production topology (verified on 2026-12-18), the BFF and domain services run on ZimaOS backed by three local PostgreSQL 17 databases, Neon is kept intact as a standby backup only, and the Angular Web client is hosted on Vercel.

Screen data is kept current through REST revalidation and push hints rather than a persistent SignalR connection. The mobile client intentionally does not maintain a SignalR client (unlike Angular Web) to avoid keeping background Long Polling connections open on mobile devices. Instead, [core/refresh/refresh-context.tsx](core/refresh/refresh-context.tsx) automatically refetches canonical BFF data across authenticated screens on focus, when returning from background (`AppState`, coalesced over `300 ms`), and when an Expo Push notification arrives or is opened. Push notifications are only a hint to reread canonical BFF state, not a financial record or proof that an operation completed.

## Stack and design decisions

Versions below match [package.json](package.json) and [package-lock.json](package-lock.json). Install from the lockfile to reproduce the dependency set.

| Area                | Choice                                                            |
| ------------------- | ----------------------------------------------------------------- |
| Runtime             | Expo SDK `58` (`~58.1.0`), React Native `0.88.1`, React `19.3.0`  |
| Navigation          | Expo Router `~58.0.33`, file-based routes                         |
| Language and tests  | TypeScript `~6.0.3` with strict checking, Vitest `4.1.12`         |
| Session persistence | `expo-secure-store` and a random installation UUID                |
| Native integrations | Expo Notifications, FileSystem and Sharing                        |
| Presentation        | Shared palette/radii, Inter fonts and a custom JavaScript tab bar |

- **Native client, independent UI:** React Native provides a touch-oriented client alongside Angular Web. Domain contracts are shared through the BFF; the two clients maintain their own UI code.
- **Expo and Router:** native integrations and file-based navigation reduce platform setup in the application code. Native modules, credentials and builds still require platform-specific configuration.
- **One business API:** the BFF centralizes authentication and service coordination. The client therefore depends on BFF availability and reachable networking; no offline financial editing or durable synchronization queue is promised.
- **Secure session storage:** only the refresh credential persists. Access tokens stay in memory, trading an additional refresh request for avoiding long-lived access-token persistence.
- **Automatic revalidation without SignalR:** `RefreshProvider` and `useScreenRefresh` (PR #31) automatically reread canonical BFF state on screen focus, foreground return and push hints. Omitting a SignalR client keeps the mobile runtime simpler and avoids background Long Polling overhead.
- **Push as a hint:** optional notification setup does not block authenticated startup. Screens fetch current state rather than treating notification payloads as authoritative.

The [original architecture decision](docs/architecture/mobile-architecture.md) (in Portuguese) explains the initial direction and contains historical future-tense milestones; the current implementation is described above. The [design brief](docs/design/stitch-prompt.md) (in Portuguese) is a visual reference, including ideas that are not an inventory of delivered features.

## Session and notifications

- Login, refresh and logout use `POST /api/v1/auth/mobile/login`, `/refresh` and `/logout`, respectively, under the same `/api/v1/auth/mobile` prefix.
- The access token stays in memory. The refresh token and a random installation ID are stored using `expo-secure-store`, with platform-protected storage. Tokens are not persisted in browser storage or AsyncStorage.
- Refresh responses replace the stored refresh credential, and concurrent in-process refreshes are deduplicated. Logout attempts to unregister the push device and revoke the remote session, then clears the local credential even if the network fails. Local cleanup does not prove remote revocation while offline.
- On a physical device, after authentication, the app checks notification permission and requests it when allowed. Token acquisition and registration can fail without preventing normal app use.
- Device registration uses `POST /api/v1/notifications/mobile-devices`; removal uses `DELETE /api/v1/notifications/mobile-devices/{installationId}/{platform}`.
- Opening a notification maps canonical BFF routes (including normalizing `/dashboard`, `/finance`, `/social` and `/people` to Expo Router paths) and triggers a BFF revalidation hint via [core/notifications/push-registration.tsx](core/notifications/push-registration.tsx) and [core/refresh/refresh-context.tsx](core/refresh/refresh-context.tsx). Handled response identifiers are deduplicated in memory and cleared via `clearLastNotificationResponseAsync` so logout/login or re-registration in the same process does not replay stale notification routes. End-to-end push delivery requires a configured native build, permission, provider credentials, backend and a physical device.

Sources: [session provider](core/auth/auth-context.tsx), [secure persistence](core/auth/secure-session.ts), [screen revalidation](core/refresh/refresh-context.tsx), [push initialization](core/notifications/push.ts), [push registration](core/notifications/push-registration.tsx), [device API](core/api/mobile-device-api.ts).

## Run locally

### Prerequisites

- Git, Node.js and npm. The [CI workflow](.github/workflows/ci.yml) uses Node `26.4.0`; use that version to match CI.
- A running BFF exposing the mobile authentication and business contracts. See [Infra](https://github.com/Matheus22003/finance-control-infra) for the integrated backend environment.
- An Android device/emulator with a compatible client. Android SDK tooling is needed for emulator/native workflows. The iOS simulator requires macOS and Xcode.
- A client compatible with the installed Expo SDK and native modules. Expo Go is not a substitute for validating remote push or the distributable app.

```bash
git clone https://github.com/Matheus22003/finance-control-mobile.git
cd finance-control-mobile
npm ci --include=dev --no-audit --no-fund
npm run typecheck
npm test
```

Choose the BFF base URL before starting the development server. The following placeholder must be replaced by your reachable BFF origin, without appending `/api/v1`:

```bash
EXPO_PUBLIC_API_URL=https://your-bff.example npm run android
```

PowerShell equivalent:

```powershell
$env:EXPO_PUBLIC_API_URL = 'https://your-bff.example'
npm run android
```

`npm run android` runs `expo start --android`: it starts Metro, the JavaScript development server, and attempts to open the client. It does not build or install an APK. `npm start` starts Expo without selecting a platform; `npm run ios` targets an available iOS client/simulator.

The default origin is defined in [core/api/config.ts](core/api/config.ts). Use your own environment for development. The configuration requires HTTPS outside loopback development and rejects credentials, query parameters and fragments in the base URL. On a physical device, `localhost` refers to that device, not the development computer; use a reachable HTTPS origin or an explicitly configured local connection.

`EXPO_PUBLIC_*` values are included in the app bundle. Keep secrets and backend/provider credentials out of them. An authenticated development client operates on the BFF's real data; use an isolated test environment for mutations.

## Tests and continuous integration

Run the same validation stages as CI:

```bash
npm run typecheck
npm test
npx expo export --platform android --output-dir dist
```

- **Type checking:** `tsc --noEmit`, including test files.
- **Unit tests:** Vitest over `core/**/*.test.ts` and `core/**/*.test.tsx`, covering API/session behavior, parsing, validation, reports, automatic screen revalidation, push registration and notification routing. Mocked responses do not establish live integration behavior.
- **Android export:** Metro produces the JavaScript/assets bundle in `dist`. It does not produce an APK/AAB or install the application.

[Mobile CI](.github/workflows/ci.yml) runs these stages on pushes and pull requests targeting `main` and `develop`, and supports manual execution. The workflow contains no EAS build, store submission or deployment step. Its badge describes the selected branch, not the state of a specific installed build.

## Builds, platforms and distribution

[app.json](app.json) declares app version `1.0.1`, Android package and iOS bundle identifier `com.matheus22003.financecontrol`, and EAS project `@dijounas/finance-control-mobile`.

| Artifact or environment                    | Validated or established scope                                                                                                                                                                                                    | Pending or deferred scope                                                                                      |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Android export in CI                       | JavaScript and assets can be bundled into `dist`                                                                                                                                                                                  | Native compilation, installation and device interaction (validated separately on the internal Android APK)     |
| Development client                         | Loads a compatible JavaScript bundle from Metro during local development                                                                                                                                                          | Standalone startup without Metro and release packaging behavior                                                |
| EAS `preview` profile (internal Android APK) | Zero-cost internal Android APK `1.0.1` (`versionCode 6`, built from `main` / PR #31) physically validated on 2026-12-18: authenticated flows, automatic screen refresh, clean baseline cleanup and forced expired-token rotation in the same process | Revalidation on future releases, broader Android device matrix and public store distribution                   |
| EAS `production` profile                   | Configured for store distribution; Android format is AAB (`app-bundle`)                                                                                                                                                           | Production store signing, Google Play requirements, review and publication (deferred)                          |
| iOS configuration                          | Bundle identifier and iOS platform code exist                                                                                                                                                                                     | Signed iOS build, device/simulator validation and APNs delivery (pending)                                      |
| Push implementation (Expo Push)            | Permission, device registration, routing and replay protection exist; real Android delivery via BFF and Expo Push physically validated on 2026-12-18 on APK `1.0.1` (`versionCode 6`) for `/finance` and `/debts` without replay after logout/login in the same process (P2) and after token rotation | iOS/APNs physical delivery and regression validation after future backend or push-provider changes             |

The profiles are defined in [eas.json](eas.json), with remote app-version management and automatic build-number increments. EAS CLI must meet the configured `>= 27.7.2` requirement; cloud builds require the appropriate account and signing setup. Check service quotas and costs before starting a cloud build.

Distribution remains private at zero cost; Google Play publication is deferred and no public mobile download or store release is asserted here. A bundle export, an APK build, a physical device validation and end-to-end push delivery remain separate checks: current physical evidence covers internal Android APK `1.0.1` (`versionCode 6`), while iOS/APNs and store distribution remain pending or deferred.

## Finance Control repositories

| Repository                                                                         | Responsibility                                    |
| ---------------------------------------------------------------------------------- | ------------------------------------------------- |
| [Mobile](https://github.com/Matheus22003/finance-control-mobile)                   | This native client                                |
| [Frontend](https://github.com/Matheus22003/finance-control-frontend)               | Angular Web client                                |
| [BFF](https://github.com/Matheus22003/finance-control-bff)                         | Public API, authentication and coordination       |
| [Finance Service](https://github.com/Matheus22003/finance-control-finance-service) | Personal finance domain                           |
| [Debt Service](https://github.com/Matheus22003/finance-control-debt-service)       | Shared expenses and debt domain                   |
| [Infra](https://github.com/Matheus22003/finance-control-infra)                     | Integrated environment and deployment runbooks    |
| [Docs](https://github.com/Matheus22003/finance-control-docs)                       | Architecture, contracts and project documentation |

## License

See [LICENSE](LICENSE) for the MIT license and existing attribution.

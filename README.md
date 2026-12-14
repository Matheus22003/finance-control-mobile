# Finance Control Mobile

[![Mobile CI](https://github.com/Matheus22003/finance-control-mobile/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Matheus22003/finance-control-mobile/actions/workflows/ci.yml)

**English** | [Português (Brasil)](README.pt-BR.md)

A React Native and Expo app for managing personal finances and shared expenses. Track income, plan spending, follow goals and record who owes whom through a native interface built for touch.

This repository is the mobile client of Finance Control. Business operations use only the public **Backend for Frontend (BFF)** over HTTPS at `/api/v1`. Android is the initial distribution target; iOS identifiers and platform code are configured, while builds and device validation need their own evidence.

## Implemented flows

The following flows are implemented in the client and call real BFF contracts:

- **Account:** registration, confirmation email resend, login, session restoration and logout. Email delivery depends on the backend and its provider.
- **Personal finance:** dashboard, income and expense creation/editing/deletion, and income ↔ expense conversion through a single BFF operation.
- **Planning:** monthly budgets, goals and contributions, recurring transactions and cash flow projections.
- **Reports:** period selection, overview and CSV export through native sharing when available.
- **Shared expenses:** friends, invitations, groups, custom participant shares and group member management with owner controls.
- **Debt tracking:** payment records, confirmation/rejection, simplified settlement suggestions and transfer recording. These are records of obligations and payments, not bank transfers initiated by the app.

Sources: [API clients](core/api), [screens and routes](app), and [authentication](core/auth). Implemented flows do not by themselves establish successful execution on every platform or deployment.

## Architecture

```mermaid
flowchart LR
    Mobile[React Native / Expo Mobile] -->|HTTPS /api/v1| BFF[Public BFF]
    Web[Angular Web] -->|HTTPS /api/v1| BFF
    BFF --> Finance[Finance Service]
    BFF --> Debt[Debt Service]
```

The BFF owns the public API boundary and coordinates the domain services. The mobile app does not call Finance Service, Debt Service or databases directly. This diagram describes the application boundary without tying it to a database hosting provider.

Push notifications are a separate delivery mechanism: the Expo SDK obtains a device push token, and the app registers it with the BFF. A notification is a hint to reread canonical BFF data, not a financial record or proof that an operation completed.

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
- **Push as a hint:** optional notification setup does not block authenticated startup. Screens fetch current state rather than treating notification payloads as authoritative.

The [original architecture decision](docs/architecture/mobile-architecture.md) explains the initial direction. It contains historical future-tense milestones; the current implementation is described above. The [design brief](docs/design/stitch-prompt.md) is a design reference, including ideas that are not an inventory of delivered features.

## Session and notifications

- Login, refresh and logout use `POST /api/v1/auth/mobile/login`, `/refresh` and `/logout`, respectively, under the same `/api/v1/auth/mobile` prefix.
- The access token stays in memory. The refresh token and a random installation ID are stored using `expo-secure-store`, with platform-protected storage. Tokens are not persisted in browser storage or AsyncStorage.
- Refresh responses replace the stored refresh credential. Logout attempts to unregister the push device and revoke the remote session, then clears the local credential even if the network fails. Local cleanup does not prove remote revocation while offline.
- On a physical device, after authentication, the app checks notification permission and requests it when allowed. Token acquisition and registration can fail without preventing normal app use.
- Device registration uses `POST /api/v1/notifications/mobile-devices`; removal uses `DELETE /api/v1/notifications/mobile-devices/{installationId}/{platform}`.
- A notification may navigate to an internal route and trigger a BFF reread. End-to-end push delivery requires a correctly configured native build, permission, provider credentials, backend and a physical device.

Sources: [session provider](core/auth/auth-context.tsx), [secure persistence](core/auth/secure-session.ts), [push initialization](core/notifications/push.ts), [device API](core/api/mobile-device-api.ts).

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
- **Unit tests:** Vitest over `core/**/*.test.ts`, including API/session behavior, parsing, validation, reports and notification routing. Mocked responses do not establish live integration behavior.
- **Android export:** Metro produces the JavaScript/assets bundle in `dist`. It does not produce an APK/AAB or install the application.

[Mobile CI](.github/workflows/ci.yml) runs these stages on pushes and pull requests targeting `main` and `develop`, and supports manual execution. The workflow contains no EAS build, store submission or deployment step. Its badge describes the selected branch, not the state of a specific installed build.

## Builds, platforms and distribution

[app.json](app.json) declares app version `1.0.1`, Android package and iOS bundle identifier `com.matheus22003.financecontrol`, and EAS project `@dijounas/finance-control-mobile`.

| Artifact or environment  | What it establishes                                      | What still needs validation                                             |
| ------------------------ | -------------------------------------------------------- | ----------------------------------------------------------------------- |
| Android export in CI     | JavaScript and assets can be bundled                     | Native compilation, installation and device interaction                 |
| Development client       | Can load a compatible bundle from Metro                  | Standalone startup without Metro and release behavior                   |
| EAS `preview` profile    | Configured for internal Android APK distribution         | Successful build, installation and authenticated smoke on that artifact |
| EAS `production` profile | Configured for store distribution; Android format is AAB | Signing, store requirements, review and publication                     |
| iOS configuration        | Bundle identifier and platform code exist                | Signed iOS build, device/simulator smoke and APNs delivery              |
| Push implementation      | Permission, device registration and routing code exist   | Real delivery through the complete provider/BFF/device path             |

The profiles are defined in [eas.json](eas.json), with remote app-version management and automatic build-number increments. EAS CLI must meet the configured `>= 27.7.2` requirement; cloud builds require the appropriate account and signing setup. Check service quotas and costs before starting a cloud build.

Distribution is private; Google Play publication is deferred. No public mobile download or store release is asserted here. A successful bundle export, an APK build, a device smoke test and end-to-end push delivery are separate results. Record the artifact/version and environment when validating them; iOS and Android require separate validation.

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

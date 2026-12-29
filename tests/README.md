# Native iOS test coverage

Run `npm test` with Node 20+, Git, and Bash. The suite needs no npm dependencies,
GitHub credentials, or local iOS tools. Git Bash is detected automatically on
Windows; its tar, file, unzip, and checksum utilities are used for workflow tests.
Set `NATIVE_SIM_TEST_BASH` to override the Bash executable.

## Test files

| File | What it does |
| --- | --- |
| `native-ios.test.js` | Checks the main project-discovery and initialization cases: both Xcode container types and directory layouts, workspace priority, invalid/ambiguous projects, monorepos, Expo/RN requirements, native Debug options, template upgrades, repeat initialization, custom workflow preservation, `--force`, and ignore rules. CLI errors must occur before Git/GitHub work. |
| `native-ios-project.test.js` | Checks edge cases in discovery, path selection, and parsing: unrelated malformed JavaScript manifests, incomplete containers, invalid file/directory shapes, directory links inside/outside the repo, normalized and invalid paths, missing option values, native Metro rejection, and telemetry filtering. |
| `native-ios-cli.test.js` | Runs the real CLI against temporary Git repositories and a fake GitHub executable. Checks source/workflow pushes, dispatch inputs, session persistence, Debug/monorepo/scheme options, cache/export/agent flags, archive downloads, public repo creation, private repo messages, prebuilt dispatch, authentication, feature branches, retries, registration rescans, queue/stream/artifact timeouts and failures, and doctor output. |
| `native-ios-workflow.test.js` | Executes the generated Bash scripts with mocked Xcode/simulator commands. Checks container/scheme selection, names with spaces, build arguments, framework-specific pod/prebuild routing, build failures, source/resource/package/toolchain fingerprints, cached installation, and direct workflow option validation. |
| `native-ios-workflow-cases.test.js` | Evaluates the actual step conditions across modes and cache states. Checks disabled JS setup, cache restore/save and export routing, stale bundle replacement, missing build products, archive round trips and executable permissions, export/plist/install/launch errors, Expo/RN rebundling, failed cache-input commands, source removal, and ignored build outputs. |
| `native-ios-prebuilt.test.js` | Extracts real tar/ZIP fixtures while mocking download and simulator tools. Checks URL/release routing, names with spaces, missing sources, failed downloads, corrupt/unsupported archives, missing apps/plists, device builds, and bundle-ID/install/launch failures. |
| `ssh-ipa.test.js` | Focused regressions for SSH/IPA dispatch, IPA-only aliases and simulator skipping, unsupported flag combinations, SSH rebuild/relaunch, unsigned arm64 Release packaging and failed builds, and authenticated IPA downloads through the real local auth gate. |
| `preview-startup.test.js` | Checks the bidah fork, omission of the unsupported public-host flag, MJPEG arguments, CLI load failures, and immediate reporting when the preview process exits. |
| `ios-smoke.js` | Runs only in GitHub Actions on macOS. Uses real Xcode and Simulator to build, launch, screenshot, export, uninstall, and reinstall a native app. Tests the linked Swift package and bundled resource. The SwiftUI Release case also starts real serve-sim and the auth gate, checks authorization, and reads a complete JPEG frame. |

## Helpers and fixtures

| File/directory | Purpose |
| --- | --- |
| `helpers.js` | Creates temporary directories and fixture files, then removes them after each test. |
| `cli-helpers.js` | Creates isolated Git remotes, executable mocks, and CLI subprocess environments. It performs no network pushes. |
| `support/mock-gh.cjs` | Answers expected GitHub and agent version commands locally. Unexpected calls fail instead of reaching a real service. |
| `support/fast-clock.cjs` | Advances test subprocess deadlines so timeout/retry tests finish without waiting minutes. |
| `workflow-helpers.js` | Reads scripts and conditions from the shipped workflow, substitutes fixture inputs, and finds Bash. |
| `archive-helpers.js` | Writes small ZIP fixtures without installing a ZIP package. |
| `fixtures/native-ios/` | A checked-in Xcode app with a shared scheme, SwiftUI and UIKit entry points, a text resource, and a local Swift package. |
| `fixtures/SmokeApp.xcworkspace/` | Wraps the fixture project for workspace-selection smoke cases. |

## Real macOS CI matrix

| Case | UI | Configuration | Container | Location |
| --- | --- | --- | --- | --- |
| `swiftui-release` | SwiftUI | Release | Project | App root |
| `swiftui-debug` | SwiftUI | Debug | Workspace | `ios/` |
| `uikit-release` | UIKit | Release | Project | `ios/` |
| `uikit-debug` | UIKit | Debug | Workspace | App root |

These jobs call `npm run test:ios` with `RUN_NATIVE_SIM_SMOKE=1`,
`NATIVE_SIM_SMOKE_CASE`, and `NATIVE_SIM_SMOKE_OUTPUT` set by CI. The smoke script
refuses execution outside GitHub Actions on macOS. Evidence artifacts contain
logs, screenshots, and the exported app, without DerivedData.

## Scope of the evidence

Passing local tests verifies CLI behavior and the workflow scripts with mock
external tools. Only a passing macOS smoke job verifies actual compilation,
package linking, Simulator behavior, and capture. A smoke workflow added to the
checkout has not run until GitHub executes it.

The macOS smoke cases also execute the interactive rebuild helper; SwiftUI
Release builds and inspects a real unsigned device IPA. A live Upterm SSH
connection is not opened by the test jobs.

Public Cloudflare tunnel connectivity, real GitHub API availability/permissions,
GitHub cache storage, physical iOS devices/signing, custom CocoaPods installation,
and live agent-device interactions require separate service/device integration
checks. They are not represented as passing by these tests.

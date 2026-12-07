# ENTROPY release readiness

## Play and install

**Published development build** · [Install the Android APK](https://github.com/mikumikudayoo/game/releases/download/v0.1.0-preview.3/ENTROPY-development.apk) · [Download the web/PWA build](https://github.com/mikumikudayoo/game/releases/download/v0.1.0-preview.3/ENTROPY-web.zip) · [Eight videos and all release assets](https://github.com/mikumikudayoo/game/releases/tag/v0.1.0-preview.3)

The complete release gate passed on December 7, 2026. GitHub published 12 assets from commit `a27243751314edacd8cc2951ec796896cb5ebf50`. Independent verification matched all eight public video digests to the decoded local captures and all 56 recording evidence files to the contents of the public archive. The evidence ZIP also contains the Android instrumentation and installed checksum, 1,000 campaign and 460 dated outcomes, and the paced finale touch replay. [Checksums](https://github.com/mikumikudayoo/game/releases/download/v0.1.0-preview.3/SHA256SUMS.txt) · [Evidence archive](https://github.com/mikumikudayoo/game/releases/download/v0.1.0-preview.3/ENTROPY-screenshots-and-replays.zip)

The development APK supports Android 8.0 and later. The web ZIP contains the browser game, service worker, icons and installation manifest. Serve the extracted files over HTTPS. In Safari, choose **Share → Add to Home Screen**. Single-player needs one complete web download or an installed APK. Private multiplayer rooms need a reachable ENTROPY server. [Android installation](ANDROID-BUILD.md) · [Server deployment](MULTIPLAYER.md)

The first release candidate was tagged `v0.1.0-preview.1` at `5d6c22bf2bde2071b06e870307b405da4ba0e7c5`. Its emulator passed the offline shift, but Gradle rebuilt the app during the test. The APK checksum check stopped publication. The subsequent release pipeline installs and verifies the preserved package on the emulator. [Exact-tag verification](https://github.com/mikumikudayoo/game/actions/runs/47866740065)

The release candidate `v0.1.0-preview.2` uses commit `11962acfb4e5ec05f718a5b2ac7be59c0f903648`. The client, game engine and scenarios are byte-identical to preview.1. The Android 15 device completed the offline shift in 21.052 seconds. Pulling the installed APK back from the emulator produced exactly the uploaded 5,804,659 bytes, SHA-256 `8a428447ae85472768dad5706bad3f9fbb3372ef3648a7c61eed183397dcdd00`. During multiplayer qualification, a fresh spectator sometimes lost the room code as its connection opened and the lobby replaced the focused input. Stress testing reproduced this defect on the release candidate. Publication was held for the lobby fix. A separate local build preserves the original development signing key for in-place updates. [Device and release pipeline](https://github.com/mikumikudayoo/game/actions/runs/47868480137)

In `v0.1.0-preview.3`, commit `a27243751314edacd8cc2951ec796896cb5ebf50`, the room code and other lobby inputs stay mounted across connection, validation and matchmaking updates. All 24 fresh Chromium spectators in a concurrent join test received the running room’s snapshot. A Chromium host and WebKit guest also recovered from disconnection at tick 115 and completed the cooperative shift with 10,676 points. [Exact-tag workflow](https://github.com/mikumikudayoo/game/actions/runs/47872008008)

The browser archive contains 496,979 bytes with SHA-256 `cc59ed8ff3f40146b32cba54b2f56b21fa2e28b761700dda67eba048ca580f93`. Its unpacked contents match the personal browser preview and all ten corresponding bundled Android files.

The preview.3 Android package is `app.entropy.game`, version 1.0 (1), minimum API 26 and target API 37. The offline instrumentation test passed in 24.968 seconds. The emulator’s installed file and the APK distributed by the workflow both contain 5,805,271 bytes with SHA-256 `a972cce2649031cda77d730d7b019780cb35260fad297e7ca34733b44446b53c`.

## Campaign

All 1,000 shipped shifts passed the structural, introduction-order and quiet-run checks. The expert won 1,000, the casual controller won 915 and idle won zero. The validator ran all three controllers to a terminal result for each level. Ten JSONL artifacts retain every outcome and failure reason. The qualified expert uptime now supplies each level's star par. [Campaign qualification](https://github.com/mikumikudayoo/game/actions/runs/47863285231) · [Exact release qualification](https://github.com/mikumikudayoo/game/actions/runs/47872008008)

The first full pass during the takeover produced 968 accepted shifts, 11 idle wins and 21 expert losses. After targeted changes, the second pass produced 1,000 expert wins and four idle wins. In four grid scenarios, automatic transfer kept services online while the primary grid stayed broken. The objectives now require the operator to restore the primary supply. Earlier shifts introduce each system through recoverable faults and short, optional component help. [First run](https://github.com/mikumikudayoo/game/actions/runs/47857627289) · [Second run](https://github.com/mikumikudayoo/game/actions/runs/47860778728) · [Onboarding](ONBOARDING.md)

The original finale omitted control-network links to its SCADA equipment. The repaired scenario retains its hospital protection and availability targets. A 49-command winning replay maintained 97.16% uptime and recovered grid service at 245.7 seconds. Every command was at least 1.25 simulation seconds apart. Chromium accepted the sequence through 47 radial-menu taps and two inspector taps. The simulation, browser and independent replay ended on tick 6,001 with hash 1192070749. Automation positioned the camera and advanced idle time. [Reproduce the finale](CAMPAIGN-QUALIFICATION.md)

Save keys follow stable campaign and level IDs. Layout seeds retain generator version 2. Scenario content has a separate version and replay fingerprint. Tests append chapter 13, generate level 1001, migrate a save and play an imported data-only pack offline. [Authoring and expansion](CAMPAIGNS.md)

The tuned archive covers 400 daily challenges, December 7, 2026 through January 10, 2028, and 60 weekly challenges, 2026-W50 through 2028-W04. The tagged definitions produced 460 expert wins and zero idle wins. Casual won 393 of 400 daily challenges and 59 of 60 weekly challenges. All 460 passed quiet health, compatibility and introduction-order checks. A seed supplies replayable challenges outside that window. There is no attendance streak.

## Client and multiplayer

| Area | Verified behavior |
| --- | --- |
| Android | Built the APK, inspected package app.entropy.game and launcher MainActivity, verified its v2 signature, and started a campaign shift with Wi-Fi and mobile data disabled on an Android 15 x86-64 emulator. Minimum API 26, target API 37. [Tagged device run](https://github.com/mikumikudayoo/game/actions/runs/47872008008) |
| Browser and PWA | Real Chromium accepted the installation manifest and icons. Chromium and WebKit both loaded the cached game and repaired an incident after network access to the game was removed. |
| Touch and accessibility | Tested at 844×390 with actual pointer input. A first-shift recovery, optional component help, zoom, gallery purchase, equipped skin rendering and replay playback have browser coverage. Reduced motion keeps selection, status and ping feedback visible. |
| Rewards | Ranked shifts preserve personal bests, achievements and replay data. Earned Recovery Capsules show the 62/27/9/2 percent rarity odds and protect against repeats within each rarity. New stars and completed rarity pools award shards that buy cosmetics directly. The mobile test verifies an earned finish changes the game board. |
| Simulation | Stale, Unmonitored, ColdStart, StorageFull, NoControl and Brownout have simulated causes, diagnostic text and recovery tests. All 32 built-in modifiers have behavior coverage. The tag’s full 60-second benchmark measured 1,876 ticks/s on level 1000, 93.8 times the required 20 Hz, using the median of three runs. Snapshot, restore and hash took 2.021 ms, 8.264 ms and 0.052 ms respectively. |
| Shared rooms | Desktop Chromium and mobile WebKit played the same authoritative shift, recovered a dropped connection and reached a shared result. Concurrent repairs sent one crew. Also exercised a live spectator, mobile pings, invitation reuse, ready checks and verified races. The server suite covers the eighth seat and rejects a ninth player. [Hosting and tests](MULTIPLAYER.md) |
| Recordings | Eight real 844×390 H.264 videos, each at normal simulation speed. The expert won all seven standard shifts. The six-modifier finale lost at 272.9 seconds. The final tag produced 40 screenshots and 30,793 video frames over 25m39.65s. Independent verification decoded every video and reproduced all eight terminal scores and hashes. The optional combined gallery ZIP is 159,103,635 bytes, SHA-256 `4693cdc4fcb1d30ddc645ae6054ea0577a055d46065dd11f663dc722cf99471c`. [Outcomes and recording script](SPECTATOR.md) |

A clean archive of the tag passed frozen dependency installation, TypeScript and all 136 tests across 21 files. The local preview.3 run executed 6,674 assertions. All ten core Chromium end-to-end steps passed, including an offline repair and spectator isolation. Chromium reported zero installation errors and decoded the declared icon sizes. The web build precaches nine resources totaling 1,051 KiB. All ten files in the public web ZIP, including its generated service worker, match the APK's bundled client byte for byte.

In additional real-client checks using a save fixture with the prerequisite lessons completed, an idle seeded Endless run survived 16 hazard waves before losing trust at 356.55 seconds. Its 7,131-tick replay matched hash 2008497919. In Sandbox an operator damaged and repaired an exchange and left with scores and rewards unchanged. Custom seed `E1-G2_TEST26` won with 10,969 points after two crew dispatches. Its archived 1,101-tick replay matched hash 3947755337 after reload.

## Takeover and delivery checklist

- [x] Verify the head of Claude's branch as `173a3150ec1e0c7c4bd8a6a8d72a454650d4dca3` and branch independently to `codex/entropy-release`.
- [x] Freeze-install and build the baseline. All 80 original tests passed with 4,528 assertions. Eight browser steps passed, including an offline repair. [Baseline workflow](https://github.com/mikumikudayoo/game/actions/runs/47835543544)
- [x] Deliver the first development APK. The baseline APK was 5,279,543 bytes with SHA-256 `86d87c3ed877b7921682925b72b1c69cab1b3c2a7412429d429f13d346c4f6be`. A subsequent build installed and ran offline on the hosted emulator. [Device test](https://github.com/mikumikudayoo/game/actions/runs/47859901689)
- [x] Qualify all campaign levels, serialized finale input, new mechanics, campaign expansion, replay and offline pack import.
- [x] Verify cosmetics, multiplayer, spectator isolation and all eight recordings.
- [x] Confirm the tagged Android and web builds, 1,460 qualified shifts, CI and 12 public release assets. [Final workflow](https://github.com/mikumikudayoo/game/actions/runs/47872008008)

Physical Android devices and iPhones were unavailable for this verification. Physical touch comfort, a manual Safari Home Screen installation and enjoyment over extended play need human playtests. The server was exercised locally with independent clients. Public multiplayer hosting is an operator deployment step.

[Reproduction commands and CI](DEVELOPING.md)

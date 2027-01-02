# Local setup and verification

## Use the packaged native apps

Install the desktop/server package and Android APK from the same release. The desktop package is self-contained and stores saved state under `%LOCALAPPDATA%/PocketAgent`, outside the release directory. Close the prior desktop before starting an upgrade so its provider process and listener are released.

## Desktop setup and permissions

Choose a default working folder in Settings. New conversations can select another existing local folder. Leave the Codex executable override empty to use the installed provider discovery order, or enter an explicit native executable path. The resolver prefers the newest stable VS Code Codex extension before a native CLI on `PATH`, so use the override when the CLI is the current installation you intend to run. Provider credentials remain on the desktop and are never packaged.

Settings includes **Codex Platform API key**. Paste a replacement while the server is stopped, choose the environment-variable name used by the provider (normally `OPENAI_API_KEY`), and select **Save API key**. PocketAgent stores the value in Windows Credential Manager and injects it only when launching the selected Codex executable. It is never saved in `desktop.json`, logged, copied, or included in relay/mobile data. **Remove saved key** disables the PocketAgent override and returns to the inherited environment or Codex-managed sign-in store. After changing the key, start the server and use **Check Codex connection** followed by **Test inference access**.

The connection check identifies the running executable, authentication mode, credential source, configured provider/model and model catalog without running inference. **Test inference access** performs one real provider request and may consume usage; it is the only check that proves the key's project can use the selected model. If it reports that the project tied to the API key is unauthorized, grant the project model access or replace the key with one from the intended project, restart Codex and run the test again. PocketAgent cannot change OpenAI project permissions. Usage limits may be shown as unavailable for Platform API-key authentication because the ChatGPT-only rate-limit method is not applicable; PocketAgent stops polling that method and offers a manual retry.

The **Update the VS Code Codex extension when PocketAgent starts** setting is off by default. When enabled, PocketAgent checks for an extension update before starting its local server so Codex can launch directly on the new executable. `CodexExtensionUpdateService` queries the VS Code Marketplace by extension name and product target, reads version and pre-release metadata, and selects a stable version for the host's Windows architecture. The **Check for Codex extension updates now** button performs the same install check manually regardless of the startup setting. Both update checks immediately show an animated progress bar and disable their check button. The Codex status shows the target version during installation. Empty or malformed Marketplace responses appear in Settings and `desktop.log`. Installation is deferred while a conversation is active, and explicit Codex executable overrides take precedence.

When opening Settings or finishing an extension check, PocketAgent compares the running Codex executable with the version available on disk. If a newer one is installed, Settings shows both versions and **Restart using updated Codex version**, including for extensions updated directly through VS Code. With startup auto-update enabled, PocketAgent also attempts this switch if the server is already running. The switch restarts the local server with its current configuration. It reserves the idle server before stopping so new conversation turns can retry once the server returns. If work is active, the button becomes available after it finishes. The status confirms the replacement executable after Codex initializes.

Permission mode is desktop-owned: inherit Codex settings, ask for workspace-write/on-request approvals, or full access. Stop, save and restart before changing the mode. The provider model picker uses the live catalog and never silently substitutes a model.

## Direct internet (IP and port)

Only the selected HTTPS chat port needs forwarding. No public CA, port 80/443, Caddy change or cloud service is required.

1. Stop the server and open Settings > Set up direct internet.
2. Select the desktop LAN address and router public IPv4. Public-IP lookup is explicit and credential-free.
3. Confirm the selected listener port; PocketAgent uses this same port for the public address and creates a persistent local certificate identity.
4. Forward that TCP port to the desktop and approve the one-time Windows Firewall rule named `PocketAgent inbound TCP <port>`.
5. Start the server, open Devices and pair the phone. Test cellular reachability with Wi-Fi disabled.

CGNAT and double NAT require router/ISP changes. Local diagnostics verify listener, TLS identity and API behavior. Test outside reachability over cellular. If the desktop moves from Wi-Fi to Ethernet, check that the router forwards the port to the desktop’s current LAN address. Use [connection recovery](#update-a-saved-connection) when a client’s saved endpoint changes.

## Relay mode

Relay mode lets a locked-down desktop reach the relay node over an outbound WebSocket. Use a network address the remote desktop can reach for the relay node. For LAN use, configure HTTPS under **Settings > Advanced certificate settings > Set up Wi-Fi connection**. For internet use, follow the [direct internet](#direct-internet-ip-and-port) setup on the relay node and forward its HTTPS port. A loopback listener is useful when testing on one computer.

1. On the relay desktop, turn the server **OFF** and choose **Host relay node** under **Settings > Relay mode**. Save settings, then turn the server **ON**. The host panel shows the WebSocket address and warns when that address works only on the same computer.
2. Select **Copy client enrollment** and transfer the complete string privately to the desktop that runs Codex. It contains the host credential, encryption key, and the certificate pin for directly hosted HTTPS.
3. On the Codex desktop, turn the server **OFF** and choose **Connect to relay**. Paste the string and select **Save enrollment**. Turn the server **ON** and look for **Connected to relay**. Client mode uses a loopback listener and an outbound relay connection, so it starts without an inbound firewall prompt even if LAN or direct internet settings are saved. If it shows **Retrying**, check reachability to the node address and confirm the enrollment came from that node.
4. On the connected Codex desktop, open **Devices** to show the relay pairing QR. In Android PocketAgent, open **Add server**, scan the QR, and tap **Connect**. You can also copy and paste the full pairing string. Use desktop 0.3.19 or later on both desktops and Android 0.4.6 or later. The phone reaches the relay node's HTTPS address. The connected desktop remains responsible for device access and conversation permissions.
5. For custom .NET clients, the node still offers **Copy .NET client credentials** and the connected desktop offers **Copy device pairing ticket** in their respective advanced panels. Submit the ticket as `code`, with a `deviceName`, in a JSON `POST /api/devices/pair`. The ticket expires after ten minutes or one use. The returned token authorizes protected API operations.

**Off** is the default and hides both setup panels. Saving **Off** pauses relay use and retains saved credentials. To change or remove a client enrollment, stop the server and choose **Replace enrollment** or **Unenroll** in **Connect to relay**. Unenrolling removes the saved upstream credentials and leaves the client ready to enroll again. Each node provisions one reusable host/client enrollment.

### Update a saved connection

On Android, open **Settings**, find the server card, and tap **Update address**. Enter the new HTTPS address or scan the current PocketAgent pairing QR for that server. For a relay connection, enter the relay node’s address. PocketAgent uses the QR to read the address and check the connection identity. It verifies the saved credential at the new endpoint before saving. The existing pairing, selected conversation, and drafts carry over. If verification fails, the previous endpoint stays saved.

On a Windows desktop that connects to an upstream relay, turn its server **OFF**, then open **Settings > Relay mode > Connect to relay > Update relay address**. Enter the new address and choose **Verify and save**. PocketAgent checks TLS and authenticates to the relay with the saved enrollment. Turn the server back on after the address is saved. A connection that uses platform hostname trust can change its port while keeping the hostname. To change a hostname without a saved certificate pin, use a fresh pairing on Android or **Replace enrollment** on the Windows relay client.

**Unpair** on Android asks the desktop to revoke this phone’s access. If the request fails, **Forget on this phone** removes the saved connection locally. Open **Devices** on the desktop to revoke access there.

If a pairing QR points to the public address and the phone reports a refused connection after a switch to Ethernet, check that the gateway’s existing TCP forward targets the Ethernet address. Test the public address from the phone with Wi-Fi off. If it works over cellular, use a local address on the LAN when the gateway cannot route connections back through its public address.

For PocketAgent 0.3.47, changing the listener address while keeping the same public address can leave the old LAN address in the HTTPS certificate. To refresh both addresses while keeping the pairing key, turn the server off. Run **Set up Wi-Fi connection** in **Advanced certificate settings** and select the Ethernet address. Then run **Set up direct internet**, select the same Ethernet address, and restore the public address and port before starting the server. On the home network, use **Update address** with the Ethernet HTTPS address to reach the desktop directly.

The server can also be configured through `PocketAgent__Relay__*` settings. A network relay uses `wss://`. Without a configured pin, the client uses platform certificate trust. Plain `ws://` is supported for loopback. Two focused checks cover desktop and transport behavior:

```powershell
dotnet run --project tests/PocketAgent.DesktopChecks -- --relay-setup
dotnet run --project tests/PocketAgent.RelayChecks
```

The desktop check starts the real relay node and outbound service over pinned WSS on separate loopback ports. It moves the node to a new port, verifies that the saved enrollment reconnects, and checks Settings at minimum and larger window sizes. The transport check exercises two sequential encrypted requests through the relay. Test reachability from the remote network after configuring a public endpoint.

To verify phone pairing on an isolated emulator, install the Android debug APK, set `POCKETAGENT_TEST_ANDROID` to the emulator serial, and run:

```powershell
dotnet run --project tests/PocketAgent.DesktopChecks -- --relay-setup --android-relay
```

The check uses ADB reverse, decodes the Windows-generated QR in the Android app, pairs through Add server, verifies an endpoint move through a second forwarded port, and checks failed address verification, offline removal, and online device revocation.

## Wi-Fi and device pairing

While stopped, choose a private interface under Wi-Fi setup and start the server. On Devices, generate a fresh QR or copy the complete pairing string. Android scans or pastes the payload; there is no second code. Each ticket is single-use and expires after ten minutes. Treat QR images and copied strings as temporary passwords. Revoke lost devices in Devices.

## Android servers and conversations

Android stores each server's origin, pin and bearer token in its encrypted vault. Servers keep separate tabs, drafts, usage and uncertain-delivery state. The selected conversation exposes Rename, Model/reasoning, Pin, Archive, Reset and archived-history actions. Reset confirms before creating a clean conversation with the same name, folder, model, reasoning, pin state and device access; the previous transcript is archived rather than deleted. Devices are paired globally; conversation access is granted separately by the desktop. Ungranted devices cannot see a conversation.

Messages preserve user, assistant and activity roles. Assistant and user message text is rendered as selectable Markdown on Android, including headings, emphasis, code, quotes, lists, tables, and safe HTTP(S) links; streamed assistant updates use the same renderer. Commands and provider activity remain collapsed. History is bounded and cursor-paginated; refreshing does not replay a prompt. Images are fetched through the authenticated conversation image endpoint.

## Desktop conversations

The Sessions page keeps external Codex work separate from PocketAgent by default. Turn on **Show external** to discover persisted Codex conversations started by the CLI, VS Code, another local app-server client, or a Codex/Dot subagent that shares this desktop's Codex home. External rows are marked and read-only: select **Make regular** to import one into PocketAgent, or **Archive** to move it to Codex's archived sessions. Selecting an external row refreshes its transcript from Codex, so turns added later in the same desktop session appear without restarting PocketAgent. External approvals and questions remain visible for observation but have no PocketAgent answer or interrupt controls. External discovery is throttled and cached independently from the normal one-second session refresh; if Codex history discovery is slow or unavailable, local PocketAgent conversations remain usable. **Make regular** rechecks Codex immediately and refuses an active thread until it is idle. Importing does not grant any paired device access; use **Edit conversation > Manage device access** if the conversation should appear on Android. The external discovery list is desktop-only and is never returned by the Android conversation API.

Drag one PNG or JPEG from File Explorer over **Message Codex**. When the composer highlights and says **Drop image to attach**, release the file to preview it. You can edit the caption or remove the image before sending. If the hovered file is unsupported or a draft already has an image, the composer shows what to do.

Copy an image or screenshot and paste it into **Message Codex** with Ctrl+V or the Paste menu. On Android, long-press the composer and choose **Paste**, or paste an image from a compatible keyboard. Check the thumbnail, choose **Remove image** if needed, then send it with or without a caption. Each draft holds one pasted image and keeps it until Send succeeds, you remove it, or you close the app. On Android, image paste requires desktop/server 0.3.45 or later. If you connect through a separate relay node, update it to 0.3.45 or later too so it can carry larger images. Remove the image to schedule the text.

Open **Edit conversation** from the pencil icon beside the conversation tabs to rename or pin the conversation, or manage device access. The **Reset conversation** icon starts a clean Codex thread with the same name, folder, model, reasoning, pin state and device access after confirmation, then archives the old transcript. Reset is unavailable while work or scheduled delivery is active. The status bar shows elapsed work, model, and reasoning. The Stop icon is available during an active turn.

When the desktop starts its local server, it opens the Sessions page and restores the last conversation selected on that desktop after the session list loads. If that conversation was archived, removed, or unavailable during configuration migration, the desktop opens the non-archived conversation with the newest activity instead. The desktop remembers its normal window position and size, restores maximized state, and ignores saved bounds that are no longer visible on any monitor.

On desktop or Android, open **Model and reasoning** on the conversation. The two dropdowns use the PocketAgent palette, highlight the selected row, and wrap long model names. The available reasoning levels update when you choose another model. Choose **OK** to save both settings for future turns and scheduled work. Close the desktop dialog or use Android Back to leave the saved settings as they were. The conversation status shows the actual values when Codex reports them and **Unavailable** when a value cannot be resolved. Android 0.4.10 uses the combined save endpoint on desktop/server 0.3.42 or later.

Scroll up to read earlier messages while work continues and select **Jump to latest** to follow new output again. Expand an activity group to see the individual actions. Select text in messages, formatted agent replies, activity details, or conversation errors and press **Ctrl+C** to copy it. Select an image thumbnail to open the image at a larger size. Click back inside the main window to dismiss the viewer. The first click closes the viewer and a second click can activate the control underneath. The same dismissal works when the image needs an external viewer.

In the desktop composer, Up on the first line moves the caret to that line's start, and Down on the last line moves it to that line's end. Arrows between interior lines retain normal multiline movement.

Under **Settings > Interface**, choose **Enter sends** (default), **Shift+Enter sends**, or **Send button only**. The other Enter shortcut inserts a new line. Ctrl+Enter sends in the first two modes and inserts a new line in Send button only mode. The Send button tooltip shows the current keys. Android keeps its existing composer behavior.

**Chat scroll sensitivity** adjusts wheel travel in the desktop conversation history from 25% to 250% of the Windows wheel setting. At 100%, the app uses the normal wheel distance with eased motion. Windows' reduced animation preference disables easing. The composer has its own scrollbar. Interface preferences save immediately, including while the server is running.

Desktop Settings groups the remaining controls under **Network** (listener, Wi-Fi, direct internet and relay), **Codex** (working folder, executable, credentials and permissions), and **Startup & Updates** (app launch and PocketAgent updates). Each tab scrolls independently. The shared Save settings button applies these changes while the server is stopped.

The focused desktop conversation check uses the native WPF window and captures layouts at 800×580 and 1150×820 with Large scaling.

```powershell
dotnet run --project tests/PocketAgent.DesktopChecks -c Release -- --conversation-ui
```

The focused external-conversation check verifies transcript refresh, active-thread import rejection, and successful idle import:

```powershell
dotnet run --project tests/PocketAgent.DesktopChecks -c Release -- --external-conversations
```

The focused long-output check verifies that the server preserves complete assistant messages and command output in payloads:

```powershell
dotnet run --project tests/PocketAgent.DesktopChecks -c Release -- --long-output
```

The Android source check uses the pinned Gradle wrapper and JDK 17 or 21:

```powershell
Push-Location src/PocketAgent.Android
./gradlew.bat :app:compileDebugJavaWithJavac --no-daemon
Pop-Location
```

## Usage and scheduled messages

To anchor the five-hour window in the morning, stop the server and open **Settings → Codex**. Enable usage heartbeats and the daily blackout, then enter start and end times in 24-hour `HH:mm` format. Save and restart the server. For a 6 a.m. anchor, use `02:00`–`06:00`. The blackout is off by default and uses the desktop's local time. An end earlier than the start crosses midnight.

At the end time, PocketAgent checks the provider and sends a Luna ping if the five-hour window is completely unused and quota is available. The provider controls when an active window resets. Manual messages and scheduled work can still start a window during the blackout. If the desktop sleeps through the end, the worker checks when it wakes and is outside the blackout.

Usage shows the provider's five-hour and weekly windows with local reset times. If a known window is exhausted, Send queues the prompt for the reset instead of knowingly submitting a quota failure. Scheduled messages survive desktop restarts, but the desktop must be awake and running. Unknown delivery is never automatically replayed.

## Build from source

Use .NET SDK 10.0.404, JDK 17/21, Android SDK 34/build-tools 35.0.0 and the pinned Gradle wrapper. Node is test/format tooling only.

```powershell
.\scripts\Build.ps1 -Target Desktop -Publish
.\scripts\Build.ps1 -Target Android
.\scripts\Build.ps1 -Target All -Publish
```

For a release, the expected path is the manually dispatched [Release workflow](../.github/workflows/release.yml) from `main`. Open **Actions > Release > Run workflow**, keep the source ref on `main`, choose `Desktop` or `Android`, and use the version already recorded in that platform's project files. The workflow invokes the same platform-specific release script, so the release gate restores/builds the solution and focused checks before packaging or publishing, then exercises the packaged updater against a disposable installation. The test installer is compiled from the same setup script and payload with a separate app ID, no Windows uninstall registration, and no shortcuts. The release uploads the production installer and checksums. A failed gate stops the release; `dev` is reserved for non-publishing development builds.

Android release signing uses the GitHub Actions `release` environment to scope `ANDROID_KEYSTORE_B64` and `ANDROID_KEYSTORE_PASSWORD`; it no longer requires a manual reviewer approval. The workflow restores the keystore only under the runner's temporary directory, signs with `scripts/Build-Android.ps1 -CiSigning`, and removes the temporary signing directory after the build. Do not commit the keystore, password, or an unencrypted copy of either value. The local release path continues to use `%APPDATA%\PocketAgent\secrets\android-signing\pocketagent.jks` and its `password.dpapi` file by default. Set `POCKETAGENT_ANDROID_SIGNING_DIRECTORY` to use another durable location. The keystore contains the Android app's long-lived private signing identity; back up both local files securely because a different identity prevents Android upgrades and requires users to uninstall the previous app.

Both release jobs proceed automatically after the workflow's release test gate passes. The `windows-release` and `release` environments remain attached to their jobs for deployment and secret scoping, but have no required-reviewer protection rule. Releases are still restricted to `main` and the workflow remains manually dispatched per platform.

With **Check for updates on startup** enabled, a newer desktop release with a checksum is offered when conversations become idle. **Install update** opens the download window. **Later** and closing the prompt leave the update available in Settings and suppress repeat offers for that version until the next launch. With automatic installation enabled, the download starts once conversations are idle. A minimized window defers manual approval until it is restored. Manual and periodic checks continue to report availability in Settings.

Desktop updates keep the main window open under a modal while the installer downloads and its SHA-256 checksum is verified. The modal shows a percentage when the download server supplies a content length. `UpdateDownloadDialog` receives progress over a per-update, current-user named pipe. The separately launched updater displays its own window before signaling readiness. The desktop checks for active work before downloading and again before authorizing installation and closing. An accepted startup offer stays queued if work begins during the download. The updater window stays visible during silent installation and restart, then closes after the launched desktop writes its version-matched startup confirmation. Preparation failures leave the desktop open. Install and startup failures leave a dismissible updater window with the log location documented below.

### Development builds on GitHub Actions

Every push to `dev` starts [Dev builds](../.github/workflows/dev-build.yml) on GitHub-hosted Windows Server 2025 runners. The Windows job uses the SDK in `global.json`, `scripts/Build.ps1 -Target Desktop -Publish`, and the repository's Inno Setup definition. The Android job uses JDK 17, the runner's Android SDK, and `scripts/Build-Android.ps1 -DebugOnly` to assemble and lint the debug APK.

Open the completed run under **Actions → Dev builds** and download the Windows installer or Android debug APK from **Artifacts**. Artifact names include the source commit SHA. These are test builds. Use the Android APK on an emulator or dedicated test device because each fresh runner uses a local debug signing key and Android enforces signing compatibility on upgrades.

After both build jobs succeed, a cleanup job keeps the three newest `dev` runs with both artifacts available. It deletes build artifacts from runs older than those three. Newer partial runs keep their available artifacts so a failed build job can be retried. Run history and logs remain available. Artifacts also expire under the repository's age-based retention setting.

The build jobs use read-only repository permissions. The cleanup job uses the workflow token with Actions write permission to delete artifacts. The release workflow uses the automatic `GITHUB_TOKEN` with `contents: write` in the selected platform job after the release test gate passes. Release runs are limited by the workflow to `main`; `dev` is reserved for non-publishing development builds. Protect those branches and release tags in GitHub repository settings. Dev artifacts remain ordinary public Actions artifacts, while published platform files are immutable, versioned GitHub release assets.

## Android app updates

Open **Settings > Check for updates** or enable **Check for updates on startup**. The offer includes the Android release notes. Tap **Download and install**. If prompted, open Android Settings, enable **Allow from this source** for PocketAgent, and return. PocketAgent starts downloading after permission is granted. The dialog shows a percentage when the server supplies a size. **Cancel** stops the transfer. If anything fails, **Retry** starts a fresh attempt and **Open release** opens GitHub for manual recovery.

`AndroidUpdater` selects the newest stable `android-v` release with the matching APK. It checks SHA-256 against the GitHub asset digest or the release's per-APK checksum, then checks the APK's package name and version. It gives Android's installer read access to the verified file through `UpdateApkProvider`. Android checks signing compatibility and asks for confirmation. The first upgrade to a build with this updater still uses the prior version's browser flow. The app needs internet access to GitHub during checks and downloads, including when paired to a local server.

For the focused updater check, build with `scripts/Build-Android.ps1 -DebugOnly` and install the debug APK on an isolated emulator. Build a fixture APK with package `dev.pocketagent`, version name `9.0.0`, version code `90000`, and the debug signing key. For this check, the APK can contain only an Android manifest linked with `aapt2`. Push it to `/data/local/tmp/pocketagent-update-fixture.apk` and copy it into the app cache:

```powershell
adb shell "cat /data/local/tmp/pocketagent-update-fixture.apk | run-as dev.pocketagent sh -c 'cat > cache/update-fixture.apk'"
adb shell am instrument -w dev.pocketagent/.UpdateInstrumentation
```

The check serves fixtures in-process and exercises cancellation, checksum rejection, retry, and the real Android installer. It cancels at the confirmation screen and saves screenshots as `cache/update-*.png`. Run once with install permission unset to exercise the Settings round trip and repeat at a compact display size with long release notes.

## Verification commands and limits

Focused relay and solution checks:

```powershell
dotnet build PocketAgent.slnx
dotnet run --project tests/PocketAgent.RelayChecks
dotnet run --project tests/PocketAgent.NetworkChecks -c Release
dotnet run --project tests/PocketAgent.DesktopChecks -c Release
node --test tests/relay.test.mjs
```

The relay checks verify encrypted routing, managed certificate trust, and Android pairing on an isolated emulator. Router reachability and a real Codex inference turn require separate acceptance tests.

For image attachments, use `dotnet run --project tests/PocketAgent.DesktopChecks -- --conversation-ui` for Windows routed file-drop, preview, and layout checks and `node --test --test-name-pattern 'pasted images' tests/native.test.mjs` for provider routing against the fixture. Build the Android debug APK, set `POCKETAGENT_TEST_ANDROID` to an isolated emulator serial, and set `POCKETAGENT_TEST_ANDROID_IMAGE_PASTE=1` before running `node --test tests/android.test.mjs`. The Android check exercises native paste, plain text paste, preview removal, image-only send, and the composer with the keyboard open.

## Diagnostics

Desktop diagnostics are under `%LOCALAPPDATA%/PocketAgent/logs/desktop.log`; the embedded server writes `%LOCALAPPDATA%/PocketAgent/logs/server.log`. Logs record lifecycle, authentication outcomes, API failures, provider timing and access transitions. Desktop/server 0.3.25 adds the resolved Codex executable source/path, `CODEX_HOME` source/path/presence, API-key environment-variable source/presence, and a comparison-only credential fingerprint to the Codex startup entry. Diagnostic output is not a credential boundary: do not place tokens or other secrets in provider messages. Updater handoff failures are recorded in `%TEMP%/PocketAgent-update.log`.

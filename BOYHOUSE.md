# Boyhouse SkyMP fork

Experimental work on personal campaigns in a shared Skyrim world. Upstream baseline: `2849e676fe008925384b26f34476e382a30bd877`. The LAN playtest supports 32 connections. A native transport test covered 32 players queuing, readying, receiving their own world baselines, and retaining one party after character creation. Rendered gameplay at that scale remains unverified.

## Party lobby and campaign entry

The home LAN campaign uses UDP `192.168.1.94:17787` and an HTTP manifest on port `17788`. After authentication, invite friends in the campaign lobby and choose **Ready up**. The leader chooses **Start at Helgen** for new characters, **Continue campaign** for returning characters, or **Enter Skyrim** for a mixed party. Existing characters keep their saved progress.

### In-game party menu

Once you are in the world, press **F3** to open the party menu, and press F3 or Esc to close it. The menu lists every online player by name. If you are not in a party, or you lead one, you can invite players who are not in another party. An invitation appears in the menu with **Accept** and **Decline** and lasts 60 seconds. If the menu is closed, you also get a notification. A leader can remove members. **Leave party** returns a guest to their own campaign. A leader's **Disband party** returns every guest to their own campaign. To switch parties, leave your current party and accept the other leader's invitation. The menu shows whose campaign each party member is in. Party members follow each other through doors as before. Use the console commands below for registered outdoor areas. The menu sends the existing `boyhouse.instance` commands; the server checks every action. The checks are headless tests in `misc/boyhouse/campaignParty*.test.cjs` and `partyMenuState.test.cjs`; the menu has not been tested in a rendered Skyrim client.

### Shared-world NPCs

Set `npcEnabled` to `true` in the persistent server's `server-settings.json` to load placed NPCs from the game masters. Boyhouse enables it for interiors and exteriors. The loader includes named, unique, essential and protected residents, city faction members, creatures and enemies. It uses each winning placement and its enable-parent chain to determine initial visibility. Placed corpses start dead. Campaign copies keep their instance identity, and deleted placements stay absent. Essential NPCs survive lethal combat damage, and protected NPCs can be killed by players. The native opening described below runs its own AI.

With the five installed masters, the server loaded all 12,850 nondeleted actor placements. An independent read of the winning records matched each actor's initial visibility and death state, including 3,170 initially hidden placements. The native `[SharedPopulation]` tests cover the full placement list and lethal damage rules. The network test in `misc/boyhouse/shared-npc-population-smoke.cjs` verifies that two shared-world clients and a late joiner receive one Nazeem each, while a client in another phase receives none.

For a loaded shared NPC, each subscribed player in the same phase receives the server's health update after a hit. Entering or reloading that area also includes the NPC's current health. The regression test in `misc/boyhouse/shared-npc-health-smoke.cjs` checks two observers and a player in a separate phase, both before and after an AI host takes over. A separate test with two Windows UDP clients received an attack animation event and the NPC's look-at coordinates. Those coordinates do not identify which player the NPC selected as its combat target.

### Original Skyrim opening

The **Boyhouse** launcher preset runs the original opening on the ordinary home LAN server at UDP `192.168.1.94:17787` (HTTP `17788`). Existing survivors continue their campaigns. A player who wants to experience the opening again with a new character can use the separate preview at UDP `192.168.1.94:17801` (HTTP `17802`). Choose **Custom server** for the preview and leave the manifest field empty.

The native opening in this branch asks each ready newcomer's game to run Skyrim's own **New Game** sequence. The original MQ101 scripts seat the player on the prisoner cart, start the voiced scenes, drive and tether the horses, and bring the prisoners into the square. Hadvar asks for the character's name there. The execution, Alduin's attack, the choice of Hadvar or Ralof and the Keep run on the player's own copy of Skyrim. The dedicated server coordinates entry and party presence. Each client simulates its own original horses and carts.

During the ride, each player occupies the original player seat on their own screen. A party member's name appears above an original, non-speaking prisoner on the other screen. After character creation, peers with an accepted appearance appear as their characters. Keep encounter messages for selected enemies and doors apply to members on the same route. After a witnessed escape, the server adopts the character into the shared world. The local native save carries quest state on reconnect and belongs with the multiplayer profile's identity. Preserve both when moving a profile between computers.

In Helgen Keep, updated clients share the combat target, melee attack events and nonlethal health of a nearby enemy when at least two members of the same party and route are fighting it. The server recognizes the four quest-created first-room soldier aliases and 17 placed enemy references. Each client resolves the party member to its own local character or party body. Damage reconciliation uses the lowest reported health. Exact simultaneous-hit accounting, ranged attacks and spells remain unverified.

A two-game Windows test on the Ralof route observed the Imperial Captain targeting the leader on both screens for 63 seconds. The guest resolved the leader to its own party body. Both games later recorded Ralof as the captain's target in the room. A controlled hit on the guest dropped the captain from about 81% to 52% health and reached the leader in about one second. The test increased health in the disposable profiles to keep the original fight running. The Hadvar route and the other Keep encounters still need comparable in-game tests.

On a server running this branch, enable `boyhouseInstances.experimental`, `projection`, `campaignLobby` and `helgenWagonOnboarding` and configure the private `helgen` area. One to four newcomers can start together by default. The optional `nativeHelgenOverflow` flag requires every newcomer to advertise the display-only carriage renderer. Extra wagons draw from the original procession's recorded motion. The ordinary server and the preview keep this option disabled. The community server's overall capacity is 32.

Two Windows game clients in an isolated party started the original quest together, displayed one another on the cart, reproduced all 50 stock subtitles observed through the naming prompt, and reached the execution and dragon attack. A separate 35-second recording of the test game's audio in the square matched eight spoken responses from the installed English voice archive, including Lokir, Hadvar and the Imperial Captain. On the same segment of road, a single multiplayer client and a stock client both recorded a 17 ms 95th-percentile frame interval. The two-client run recorded 18 ms. Camera, route progress, voiced subtitle order, peer presence and physical motion are checked in the game. A network test alone cannot verify those properties.

In a two-player Windows run, both clients displayed the same 50 lines as a stock run before character creation. Ralof's voice on the moving cart matched the installed voice recording. During the 122-second seated approach, both clients and the stock game reached the same maximum cart roll of 14 degrees. On a frame-by-frame sample of the same road segment, the 95th-percentile frame interval was 17 ms in stock Skyrim and 18 ms on each multiplayer client. These measurements cover the original two-cart procession.

Two rendered characters completed Unbound through Ralof's escape, retained their original character saves, and started Before the Storm. When one player defeated the two barracks enemies, the other player's original scene recognized both deaths and Ralof requested the key. The storeroom door also carried over. The cave handoff was tested independently using the actual saved campaign records, the dedicated server and the Windows UDP client. A graphical return after the server accepted the characters and the five-player wagon display are still pending.

To repeat the dialogue and motion checks, enable subtitles and copy `misc/boyhouse/helgen-intro-observer.js` to `Data/Platform/Plugins` in two disposable Skyrim Platform profiles. Take one recording with the stock opening and the other with **Start at Helgen** using the same language and character choices. Save each profile's `BoyhouseIntroComparison-logs.txt`. Run `python misc/boyhouse/helgen_intro_comparison.py <stock-log> <party-log> --until-naming` to compare every displayed line from the start of the ride through character creation opening, and to measure the cart and horse on the same stretch of road. For two captures ending at the same later point, omit `--until-naming`. An extra, missing, or reordered line fails the comparison. The report omits subtitle text.

For server verification with the five installed masters mounted at `/game-data`, run:

```sh
node misc/boyhouse/protocol-smoke.cjs --projection --native-helgen
node misc/boyhouse/protocol-smoke.cjs --projection --native-helgen-overflow
```

The development-only `helgenWagonRoutePlaytest` flag selects the earlier reconstructed drive, which ends outside the gate. Its transport test is `node misc/boyhouse/protocol-smoke.cjs --projection --first-join`. The parked rehearsal, seat-stage and cart-motion tests also exercise that earlier implementation.

## Implemented boundary prototype

- Persistent `worldInstance` on server references, with missing fields in old saves defaulting to shared space.
- Native subscription filtering sends ordinary destroy/create messages when a character changes instance. Movement, hosting, hits, spell targets, activation, crafting, and inventory transfers check the boundary. Spawned references inherit their source instance.
- Server-owned parties: explicit invitations, acceptance, private entry, kicks, disbanding, and safe guest recovery after restart. Identical histories never grant strangers admission.
- Opt-in `boyhouseInstances.experimental` configuration, registered areas, and authenticated connection-to-character resolution for requests.
- The in-game pre-campaign lobby handles party invitations and readiness. Development console commands also expose in-world party and instance operations.
- Owned-master quest inventory scanner with overrides, compressed records, source hashes, and an explicit untested status.

## Automated quest dependency analysis

The [catalog analyzer](misc/boyhouse/DEPENDENCIES.md) scans all five owned masters and the original PEX archive, follows typed script calls, and ranks missing shared capabilities. See the [generated backlog](misc/boyhouse/QUEST_BACKLOG.md). Reports preserve unknowns and runtime-dispatch limits; they never enable adapters or certify quests.

## Quest journal and fragment runtime

Persistent personal/host journals, 23 Papyrus Quest state methods, four quest condition predicates, expired-context guards, and a read-only client journal feed are implemented. The new `questExecuteStage` trusted server API loads original PEX fragments into a campaign-scoped VM and commits journal changes and script variables together. It remains gated by experimental per-quest adapters; no complete vanilla quest is enabled. `mp "bh journal"` displays the diagnostic projection. See [the implementation contract and remaining gates](misc/boyhouse/QUESTS.md).

## Reference queries and guarded world changes

- The isolated runtime now exposes ten partial physical queries and five partial
  visibility methods. All physical reads resolve the campaign owner or an
  explicit private copy and validate saved state, binding identity and lifetime
  at transaction commit. The capability registry contains **59 partial native
  methods**, not 59 completed quest systems.
- A separate stage-log evaluator adds bounded `GetDisabled`, `GetItemCount`
  and `GetDead` conditions. Explicit references resolve to the owner or private
  copies; `GetDead` also accepts safely resolved reference aliases. Inventory
  initialization, staged writes and transaction conflicts are checked. The
  registry has **nine partial condition functions**; implicit physical subjects,
  general alias filling and dialogue conditions remain unfinished.
- Supported enable/disable changes stage with journal, VM and inventory state.
  A native/JS barrier gates every connected observer in the private phase,
  advances packet epochs, then publishes fresh manifests and baselines after
  subscription reconciliation. Failed preparation rolls back staged effects;
  postcommit delivery failure quarantines observers without undoing committed
  rewards. Reconnect identities and delayed acknowledgements are guarded.
- New-character input is gated until the server accepts the assigned actor's
  appearance. The client preserves a draft across same-character projection
  refreshes and waits for an authoritative echo; binary decoding rejects
  truncated values/containers and mismatched constants. Native creation
  completion and settled engine loadout restoration still need acceptance.
- Self restoration now uses a versioned native loadout API. It retains matching
  instances, selects exact native item lists, and observes each operation before
  starting another. Cancellation and reconnect cannot erase an unresolved
  effect. Full preflight covers later equipment changes as well as initial
  inventory changes; temporary-enchantment loss and unsupported destructive
  changes are refused. The Windows implementation still needs live engine
  acceptance, and selected spell/shout, metadata and ambiguous plain-stack
  operations remain incomplete. See
  [the native loadout limits](misc/boyhouse/CLIENT_RUNTIME.md#native-player-loadout-reconciliation).
- Combined automated verification passed on 2026-11-16 UTC: **528 native cases,
  382,897 assertions; 320 JavaScript tests; 43 Python tests**. The fresh-player
  nested `OnLoad` regression and saved-dead-copy integration fixtures pass.
  The full owned scan covered **2,274 quests and 14,026 PEX objects**; native
  addon, full server protocol and projection smokes passed, along with SQLite
  restart recovery of **32 disposable characters**. Evidence is in ignored
  `artifacts/native-loadout-verify.log` (terminal exit 0). This is automated
  coverage, not a completed native character-creation flow or a multiplayer
  quest playthrough.
- The fresh-character Skyrim run opened the creator after projection became
  ready and held it for **45 seconds / 2,673 observations**, with no worn gear
  or equipped weapons and gameplay still gated. The first native
  `Ui.invokeIntA` call to `...onDoneClicked` with an empty argument array failed:
  `_skyrimPlatform_indexInPool` was 0, outside `[34438, 34441)`. Completion,
  appearance echo, loadout restoration and a phase round trip were not reached.
  All original INIs were restored byte-for-byte, personal save hashes were
  unchanged, no new saves remained and Skyrim closed. See
  [the acceptance evidence](misc/boyhouse/CLIENT_RUNTIME.md#fresh-character-native-acceptance-on-2026-11-16-utc).
  A separate projection rerun never launched: automatic approval review rejected
  the combined prepare/launch action as "blocked by policy" without a reason;
  its server and relay were closed. The passing automated results above remain
  valid.
- Fade, unbound enable-parent dependents, latent execution and complete lifecycle remain
  unsupported. A fresh `OnLoad` that performs nested visibility work is refused
  while the outer barrier is active; the committed outer state is quarantined.
  See [the precise transaction limits](misc/boyhouse/QUESTS.md#physical-reference-queries-and-visibility-mutations).
  No vanilla adapters are enabled and **zero quests are certified playable**.

## Private reference load/recovery verification on 2026-11-16 UTC

- The first player subscription to an explicit private copy now runs scoped `OnInit`, `OnCellLoad` and `OnLoad` handlers with supported inventory events, rewards and VM state in one transaction. A saved initialization marker prevents repeated `OnInit` rewards; failed handlers leave initialization retryable.
- Private NPC/item copies restore without ordinary inventory rerolls, attribute resets, character creation or automatic corpse respawns. Saves retain maximum attributes/regeneration and explicitly empty faction lists. Legacy saves still load with their prior attribute defaults.
- Linux Release server/addon build and **383 native cases, 567,661 assertions** passed. Focused lifecycle/inventory coverage passed **18 cases, 163 assertions**; the Windows Release `MpClientPlugin` build passed. All **25 JavaScript/TypeScript tests**, **39 Python tests**, three server smokes and the full owned dependency scan passed.
- This is first-subscription load handling, not a complete world event lifecycle. Automatic copy allocation, trigger/activation/combat dispatch and private effect/loot timer recovery remain unfinished. Pending timers are rejected explicitly on private-copy recovery. No vanilla adapter is enabled and **zero quests are certified playable**.

## Earlier campaign inventory verification on 2026-11-16 UTC

- Scoped `GetItemCount`, `AddItem` and `RemoveItem` now stage supported inventory changes with quest journals and VM state. Host rewards, private NPC transfers and transaction-generated inventory handlers commit together; errors discard them together. Equipped removal and other unsupported item/event semantics fail explicitly.
- Explicit private-copy bindings preserve original form identity and a saved character identity, reject shared/player/cross-phase targets, and prevent fallback into the shared script VM. Automatic NPC/object allocation and general world-event routing remain unfinished.
- Fixed an upstream inventory batching error that stopped after merging the first item, dropping later entries. Batches now retain all entries and roll back on stack overflow.
- Linux Release server/addon build and full native suite passed: **377 cases, 566,918 assertions**. Focused inventory checks passed **19 cases, 117 assertions**, including failed handlers, inherited active states, unbounded event generation, stale/colliding identities, host/guest separation, item extra data and real SQLite reload of a journal plus both transfer participants. The Windows Release `MpClientPlugin` build passed.
- All **25 JavaScript/TypeScript tests**, **39 Python tests** and **three server smoke tests** passed, including forced-stop recovery of 32 disposable characters. These are engine/server checks, not Skyrim-client playthroughs. No vanilla adapter is enabled; **zero quests are certified playable**. General world effects, durable client acknowledgements and native-client compatibility remain open gates.

## Earlier transactional save verification on 2026-11-16 UTC

- Added the opt-in SQLite driver: one save batch commits all change forms together, or rolls them all back. Failed writes retain the batch for the existing retry path. Reads use a consistent snapshot; invalid saves and unknown database formats fail explicitly.
- Linux Release build and full native suite passed: **363 cases, 565,640 assertions**; the focused database suite passed **8 cases, 86 assertions**. Tests cover a failed middle write, retry, concurrent reads, uncommitted crash recovery and committed recovery after `SIGKILL`.
- A native server process saved **32 disposable characters**, including inventories, private campaign journals, original fragment VM state and party phases. After a forced stop, a new server restored them and returned the guest to their own history. This is a persistence check, not a 32-client performance test or a quest playthrough.
- All **25 JavaScript/TypeScript tests**, **39 Python tests**, both existing server smokes and the new restart smoke passed. The full catalog still reports **zero certified quests**. See the [storage contract](misc/boyhouse/STORAGE.md); transaction staging across live world effects and durable client acknowledgements remain unfinished.

## Earlier campaign method routing verification on 2026-11-16 UTC

- Linux Release server/addon build and full native suite passed: **355 cases, 565,735 assertions**. Focused method routing: **7 cases, 57 assertions**.
- Typed receivers, resolved `self`, inherited methods and explicit `Parent` calls stay within the intended attachment. Inherited state is shared with the derived instance. Native declarations require registered implementations; shared engine helpers use their audited campaign implementation. Ambiguous bindings, malformed targets and inheritance cycles roll back.
- The suite exposed and now covers original MQ102's shared `Quest.SetStage` helper. Original-fragment execution and full-server protocol smoke passed against the final binary. These are execution checks, not quest playthroughs.
- All **25 JavaScript/TypeScript tests**, **39 Python tests**, and the full **2,274-quest/14,026-PEX** dependency scan passed. **Zero quests are certified playable.** Dynamic script-handle identity, world overlays, lifecycle/events and native client projection remain incomplete.

## Earlier campaign reference script verification on 2026-11-16 UTC

- Linux Release server/addon build and full native suite passed: **348 cases, 566,493 assertions**. The new reference-script suite passed **11 cases, 211 assertions**; combined instance/quest checks passed **94 cases, 89,738 assertions**.
- Placed references now merge original base/reference VMAD bindings, per-source property FormIDs, removal flags and deterministic NPC script templates. Variables persist privately across quests, character reload and quest reset, and roll back with failed fragments. Leveled template selection fails explicitly until campaign allocation is implemented.
- Every owned placed-reference VMAD parses. Controlled script fixtures test host/guest separation and persistence; these checks do not instantiate NPCs, run world events or play quests.
- All **25 JavaScript/TypeScript tests**, **39 Python tests**, native addon smoke and full server protocol smoke passed. Full catalog analysis remains **2,274 quests, 14,026 PEX files and zero certified quests**. Reference/asset graph traversal and script-instance dispatch still require further work.

## Earlier conditional quest state verification on 2026-11-16 UTC

- Linux Release server/addon build and full native suite passed: **337 cases, 566,162 assertions**. The new conditional-variable suite passed **5 cases, 77 assertions**.
- Stage log conditions read numeric conditional quest variables through owned CIS2 names and PEX flags, including inherited declarations, private host/guest state and character reload. Global comparisons see uncommitted changes from earlier log fragments. Invalid or unsupported state rolls back the transaction.
- Tests use the original MQ101 and CWObj condition records with controlled fragments. They do not play those quests. Target quests must be running and adapter-enabled; other condition contexts and lifecycle remain unfinished.
- All **25 JavaScript/TypeScript tests**, **37 Python tests**, native addon smoke and full server protocol smoke passed. The full 2,274-quest/14,026-PEX analysis still reports **zero certified quests**. It now distinguishes global comparisons from unsupported condition flags and tracks their form dependencies.

## Earlier dialogue/scene owner lookup verification on 2026-11-16 UTC

- Scene and TopicInfo `GetOwningQuest` resolve to the active campaign, including guest-triggered objective changes. Package-action fields and parent-topic ownership are handled separately. Dialogue/scene execution remains unfinished.
- Release build, **78 instance/quest cases with 89,450 assertions**, 25 JavaScript/TypeScript tests, 31 Python tests and both server smoke checks passed. The catalog report was regenerated; no quest status changed.

## Earlier alias/form verification on 2026-11-16 UTC

- Linux Release server/addon build and full native suite passed: **331 cases, 565,315 assertions**. Combined instance/quest suite: **77 cases, 89,430 assertions**.
- Campaign form/player identities and alias VM objects now resolve inside the isolated runner. Deterministic forced reference/location, unique actor and external-alias targets are a partial implementation; no live NPC/reference clones are created.
- Alias bindings and attached alias-script variables persist in VM schema 4, migrate older saves, stay with the host during guest play, and roll back with the journal on failure. Quest reset removes its own bindings and variables.
- The bounded parser reads all owned alias definitions: **14,514 reference aliases and 1,237 location aliases**. Parsing includes conditions and effects that the runtime does not implement yet.
- **25 JavaScript/TypeScript tests and 31 Python tests passed**. Native addon and full-server protocol smoke checks passed. The full catalog report was regenerated against the audited runtime sources; all 2,274 quest records remain untested.
- **Zero quests have certified multiplayer playthroughs.** World overlays/effects, complete alias filling and lifecycle, dialogue/scenes, latent persistence and a compatible tested native client remain required.

## Earlier globals verification on 2026-11-16 UTC

- Linux Release server/addon build and full native suite passed: **311 cases, 519,173 assertions**. Focused quest suite: **48 cases, 41,984 assertions**.
- Nested stage calls across quests now execute in the same campaign transaction and share the instruction budget. Failures roll back all affected stages and variables.
- Shared Papyrus arrays retain allocation identity across scripts, character reloads and quest resets; null/equal-valued allocations stay distinct. Save migration and collection are tested.
- Campaign globals persist independently, use the host's values during guest play, and participate in rollback. Original DA08 stage-60 conditions are fixtures for observing earlier writes in a nested stage; the quest itself is not playable.
- The 25 JavaScript/TypeScript tests and four catalog tests passed during this change set. Native addon and full server protocol smoke checks passed against the final binary.
- **Zero quests have certified multiplayer playthroughs.** Alias filling, lifecycle/events, NPC/world effects, dialogue/scenes, latent VM persistence and native client projection remain required for the full five-master campaign.

## Earlier fragment milestone verification on 2026-11-16 UTC

- Linux Release server/addon build passed. Full native suite: **290 cases, 518,484 assertions passed**.
- Tests parse every QUST VMAD in the five owned masters and every PEX in the owned vanilla script archive.
- Original MQ102 stage 100 and DA04 stage 5 execute. DA04's original fragment displays objective 5 in the host's journal when invoked by a guest; leaving restores the guest's personal history. Unsupported map-marker/alias/lifecycle operations roll back.
- Persistent variables, arrays, quest reset, conditional log entries, stale identities, property targets, instruction quotas and transaction rollback have regression coverage. Shared array identities and latent continuations remain unsupported and fail explicitly.
- 25 JavaScript/TypeScript tests and 4 Python catalog tests passed. No client code changed in this milestone.
- The focused instance/quest suite passed 36 cases and 41,857 assertions. Native addon/party/original-fragment integration and full-server protocol smoke passed, including rejected client writes, host-only effects, guest removal and reconnect.
- These are server execution fixtures, not completed quests. **Zero quests have certified multiplayer playthroughs.** See the [native client runtime audit](misc/boyhouse/CLIENT_RUNTIME.md) for concrete 1.7.104 port requirements.

## Earlier journal milestone verification on 2026-11-16 UTC

- Linux Release server/addon and server TypeScript build passed; the client webpack/typecheck also passed.
- Full native suite: 271 cases and 476,285 assertions passed. The focused instance/quest suite passed 17 cases and 115 assertions, including 8 new quest cases.
- 25 JavaScript/TypeScript tests and 4 Python catalog tests passed.
- Native addon/party/journal-feed integration and full-server protocol smoke passed, including rejected forged quest writes, host-only progress, guest removal, and journal reconnect.
- Quest coverage remains zero certified playthroughs. MQ102 appears only as a record-index fixture; its vanilla scripts, dialogue, and rewards were not executed. The ESM hash and distribution-content tests self-skip outside CI.

## Earlier boundary milestone verification

- Linux Release server and addon build completed on boyhouse.
- Full native suite: 263 cases, 476,977 assertions passed; includes 9 new instance cases with 40 assertions.
- 14 party-rule tests, 2 client command tests, and 4 catalog parser tests passed.
- Addon smoke test with all five owned masters passed. The full-server bot protocol test also passed login, spoofed-sender rejection, invite/accept/entry, kick, disconnect, and reconnect. It exposed and now covers an upstream bot lifetime fix. These are simulated connections, not Skyrim clients.
- Server TypeScript, client webpack/typecheck, and Windows Release Skyrim Platform DLL/CEF builds passed. Use the existing Yarn lockfile (`yarn install --frozen-lockfile`); an unlocked npm resolution pulls incompatible Node typings for the older TypeScript compiler.
- Compose initialization and verification passed; the loopback staging service returned HTTP 200 for its manifest and Docker reported healthy.
- The upstream distribution-content test self-skips outside CI; packaging is not certified. No in-game clients or quests have been verified. Runtime compatibility remains an explicit open gate.

## What this does not implement yet

This is not full campaign multiplayer or a finished instancing engine. Vanilla static references are not automatically cloned per campaign. The scoped runner can bind explicitly created private copies and stage supported inventory effects with quest state. General quest execution, complete alias filling/effects, dialogue scenes, story events, native client journals, branch ownership, world overlays, transactions spanning other world effects, durable acknowledgements, automatic boundary crossing, guest progression rules, and client reset/rebinding remain to be built and tested. Entering an experimental instance can hide shared NPCs and interactive references until overlays exist. Use the empty boundary laboratory only.

The full-release target is every quest in Skyrim, Update, Dawnguard, HearthFires, and Dragonborn. Completion requires evidence per quest and important branch; it is not guaranteed by adding synchronization primitives. The local owned files contain 2,274 distinct QUST records including internal helper quests. **Zero quests have been certified for this fork.** Creation Club and arbitrary quest mods are separate compatibility packs.

The installed Skyrim runtime is 1.7.104. The experimental native port builds, and vanilla Skyrim plus a locally built SKSE 2.3.1 have reached the main menu. Saves/settings were backed up before installing SKSE. The complete Address Library is still missing; the multiplayer implementation DLL and actual gameplay remain unverified. See the [runtime audit](misc/boyhouse/CLIENT_RUNTIME.md).

## Build and verify

Linux build prerequisites: Docker Compose, this checkout with its vcpkg submodule initialized, and legally owned game masters. The pinned builder image supplies cached dependencies. Give the host user ownership of the checkout and private state directory. For a fast first build, copy `/home/skymp/.cache/vcpkg/archives` from that image into `.vcpkg-cache` (the image's default user differs from boyhouse's user).

```sh
export BOYHOUSE_GAME_DATA=/home/andrew/skymp-data
export BOYHOUSE_STATE=/home/andrew/skymp-staging
mkdir -p "$BOYHOUSE_STATE"
chmod 700 "$BOYHOUSE_STATE"
docker compose -f misc/boyhouse/compose.yaml run --rm build
docker compose -f misc/boyhouse/compose.yaml run --rm verify
docker compose -f misc/boyhouse/compose.yaml run --rm init
docker compose -f misc/boyhouse/compose.yaml up -d staging
docker compose -f misc/boyhouse/compose.yaml logs --tail=50 staging
```

Staging binds UDP 17777 and HTTP 17778 to host loopback only. Offline development authentication is unsuitable for public exposure. The five masters mount read-only outside the public `data` directory. No game assets belong in this repository or a client download. Saves/settings/logs live in the private state directory, separate from source. Stop staging with `docker compose -f misc/boyhouse/compose.yaml stop staging`; back up the state directory while stopped before migrating saves. Initialization preserves existing settings.

New laboratory settings use SQLite (`databaseDriver: "sqlite"`, `databaseName: "./world.sqlite3"`). Existing settings keep their selected driver. Changing a populated file database requires a verified migration; changing the setting alone does not import saves. See [storage and backups](misc/boyhouse/STORAGE.md).

The boyhouse deployment now points `dist_back` and `scam_native.node` at a private
`releases/<git revision>/` snapshot, with artifact hashes in `release.json`.
Build outputs must be copied only after verification, then switched while staging
is stopped. This keeps later builds from changing the binary an automatic restart
would load. The initializer preserves these existing links; a fresh laboratory
still starts with links to the build directory until its first verified snapshot.

Pure checks (Node 24 for native TypeScript stripping):

```sh
node --test misc/boyhouse/partyInstances.test.cjs misc/boyhouse/instanceCommand.test.cjs misc/boyhouse/partyMenuState.test.cjs misc/boyhouse/campaignParty*.test.cjs
python -m unittest discover -s misc/boyhouse -p 'test_*.py'
python misc/boyhouse/quest_catalog.py --help
```

The native smoke test loads the five masters and connects party decisions to the compiled addon; it is not an in-game client test. The C++ `[Instance]` tests exercise replication and rejected cross-instance actions. Run the broader native unit executable separately to detect upstream fixture incompatibilities.

## Development client commands

Once a compatible fork client is installed, open the Skyrim console and use `mp "bh status"`. Other commands: `mp "bh invite 0xff000002"`, `mp "bh accept 0xff000001"`, `mp "bh enter boundary_test"`, `mp "bh enter boundary_test 0xff000001"`, `mp "bh kick 0xff000002"`, `mp "bh leave"`, and `mp "bh exit"`. IDs are server character IDs, not arbitrary local reference IDs. Responses print to the console; `status` includes your server character ID. Entry requires being inside the registered boundary; exit requires being outside. Party membership alone does not move anyone. These commands are a diagnostic bridge, not automatic location phasing.

## Next acceptance gates

1. Confirm native Windows support for the installed runtime and pass a three-client in-game disappear/reappear, party entry, kick, reconnect, and delayed-packet test.
2. Add transition epochs, reference identity `(campaign, original form)`, per-campaign vanilla overlays, and world-state transactions around the implemented personal journal; exercise these systems across the five-master quest catalog.
3. Implement quest VM/API, dialogue/scene/alias and story-manager coverage; validate every scoped quest and branch with solo, party, divergent-history, restart and late-join runs.
4. Expand the evidence-backed quest matrix to all scoped content, then pass 16/32-client load and recovery tests. Never convert an inventory entry to supported without recorded evidence.

## Windows runtime compatibility investigation

The native port pins a 1.7-aware CommonLib source and preserves the four SkyMP patches. It adds format-5 plugin metadata, a runtime-derived SKSE module name, the VM runtime-data accessor, early executable/dependency checks, and a checked console hook. Both DLLs and the CEF process build in Release. The support-script builder produced 63 strictly parsed Skyrim PEX files and passed five focused tests. These are build/source checks and a dependency-only game launch, not proof of multiplayer compatibility; remaining gates and exact source pins are in the [runtime audit](misc/boyhouse/CLIENT_RUNTIME.md).

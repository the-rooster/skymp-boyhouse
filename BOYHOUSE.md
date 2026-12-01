# Boyhouse SkyMP fork

Experimental work on personal campaigns in a shared Skyrim world. Upstream baseline: `2849e676fe008925384b26f34476e382a30bd877`. The LAN playtest supports 32 connections. A native transport test covered 32 players queuing, readying, receiving their own world baselines, and retaining one party after character creation. Rendered gameplay at that scale remains unverified.

## Party lobby and campaign entry

On the persistent Boyhouse server (`192.168.1.94:17787`), authentication opens the campaign lobby. Ready up solo or invite friends. **Start at Helgen** takes new characters through character creation and into their party's private horse-drawn wagons. The party rides down the mountain, dismounts outside the Helgen gate and enters the shared world. **Continue campaign** resumes existing characters at their saved locations. In a mixed party, **Enter Skyrim** starts the newcomers together and resumes the returning members.

For server operators, first-time wagon entry uses `boyhouseInstances.helgenWagonOnboarding`, `helgenWagonSeats`, `experimental`, `projection` and `campaignLobby` with a configured private `helgen` area. Characters share the normal campaign database. The opening uses up to three original prisoner seats, the original player seat and additional horse-drawn wagons for larger groups. The original MQ101 dialogue, execution and shared escape are still in development.

In the native verification container, run `node misc/boyhouse/protocol-smoke.cjs --projection --first-join` with the five original masters mounted at `/game-data`. It interrupts a first entry during boarding, restarts the server on the same database, seats two newcomers together, checks saved-character resumption after another restart, and boards a newcomer invited by a returning player. The shared-world lobby without wagon onboarding has a separate `--campaign-lobby` test.

### Shared Helgen development

The moving-wagon build takes parties down the original MQ101 approach road to the gate. Each team has its own cart, draught horse and Imperial driver. The server places everyone on the same road, and clients report the frames they render. At the gate, riders dismount onto the shared road. The execution, dragon attack and escape require further quest work.

The offline route generator reads the installed five masters, checks the quest's patrol packages and grounds the path and dismounts against the Tamriel navigation mesh. To reproduce the checked-in route, run `python misc/boyhouse/helgen_procession_road.py <Skyrim-Data-folder> skymp5-server/ts/campaign/helgenProcessionRoad.json`. The native test `node misc/boyhouse/protocol-smoke.cjs --projection --first-join --wagon-party=32` exercises all nine teams, each rider's observations, privacy, and arrival. The existing rehearsal command below still runs a parked boarding test.

In the earlier parked build, a Windows Skyrim SE client joined the persistent server through **Start at Helgen**, named its character, occupied a wagon seat, dismounted and reached the shared road. After closing Skyrim and reconnecting on the same profile, **Continue campaign** resumed the character at the recorded road position without reopening character creation or boarding it again. The party and interrupted-boarding checks above use native network clients.

The original stage 10 fragment enables the lead horse. Both carts and three other horses follow it. Stage 12 tethers each cart to its horse and assigns ten riders. Each horse follows five authored patrol packages. The final package callbacks advance MQ101 to stages 41 and 39 respectively.

The following isolated checks exercise different parts of the opening using the installed masters.

- `node misc/boyhouse/protocol-smoke.cjs --projection --helgen-wagon` reads the original scripts, routes and seat assignments. A disposable quest exercises the lead horse's enable group for an owner, a guest and an outsider.
- `node misc/boyhouse/protocol-smoke.cjs --projection --helgen-cart-motion` tests host-to-guest movement for both private carts. A trusted test gamemode starts the session after both clients acknowledge their private world. Removing the guest ends it.
- `node misc/boyhouse/protocol-smoke.cjs --projection --helgen-seat-stages` exercises the original quest journal in a disposable server. It records the wagon stages directly and checks both authenticated riders receive the same seat assignments and dismount. Running the original opening fragments and animations is a separate engine test.
- `node misc/boyhouse/protocol-smoke.cjs --projection --helgen-wagon-rehearsal` exercises the repeatable development scenario. Two native clients party up, finish character creation, acknowledge their private Helgen world, take seats and dismount, then reconnect with the same characters for a second run. A third connection stays in the lobby. Add `--wagon-party=5` or `--wagon-party=32` to exercise additional wagons, dismount and cleanup at those party sizes.

The separate development server uses UDP port `17789` and HTTP port `17790`. Choose **Ready up** and **Board wagon** with one to 32 players. A solo rider takes Skyrim's original player seat on the rear wagon. Parties of five or more need the updated client on every PC. The server adds a four-seat wagon for the fifth passenger and another for each four passengers after that. Thirty-two riders use seven extra wagons alongside the two original carts. The server waits for character creation and boarding before starting a 40-second seated interval and an eight-second stop. It keeps the carts parked so players can check who occupies each seat and where the prisoners reappear. The rehearsal writes its own `helgen-wagon-rehearsal.sqlite3` file.

In a registered private `helgen` area, `boyhouseInstances.helgenWagonSeats` lets an already running MQ101 seat a party once stage 12 has been recorded. The Windows client supports this with `campaign-helgen-wagon-seats`. Aliases 42, 43 and 44 have no actions in either of the two verified moving-wagon scenes. Each client hides only a borrowed prisoner's private model during the ride. The server keeps the original actor and alias for the stage 50 exit events and execution scene. Ralof, Ulfric, Lokir, the drivers and the prisoner with a wagon scene action keep their seats.

The wagon seating build passed all 513 JavaScript tests and 72 Python tests. Native network tests seated five riders across three wagons and 32 riders across nine, then verified that the server removed the extra carts after dismount. Its native addon previously passed 992 tests (538,608 assertions). The pre-spawn lobby, wagon visibility and party-only cart motion each passed a three-client native transport test with the same server addon. A rendered shared ride and escape remain unverified.

The two escape routes enter the same Helgen Keep interior (CELL `0x5DE24`). Hadvar's door leads to the stage 210 trigger and sets `FactionPath = 1`. Ralof's leads to the stage 220 trigger and sets `FactionPath = 2`. Both fragments call stage 200. Party travel needs to preserve that choice across the door crossing and commit the interior trigger once in the host campaign. The current private-door router refuses these conditional entrances.

The startup probe currently reaches Hadvar's alias. His private copy exists, but startup still needs to reserve it, apply its temporary faction and run its AI packages. Guest seating needs validation on two Skyrim clients. Horse travel and tethering, the execution scene, Alduin's attack and the escape also need runtime integration and a continuous two-client playthrough before **Start Helgen** can open.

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
node --test misc/boyhouse/partyInstances.test.cjs misc/boyhouse/instanceCommand.test.cjs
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

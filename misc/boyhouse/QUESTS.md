# Campaign quest implementation

This fork targets separate personal campaigns in a shared world, with invited guests using the owner's history inside altered locations. Full coverage means playable quests, scripts, dialogue, rewards, and world changes for the five owned masters. It is **not implemented yet**. The catalog still has **zero certified quests** out of 2,274 QUST records (including internal helpers).

## Bulk quest startup test

The server verification suite builds the dependency catalog from the owned game
files, then attempts an explicit first start for each winning, non-deleted quest
in its own disposable campaign. Internal quests are included. Each attempt uses
the original quest record and the server's supported Papyrus operations. The
probe rolls back its campaign changes. Ordinary servers keep their configured
quest adapters.

To run it independently after building the server and generating
`build/quest-dependencies.json`, use the same game data and disposable state
directories as the server verification suite.

```sh
docker compose -p skymp-quest-startup -f misc/boyhouse/compose.yaml run --rm --no-deps verify \
  node misc/boyhouse/quest-startup-runner.cjs --catalog build/quest-dependencies.json \
  --output build/quest-startup.json --markdown build/quest-startup.md
```

The [five-master baseline](QUEST_STARTUP_BASELINE.md) lists the measured startup outcomes
and the most common missing story events. The Markdown groups first blockers by cause. The JSON keeps the per-quest trace.
Keep a copy of the JSON from the first run and pass `--compare <previous.json>`
on the next run. Use separate output paths for the new report. The comparison
counts an advance when the new trace completes a phase that previously blocked
the quest. A change of blocker within the same phase is recorded separately.

A successful row covers this explicit startup probe. Natural triggers,
subsequent player choices, party visibility, save recovery and completion need
their own tests. An unsupported operation ends that quest's attempt, so the
counts describe the first observed dependency and can shift after a fix. Child
scenes marked to begin on quest start are detected from the winning SCEN record.
Scene action flags and package references are read separately from the scene's
own flags and parent quest. [TES5Edit SCEN definition](https://github.com/TES5Edit/TES5Edit/blob/dev-4.1.5/Core/wbDefinitionsTES5.pas#L9221-L9347)

### Campaign inventory keys

Campaign Papyrus inventory methods and item-count conditions accept winning `KEYM` records. The original Riften stage 200 script grants the key to its chest and then calls `Actor.SetRelationshipRank`. A failed later native rolls back the key and the host journal together. The headless fixture uses the original SEQ and two private actors, then invokes the actual stages 20, 30 and 200. Run it with `node misc/boyhouse/quest-reward-smoke.cjs` in the owned-data verification container.

The campaign VM reads and writes the player's relationship with a unique, non-templated private NPC. A winning RELA record supplies the initial rank when the journal has no override. The original TGJarl stage 10 fragment set Balgruuf's rank to 2, and the owner's saved rank survived a process restart. A second profile kept its own rank. The fixture supplied the running quest and its named alias. In the Riften reward stage, the owner now reaches the final Stop after the key and relationship operations.


Campaign `AddItem` expands a winning leveled item list using the visited campaign owner's saved player level. Fresh profiles read their fixed starting level from the winning Player NPC's ACBS stats. Older saves without a recorded level defer leveled rewards. Party guests use the host's level, inventory and private globals. The journal persists the reward seed and roll counter with the inventory change so a failed fragment can retry its draw. Ordinary items, keys and gold remain concrete inventory entries. Leveled actors, spells, special loot and ownership metadata inside reward lists require additional engine support.

In the five official masters, Filnjar's original Shor's Stone reward nests two leveled lists. It grants 500 gold at level 1, 750 at 10, 1,000 at 20, 1,250 at 30 and 1,500 at 40. The reward smoke also runs Shor's original stage 200 after stages 20 and 30 and checks the full journal and inventory when a later call fails. The fixture supplies the two private references explicitly. Character leveling and reaching these stages through normal spoken dialogue need separate verification.

### Authored world activations

The owning player can collect a private miscellaneous item by activating its subscribed reference. The server stages the inventory grant, the consumed copy and the original Papyrus effects in one campaign transaction. The physical pickup sends the placed item its container-change event. The player inventory event carries the original reference when the winning placement is persistent. A rejected handler leaves the item available. A handler that advances a quest requires that campaign to have started it already. An accepted party visitor can collect a campaign quest object for the host when both characters have acknowledged the current private location and the visitor can reach the subscribed copy. The host must already have the item in a saved Quest Object alias for its running quest. The server checks the winning fixed placement and runs its own activation handler. A new stage in that quest, the item in the host inventory and the consumed reference commit together. The visitor keeps their own journal and inventory. The relay currently accepts the plain fixed-placement alias layout used by Anska?s scroll and the three Valthume vessels. Each quest still needs its own start and stage-handler coverage.

The placed High Gate Ruins scroll, `000457AA`, supplies an original interaction for an already-running `dunHighGateRuinsQST`. Its `OnActivate` sets stage 90, completes objective 20 and displays objective 90. In the same quest, the shipped dialogue scripts on INFOs `000B776D` and `000443E9` set stages 10 and 20. INFOs `000B7771` and `000E36BB` each contain a stage 100 completion and item exchange. Playing those branches requires authoritative dialogue selection and delivery of their original INFO fragments. The guest activation test resumes a disposable campaign with its Scroll alias already bound. It uses two admitted party members, an outsider, projected packet epochs and the original High Gate script. Run it against a linked native addon and the owned game data with `node misc/boyhouse/native-smoke.cjs --guest-quest-pickup`.

The activation source inventory can be regenerated from the owned masters and script archive.

```sh
python3 misc/boyhouse/quest_activation_sources.py --data-dir /game-data --output build/quest-activation-sources.json
```

The inventory identifies direct stage calls in explicitly attached `OnActivate` functions on winning placed REFRs. It resolves the handler's target quest and literal or bound integer stage, checks the winning quest defines that stage once, and retains the Papyrus state and activation-parent restriction. The five masters contain 107 such call sites on 76 placements, spanning 71 quest-stage pairs and 43 quests. Four placements have a MISC base, including the High Gate scroll and three Valthume vessels. Branches, scene progression, access to the placement and the rest of each quest need independent validation.

The shipwreck quest's stage-100 fragment completes objective 10. The similarly named jewelry-box PEX requests stage 30 and objective 20 and has no winning attachment in the five masters. The five shipwreck DIALs have no INFO children. Trius's note supplies a BOOK without a quest script. Current evidence provides no ordinary player trigger for that stage.

### Player dialogue stage sources

A player INFO may borrow its response lines from a shared INFO in a Misc/SharedInfo topic. The server follows the winning DNAM link only for text. It evaluates the selected INFO against the original speaker and quest, retains that INFO in choice history, and dispatches its own fragment. The client verifies the shared INFO identity and localized line count in its installed files. Reading uses the selected quest and topic for text substitutions. Shared text requires a client which advertises the native shared-response reader. Direct responses continue to use the original reader.

Run `node misc/boyhouse/protocol-smoke.cjs --projection --player-dialogue --shared-lod` with the five-master test setup to exercise the original blacksmith Lod response. The fixture runs the DA03Start stage 15 fragment as a prerequisite. A visitor then activates Lod in the owner's phase, reads the offered response and finishes the owning INFO, while the owner observes and an outsider receives no dialogue.

The dependency catalog lists `dialogueStageSources` for each quest. It follows a winning custom topic to its dialogue branch, owning quest, attached response script and begin or end fragment. The parser recognizes straight-line bytecode that obtains the owning quest and immediately calls SetStage or SetCurrentStageID on that same variable with a literal stage present on the quest. Each entry includes the original INFO, topic and branch IDs.

Across the five installed masters, the scan found 3,241 call sites in 488 quests. Of these, 701 run at the beginning of a response and 2,540 at the end. For FreeformRiften02 it found responses for stages 20, 30 and both stage-200 outcomes. For FreeformShorsStone01 it found stages 20 and 200. These identifiers select fixtures for multiplayer testing. Offering a response in game still depends on dialogue conditions, prior conversation choices and the player's campaign state.

### New-game registrations

The five original SEQ members in the owned `Skyrim - Misc.bsa` list plugin-relative FormIDs. The scanner preserves each file's order and resolves each word against its source plugin's TES4 master list, including overrides. It fingerprints the source masters, archive and individual members. Run the registration inventory independently with `python3 misc/boyhouse/quest_start_sequences.py --data-dir /game-data`. The tested installation contains 421 words, of which 414 resolve to a winning live quest with the Start Game Enabled flag. The seven unresolved HearthFires words refer to slot 1, which its installed header assigns to Update.esm. Nine flagged quests have no exact registration, including seven HearthFires records. The report identifies each exception.

```sh
docker compose -p skymp-quest-startup -f misc/boyhouse/compose.yaml run --rm --no-deps verify \
  node misc/boyhouse/quest-startup-runner.cjs --catalog build/quest-dependencies.json \
  --scenario new-game-sequence --output build/quest-new-game.json --markdown build/quest-new-game.md
```

With the installed five masters, the isolated native run started 150 of 414 registered quests and reported the first blocker for the remaining 264, with zero test errors. Nine of the 150 executed an authored startup stage. Of the 122 registrations with quest objectives, DialogueTutorial and dunShipwreck04QST both ran stage zero. Of the other 120, 88 first needed a unique NPC role and 16 first needed an explicitly placed reference. A start on this fixture does not establish later player decisions, combat, rewards, or quest completion.

Add `--with-private-references` to measure registered starts with their actual placed references. The disposable runner requests a copy only when the native probe identifies its original FormID, checks the factory receipt, and retries the rolled-back start. Each enriched result lists the requested originals under `materializedReferences`. Use a different output path for the control run. The native fill checks an ALUA's unique winning NPC and single placement or an ALFR's exact winning placed record. It checks the owner's private copy and the authored dead, disabled and reuse flags. Reservation, alias effects and world-query fills still report their own blockers.

On the same server binary and 414 original registrations, the control started 151 quests. Supplying the requested private copies started 161. Both runs returned zero test errors. Two additional quests with objectives, FreeformRiften02 and FreeformShorsStone01, ran their authored stage 10. CompanionsBladeFragmentTracking ran stage zero once its required reference was present. These isolated tests roll back their journals. The character-creation population is measured separately through multiplayer login.

For each exact registration, the native probe independently remaps the SEQ word, attempts startup against the winning QUST on a fresh, isolated campaign, and rolls back. This includes dialogue services such as CreatureDialogueSeeker and player-facing stories such as MS01. The report records the first unsupported alias, script, stage or scene for each attempted start. SEQ membership establishes a registration. Global startup order, quest-to-quest dependencies, and initial placement or alias ownership require additional evidence before a real new character can run this sequence. The live new-character initializer seeds the Story Manager schedule. [xEdit guide to SEQ files](https://tes5edit.github.io/docs/9-mod-utilities.html) and [xEdit SEQ writer](https://github.com/TES5Edit/TES5Edit/blob/dev-4.1.5/xEdit/xeMainForm.pas#L3892-L3915)

#### Opting in fresh campaign starts

With experimental campaign instances enabled, the server can start an explicitly listed original quest with a passive startup or one supported authored startup stage. The example opts in the creature dialogue records for Dremora and Seekers.

```json
{
  "boyhouseInstances": {
    "experimental": true,
    "newGameQuests": ["10074f:Skyrim.esm", "3d47c:Dragonborn.esm"]
  }
}
```

At server startup, the native loader reads the original archive, remaps each registration through its source master, and checks the winning record and its child scenes. An incompatible requested quest is logged individually. Examples include a missing registration, a start scene, a required alias or a startup fragment. The passive record shape contains dialogue filters and inert metadata. Loading the five original masters currently yields 115 candidate records across Skyrim, Dawnguard and Dragonborn. The opt-in grants permission for this one-time startup only. Later mutations use the existing adapter authorization.

A second supported shape has exactly one authored startup stage at index zero, with no stage-zero fragment, completion flag or conditional log. The original quest must attach a single generated quest-fragment script. On character creation the server actually attaches its owned PEX and runs the normal stage-zero startup in an isolated journal transaction for that owner. A missing script or OnInit handler rejects that quest. Only its new quest state, visited stage and private script attachment can enter the final birth journal. The original DialogueTutorial and dunShipwreck04QST records both have journal objectives and match this shape.

A registered quest can also start with an authored stage and fixed reference aliases. On a pristine owner the server resolves each unreserved alias to an initially enabled, unparented, persistent original. It accepts a unique NPC with one winning placement or a forced persistent marker, verifies the original alias/quest script roots, and permits a start-stage fragment only when the bound PEX function has zero instructions. A save contains the authored stage and the stable original form for every alias. Physical operations still require the reference in the campaign owner's current private area.

FreeformRiften02 begins at stage 10 with Sibbi in Riften Jail and Lynly in a different cell. FreeformShorsStone01 begins at stage 10 with Filnjar and a marker in separate cells. The SQLite smoke restores both quests and their alias scripts, enters Riften Jail with two owners and a party guest, and executes Riften's original stage-20 objective fragment. The two owners have different private copies of Sibbi, and the guest sees the visited owner's quest journal. The bulk and explicit modes both initialized 120 of the 414 exact registrations on the tested five masters. Four initialized quests contain authored objectives.

The six-profile test also reopens Riften Jail after a fifth SQLite restart. It checks that each owner gets the same private Sibbi as before, that the first owner retains stage 20 and the second retains stage 10, and that the former guest returns to their own journal. Ten consecutive six-profile runs passed. Database inspection uses a separate process because the native addon and Node link their own SQLite libraries.

In the Sleeping Giant Inn the server now resolves Delphine's current location from her occupied cell, and her private copy recognizes that she already wears the original requested outfit. The single-cell network replay completed 178 original scenes in all 49 test locations. Each run used a host, an invited guest and a player in a separate campaign. The host and guest each received 839 dialogue cues across the corpus and the other player received zero. The harness supplies running quests and speaker roles. Cross-cell scenes and actual client presentation require separate verification.

In the installed game data, the dialogue end fragment on INFO 0x03c4c9 (Riften, DIAL 0x03c48d) and the one on INFO 0x0e49e6 (Shor's Stone, DIAL 0x0e48d2) each call GetOwningQuest and SetStage(20). Both response records check the speaker's base ID, the quest's current stage (10), and a quest-specific global (0). The restart test executes Riften's stage through the server test API. Selecting and completing either response through a player's dialogue menu still needs implementation and verification.

Fresh player creation writes the independent initial quests and the personal Story Manager schedule together in the owner's first private journal. A returning character loads the saved journal, including quests subsequently stopped by gameplay. A revised server list applies on the next character's creation. Run `node misc/boyhouse/new-game-start-smoke.cjs` in the verification container to exercise independent profiles, a skipped scripted quest, a missing registration, and SQLite restarts. The test restores a stage-zero journal and executes the shipwreck quest's original stage-100 fragment to complete objective 10.

A server can opt into all registered quests that pass the native birth checks in one setting. Put the following in the server settings. The source is the five installed masters and their original SEQ files.

```json
{"boyhouseInstances":{"experimental":true,"newGameQuests":"all-supported"}}
```

The server checks the winning quest definitions once at boot and applies the eligible set when a character is first created. Existing profiles keep their saved history. An explicit list of FormDesc keys selects a smaller set. The bulk regression compares the resulting personal journal with individual enrollment of every independently identified original registration, then opens the same SQLite database after disabling enrollment.

With the five tested masters, **120 quests initialized on character creation**. The same 120 initialized when the operator named all 414 registered records individually. The SQLite regression checked three profiles across two process restarts, including a fresh character created after enrollment was disabled.

All 32 concurrent headless logins received the same 120 original quest starts in separate personal journals. FreeformRiften02 and FreeformShorsStone01 each recorded their original stage 10. Their four named roles keep original placed-reference identities at birth. Two owners who later entered Riften Jail obtained separate private copies of Sibbi. On an invited visit the guest saw the host?s original stage-20 objective and recovered their personal progress after leaving. In an altered area an invited guest then ran the original stage-100 fragment of dunShipwreck04QST through the trusted stage driver. The host and guest saw the quest and objective 10 complete. The other 30 profiles retained stage zero. On leaving and reconnecting, the guest saw their own stage zero and the host retained stage 100. This checks the original fragment, its objectives, party isolation and recovery. The player action inside Skyrim that ordinarily triggers the fragment still needs an in-game playthrough.

### Actor dialogue across the five masters

The verification suite also reads the winning quest's `ENAM`. For each `ADIA`
quest it allocates private copies of Hulda and Mikael from their original
placed actor references in the Bannered Mare. A third actor owns the disposable
campaign. The native server checks that both NPCs belong to the same
campaign and cell, resolves the cell's
location, and looks up the quest in the winning Story Manager tree. Its
per-quest trace records how far this particular encounter went. A failed
location check, for example, can be the correct result for a conversation
authored for another city. The current location comes from the shared cell.
For an interior unique NPC, the editor-location check follows its authenticated
original reference and verifies the placement against the location's unique-NPC
entry. It can therefore distinguish where an NPC is now from where it began.

```sh
docker compose -p skymp-quest-startup -f misc/boyhouse/compose.yaml run --rm --no-deps verify \
  node misc/boyhouse/quest-startup-runner.cjs --catalog build/quest-dependencies.json \
  --scenario actor-dialogue --contrast build/quest-startup.json \
  --output build/quest-actor-dialogue.json --markdown build/quest-actor-dialogue.md
```

`--contrast` shows what changed when the two NPCs were supplied. The other
quest records repeat the forced-start test as controls. For regression checks,
use `--compare` with an earlier report from the same scenario. The
[actor-dialogue results](QUEST_ACTOR_DIALOGUE_BASELINE.md) give the five-master
counts. The [TES5Edit definitions](https://github.com/TES5Edit/TES5Edit/blob/dev-4.1.5/Core/wbDefinitionsTES5.pas)
describe the node parent and sibling links, conditions and ordered quest entries.

### Selecting a quest from a conversation

The headless addon accepts `probeActorDialogueSelection(ownerId, actor1Id, actor2Id)`. It checks two unassigned NPCs in the owner's fresh private startup campaign and returns a selection trace without requiring a target quest or an enrolled adapter. The trace identifies the first startup attempt, the first unresolved decision, or exhaustion of the event tree. The targeted startup probe uses the same selection before it fills aliases or executes a stage.

The selector follows the winning event node, branch and quest conditions, authored sibling links and quest-entry order. A disconnected or ambiguous branch can be excluded when every possible descendant is known to reject this encounter. An unknown condition or an eligible quest in an ambiguously ordered branch keeps the decision pending. A definitively false required event alias can release the entry so the next candidate is considered.

The startup VM can fill actor-dialogue reference aliases from R1 and R2 and location aliases from L1. It validates each actor through the owner's original-reference binding and evaluates supported candidate filters. For a named unique NPC alias, the server checks the NPC base, its unique placed reference and the owner's private copy. A quest can bind a participant again when the named alias has Allow Reuse in Quest. The per-quest report retains the selection, original form IDs and reuse decisions. Ordinary gameplay still needs to deliver these events and retain selection history. A trusted driver can now play eligible dialogue scenes after a quest starts.

Run the isolated smoke test after the server build using the verification environment. It opens the five masters by themselves, then uses temporary plugins to test startup, fallback and reuse in both speaker orders. One plugin changes only the route to the original Bannered Mare quest and verifies all four role bindings up to its scene request.

```sh
docker compose -p skymp-quest-startup -f misc/boyhouse/compose.yaml run --rm --no-deps verify \
  node misc/boyhouse/story-selection-smoke.cjs
```

### Party dialogue playback

With `boyhouseInstances.experimental` and `boyhouseInstances.projection` enabled, a trusted server gamemode can play a scene for the owner and acknowledged visitors to the owner's current instance. The winning scene and quest records supply the dialogue topics, order and actor aliases. The running, enrolled quest supplies the saved identities of the speakers. Each recipient must have acknowledged the matching private NPC in their current projection. A phase change invalidates a running scene.

To enable automatic pacing, generate a metadata index from the same five masters and stock English voice archive used by the clients. Run the generator from the repository root.

```sh
python misc/boyhouse/scene_voice_timing.py --data-dir "/path/to/Skyrim/Data" --all-scene-topics --output scene-timing.json
```

Copy the resulting JSON to the server. Set `boyhouseInstances.dialogueTimingFile` to its path in server-settings.json. The server verifies the order and SHA-256 hashes of its own masters. The voice archive stays on the generating machine. The generator accepts only topics for which it can measure every supported single-response INFO variant in the supplied archives. It follows a single shared-response link (INFO `DNAM`) to the original INFO that supplies the recorded response. Conditions on the referring INFO still belong to Skyrim's dialogue selection. The generator records the longest measured single clip across candidate INFOs and observed English voices, rounding up to milliseconds. Overridden response records, competing assets on a shared-response link and unsupported playback fields remain ineligible. [Skyrim record definitions](https://github.com/TES5Edit/TES5Edit/blob/dev-4.1.6/Core/wbDefinitionsTES5.pas), [Skyrim voice asset importer](https://github.com/maxkagamine/Serifu.org/blob/master/Serifu.Importer.Skyrim/SkyrimImporter.cs)

For scenes with several responses in one INFO, add `--response-sequences scene-response-sequences.json` to the generation command. This optional report lists the source INFO, response ordinals in authored order, measured clip lengths per observed voice and the sum of those rounded lengths. Every response must have a verified audio file for each listed voice. The archive does not establish the time Skyrim spends between those clips. The server timing index therefore omits these topics. Reliable automatic progression for them still needs verified engine timing or playback completion feedback.

A trusted quest driver can use the following call after authorizing the scene.

```js
const playback = mp.playCampaignSceneDialogue(ownerId, questId, sceneId);
await playback.finished;
```

`playback.cancel()` stops future cues. The clock waits through the last topic and releases its scene lock when the final interval ends. For a driver that already controls action timing, `mp.beginCampaignSceneDialogue(ownerId, questId, sceneId)` returns a cursor with `nextActionIndex`, `advance(expectedIndex)` and `cancel()`. The calls prepare and present dialogue for an already-running quest. Natural Story Manager starts, interruption rules, scene fragments and quest-stage completion still need their own lifecycle handling.

The client submits each topic with Skyrim's `ObjectReference.say` on the loaded private NPC. It consumes cues in order, drops stale epochs and waits up to five seconds for a missing speaker. When the next timed slot arrives it discards any unpresented cue from the previous slot. Each Skyrim engine selects its own eligible INFO. A completed server clock measures the end of the allotted interval. Audible response agreement, lip sync and the exact cutoff when a player leaves still need in-game verification.

The verification environment can exercise the timed scene with 32 headless connections. Place the generated index in the scratch checkout at `build/voice-timing.json` and run the command below.

```sh
docker compose -p skymp-dialogue -f misc/boyhouse/compose.yaml run --rm --no-deps verify \
  env BOYHOUSE_DIALOGUE_TIMINGS=/src/build/voice-timing.json \
  node misc/boyhouse/protocol-smoke.cjs --projection --dialogue --community
```

### Replaying original scenes in bulk

The verification script derives test inputs from the winning records in the five masters. For every representative ADIA auto-start scene, it looks for authored unique NPC aliases with exactly one placed actor reference per base. The resulting manifest includes each original reference, cell, worldspace and position. The test creates a disposable campaign from those records, seeds its saved roles, and calls the production scene planner. Every successful plan must match the authored phase order, topics and private speaker copies. A scene's actions can be stored out of playback order. The planner follows the start and end phases, preserves each original action ID, and advances through empty unconditional phases. The test preserves disabled actors and records transitions it cannot reproduce.

With an English timing index, the verifier drives the production clock with simulated time for eligible groups whose speakers share an original cell. A separate network harness starts real server connections for each original cell and uses the trusted cursor to check packet delivery in bulk. The host and invited guest must receive the expected topics on their private speakers, and the player in a separate campaign must receive none. This network pass advances actions explicitly to check delivery across many scenes quickly. The 32-client timing test above measures elapsed time for a complete conversation.

Run these commands from the root of the built verification environment.

```sh
bash misc/boyhouse/scene-replay-fixtures.sh /game-data > build/scene-replay-fixtures.json
node misc/boyhouse/scene-replay-smoke.cjs --fixtures build/scene-replay-fixtures.json \
  --timing-index build/voice-timing.json --out build/scene-replay-measured.json
node misc/boyhouse/scene-network-replay.cjs --fixtures build/scene-replay-fixtures.json \
  --plans build/scene-replay-measured.json --out build/scene-network-report.json
```

The native and network checks can also run without a timing index. Omit `--timing-index` when measuring planner and packet coverage alone. Each case starts at a restored quest journal. These tests leave ordinary quest selection, in-engine voice selection, and quest completion as separate checks.

### Planning simultaneous dialogue directions

Use the directed fixture and replay options together to check the native v2 planner on original dialogue scenes.

```sh
bash misc/boyhouse/scene-replay-fixtures.sh /game-data --directed > build/scene-directed-fixtures.json
node misc/boyhouse/scene-replay-smoke.cjs --directed --fixtures build/scene-directed-fixtures.json \
  --timing-index build/voice-timing.json --out build/scene-directed-report.json
```

The report records each verified voice topic and every actor and target from the original phase. It counts scenes with headtracking alone, those requiring the actor to turn, and those with overlapping topics containing winning INFO records. Joining these results to the optional timing index establishes whether the data includes a measured duration for every topic. Packet delivery, rendered movement, response selection and quest progression each require separate verification.

## Implemented journal foundation

- The owning character's existing change form persists a private, versioned quest journal. Keys use native `FormDesc` format, for example `4e50d:Skyrim.esm`; the inventory scanner uses a different display format.
- In shared space, a character reads/writes their own history. Inside `campaign:<owner>:<area>`, an admitted character reads/writes the owner's history. Leaving, being kicked, or recovering from a disconnect restores access to personal history without copying host progress into it.
- Visited stages, highest stage, lifecycle flags, and objective visibility/completion/failure are explicit. Unknown records, nonexistent stage/objective indices, stale revisions, malformed saves, and oversized saves are rejected before the single change-form update.
- Twenty-three Quest methods are registered with the server Papyrus VM. They operate on journal state; they do not yet implement vanilla quest execution. Script contexts capture character lifetime and both character/owner instance epochs. A latent stack cannot write after either participant leaves and re-enters the same instance.
- `GetQuestRunning`, `GetStage`, `GetStageDone`, and `GetQuestCompleted` condition functions use the selected actor's campaign. Their indices follow [TES5Edit's definitions](https://github.com/TES5Edit/TES5Edit/blob/dev-4.1.6/Core/wbDefinitionsTES5.pas). This supports these predicates in the existing condition evaluator; it does not add a dialogue engine or fix its other unsupported conditions/run-on types.
- Experimental servers publish read-only journal snapshots to subscribed clients. Connection identity selects the actor. A subscription nonce and increasing sequence reject old connection/party snapshots; context epochs permit switching to a different campaign with a lower revision. Errors clear the client projection. Unchanged journals are not resent.
- The forked client subscribes on connection and exposes `mp "bh journal"` for diagnostics. It does **not** invoke local `Quest.SetStage`, which would run unsupervised client fragments and potentially duplicate effects. The native Skyrim quest menu is not integrated.

## Trusted server API

### Transactional stage fragments

`mp.set(actorId, "questExecuteStage", { quest: 0x4e50d, stage: 100, expectedRevision: 7 })` executes an original stage through the isolated runner. This is a trusted gamemode API, not a network command. It requires the same per-campaign adapter opt-in as journal mutations. Configure `archives: ["/game-data/Skyrim - Misc.bsa"]` to supply owned scripts, outside the public data directory. Script storage precedence remains loose scripts, configured archives in order, then bundled assets; a release must pin that content explicitly.

The runner now implements:

- Bounds-checked QUST VMAD versions 4/5, both object layouts, properties/arrays, stage/log-entry bindings, and alias script metadata. Parsed values own their storage. Alias VM objects and attached scripts now have campaign identities; world filling and lifecycle remain partial (see below).
- Fresh, campaign-scoped quest objects and a strict VM for each transaction. Identical quest form IDs in different campaigns do not share Papyrus identities or variable maps.
- Original PEX loading, including BSA decompression. The reader checks headers, bounds, string-table indices and call argument counts, handles absent debug information, and distinguishes parameters from locals.
- Conditional log-entry selection using the four quest predicates, campaign globals, conditional quest script variables, and the six bounded physical/faction/reference-identity predicates below, in the host's context for guests. Unsupported condition functions, run-on contexts, and log flags are rejected. Matching fragments execute in log-entry order; the complete-quest log flag updates the same transaction.
- Primitive variables, shared arrays, script state and quest-object references persisted with the journal. Variables are qualified by attached script and declaring class; references use stable plugin/form keys. Private VM state is omitted from client snapshots. Resetting a quest clears its saved script variables and collects arrays only when no other script references them.
- Campaign-owned GLOB objects and `GlobalVariable.GetValue`, `GetValueInt`, `SetValue`, `SetValueInt`, and `Mod`. Defaults come from owned FLTV records; writes use float32 storage, stable plugin/form keys and the same transaction as stages/variables. A quest reset preserves global effects. The scoped runner's `GetGlobalValue` condition (index 74) sees earlier uncommitted writes, including during nested stages. Global values remain private server state; native client/NPC world projection is not implemented.
- `GetVMQuestVariable` (index 629) reads the owned CIS2 variable name from the active campaign's conditional quest script. Int/Float/Bool declarations, case-insensitive names, inherited variables, PEX defaults and persisted values are supported. Conditional flags come from each PEX's own user-flag table. The target must be running and adapter-enabled; missing/ambiguous scripts, nonconditional variables, type mismatches and nonfinite values fail the transaction. This does not initialize a quest or run property getters.
- Stage conditions may compare against a GLOB (`UseGlobal`). The comparison is resolved in the same campaign immediately before each log, so earlier fragments' uncommitted writes affect later branches. Other special condition flags remain unsupported. Regressions use MQ101's original faction-path conditions and CWObj's original cross-quest/global comparisons with controlled fragment bodies, including character reload, guest isolation and rollback. They are condition tests, not playthroughs of those quests.
- `GetDisabled` (35) and `GetItemCount` (47) accept explicit Run On Reference targets; `GetDead` (46) also accepts Run On Quest Alias when the owning quest's existing alias resolver supplies a logical actor reference. Alias ID zero is valid and comes from CTDA byte 28, not the reference field at byte 24. PlayerRef resolves to the campaign owner; other evaluated targets require a bound private copy in that owner's current area. Evaluated missing copies, empty or unsupported alias fills, and nonactor `GetDead` targets fail the transaction. Implicit Subject/Target, dialogue, scenes, package conditions, and alias-fill condition execution remain unsupported.
- Physical conditions use tracked reference snapshots and the transaction's staged inventory/visibility values. Item counts require initialized private inventories and the same concrete-item subset as inventory natives (including carryable lights, excluding FormLists, leveled lists and currently keys). Counts above signed-int32 range fail; comparisons retain exact integer counts. The compiler validates every selected-stage clause, including clauses skipped by OR. Comparison globals, item metadata and explicit target record types are checked before each log's short-circuit evaluation: non-player targets must be live placed REFR/ACHR records, and `GetDead` requires ACHR. Skipped branches do not resolve private copies or fill aliases. These predicates do not add death simulation, visibility propagation or alias lifecycle effects.
- `GetIsAliasRef` (566) compares exact reference identities, not their base objects. It accepts explicit Run On Reference or Quest Alias and a signed nonnegative owning-quest alias ID in parameter 1; zero is valid and the parameter is never remapped as a FormID. Populated endpoints resolve to tracked campaign references. A proven empty reference alias returns false; missing aliases, location aliases, unsupported fill strategies/effects, missing private copies and cross-phase targets still fail. OR-skipped clauses do not fill aliases. Implicit subjects, other run-on contexts and non-stage evaluation remain unsupported. Owned tutorial condition fixtures do not establish their alias lifecycle or quest playability, and `GetIsID` is not enabled by this change.
- Nested `SetStage`/`SetCurrentStageID` calls execute target fragments in the same VM, campaign, instruction budget and transaction. Cross-quest calls require the target quest's own adapter opt-in. Ordinary visited stages do not rerun; authored repeatable stages can execute again as described below. Invalid targets and failures roll back every affected quest. `Start`, `Stop` and `Reset` execution still require lifecycle/event support.
- One in-memory commit for journal changes, script variables, supported inventory effects and the private-copy visibility subset described below. Unsupported natives, missing bindings, stale contexts, invalid property targets, invalid array access, runaway execution, and latent calls throw before publication and discard the transaction. A VM-wide instruction budget also covers nested calls and synchronous inventory handlers. Postcommit replication failures quarantine observers; they do not undo an already published reward or visibility change.

Original MQ102 stage 100 and DA04 stage 5 are execution fixtures. The DA04 fragment displays objective 5; a guest's execution changes only the host's journal. MQ102 stage 100 has no visible objective effect from a fresh journal. Other stages reach cross-quest adapter gates, map-marker effects, alias operations and nested lifecycle execution. Their first failure can move as earlier dependencies are implemented. Those operations fail rather than being omitted. These fixtures do not start or play the quests: no initialization events, complete alias filling/effects, dialogue, scene execution, rewards, or world overlays are supplied.

VM save schema 6 separates script roots, a campaign-local array heap, campaign globals, resolved alias bindings, and explicitly captured script stacks. Schema 2/3/4/5 saves and legacy inline saves migrate on a successful transaction. Multiple variables/scripts retain one allocation across fragments and character reloads, including mutations through a script whose other sharers are unloaded. Equal-valued allocations remain separate; null and empty arrays remain distinct. Unreachable allocations are collected. Papyrus equality compares array identities and recognizes typed null arrays as None. The runner remains an experimental subset; persistent quest jobs, timers and object lifecycle are unfinished.

### Saved script stacks

The interpreter exposes explicit `StartResumableFunction` and `ResumeFunction`
host entry points for an attached script function. An admitted native can request
a terminal suspension with an operation token and result type. Each frame records
its stable receiver identity, script attachment and implementation, function kind,
function/state, call instruction, and typed locals/parameters. A single campaign
scope, operation token and instruction budget cover the leaf and all its callers.
Resumption supplies the native result and continues after the saved call; it
does not rerun the instructions before that call.

Every script in the attachment's inheritance chain has a streamed SHA-256 of
its current executable metadata. Restore preflights the entire saved stack:
hashes, receivers and campaign scope, local layouts/types, call destinations,
caller links and remaining budget, before executing the leaf.
The hash includes code, declarations, defaults, properties and flags; it omits
nonexecuting build timestamps, debug information and documentation. It is an
execution identity check, not a content migration or a complete mod manifest.

Schema 6 stores stacks with a versioned, bounded codec: at most 128 frames and
65,535 locals/parameters across the stack. Schema 5 leaf nodes migrate only if
their old shape is valid; unknown fields or versions are rejected. Local-only
arrays in any caller remain heap roots; locals and script fields sharing an
array retain one allocation after reload. Taking a stack checks its scope and consumes its pending token;
a second take fails. Put/take validate a candidate before changing the heap.
Reset refuses outstanding frames until cancellation and dependency semantics
exist, including frames whose scope alone does not reveal every referenced quest.

This entry path supports nested methods, static helpers, inherited Parent calls,
and property getters/setters. Resumption returns through callers in order; a
second suspension retains the callers that have not run yet. A setter's return
does not overwrite its input operand. Saved self/local receiver links are
validated; a mutable field is not re-dispatched because a callee may have changed
that field before suspension. Native C++ caller work is not serializable:
nested native-to-script-to-native suspension remains rejected.
The admitted native itself must use the request as terminal control flow; it must
not suppress the request or expect C++ code after the await to run on resume.
Ordinary strict-mode promises remain rejected. The host is responsible for
rebinding stack policy and committing token consumption, resumed effects and any
replacement frame in one campaign transaction.

The existing `ExecuteStage` API remains synchronous. The experimental durable
coordinator below uses these entry points for child stages and elapsed waits.
Start/Stop/Reset and positive waits in event/load handlers remain unsupported.
Lifecycle ordering and other native operation delivery remain unfinished.
See [STORAGE.md](STORAGE.md).

### Durable stage work

`world.GetQuestJobs()` exposes a trusted C++ `QuestJobRunner`. `Submit` accepts a
campaign actor, unique command string, quest and stage; `Inspect` reports that
command's status. `Resume` accepts a pending external token and completion;
`Advance` executes one ready internal segment. These APIs
are not client packets or addon bindings. The explicit metadata/script overloads
are fixtures: only they register `FixtureAwait.AwaitBool`, with a bounded string
key and Boolean result. The ordinary overload pins owned content and supports
queued `Quest.SetStage`/`SetCurrentStageID` calls from resumable fragments.

Every segment creates a fresh isolated VM inside `AtomicJob`, saves script
fields, shared arrays, complete caller stacks, the selected log/fragment and
pending inventory events, then seals an exact durable save receipt. A resumed
log does not repeat its condition, QSDT completion or earlier fragment effects.
The next operation token and cumulative instruction/work budgets survive reload.
Inventory handlers remain synchronous and drain in original FIFO order only
after the root stage finishes, including events created by its descendants.
A latent handler or another nested native-to-script wait still fails explicitly.

An authored child-stage call checkpoints its parent before entering the child.
After that receipt is durable, `Advance` runs the child in a fresh segment. A
completed child is saved separately; only after its own receipt is durable can
another `Advance` consume its Boolean result and resume the parent. Child stages
share the campaign heap, arrays, event queue and aggregate execution limits.
Each invocation has its own saved cursor, scope and parent link. The work stack
is bounded to 128 stages and the root to 256 total awaited operations. Reentry
into an unfinished repeatable ancestor is rejected; distinct stages and
sequential repeats are supported. Ordinary synchronous `ExecuteStage` and
inventory-handler stage calls retain their existing behavior.

Private journal schema 2 adds validated job state; its nested work codec is now
schema 3 and reads previous work schemas 1/2. It preserves typed Boolean/None
completions, timer requests, scheduling intent and content provenance. Migrated
jobs stay manual; they do not silently begin executing. Ordinary untouched journals
remain schema 1. Public snapshots explicitly project the existing schema-1
progress/context fields, excluding jobs, operation tokens and the VM. Job and
stack ownership, outer fragment binding, content signatures and budgets are
validated together at commit. Failed resumed execution keeps the last saved
checkpoint and effects intact. The automatic scheduler quarantines a failing
job for the current process lifetime. A trusted host can call `Retry` after
addressing its cause; reconstruction may retry it once again.

`Pending` exposes no operation token or final result. `Ready`, `Sleeping`,
`Waiting` and `Completed`
are visible only after the matching receipt becomes durable. After a fresh
server loads persisted jobs, their saved state replaces process-local receipts.
`Ready` exposes no child completion token; the host calls `Advance`. A pending
internal child or timer result cannot be supplied through Boolean `Resume`. Duplicate commands
and consumed completions report existing work; conflicting values fail.
Operation tokens are campaign-scoped; a future external dispatcher must include
the owning campaign in its delivery/deduplication identity.
Clearing a world stops its coordinator: recovery requires a fresh server after
the previous writer has shut down, rather than reusing abandoned write state.

The signature covers ordered complete-master SHA256 values, plugin mapping,
raw quest fields, supplied VMAD metadata and executable script hashes. Production
scripts are pinned once per coordinator; master hashes are cached per immutable
loader. Fixture signatures also pin the entire metadata override map, including
completed child quests. Every live ancestor's adapter must remain enabled before
another segment executes. Master files must not change while loaded. Changed content is refused,
not migrated. The initial full script parse/hash is not yet a performance-tested
startup path.

Up to 128 roots (at most 16 stages) can remain live in one campaign, each with its own
continuation and timer. Exactly one transaction executes at a time, and every
mutating admission or segment waits for the owner's latest save receipt.
Ordinary quest mutation and private-reference allocation cannot overwrite live
work, including a character's personal history while visiting another host.
This does not provide a global gameplay lease over every physical action.
Legacy command history retains its 256-entry cap; numbered requests use bounded
recent results and permanent compact retirement records. Real event ingress,
causal inventory notification release, lifecycle semantics and real-client
playthroughs remain required for full quest support.

### Elapsed waits and automatic scheduling

Managed `Utility.Wait` and `WaitMenuMode` use continuous server time: a player's
menu does not pause everyone else's shared world. Both resume with `None`.
Non-positive finite durations complete immediately, without allocating a timer;
positive durations multiply in float32 and truncate to milliseconds, with a
one-day cap before integer conversion. A positive duration below one millisecond
still yields through a saved timer. Nonfinite values are rejected. The distinction
between elapsed seconds and `WaitGameTime`'s hours is present in the
[vanilla Utility script](https://raw.githubusercontent.com/ianpatt/skse64/master/scripts/vanilla/Utility.psc).
The elapsed implementation was also checked against the owned executable;
the upstream placeholder game calendar is not enabled in this runner.

Each timer stores its issued UTC time, deadline and duration under
`utc-deadline-v1`, alongside the continuation and preceding effects. Its exact
receipt must become durable before resumption, even when the deadline passed
while storage was delayed. A live countdown uses the monotonic sample captured
at the native call, so later wall-clock corrections do not accelerate it.
Recovery credits downtime using saved UTC, clamps remaining time to the original
duration, then uses a fresh monotonic anchor. This recovery policy assumes a
trustworthy UTC clock: a forward correction across a restart can shorten a wait;
a rollback can extend it by up to the original interval. No arbitrary clock-jump
guarantee is claimed. Clock objects/VM stacks/native callbacks are never saved.

Owned-content submissions opt into `WorldState::Tick` scheduling. Loaded owners
are indexed once; the pump does not scan all world forms. Each pass considers
at most 64 campaigns and executes at most eight segments, with one attempt per
campaign in round-robin order, then rotates across that campaign's live roots.
Each root has a separate monotonic timer anchor and quarantine. Pending receipts,
sleeping timers and external
waits use cached fast paths. The original initiating actor and campaign context
must still be available; another actor is never substituted. Content, adapter,
or script failures quarantine that job without stopping other campaigns.
This bounds segment counts, not worst-case CPU time within one segment; real
32-player latency and initial full-content parsing still need measurement.

Fixture submissions remain manual unless explicitly requested otherwise. An
automatic fixture must match its injected scheduler content before committing;
after recovery it waits until that provider is supplied. Persisted content mode
also guards manual APIs. Clearing the world stops scheduling, and changing or
detaching storage is refused while any personal job remains active. No addon or
client packet yet submits these jobs, and positive event/load-handler waits
still require saved recipient/attachment cursors.

### Repeatable stages and lifecycle metadata

The runner honors the owned QUST `AllowRepeatedStages` flag for a running quest.
Each authorized repeat re-evaluates its log conditions and executes eligible
fragments. Visited-stage history remains unique and the highest stage never
decreases. Each repeat advances the journal revision, including a fragment that
only adds an inventory reward without changing VM variables. A retry with the
previous `expectedRevision` is refused by the addon. Commands without a revision
are deliberate invocations, not automatically deduplicated network requests.

Sequential nested visits are supported. Reentering a still-active repeatable
stage requires the engine's asynchronous completion model and is refused with
rollback; it is never silently treated as an ordinary visited-stage no-op.
Stopped repeated visits require startup support and are refused. Unsupported
effects, stale contexts and later fragment failures roll back the revision and
all staged effects together. Ordinary state-only `questCommand` setters remain
idempotent and do not execute repeats.

Stage visitation precedes log conditions. The QSDT completion flag takes effect
before its fragment, so script queries observe completion in that transaction.
Completion does not stop the quest; Miscellaneous quests retain their active
flag, and completing an already-completed quest does nothing. A valid stage
without log items records visitation but returns false. Ambiguous duplicate
authored stage indices are refused instead of merging their log lists.

`QuestLifecycleData` owns and bounds-checks the exact DNAM flags, priority,
type and unknown bytes, ENAM event identifier, ordered stage indices/flags,
and separately scoped dialogue/story conditions. Stage/objective/alias
conditions cannot become quest-start conditions. Unknown metadata is retained
for future lifecycle gates. The owned catalog has 126 repeatable quest records;
this is metadata coverage, not 126 playable quests.

The lifecycle audit uses the owned 1.7.104 executable identified in
[CLIENT_RUNTIME.md](CLIENT_RUNTIME.md). Native Start can wait for startup and
accepts an already-running quest; its restart veto depends on RunOnce and the
instance history, not simply completion. Stop requests shutdown without waiting
for it. Reset can restart or shut down according to configuration. Non-RunOnce
startup resets quest and alias VM instances, and stage completion waits for log
callbacks. Those behaviors require durable lifecycle jobs, script continuations,
alias effects and correct event ordering. The isolated runner still rejects
Start/Stop/Reset; raw journal flags are not an implementation of these natives.

### Campaign forms and alias subset

The isolated runner represents static forms as `(campaign owner, original FormID)` and aliases as `(campaign owner, quest, alias ID)`. These are logical Papyrus objects, **not live NPC/reference clones**. `Game.GetPlayer` binds canonical PlayerRef to the campaign owner even when a guest triggers execution. `Game.GetForm`, `Form.GetFormID`, `ObjectReference.GetBaseObject` and `Actor.GetActorBase` read owned static identities; dynamic form lookup is rejected until campaign allocation exists.

Placed reference objects now bind their original base/reference scripts to the
campaign VM. Reference properties override base properties, with every object or
array element mapped through the plugin that supplied it. Both removed-script
flags and removed properties are honored. NPC `UseScript` inheritance follows
deterministic NPC templates. When inheritance reaches a leveled list, it uses
the bound campaign copy's persisted template selection; it never rerolls during
script loading. Missing selections, cycles and invalid bindings fail. Missing attached PEX is an error, including when encountered
while resolving a reference property.

Reference script variables and arrays persist under `reference:<FormDesc>/<script>`
roots in the same transaction as the journal. Different quests in one campaign
share that reference's state; resetting a quest preserves it. Host/guest histories
stay separate, character reload retains it, and fragment failure rolls it back.
Resolving these logical bindings does not instantiate NPCs or dispatch events.
Explicit private copies have the limited load dispatcher described below;
ordinary global-VM world mutations remain prohibited. PlayerRef base bindings and
active-magic-effect instances remain unimplemented. Content migration and
reference retirement still need explicit lifecycle handling.

The strict campaign VM scopes method calls to their declared receiver and
executing attachment. Inherited calls retain virtual `self` dispatch; explicit
`Parent` calls stay within that attachment's parent chain. Native declarations
must reach a registered implementation, never execute an empty PEX body. State
is shared with inherited methods in the same attachment. Shared engine helpers
such as `Quest.SetStage` use their registered campaign implementation when several
attachments inherit the same declaration; distinct script implementations remain
ambiguous. State and method names are case insensitive, and explicit state
callbacks use their actual receiver. Resolved `self` property operands retain
their attachment too.
Inheritance cycles, missing parents, invalid calls and ambiguous bindings fail
the transaction. Casts can reach a unique attached custom-script ancestor.
Dynamic script-handle identity across casts/assignments is not persisted yet;
ambiguous sibling inheritance remains unsupported rather than choosing by
attachment order. These changes do not add lifecycle/event scheduling or durable
latent execution.

`Quest.GetAlias`, alias `GetOwningQuest`/`GetID`/`GetName`, reference alias getters and `LocationAlias.GetLocation` are available. VMAD alias properties and `GetAlias` share one object identity. Attached alias scripts load from owned PEX and persist separately from quest scripts. Resolving an object does not dispatch initialization, fill or other lifecycle events.

For an adapter-enabled running quest, target getters can resolve forced references/locations, unique actors with exactly one winning nondeleted reference, and external aliases. Resolved targets persist as stable plugin/form keys; explicit empty bindings remain distinct from unresolved aliases. Stopped/unstarted quests return None. Unknown fills, conditions, creation, propagation, ambiguous actor references and cycles fail the transaction. Reflection alone does not fill aliases. Alias flags, reservations, factions, inventory, spells, packages and other lifecycle effects are retained as metadata but **are not applied**. These APIs remain inside the existing experimental adapter boundary, with no vanilla adapters enabled.

The bounded metadata parser reads every owned quest alias, including signed creation descriptors, reference/location distinctions, optional legacy inventory counts, conditions and unknown fields. The owned catalog contains 14,514 reference aliases and 1,237 location aliases. This is format coverage, not playable quest coverage.

Alias bindings, alias-script variables, globals and journal changes commit together with supported inventory and visibility effects. Failure before publication discards the staged effects together. Character reload retains bindings; quest reset removes that quest's bindings and script roots while preserving other quests and campaign globals. Broader live world-state transactions remain future work.

### Inventory effects and explicit private references

The isolated runner implements partial `ObjectReference.GetItemCount`, `AddItem`
and `RemoveItem` for concrete base items. Reads see staged changes; transfers
preserve the inventory model's extra data. PlayerRef means the campaign owner,
including when a guest triggers the fragment. Other references must have an
explicit, validated `CampaignReferenceBinding` to a dynamic copy in the owner's
current private phase. Shared originals and other players cannot be targets.
Bindings persist with a random character identity to prevent a reused character
FormID from resolving old copies. This does not allocate copies automatically or
solve orphan visibility and instance naming after character-ID reuse.
Binding refuses a copy with existing shared-VM script instances. Bound copies
reject ordinary script initialization and shared-VM event entry; unsupported
external events cannot silently run their scripts in the global VM.

### Physical reference queries and visibility mutations

The isolated runner adds ten partial queries: `GetPositionX/Y/Z`,
`GetAngleX/Y/Z`, `Actor.IsDead`, `GetDistance`, `GetParentCell`, and
`GetWorldSpace`. Coordinates and angles come from authoritative server snapshots
(angles are degrees), not a client engine read. PlayerRef resolves to the
campaign owner; other physical references require an explicit private-copy
binding. Reads participate in the journal transaction and validate registered
lifetimes, phase epochs, saved state and binding identity before commit, even
when only the quest journal changes. They see staged inventory/visibility writes.

Distance requires the same interior or worldspace and finite, representable
coordinates. `GetParentCell` accepts a stored CELL; a WRLD-only exterior location
is refused until there is a campaign cell index. `GetWorldSpace` resolves a WRLD
or an exterior CELL's owned parent, and returns None for an interior. These are
native-method subsets; spatial condition functions, general spatial
queries, movement and AI behavior remain separate work.

`IsDisabled`, `Enable`, `Disable`, `EnableNoWait`, and `DisableNoWait` form the
five-method visibility subset. Mutations require a bound non-player copy in the
owner's private phase and `fade=false`. Changing a root propagates the authored
same or opposite state through its bound private descendants. The entire group
must resolve and pass lifetime checks before the first change is staged. Direct
changes to a controlled child, groups larger than 4,096 references and links
with pop-in or unknown flags are refused. A group containing an unsupported
placed record, such as a hazard, is also refused. Occupied references and actors
with disable callbacks, pending snippets or respawn work are also rejected.
Supported calls stage state until commit; they do not invoke the ordinary
shared-reference Enable/Disable path or allow latent execution.

A net visibility change requires atomic storage and an installed projection
barrier. The native barrier captures every connected assigned actor in the
private phase, rejects legacy clients without packet epochs, and closes all
gameplay gates before calling the projection preparation hook. Every observer
must advance its token while connection identity, actor lifetime and phase epoch
remain unchanged. The journal, VM, inventory, visibility, grid membership, host
leases and pending save batch then publish together; subscription reconciliation
and fresh manifests/baselines follow while gameplay remains blocked. Publication
may rotate tokens again, or defer until client hello. Only a valid current-token
projection acknowledgement releases gameplay.

Every entered preparation has paired cleanup, including preparation exceptions.
An abort, reconciliation failure or failed publication receipt quarantines the
captured connections and attempts to close them. Delayed acknowledgements cannot
reopen a quarantined native gate; cleanup does not close a replacement connection
that reused a numeric user slot. After publication, failure is reported as
desynchronization rather than pretending committed state rolled back. Save ticks
still run asynchronously: these acknowledgements do not establish disk durability
(see [storage limits](STORAGE.md)).

A fresh enable can trigger first-subscription `OnLoad` while the outer visibility
barrier is still active. A visibility mutation in that nested load is refused;
the outer change has already committed and observers are quarantined. Deferring
or queuing that lifecycle work remains unimplemented. Fade, streaming missing
enable-parent dependents, latent continuations, full event lifecycle and native multi-client
quest acceptance remain open. These partial methods enable no quest adapters and
certify no quests.

### Private reference loading and recovery

The first player subscription to an explicitly bound copy runs a scoped load
transaction before publishing that subscription. `OnInit` runs once per original
reference in the owner's saved campaign; `OnCellLoad` and `OnLoad` follow it.
Reference scripts receive all three events. Matching scripted reference aliases
of running, adapter-enabled quests receive the load events, but not the target's
`OnInit` (alias initialization belongs to quest startup). Inventory events caused
by these handlers drain within the same transaction and execution budget.

Initialization markers, script state and supported inventory effects commit
together. A failed handler leaves the load retryable without retaining its
reward or initialization marker. The private `referenceInit` ledger field
survives restart and is omitted from the client journal projection. This hook
covers the first subscription in each server process, not a complete engine
cell attach/detach/unload lifecycle or a durable external event queue.

Saved private copies restore directly, without rerolling their inventory,
resetting attributes, opening character creation or scheduling dead NPCs to
respawn. Copies may load before their owner; their scripts wait for a player
subscription. Bound placed-item copies are retained by database loading too.
Recovery validates the original record, base, copy kind, owner identity and
private phase. Pending loot timers and active magic effects fail explicitly
until campaign timer recovery is implemented. Automatic area-entry integration,
complete quest startup, combat events and ordinary player inventory events still
need implementation; no vanilla adapter is enabled.

### Private reference interaction events

Bound copies route native `OnActivate`, `OnTriggerEnter`, `OnTriggerLeave`,
`OnTrigger` and `SkympOnActivateClose` through the isolated campaign runtime.
The copy must already have completed reference initialization. Each event takes
one live native reference from the same private instance: a player participant
maps to the campaign's PlayerRef; a bound NPC or object maps to its original
form identity. Shared references, unbound objects, foreign phases, logical VM
objects supplied as native arguments, and unsupported event shapes are refused.

Attached reference scripts and matching scripted reference aliases of running,
adapter-enabled quests receive the event. Script variables, journal changes and
supported inventory effects (including resulting inventory-event handlers)
share one bounded transaction. A handler failure rolls those effects back.
The global VM remains inaccessible to bound copies. Queued trigger enter/leave
events retain both native lifetimes and instance epochs, so leaving and returning
or reusing an object ID cannot deliver a previous phase's event.

This is synchronous event ingress, not durable delivery or complete activation
semantics. Existing default activation processing, door teleports, activation
parents, container UI and other spatial effects are outside this transaction;
they still need campaign-specific integration. Movement is also outside the
script transaction. Automatic alias fills, remaining natives and latent handlers
remain restricted. Controlled script tests do not certify any vanilla quest or
establish throughput for 16–32 players.

### Creating private reference copies

Trusted server code can now call `mp.set(owner, "campaignReferences", {
references: [originalFormId, ...], encounterLevel: 5 })` while the owner is in
their own private phase. Alternatively supply `area: { worldOrCell, center:
[x, y, z], radius }` instead of `references`; the plugin spatial index discovers
winning placed records inside that sphere without loading shared references.
The caller must supply the authoritative encounter level. This is not a client
command.

Supplying `instanceArea: "area_id"` prepares that owner's destination without
changing their current phase. This is also valid while they are in shared space
or visiting another campaign: allocation reads their personal saved globals,
never the host's. The destination key is derived from the owner ID; callers
cannot supply an arbitrary other owner's phase. Existing copies in a different
area are still refused until cross-area migration exists.

Party entry, revocation and pre-spawn recovery now prepare the configured area
before changing native visibility. Each configured area requires a trusted
integer `encounterLevel` from 1 through 65,535; existing deployments must add this
field before starting this version. Preparation failure during voluntary entry
leaves the prior visit intact. Failure during revocation/recovery, or after a
native transition begins, disables the character, removes its visit/party
membership, detaches native actor authority and closes its connection. A host
leaving an area or visiting another campaign returns remaining guests to their
own prepared versions. A 250 ms reconciliation loop handles boundary departures
and missing hosts; recovery outside a saved boundary returns to shared space.
First entry still uses the explicit instance command. Automatic entry and
client acknowledgement require the projection protocol below.

The factory creates unique/story NPCs, disabled references and placed item stacks,
which the ordinary shared loader may skip. It selects template chains, inventory,
outfits, spells and starting corpse loot; reads initial enable-parent state; and
copies factions and the currently implemented actor attributes. The owner gets a
private allocation ledger mapping stable original forms to dynamic copies.
Subsequent calls reuse those copies, including their changed inventories and
deletion state. Missing allocations fail instead of silently regenerating loot.
Copies can recover before their owner and keep their original allocation results.

Preparation builds replacement form, spatial and identity indexes and the complete
pending save batch before publishing anything. The owner's identity/ledger and
new copies enter one atomic storage batch. Creation runs no load handlers or
shared VM scripts; the existing subscription lifecycle invokes campaign handlers
later. Calls from inside a quest transaction are refused until allocation can
participate in that transaction. Notifications still precede asynchronous disk
commit; see [the storage contract](STORAGE.md).

This does not yet project original-to-copy replacement into Skyrim or make a
location playable. Automatic entry, engine-side transition application, cross-area migration,
automatic materialization of enable-parent dependents, scale/ownership/lock overlays, NPC auto-calculated
stats, respawns and durable lifecycle delivery remain unfinished. The factory
currently copies the relevant world indexes during a batch; this needs measurement
and optimization before a 16–32 player rollout. Requests are bounded to 4,096
references, a radius of 65,536 units, and a 100,000-entry/8 MiB owner ledger;
streaming and ledger partitioning are required for a full world.

### Automatic entry through interior doors

With experimental projection enabled, an area can add `automaticInterior` to select the personal quest history that changes that interior. The following test configuration covers the Sleeping Giant Inn entrance. Its original door lands near the configured center. MQ106 stage 50 changes Delphine's original behavior at the inn.

```json
{
  "id": "sleeping-giant",
  "worldOrCell": 78790,
  "center": [-250.34256, -360.39929, 0],
  "radius": 96,
  "encounterLevel": 5,
  "automaticInterior": {"quest": 207142, "stage": 50}
}
```

The server checks the original door destination and the completed stage in the character's saved personal journal. An accepted party member who crosses can join a ready party host in the interior. The leader's active version takes precedence, followed by a single other host. With several other hosts and no active leader there, the character follows their own history. Everyone else follows their own history. Leaving the party restores the guest's version. The entry prepares the configured references and the reciprocal exit door. The private phase lasts throughout the interior.

Each automatic cell has one entry in the area configuration. This path supports nearby reciprocal doors with an unconditional, unscripted, unlocked original on both sides. The landing must fall within the configured radius for private entry. Enrolled campaign trigger movement retains its separate durable movement requirements. The test command is `node misc/boyhouse/protocol-smoke.cjs --projection --automatic-doors`. It uses a saved journal history with MQ106 stages 50 and 200 (its original shutdown stage) and the quest stopped. Active quests with unfilled scripted aliases can still block private cell loading. On the shared inn side, the upstream global Papyrus VM logs a missing `Start` method during ordinary entry.

### Reference projection handshake (experimental)

`mp.get(actorId, "campaignReferences")` returns a read-only, versioned manifest
of the current campaign's original-to-copy bindings, base IDs, reference kinds,
and disabled/deleted state. Shared space returns an empty manifest. It validates
saved allocations and campaign identity without creating or repairing them, and
never includes private VM or inventory data.

With `boyhouseInstances.projection: true`, each connection starts with native
incoming gameplay blocked. The server sends a bounded manifest in 128-reference
chunks and accepts an acknowledgement only for that connection's session,
sequence and unpredictable token. It rechecks the current native manifest before
releasing gameplay. Phase changes close the gate before changing the instance;
timeouts and reported application failures quarantine the character. A host
awaiting application cannot admit new guests. Existing guests remain admitted
while their host refreshes the same phase.

Protocol version 2 binds the manifest token to the native packet epoch and sends
a fresh world baseline as part of the same transition. Older manifest-only
handshakes are refused. The pure client replica validates and assembles both
parts, but acknowledges only when an engine adapter explicitly reports
application complete. The protocol smoke uses real native bot packets and
simulates that engine completion. It is not an in-game test. Incoming gameplay
gating does not freeze server simulation or outgoing replication. The Skyrim
engine adapter and client transition coordinator are now connected behind the
client's `campaign-projection: true` setting. General reference restoration and
quest execution remain unfinished. Keep projection unset in staging and normal
clients while native acceptance continues. No quests are certified.

### Packet epochs and world baselines (experimental server integration)

Trusted `mp.beginPacketEpoch(userId)` requires a connected user with gameplay
blocked. It creates a fresh, random 128-bit token; `mp.getPacketEpoch(userId)`
reads it. A new connection starts without a token and retains legacy transport.
The experimental projection feed now rotates the epoch at connection setup,
before changing a phase, and before capturing a replacement manifest/baseline.
That native token is also the acknowledgement token. An epoch changed by trusted
server code invalidates a pending acknowledgement even if the manifest matches.
Staging still has projection disabled; the client coordinator is opt-in and
requires `campaign-projection: true` in its settings.

Once selected, the native server requires the current token on all gameplay
input, including custom commands, even after the gameplay gate reopens. Outbound
replication carries the recipient's token. `CampaignFrame` (message type 34)
retains the original binary payload and reliability, adding 22 bytes. Frames are
bounded to a 1 MiB payload; nested, truncated and trailing frames are rejected.
Projection control stays unframed; initial login may pass before actor binding.
Deferred messages capture the enqueue-time token and are dropped after rotation
instead of being relabeled as current state. The fresh baseline replaces their
replicated state; executable snippets are never replayed by a baseline.

Trusted `mp.getWorldBaseline(userId, packetEpoch)` requires the current blocked
epoch and an active assigned character. It captures existing subscriptions,
using the same per-recipient spawn serializer and presentation/property filters
as normal stream-in. It returns gamemode definitions, the player first (including
explicitly empty inventory and a false creation flag), current visible reference
snapshots, and NPC hosting assignments. It does not reassign or respawn the actor,
change subscriptions, or rerun reference initialization/load handlers. References
stay alive during capture; changes to actor identity, phase, epoch, connection or
subscriptions invalidate it. The limit is 4,096 references and 2 MiB of serialized
data. This is a local visible-world snapshot, not every world record at once.

The common spawn serializer now always excludes `private.*` properties, even
when those fields were not registered in the gamemode property table. Previously
unregistered private fields could appear in initial spawn packets. Both normal
stream-in and the baseline now omit campaign VM state and allocation ledgers;
owner-only and neighbor-visible public fields retain their visibility rules.

The feed captures the complete baseline before publishing the begin message,
then transfers it in 16,384-character chunks tied to the same session, sequence
and epoch as the reference manifest. The client assembles it separately from
live replication. Missing, conflicting, malformed or cross-epoch chunks cannot
produce `prepared()` or an acknowledgement. The baseline validates one matching
self, unique reference identities, bounded counts, transforms, hosting targets
and public property envelopes; snippets and custom commands are forbidden.
The engine coordinator must replace the prior replica/hosting state, use the
self snapshot to bootstrap a generated world if needed, apply reference mapping,
and drain current-epoch deltas before gameplay resumes. Receipt alone does none
of that engine work.

The client's `NetworkingService` routes structured, raw and reference-ID sends
through a common gate. Explicit selection queues only that epoch's replication,
bounded to 4,096 messages and 8 MiB of estimated text. Gameplay input is dropped
while paused, and resumes only after explicit release drains the queue. A new
selection/disconnect cancels old replay. Old and untagged gameplay packets remain
rejected after release. Failures close input and schedule connection cleanup;
cleanup from an obsolete connection cannot close its replacement. The native
client retains the delivering connection until `Tick` returns and stops its old
packet batch when a callback replaces or destroys it.

Epoch transport requires the matching `MpClientPlugin` 2.1.0 codec; older codecs
are refused with input closed. Neither receipt of a frame nor a manifest enables
gameplay. The client coordinator selects the validated epoch, cancels the prior
world, and waits for temporary-copy deletion, native calls, and original-NPC
visibility restoration before applying the new baseline. It suppresses mapped
originals, observes player/copy readiness, acknowledges, and waits for server
release. Queued deltas are applied and observed before player input resumes.
Journal subscriptions are replaced only after that release. General native
property restoration and quest execution still need implementation. Capture and publication are
currently synchronous and bounded; incremental streaming, loading deadlines and
16/32-client performance still require work. Tests exercise the native baseline,
transport and server/client protocol assembly, not Skyrim's engine or a playable
quest.

Verification: 83 Node tests, 219 native tests (90,853 assertions), server/client
TypeScript builds, native API smoke and projection/non-projection bot sessions.
Bot sessions cover gated login, native baseline capture, host/guest transition,
boundary departure, reconnect, stale/forged acknowledgements and unframed-input
rejection. Engine completion is simulated explicitly. Evidence is retained in
ignored `artifacts/world-baseline-*` locally and the corresponding
`/home/andrew/skymp-test-artifacts/world-baseline-*` logs on boyhouse.

### Deferred client effect lifetime

Queued native client snippets now capture the actor's registered lifetime and
phase epoch. Campaign guests also capture the host's lifetime and epoch. Leaving
and returning to the same phase does not revive an earlier command. Deferred
inventory snapshots remain personal to the same actor, but cannot be delivered
to a replacement actor that reused its numeric ID.

Pending snippet replies undergo the same context checks. Expired waits reject
on the next connected-user tick even if no reply arrives; disabling an actor
rejects waits instead of resuming the script with a fabricated None result.
Continuations are removed before callbacks so callbacks can create more work or
disable the actor without invalidating the pending map. Signed or oversized wire
indices cannot alias another wait after narrowing to 32 bits.

This guards server queues and continuations. It cannot retract packets already
sent or cancel Skyrim-side callbacks. The packet transport above rejects stale
epochs once enabled, but connection ownership changes and engine-side
cancellation still require the transition integration.
The client transport currently uses RELIABLE (without ordering) for reliable
outbound messages, while the server uses RELIABLE_ORDERED. Unreliable movement
can arrive across a phase boundary; ordering must not be assumed as a substitute
for context validation.

### Inventory defaults for private reference allocation

The shared spawn helpers now preserve nested leveled-entry quantities, apply
the nearest eligible level tier unless all lower tiers are requested, and read
chance-none globals instead of treating a global as an unconditional empty roll.
Callers can supply campaign globals and an allocation RNG. Recursive expansion
rejects cycles, missing records, count overflow and excessive work; NPC template
chains reject cycles and empty or multiple-actor selections instead of hanging.

Leveled records are decoded field by field, including lists with interleaved
ownership metadata and empty lists without a count field. Container and inherited
NPC inventory IDs use the supplying plugin's load-order mapping. An outfit is
rolled once and the result is reused for inventory and equipment.

The factory persists selected templates and inventory in each copy; authoritative
campaign encounter levels and respawns still need their own lifecycle.
Special-loot formulas and ownership metadata semantics are
not implemented; UseAll level behavior still needs comparison with the engine.
An empty leveled NPC template currently fails explicitly rather than silently
choosing a different actor. The scoped Papyrus inventory API still rejects
leveled-item arguments. No additional quest is enabled by these changes.

### Transaction-generated inventory events

Transaction-generated `OnItemAdded`/`OnItemRemoved` events run on the logical
reference's script attachments and matching scripted aliases of running,
adapter-enabled quests. Active-state and inherited handlers execute independently
for each attachment. Events share the stage's transaction and execution budget;
unsupported alias fills, missing natives, latent handlers and unbounded event
generation roll back inventory, journal and script state together. Ordinary
player/world inventory events do not yet enter this dispatcher.

FormLists, leveled items, item-reference arguments, transactional unequip,
inventory-event filters, pickup UI messages and the full quest-item/ownership
model are unsupported. Commit requires atomic persistence when storage is
attached; notifications currently precede asynchronous disk commit. See the
[storage contract](STORAGE.md). No adapter is enabled by this inventory subset.

Scene and TopicInfo `GetOwningQuest` now return a quest object in the active campaign. Topic ownership follows its winning DIAL record; scene package-action PNAM fields are distinguished from the parent QUST. The regression invokes objective changes through those returned objects during guest play and checks personal-history isolation and rollback. Dialogue selection, scene actions and their event dispatch are not implemented by these getters.

### Journal state operations

`mp.get(actorId, "questJournal")` returns:

```js
{
  schemaVersion: 1,
  revision: 7,
  actor: 4278190082,
  campaignOwner: 4278190081,
  instance: "campaign:4278190081:fixture",
  contextEpoch: "1:1",
  quests: {
    "4e50d:Skyrim.esm": {
      stage: 20, stages: [10, 20],
      running: true, started: true, completed: false, active: false,
      objectives: { "10": { displayed: true, completed: false, failed: false } }
    }
  }
}
```

`mp.set(actorId, "questCommand", { quest: 0x4e50d, op: "setStage", index: 20, expectedRevision: 7 })` is a trusted state-only gamemode operation, never a client command. Supported operations are `start`, `stop`, `reset`, `complete`, `setActive`, `setStage`, `setObjectiveDisplayed`, `setObjectiveCompleted`, `setObjectiveFailed`, `completeAllObjectives`, and `failAllObjectives`. Boolean operations take `value`; objective/stage operations take `index`. `expectedRevision` is optional optimistic concurrency protection. Repeated visited stages do not rerun or advance the revision. Use `questExecuteStage` when the adapter intends to execute fragments; writing journal state alone never invokes them.

Mutations require the owner's private `private.boyhouse.questAdapters` array to contain the quest's stable key. This is a trusted adapter opt-in, **not automatic evidence that an adapter is correct**. No production vanilla adapter is supplied or enabled. The fixtures explicitly opt in selected quests to validate plumbing, conditional selection, and an original fragment; they do not play or certify Before the Storm.

The persisted field is `private.boyhouse.questJournal`. Unknown save versions are refused rather than reset. The implementation validates before writing and uses the existing character save path. The optional [SQLite driver](STORAGE.md) commits each complete save batch atomically across change forms. Supported inventory and visibility effects stage with journal/VM state, but broader world mutations and acknowledgements after disk commit remain unfinished. The ledger limit is 8 MiB. The diagnostic feed currently sends full snapshots, capped at 1 MiB; exceeding that limit returns unavailable rather than truncating progress. Delta/chunk transport is required before full campaign rollout. VM epochs are process-local guards, not network transition acknowledgements or VM persistence.

### Transactional factions

The isolated runner has partial `Actor.GetFactionRank`, `IsInFaction`,
`SetFactionRank`, `AddToFaction` and `RemoveFromFaction` implementations. Targets
are the campaign owner or a bound private actor. Reads use the transaction's
snapshot; changed factions publish and persist with journal, VM, inventory and
visibility effects. A failure before publication rolls back that complete set.
Notification failure after publication quarantines observers without replaying
already committed quest rewards.

Absent saved factions derive from immutable NPC/template metadata without
initializing or saving the live actor. A present snapshot, including an empty
one, is authoritative. Save encoding preserves signed byte ranks and accepts
the exact wrapped uint32 negative values written by older versions. Malformed
ranks, duplicate identities and snapshots above 4,096 entries are rejected.

Engine rank and membership are distinct. An absent faction returns rank -2;
an explicit removal override has rank -1. An active base membership survives
other negative reference overrides. A player-expelled base faction can therefore
have rank -2 while still returning true from `IsInFaction`. Network snapshots
carry `{factionId, rank, isMember}` so a client must prove both observations.
The raw SKSE `GetFactions` base/override union is not implemented by this API.

Unique actors, including the player, have an additional engine branch: removing
an existing base faction erases it instead of writing a reference tombstone.
The current reference-local projection cannot reproduce every resulting pair
of rank and membership. Existing unique-actor removals and rank writes below -1
are refused before committing effects. Full support requires isolated base-layer
state and its lifecycle; treating -1 as equivalent to absence would be wrong.
These restrictions are outstanding work, not completed faction compatibility.

Stage-log CTDA `GetInFaction` (71) and `GetFactionRank` (73) use the same scoped
reads. They accept explicit actor references and safely resolved reference
aliases, including alias zero. Static actor/faction record kinds are checked
before OR short-circuiting. Implicit physical subjects, unsupported flags and
non-stage contexts remain unimplemented. Owned MQ302 conditions exercise owner
selection in fixtures; those fixtures do not certify its campaign playthrough.

Faction publication closes the projection gate for all connected private-phase
members. In shared space it gates the owner and connected direct observers,
whose baselines contain the changed actor. Hosting an offline observer does not
itself subscribe a distant player. Observer identity, connection lifetime and
packet epochs are rechecked. Even an unchanged shared
world manifest needs a new baseline and acknowledgement before play resumes.

## Catalog-wide automation

The [dependency analyzer](DEPENDENCIES.md) discovers shared work across the full catalog; the [ranked backlog](QUEST_BACKLOG.md) records potential impact. It resolves load-order overrides, associates dialogue/scenes/story nodes, reads VMAD/PEX metadata, and traces typed calls to engine APIs. Unknown dependencies and runtime-dispatch candidates remain explicit. This automates discovery and regression inputs; it does not replace engine implementation or playthrough evidence.

## Remaining implementation gates

| Gate | Required work and evidence |
| --- | --- |
| Original quest execution | Extend the implemented scoped fragment runner with startup/shutdown scheduling, alias filling and alias scripts, nested quest lifecycle transitions, asynchronous stage completion, and the remaining condition/native semantics. The existing global VM must not become an alternate campaign-effect path. |
| VM persistence | Shared arrays, variables, globals, alias bindings and explicit nested script checkpoints persist. Add runner cursors, alias lifecycle, timers, content migrations and durable completion delivery. Restart during a stage/reward must neither lose nor duplicate effects. |
| World overlays | Explicit entry/recovery prepares private references and experimental projection replaces originals. Extend transactional visibility with streamed dependencies and lifecycle, plus death, inventory, globals, factions, locations, doors and encounters with their complete mutation/event semantics. Add automatic area entry and broader native acceptance. |
| Dialogue and story | Implement topic/response selection, conditions, aliases, scenes, packages, story-manager events, radiants, followers, and quest item/reward behavior. Every mutating effect must carry campaign context. |
| Client engine | Expand the experimental Skyrim Platform 1.7.104 port and the single-client projection round-trip evidence to new-character completion, general world restoration, multiple real clients and journal/objective markers without rerunning client fragments. See [the native runtime audit](CLIENT_RUNTIME.md). |
| In-game quest coverage | For every quest and relevant branch, exercise solo and guest play, divergent histories, late joins, party removal, disconnects and restart mid-scene/mid-reward on actual Skyrim clients. Individual quests are integration tests; the completion target is the full five-master campaign. |
| Full content | Cover main quest, guilds, civil war, side/radiant quests, and DLC. Track branches and inter-quest dependencies rather than assuming successful SetStage equals support. |
| Community release | Test 16/32 real or representative clients, load/recovery, reward idempotency, content-version agreement, authentication, and packaging. |

The next execution slice needs area-entry/client integration for materialized references, complete alias fill/effect semantics, and lifecycle execution around them. Vanilla stage fragments already expose these dependencies. A global reference plus one progress map cannot resolve conflicting NPC states.

Transition integration must establish a new packet generation before allocation or phase changes emit reference updates, carry that generation on gameplay packets in both directions (including binary movement), and provide a fresh authoritative replication baseline when a manifest is superseded. The client must bound its pending queue, discard old generations, and guard delayed engine callbacks. Only after original-reference replacement/restoration finishes may it acknowledge and resume input. A manifest receipt alone is insufficient.

## Durable inventory event delivery

The experimental stage-job runner also owns the inventory events generated by
its fragments, child stages and handlers. Finishing the root stage does not
finish the job until its FIFO is drained. Each event snapshots its ordered
reference/alias recipients once. Entering a recipient snapshots its script
attachments and physical reference/template binding. Each attachment's current
state and inherited handler are selected only at its turn, then pinned for that
handler's complete execution, including waits and child stages.

Selection, execution, retirement, recipient advancement and event completion
have separate durable receipts. A host cursor has no synthetic Papyrus result;
an authored SetStage still owns a saved Boolean continuation and a child stage.
Utility.Wait/WaitMenuMode inside these handlers use the same durable None timer
as fragments. Restart resumes the committed cursor and stack without repeating
earlier handlers. Alias membership stays fixed even if an earlier handler
changes its target. Missing adapters or changed physical reference/template
bindings reject execution, including child work while its handler is suspended.

Work codec schema4 migrates older jobs without changing their operation tokens
or stage scopes. Each root retains its generated event history (up to 4096),
consumed head, selected handler identities (up to 4096 allocations), aggregate
instruction/work budgets and typed completion history. Each dispatch bounds
recipients and attachments to 1024. These are admission limits; they do not
establish a production retention policy or a single-segment latency guarantee.

This delivery path currently belongs to admitted stage jobs. Player pickup and
container transfer paths still need campaign inventory event admission paired
atomically with their inventory effects. Direct AddItem on a bound campaign copy
currently reaches an unsupported four-argument interaction after changing its
inventory; AddItems/RemoveItems do not supply the corresponding campaign events.
Ordinary reference load/interaction entry points still run synchronously and
reject positive waits.
They need durable ingress and load-generation/OnInit completion semantics before
using the handler machinery. Quest startup/shutdown/reset, game-calendar waits
and client integration remain unfinished. This is
runtime infrastructure, not certification that any complete quest is playable.

## Numbered request retention

Trusted host producers can use `QuestJobRunner::NextRequest(actor)` to obtain a
prospective `RequestId { owner, generation, sequence }`, then pass that typed ID
to Submit, Inspect, Advance or Resume. NextRequest neither reserves an ID nor
acknowledges a write. Competing producers can receive the same prospective ID;
the first admitted payload owns it, and conflicting reuse is rejected while
the result is retained. The sequence is the campaign's global job ID, including
IDs consumed by older string-keyed commands. Keep the typed ID across retries;
its diagnostic command spelling is not an interchangeable legacy key.

Schema10 migrates schemas1-9 without changing command identities, scopes or
continuations. Older schemas retain their original validation limits. Completed
string-keyed commands remain permanent; live plus completed legacy commands keep
the 256-command cap. Up to 128 nonterminal roots may coexist independently of the
32 completed numbered results. The stage limit remains 16. Before numbered
admission, the oldest completed numbered records retire until fewer than 32 remain
and canonical completed numbered records occupy at most 1 MiB. Completion also
compacts the history to 32 results, preserving the root that just finished even
when its ID is older than all other results. Completion can push completed bytes
above 1 MiB until the next admission. Live stacks and the overall 8 MiB journal/VM
limit remain independent. Capacity is explicit backpressure, not a guarantee that
arbitrarily many mutually dependent waiting handlers can make progress.

Out-of-order completion uses sorted sparse retired intervals above a contiguous
frontier. A sleeping low-numbered request remains live while later completions
are compacted. Retired intervals never include retained legacy identities and
never cross live or recent numbered records. Validation sweeps bounded records
and ranges rather than iterating all historical IDs.

Retirement and the admission or completion that caused it share one atomic save. Only the exact
newly retired IDs remain Pending until that receipt is Durable. Merging an older
durable sparse interval into an advancing frontier does not hide those older
retirements. Failed writes retry the same snapshot; failed execution leaves
previous retirement and effects unchanged. Reentrant observations during a busy
transaction conservatively return Pending. Abandoned receipts require recovery.

A retired typed retry never executes. Retired carries no accepted result and
cannot validate an erased payload, original actor, phase or content mode. It
still validates the current campaign owner/generation and rejects retained
legacy IDs in the numbered namespace. Recent completions keep exact
context/content/Boolean-result checks. Retry of numbered Completed or Retired
work is a no-op. Request IDs and native operation scopes are never reused.

## Independent stage execution

The live-root map contains independently suspended stage jobs. Each retains its
initiating actor, context, native child stack, inventory FIFO, budget and tokens.
They share one campaign VM heap. A resumed script reads current shared fields
and globals while retaining captured scalar locals and object/frame identities.
Shared array IDs remain shared across suspended stacks; rebinding a field to a
new array does not retarget a saved local referring to the old array.

Every segment starts from current committed state. Journal validation permits
only the selected root's transition and preserves other live roots and their
continuation envelopes. Shared array contents can change deliberately. Completing
a newer root before an older root inserts its receipt in identity order.
One pinned environment covers the full master/script/fixture manifest for all
concurrent roots. A migrated root without an environment pin may finish alone;
concurrent admission waits until it finishes. Same-stage repeated execution
overlapping another entered live stage remains refused.

Per-root timer anchors and quarantine are separate from the campaign-wide write
barrier. Inspect can report an older root's durable status while another save is
Pending, but Advance/Resume cannot execute through that pending owner barrier.
Round-robin scheduling considers up to 64 owners, scans at most 128 roots per
owner and attempts at most eight segments, one per owner per pass. These are
work-count limits, not measured production latency guarantees.

## Independent interaction execution

Trusted host code can submit OnActivate, OnTriggerEnter, OnTriggerLeave,
OnTrigger and SkympOnActivateClose through SubmitEvent. An interaction is a
separate durable root, so its handler can update shared campaign variables
while a stage is sleeping. It has no fabricated quest/stage anchor or accepted
stage result. Result.kind distinguishes Stage and Interaction; retired identities
have Unknown kind because their detailed payload was erased.

Admission captures the canonical target/source, physical references and template
chains before loading scripts. Every segment validates the saved routing,
campaign ownership, phase, initialization and physical/template identity. Player
sources must be the initiating actor and map to the campaign owner's PlayerRef
inside scripts. A guest's actual inventory is not treated as the host inventory.
NPC sources must be bound to the same campaign and submitted by its owner.
These are persistent identity pins, not incarnation nonces: reloading an
identical saved reference between segments is valid recovery. Transaction read
guards retain the native lifetime and reject replacement during execution.

The primary interaction uses the saved recipient/attachment/selected-handler
dispatcher. Inherited and current-state handlers retain their exact selected
implementation across waits, native child stages and recovery. Finishing the
primary handler marks the interaction complete before draining its scripted
inventory FIFO. Admission and every subsequent segment use the same exact-save
receipt barrier as stage roots. Reusing a retained request for a different kind
or payload is rejected. Schemas1-6 migrate to Stage roots unchanged.

The 128-root total limit and 16-stage limit leave capacity for events when
stages reach their own limit. They do not guarantee unlimited event throughput: interaction-only
saturation still applies backpressure. All roots share the bounded environment,
heap and campaign journal, and retain their own aggregate work budgets.

This is a trusted server API. ClientActivateMessage/default activation and
trigger packet paths are not yet wired to durable admission or stable retry
identities. Default physical effects and player inventory transfers still need
atomic integration. Scripted inventory notifications drain after their producer
body: a handler waiting on its own queued notification remains unsupported.
Causal outbox release with lineage budgets, reference-load/OnInit generations,
quest lifecycle and client integration remain required. No complete quest is
certified playable.

## Rendering-only motion on private props

Across the five official masters, 977 winning placed references carry this script directly. Riften Jail has six placements within 512 units of Sibbi whose `defaultDisableHavokOnLoad` script checks its saved `BeenSimmed` flag and the renderer's `Is3DLoaded()` before requesting `SetMotionType(Motion_Keyframed, true)`. The server recognizes the complete instruction flow of this supported load handler and verifies that the winning `Motion_Keyframed` getter returns 4 without side effects. The original saved-property guard still runs in the VM. An accepted request records the original reference and canonical private copy in the owner's transaction.

Each client's existing native spawn path waits for that copy's 3D, applies keyframed motion with activation allowed, and awaits the native promise. Projection readiness checks the resulting receipt for the same owned handle and generation. Rejected, replaced and retired objects cannot supply that receipt. This bounded operation uses the six-field world projection protocol already used by the fork. The VM continues to defer scripts where a renderer result affects quest state or controls other effects. The owner/visitor/outsider socket fixture uses `node misc/boyhouse/protocol-smoke.cjs --projection --player-dialogue --wide-riften` and checks all six copy mappings before the visitor speaks to Sibbi. In the linked five-master run the guest selected the three original INFOs. The visited owner reached Riften stage 20 while the visitor and outsider remained at stage 10. The socket clients reported dialogue events headlessly. Rendered Havok behavior still needs a Skyrim-client check. The original `OnCellAttach` body has the same supported layout. The multiplayer reference-load entry point currently dispatches `OnCellLoad` and `OnLoad`.

## Durable reference-load execution

Trusted host code can submit a bound campaign reference with SubmitLoad. Its
schema8 ReferenceLoad root captures the canonical and physical target and template
chain. Only the campaign owner can initiate it, and at most one live load root
exists per canonical target. A matching retained request inspects existing work;
a different request for the same live target is refused. This does not yet
assign or deduplicate production subscription/load occurrences.

The root sequences OnInit, OnCellLoad and OnLoad using saved recipient, attachment
and selected handler cursors. OnInit addresses only attached reference scripts;
later phases snapshot attached scripts and running scripted aliases separately.
All phases share one aggregate budget, native child stack and inventory FIFO.
Each handler may wait and resume after a restart without repeating its prefix.

The final OnInit dispatch boundary writes the permanent ReferenceInitialized
marker and advances to OnCellLoad in one atomic save. In-memory state can reflect
that snapshot while its receipt is Pending; further execution remains blocked
until it is Durable. Full journal validation checks phase/marker consistency,
and a job lease cannot mark initialization before its exhausted OnInit dispatch.
If already initialized, a new load skips OnInit through a zero-instruction saved
host step, then runs OnCellLoad and OnLoad again. Generated inventory events drain
after all three phases. ResultKind::ReferenceLoad has no accepted stage result.

Completed means all callback/FIFO work is durably finished. It is not a blanket
interaction lock: after initialization, independent interactions can wake a
waiting OnCellLoad/OnLoad handler on the same reference. Pre-initialization
interaction admission remains refused; broader initialization reentrancy is a
remaining lifecycle concern. Completing load callbacks must not be confused
with the engine/subscription eligibility needed to receive a future event.

Production Subscribe and trigger paths still use their earlier synchronous
behavior. A nested restoration barrier, bounded deferred event occurrences,
per-load generation identity, cancellation and readiness integration are still
required before wiring native ingress. Saved-form restore order can currently
trigger synchronous callbacks; the trusted backend tests do not claim to fix
that path. Schemas1-7 migrate without changing existing job kinds or scopes.
This trusted recipe serializes CellLoad callback completion before Load. Native
event occurrence and concurrent callback requirements must be audited before
using that sequence for production subscriptions; a callback depending on a
later event in the same recipe cannot wake itself. The owned-script audit
confirms latent load work and game-state-dependent loops, without proving a
specific CellLoad dependency on an OnLoad-only write.
No complete quest or live multiplayer playthrough is certified by these tests.

## Passive world restoration

WorldState::RestorationScope nests across the entire saved-form iteration,
individual and deferred loads, saved AddForm, and actor/reference ApplyChangeForm.
Its destructor only lowers the depth. Timers, save flushing and quest pumping
wait for a later ordinary tick; restoration does not lazily load plugin chunks.

Spatial relationships are reconstructed without load callbacks or new client
publication. Primitive occupancy is seeded from saved positions in either object
order, and primitive geometry is rebuilt after applying saved position/angle.
Pending relationships are excluded from published actor listeners. A later real
subscription pass or movement promotes them; promotion preserves occupancy so
the first actual exit remains a Leave instead of inventing an Enter. Removing a
pending relationship also removes its primitive occupancy pointers.

Publication tracks an in-memory relationship occurrence, pins native identities
across callbacks, retries failed publication, and tolerates reentrant refresh.
These tokens are transient subscription bookkeeping, not durable native Papyrus
load-occurrence identities. A callback that throws after externally publishing
may still have emitted a partial network effect; no exactly-once network delivery
claim is made.

Applying a save that would change the position, angle, cell, phase, disabled or
deleted state of an already published reference is rejected before mutation.
This is cold spatial restoration, not a live-world rewind protocol. Metadata-only
application at unchanged spatial state retains existing relationships. Actor
effect reconstruction suppresses direct actor-value network updates while keeping
its timers. Existing actor-value/respawn restoration behavior is otherwise retained.

Native load ordering, initialization/reentrancy rules, durable ingress, quest
lifecycle and full multiplayer playthrough/performance validation remain open.

## Durable trusted trigger occurrences

QuestJobRunner exposes NextOccurrence, CaptureOccurrence, AdmitOccurrence and
InspectOccurrence for trusted OnTriggerEnter/OnTriggerLeave/OnTrigger producers. The ID
contains owner, existing persistent campaign binding identity, journal generation
and an independent native sequence. NextOccurrence is prospective only. Capture
pins initiating actor, instance, canonical/physical source and target, and templates
without consuming a sequence or changing occupancy. Clients cannot submit these
IDs or choose event names through a packet endpoint.

Schema10 stores one bounded ingress stream per campaign and an optional immutable
occurrence sequence on each numbered Interaction job. Admission installs that job
and advances the ingress cursor in the same AtomicJob transaction. A prior target
initialization marker is required, pending coordinator receipts gate new admission,
and the durable admission batch includes earlier synchronous initialization changes
or follows their sealed batches in storage order. Marker visibility alone is not
an acknowledgement of durable native initialization.

AdmissionStatus is separate from handler status. Only Durable acknowledges
acceptance; a provisional RequestId may be present while Pending. The exact initial
admission receipt remains independent of later handler/retirement receipts. Older
accepted occurrences remain Durable during later work, including reentrant queries.
The initial host step captures recipients; further handler execution is behind its
receipt. A waiting Enter handler does not prevent a separately admitted Leave.

Retained retries compare the original actor and exact captured payload before
loading scripts or resolving current target geometry. They do not replay effects
or revoke acceptance after the owner's phase changes; execution still validates
its own current context. Once details retire, an old occurrence reports consumed
without asserting old payload equivalence or handler success. Retired native
sequences use bounded canonical sparse intervals, so a low sleeping occurrence can
retain its job while later completed results compact. Both native and global job
retirement summaries change atomically. Schemas1-8 migrate with empty ingress and
no occurrence tags; schema9 preserves its ingress and original Enter/Leave-only
validation. The original schema5 byte guard is retained.

This API does not persist a movement sample, reserve a prospective ID, or supply a
native load/reset policy. Production SetPos, Subscribe, inline OnTrigger and packet
forwarding still use their existing paths. A physical producer must save accepted
position/occupancy/sequence together and publish packets only after the appropriate
boundary before this bridge can replace live ingress. Identical saved logical
references can recover across restart; new durable incarnation/reset semantics are
not inferred from transient native pointers or phase epochs. No complete quest is
certified playable by these backend fixtures.

## Atomic trusted occurrence batches

AdmitOccurrences accepts at most 64 contiguous captures from one campaign stream.
Every new job and its initial recipient snapshot share one transaction and one
immutable save receipt. No event handler executes during this admission. A failure
in any entry rolls back the complete batch, including job IDs, occurrence IDs,
retirement and VM changes. Existing roots and their saved continuations remain
unchanged. Recipient membership is captured at admission; attachment and handler
state selection retain their later dispatch boundaries.

All new jobs and occurrences stay Pending behind the same exact receipt. Duplicate
batches containing only previously admitted occurrences are queries; mixed old/new
batches are refused. Retired entries remain opaque consumed identities. An empty
batch seals the owner state without creating a job or consuming an occurrence.
Later writes do not revoke an older durable admission. Completion compaction uses
the exact receipt of the completing segment for newly retired request results.

The larger live-root capacity is separate from the existing per-tick execution
budget. It permits later events to wake more than twenty independently waiting
handlers; it does not provide unlimited throughput or prove multiplayer latency.
OnTrigger occurrences are explicit individual samples: this API neither invents
native cadence nor coalesces level events. The stable-roster movement integration
below connects this API to physical samples. These backend changes do not certify
any complete quest.

## Production movement validation and publication

OnUpdateMovement checks every position, rotation, look-at, direction, health and
speed float for finiteness before authorization side effects, teleport correction
or physical changes. This also covers binary NaN/infinity. Existing ownership,
phase and NPC-host authority checks remain required. Distance/cell rejection sends
the existing correction only for the requesting player's own actor, without
relaying the rejected movement to peers. The existing teleport flag still rejects
and corrects one finite authorized packet; malformed floats do not consume it.

Authorization and packet publication are separate operations. Ordinary movement applies
SetPos, rechecks the captured actor/requester registrations, phase epochs,
connection identity, packet epoch, authority and expected transform, and only then
updates the remaining movement fields. A callback that invalidates that context
prevents the old packet tail and movement relay from running. An active per-actor
invocation identity also prevents a newer accepted nested movement at the same
transform from being overwritten by the outer packet. Invalid nested input does
not supersede an accepted movement. These identities exist only while calls are
active; they are not durable packet IDs or a client chronology protocol.

Movement publication uses the resulting listener set. Held recipient identities,
connection/packet epochs, phase and current membership are checked before each
send. Source validity is checked between sends, and no actor writes follow the
movement relay. Already-sent packets cannot be recalled. Other message wrappers
retain their existing authorize-then-forward ordering; their own action tails are
not made transactional by this helper change. Final-transform equality alone
does not detect arbitrary same-phase move-away-and-back chronology.

Private campaign primitives use the separate durable path below. General
subscription/load lifecycle, other event producers, and full quest/client/
performance validation remain unfinished.

### Durable movement through initialized private primitives

The experimental packet path prepares a physical sample without calling SetPos.
It admits the source pose, a bounded persistent primitive-membership baseline,
and every resulting trigger occurrence in the same sealed save batch. Guest
movement changes the host's quest journal and the guest's pose/baseline while
preserving the guest's inventory and personal journal. Empty-event movement still
saves its physical baseline without inventing a quest job or consuming an
occurrence ID. A failed preparation or admission leaves the physical sample and
all event identities unconsumed.

Each accepted endpoint sample emits one Enter/Leave for every changed membership,
then one OnTrigger for each containing primitive. Targets have stable canonical
ordering; level events are neither merged nor silently dropped under pressure.
The first sample derives prior membership from the old authoritative position;
later samples require an exact match with the saved pose, campaign identity,
primitive bindings/templates/geometry, and sorted roster. Baselines are limited
to 64 primitives and 1 MiB, and a sample may produce at most 64 occurrences.

Only packet publication waits for the exact receipt. Transient movement flags
apply at admission, before newer animation actions can arrive. Deferred packets
own their input bytes and recheck source/requester/owner lifetimes, authority,
connection and packet epochs, and the accepted baseline before every send.
Newer same-pose samples advance the baseline and suppress stale publication.
Storage failures retry the same immutable batch. World ticks cannot reenter the
save/publication/timer sequence. No handlers run before their admission receipt.

This currently requires a stable, fully initialized and published roster in the
same cell and grid bucket, with upright primitives and no pending subscriptions.
Pending saves refuse new movement before consuming teleport flags. Enrolled
participants refuse unsupported legacy spatial, primitive, visibility, and
subscription changes before effects; ordinary disconnect/destruction remains
available. Guest-hosted NPC movement is not supported by the interaction context
yet. Recovery retains the baseline but refuses movement while restored
subscriptions are pending: safe publication without replaying load events,
cross-cell/grid movement, teleport/phase transitions, and general roster changes
are still required. These restrictions are development gates, not the intended
final gameplay. No complete quest or 16–32-player throughput is certified.

Within one quest transaction, an immutable validated job-state snapshot avoids
repeated full decoding by runtime guards. Public reads return owned copies;
updates replace the JSON and snapshot together only after validation. External
reads, final heap checks, and stale-context checks remain independent. The hidden
QuestOccurrencePerformance benchmark compares warm batches of 1/16/64 with one
sleeping root, and with that sleeper plus 32 unexecuted item roots. Its fixture
manifest costs and controlled storage timings are not production latency proof.

The first before/after run used identical benchmark source, three samples per
cohort, a three-CPU/four-GiB container, and controlled in-memory storage. Median
admission times were:

| Existing live roots | New occurrences | Before (ms) | After (ms) |
| ---: | ---: | ---: | ---: |
| 1 | 1 | 6.78 | 5.47 |
| 1 | 16 | 201.34 | 131.56 |
| 1 | 64 | 2546.78 | 1624.80 |
| 33 | 1 | 75.86 | 60.84 |
| 33 | 16 | 808.62 | 554.33 |
| 33 | 64 | 4950.55 | 3304.65 |

This is still too slow for the community-server target. Repeated full-state
serialization and validation during each admitted root remain. A specialized
Journal-owned builder can assemble validated pristine roots and first recipient
snapshots before one final serialization, while preserving independent old-state,
heap, retirement and physical read checks. General SetJobState validation must
remain strict. The builder is described below; production movement measurements
and multi-campaign fairness/load tests remain outstanding.

### Journal-owned admission assembly

Production occurrence and movement batches use AtomicJobAdmissionRoots. The
Journal copies every pristine root specification, checks the complete future
identity/capacity envelope before preparation, and computes completed-result
retirement once. Each runtime callback receives one stable local output. Internal
guards read immutable pristine or individually validated roots; public job-state
getters still return owned copies. Generic SetJobState and gameplay mutation APIs
cannot replace or alter this builder's state.

A private success notification at the end of ExecuteJobSegment freezes the actual
first recipient snapshot. Merely entering runtime does not acknowledge a capture.
The returned output must match the successful snapshot, including its original
identity and roster, with the normal one-segment increment. Fabricating a result,
catching a failed capture and pretending success, or modifying an earlier output
through a retained reference cannot publish any part of the batch.

Previously admitted roots, history and continuations are preserved. Each capture
retains the existing heap immutability check. The assembled state still passes
independent complete state/heap validation and physical read guards before the
common save; the optimization removes repeated whole-campaign setter work from
the per-root loop. Current-schema per-job codec validation does not replace
campaign-level identity coverage or heap ownership checks. Legacy saved schemas
and the older synthetic AtomicJobAdmissions API keep their validation contracts.

At the common commit boundary, both APIs also require every staged movement event
to match one admitted Interaction root in count, order, event name, physical
source and physical target. An empty batch cannot silently commit a move which
produces a Leave event. The production builder's successful runtime capture
additionally validates canonical bindings, templates and recipient membership.
This is an admission optimization and integrity check; it does not provide the
remaining spatial lifecycle, quest systems or in-game acceptance.

### Shared reads during event capture

An explicit external CaptureContext owns one validated job snapshot,
initialization membership and the exact source journal bytes. It pins the
requesting actor and campaign owner, their phase epochs, campaign identity and
plugin mapping. Batch occurrence capture shares that context during a
synchronous read pass without reserving identities or discovering recipients.
Scalar capture constructs a fresh context for its call. Each movement-plan
reconstruction also constructs a fresh context; all existing reconstruction
and final commit checks remain.

Contexts cannot authorize reads inside a journal transaction. Transactional
initialization queries instead borrow the current transaction ledger directly.
External contexts reject same-revision journal edits, actor replacement and
phase round trips. Every endpoint still resolves the current binding index,
checks uniqueness and registration, and reads its actual templates and source
context. No context survives script loading or an authority callback in the
production path. Full initial/final journal, heap and physical validation and
the exact admission save receipt remain independent of this optimization.

The opt-in QuestCapturePerformance benchmark separates context construction,
scalar and batch endpoint capture, movement-plan preparation and one plan
revalidation. Its owned trigger fixtures use 1, 2 or 16 distinct bindings, with
zero-event and crossing layouts. Setup, prospective scalar identity lookup,
handler execution, persistence, packets and clients are outside its measured
regions. Batch endpoint timing excludes its separately reported context cost;
plan timing includes a fresh context. These measurements do not establish
community-server capacity or complete quest playability.

## Verification commands

```sh
# Node 24: includes TypeScript replica tests
node --test misc/boyhouse/partyInstances.test.cjs misc/boyhouse/instanceCommand.test.cjs misc/boyhouse/questJournalFeed.test.cjs misc/boyhouse/questJournalReplica.test.cjs misc/boyhouse/worldProjection.test.cjs misc/boyhouse/campaignPacketChannel.test.cjs

# Linux builder with owned masters mounted at /game-data
./build/unit/unit '[Quest]'
./build/unit/unit '[CampaignFrame]'
node misc/boyhouse/native-smoke.cjs
node misc/boyhouse/protocol-smoke.cjs
node misc/boyhouse/protocol-smoke.cjs --projection
```

The native suite also parses every owned quest's VMAD and every PEX in the owned vanilla script archive, executes original MQ102/DA04 fragments, and checks shared-heap persistence, old-save migration, reset collection, conditional guest execution, nested same/cross-quest stage calls, failure rollback and instruction budgets. Alias regressions cover owned metadata, host/guest identities, target and script-variable persistence, reset, stopped/cross-quest boundaries, invalid saves and dynamic lookup rejection. The addon smoke exercises original-fragment execution through the public server binding. Protocol bots exercise the full server login/party flow and rejected client writes. None of these substitutes for an in-game quest playthrough.

The repeat-stage/lifecycle-metadata batch passed the Linux server build and full
verification on 2026-11-17 UTC: 586 native cases / 424,152 assertions, 368
JavaScript tests, 47 Python tests, addon smoke, ordinary and projection protocol
smokes, and SQLite recovery of 32 characters. Regressions cover conditional
branch changes between repeats, repeated inventory rewards with unchanged VM
variables, guest isolation, restart, stale revisions and failing-fragment
rollback. The owned scan reports 2,274 quests, 14,026 PEX objects, 642 discovered
capabilities, no parse failures or explicit unresolved static dependencies, and
zero certified playable quests. Runtime-dependent dispatch remains on 1,146
quest records. The registry guards 127 source files. No Skyrim launch, client
installation update or staging deployment was part of this batch.

The subsequent leaf-checkpoint batch passed the Linux build and complete suite
on 2026-11-17 UTC: 610 native cases / 451,607 assertions, 368 JavaScript tests,
47 Python tests, addon and both protocol smokes, and the 32-character SQLite
restart check. Recovery tests destroy and reconstruct the VM twice, preserve
local-only/shared arrays and object declarations, route method/static/parent
results correctly, preserve budgets, and discard a failing resumed candidate
before retrying the original checkpoint. Ordinary promises and unsupported
nested suspension remain rejected. Owned archive scripts also pass executable
fingerprinting. The source registry now guards 131 files; catalog capability
counts and zero certified playable quests are unchanged. No game launch,
installation update or deployment was performed.

The nested-stack batch passed the Linux server build and full verification on
2026-11-17 UTC: 626 native cases / 453,419 assertions, 368 JavaScript tests,
47 Python tests, addon and both protocol smokes, and SQLite recovery of 32
characters. New cases restore nested methods, static helpers, Parent calls,
fallback-state handlers and property getters/setters through fresh VMs; retain
pending callers across further waits; and reject corrupted outer frames before
resumed leaf effects. Codec cases exercise schema 5 migration, stack/local
limits, shared caller-only arrays, and failed object resolution followed by a
clean retry. The owned scan remains at 2,274 quests, 14,026 PEX objects, 642
capabilities, 1,146 quests with runtime dispatch, no parse failures, and zero
certified playable quests. The registry still guards 131 source files. No
Skyrim launch, client installation change or staging deployment was performed.

The exact-save-receipt batch passed the Linux server build and full verification
on 2026-11-17 UTC: 649 native cases / 453,724 assertions, 368 JavaScript
tests, 47 Python tests, addon and both protocol smokes, and SQLite recovery of
32 characters. Receipt cases cover immutable FIFO retries, stale/duplicate
results, submission failures, admission bounds, backend replacement and abandoned
in-flight writes. A separate SQLite connection observes all receipt participants
before fresh-server recovery. World-reset tests prevent stale object indexes and
timers from affecting reused identities. The source registry guards
136 files; catalog counts and zero certified playable quests remain unchanged.
These are storage/runtime checks, not a quest playthrough. Production quests
still need persistent work cursors, outbox handling and lifecycle integration.
No Skyrim launch, client installation change or staging deployment was performed.
An initial JavaScript run terminated one test process with SIGSEGV; its 36 cases
passed in isolation and the full JavaScript suite passed on rerun without a
source change. That process crash was not reproduced or diagnosed.

The durable-stage-job batch passed the Linux server build and full verification
on 2026-11-17 UTC: 677 native cases / 452,979 assertions, 368 JavaScript
tests, 47 Python tests, addon and both protocol smokes, and SQLite recovery of
32 characters. The 28 focused cases (420 assertions) cover strict job/heap
validation, content changes, cumulative budgets, two nested waits with shared
arrays, saved log decisions, exact failed-save retries, duplicate commands and
completions, failed-resume rollback, synchronous inventory-event stage calls,
and fresh-server recovery at each wait and completion. MQ101/MQ102/DA04 metadata
with generated fragments exercises the shared runner; these are not quest
playthroughs. The owned scan remains at 2,274 quests, 14,026 PEX objects, 642
capabilities, 1,146 quests with runtime dispatch, no parse failures and zero
certified playable quests. The registry guards 145 sources. No Skyrim launch,
client installation change or staging deployment was performed.

The queued-child-stage batch passed the Linux server build and full verification
on 2026-11-17 UTC: 697 native cases / 453,517 assertions, 368 JavaScript
tests, 47 Python tests, addon and both protocol smokes, and SQLite recovery
of 32 characters. Its 48 focused cases (899 assertions)
include parent/child/grandchild execution, shared arrays across suspended quests,
FIFO inventory delivery at root completion, exact failed-save retries, child-result
receipt gating, repeated and already-visited stage results, context/content/adapter
checks, failed child/parent resumption rollback, strict saved work transitions,
legacy migration, and fresh-server SQLite recovery before and after child work.
These use owned quest metadata with generated fragments, not quest playthroughs.
No quest is certified playable. Skyrim, the installed client and staging deployment
were untouched. Automatic host scheduling, real native timing and latent events,
lifecycle semantics and broader gameplay integration remain unfinished.

The durable-timer batch passed the Linux server build and full verification
on 2026-11-17 UTC: 719 native cases / 455,183 assertions, 368 JavaScript
tests, 47 Python tests, addon and both protocol smokes, and SQLite recovery
of 32 characters. Its 70 focused cases (2,011 assertions)
cover elapsed waits and typed None resumption, native numeric behavior, delayed
receipts and failed writes, live wall-clock changes, UTC recovery/rollback bounds,
child timers, old job migration, and automatic recovery. Scheduler tests cover
32 campaigns with bounded fair passes, isolated script failures, failed-submission
identity reuse, fixture provider/provenance checks, active-job storage replacement
refusal, and a clock callback clearing the world without reviving old work.
These use owned metadata with generated fragments, not real quest playthroughs
or a production latency/load measurement. Both client installation and staging
deployment were untouched; Skyrim was not launched. No quest is certified playable.

The durable-inventory-event batch passed the Linux server build and full
verification on 2026-11-17 UTC: 736 native cases / 456,688 assertions,
368 JavaScript tests, 47 Python tests, addon and both protocol
smokes, and SQLite recovery of 32 characters. Its 87 focused cases
(4,822 assertions) include saved dispatch/handler cursors,
inherited and state-selected handlers, exact receipt barriers, timers, child
stages, append-only FIFO ordering, restart recovery and strict migration/heap
validation. The owned quest scan remains a static analysis: no complete quest
is certified playable. Generated handler fixtures are not quest playthroughs
or production performance evidence. Skyrim was not launched; the installed
client and staging deployment were unchanged.

The numbered-request-retention batch passed the Linux server build and full
verification on 2026-11-17 UTC: 754 native cases / 469,373 assertions,
368 JavaScript tests, 47 Python tests, addon and both protocol
smokes, and SQLite recovery of 32 characters. Its 105 focused cases
(17,162 assertions) include 300 reward-producing numbered
completions, coexistence with 256 permanent legacy commands, count/byte retirement,
namespace and payload conflicts, exact failed-save retries, rollback before
publication, and fresh-server recovery before and after retirement. The tests
retain full recent result checks and prove that retired requests cannot replay
rewards. These are runtime/storage fixtures, not full quest playthroughs or
production latency evidence. No quest is certified playable. Skyrim was not
launched; the installed client and staging deployment were unchanged.

The independent-stage-roots batch passed the Linux server build and full
verification on 2026-11-17 UTC: 772 native cases / 482,056 assertions,
368 JavaScript tests, 47 Python tests, addon and both protocol
smokes, and SQLite recovery of 32 characters. Its 123 focused cases
(29,119 assertions) cover shared-variable wake-ups between stage
roots, captured scalar/array identity, independent timers, failed-save blocking,
fresh-server multi-stack recovery, sparse retirement while a low-ID root sleeps,
exact newly-retired receipt deltas and unrelated-stack mutation rejection.
Migration retains the original schema5 byte boundary. Runtime/storage fixtures
do not certify full quests or establish production latency. Independent player
event ingress and causal notification release still need implementation. Skyrim
was not launched; the installed client and staging deployment were unchanged.

The independent-interaction-roots batch passed the Linux server build and full
verification on 2026-11-17 UTC: 786 native cases / 483,925 assertions,
368 JavaScript tests, 47 Python tests, addon and both protocol
smokes, and SQLite recovery of 32 characters. Its 137 focused cases
(31,312 assertions) cover independent stage and interaction
continuations, exact save barriers, shared campaign state, handler/child recovery,
typed request conflicts, physical routing guards and schema migration.
These generated script/runtime fixtures do not certify full quests or establish
production latency. Actual player action admission, atomic default effects,
causal inventory outbox release and lifecycle integration remain unfinished.
Skyrim was not launched; the installed client and staging were unchanged.

The durable-reference-load batch passed the Linux server build and full
verification on 2026-11-17 UTC: 800 native cases / 486,915 assertions,
368 JavaScript tests, 47 Python tests, addon and both protocol
smokes, and SQLite recovery of 32 characters. Its 87 focused cases
(5,473 assertions) cover saved load phases, initialization
markers and receipt boundaries, handler/child recovery, alias event membership,
repeated load behavior, independent interaction wake-up and schema migration.
These generated runtime fixtures do not certify complete quests or production
latency. Production subscription/trigger restoration ordering, load occurrence
deduplication and physical player-action integration remain unfinished. Skyrim
was not launched; the installed client and staging were unchanged.

The passive-world-restoration batch passed the Linux server build and full
verification on 2026-11-17 UTC: 813 native cases / 487,411 assertions,
368 JavaScript tests, 47 Python tests, addon and both protocol
smokes, and SQLite recovery of 32 characters. Its final focused run passed
69 cases / 3,318 assertions across restoration,
world state, instances and reference lifecycle. The initial broad run passed
518 of 519 cases and caught a late-profile load-eligibility regression, fixed
without weakening that existing test. Restoration
fixtures cover passive subscription and trigger occupancy reconstruction,
disabled actors, pending-edge removal, nested guards and exception unwinding.
Saved-world reconstruction now suppresses callback publication and pauses
world ticks, timers, queued saves and lazy chunk loading while nested restore
scopes remain active. Leaving a scope does not run gameplay callbacks.
These fixtures do not certify complete quests or production latency. Durable
load admission is still a trusted backend recipe: native load-event eligibility,
callback ordering, OnInit call gating, reset generations and per-occurrence
admission need further audit before production wiring. Skyrim was not launched;
the installed client and staging were unchanged. Certified playable quests
remain zero.

The durable-native-ingress batch passed the Linux build and full verification
on 2026-11-17 UTC: 831 native cases / 506,173 assertions, 368
JavaScript tests, 47 Python tests, addon and both protocol smokes,
and SQLite recovery of 32 characters. The focused run passed 107
cases / 21,347 assertions. The initial full run passed 830 of
831 cases and found a test expecting an exception where Advance deliberately
returns Pending without execution; the corrected fixture asserts unchanged
state and rewards and makes the cross-job barrier scenario actually ready.
The focused filter now includes all nine new occurrence runner cases through
their QuestIngress tags. Native ingress fixtures cover
atomic occurrence/job admission, exact initial receipts, retained conflicts,
opaque compacted retries, independent waits, sparse retirement and recovery.
These are backend guarantees for explicitly admitted trusted occurrences;
physical movement/occupancy/packet acceptance is not yet atomic with admission.
Production movement and subscription routing remain unchanged. Native load
eligibility/ordering, quest lifecycle and full multi-client playthrough and
performance validation remain required. No complete quest is certified playable.
Skyrim was not launched; the installed client and staging were unchanged.

The production-movement-admission batch passed the Linux build and full
verification on 2026-11-17 UTC: 839 native cases / 507,184 assertions,
368 JavaScript tests, 47 Python tests, addon and both protocol
smokes, and SQLite recovery of 32 characters. The focused run passed
82 cases / 2,560 assertions. The initial focused
run passed 81 of 82 cases; the wrong-cell fixture lacked a plugin identity list.
Declaring Skyrim.esm lets it reach movement validation without weakening its
state-preservation, correction and no-peer-relay assertions. Production movement
now rejects nonfinite fields before side effects and separates authorization
from forwarding. Accepted state updates precede movement publication; current
actor, connection, phase and recipient checks prevent stale callback work.
The existing one-shot teleport correction is preserved. These packet-path
fixtures do not make physical movement or trigger delivery durable, establish
native event ordering, or certify complete quests or 32-player performance.
Skyrim was not launched; the installed client and staging were unchanged.

The atomic-occurrence-batch changes passed the Linux build and full verification
on 2026-11-17 UTC: 856 native cases / 511,044 assertions,
368 JavaScript tests, 47 Python tests, addon and both protocol
smokes, and SQLite recovery of 32 characters. The focused run passed
106 cases / 8,023 assertions. Schema10 separates
nonterminal-root capacity from bounded completed results. Trusted batches save
every initial recipient snapshot behind one exact receipt, preserving old
continuations and allowing later events to wake more than twenty waiting roots.
These are generated runtime/storage fixtures. Production physical movement,
occupancy and packet publication are not yet connected to this atomic batch,
and no complete quest or multiplayer performance target is certified.
Skyrim was not launched; the installed client and staging were unchanged.
The first build caught malformed JSON initializer braces in a new Journal test;
the fixture was corrected and the failed source/log retained as attempt-1.
The first broad focused run passed 183 of 186 cases. Three fixture assumptions
needed updating: completion cannot repair an already invalid duplicate load,
live roots no longer consume completed-result slots, and OnTrigger is now an
allowed native occurrence. Invalid transition checks remain, and a new level-event
test checks distinct effects and duplicate retry safety. The failed focused snapshot
is retained as attempt-2; the final full run includes every affected case.

The stable-roster campaign-movement changes passed the Linux build and complete
verification on 2026-11-17 UTC: 867 native cases / 512,472 assertions,
368 JavaScript tests, 47 Python tests, addon and both protocol
smokes, and the existing SQLite recovery suite for 32 characters. The focused
run passed 30 cases / 4,775 assertions. New physical
movement tests use real PacketParser/ActionListener calls, generated binary PEX,
owned primitive metadata, and controlled atomic storage. They cover multi-trigger
single-save admission, guest isolation, immutable failed-save retries, owned
deferred packet bytes, zero-event saves, preinitialization rejection, stale
connection/lifetime publication and teleport rejection before effects.
The SQLite smoke does not certify recovery of the new enrolled movement producer:
restored subscription publication and spatial lifecycle transitions remain gated.
The hidden occurrence benchmark passed on identical test source before and after
the transaction snapshot change; the 18 samples per run include fixture manifest
cost and do not certify production latency or 16–32-player throughput.
No complete quest is certified. Skyrim, the installed client and staging were
not launched, changed or deployed by this verification.
Attempt-1 retains the initial base/derived pImpl compile error. Attempt-2 retains
the successful first build/focused run (29 cases / 4,597 assertions) before the
additional teleport guard. Attempt-3 retains a test compile error caused by calling
a private helper; the regression now exercises the public teleporting Kill path.

The journal-owned admission builder passed the Linux build and complete
verification on 2026-11-17 UTC: 875 native cases / 512,970 assertions,
368 JavaScript tests, 47 Python tests, addon and both protocol
smokes, and the existing SQLite recovery suite for 32 characters. The focused
run passed 38 cases / 5,040 assertions. New tests
cover preflight of every root, failure after an earlier capture, preserved
sleeping continuations, forbidden mutations of roots/history/heap, owned getter
copies, fabricated or altered runtime outputs, second runtime entry, and staged
movement with missing events through both admission APIs.

The unchanged hidden occurrence benchmark ran 18 samples in each version,
three per cohort. Median admission milliseconds (previous -> builder) were:

| Existing live roots | New events | Previous | Builder |
| ---: | ---: | ---: | ---: |
| 1 | 1 | 5.470 | 4.733 |
| 1 | 16 | 131.562 | 21.661 |
| 1 | 64 | 1624.800 | 78.768 |
| 33 | 1 | 60.836 | 48.551 |
| 33 | 16 | 554.328 | 119.250 |
| 33 | 64 | 3304.655 | 349.512 |

These controlled in-memory measurements include fixture manifest/metadata cost;
they do not establish native movement throughput, production storage latency or
16-32-player capacity. The existing SQLite smoke does not certify recovery of
the enrolled movement producer. Restored subscription publication, reconnect,
spatial transitions, remaining quest systems and in-game acceptance remain
unfinished. No complete quest is certified. Skyrim, the installed client and
staging were not launched, changed or deployed by this verification.

The capture-context changes passed the Linux build and complete verification on
2026-11-17 UTC: 880 native cases / 512,552 assertions, 368 JavaScript
tests, 47 Python tests, addon and both protocol smokes, and the existing
SQLite recovery suite for 32 characters. The focused run passed 43
cases / 5,225 assertions. New cases check scalar/batch equivalence
for owner, guest and NPC sources; stale actors and endpoints; phase round trips;
binding ambiguity; exact journal changes without revision changes; rejection of
external contexts within transactions; and actual script-loader reentry.

The unchanged historical occurrence benchmark ran 18 samples per version.
Median scalar-loop capture milliseconds (previous -> context) were:

| Existing live roots | Events | Previous capture | Context capture |
| ---: | ---: | ---: | ---: |
| 1 | 1 | 1.089 | 0.757 |
| 1 | 16 | 12.067 | 6.542 |
| 1 | 64 | 47.309 | 24.922 |
| 33 | 1 | 13.601 | 9.361 |
| 33 | 16 | 147.004 | 79.866 |
| 33 | 64 | 572.218 | 306.171 |

The new capture/plan benchmark ran three samples per layout. These are current
path measurements with no live jobs, not a before/after native-movement study.
The batch column includes context construction plus endpoint capture. The scalar
column includes its per-call contexts but excludes prospective-ID lookup. Plan
preparation and one revalidation each include a fresh context. All values are
median milliseconds:

| Primitives | Layout | Physical events | Context + batch endpoints | Scalar endpoints | Plan | One revalidation |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 1 | outside_all | 0 | 0.021 | 0.019 | 0.110 | 0.213 |
| 1 | alternating_crossings | 1 | 0.020 | 0.018 | 0.106 | 0.211 |
| 2 | outside_all | 0 | 0.032 | 0.040 | 0.143 | 0.273 |
| 2 | alternating_crossings | 3 | 0.031 | 0.040 | 0.140 | 0.266 |
| 16 | outside_all | 0 | 0.243 | 0.938 | 0.660 | 1.121 |
| 16 | alternating_crossings | 24 | 0.242 | 0.943 | 0.663 | 1.127 |

The timed endpoint list contains one OnTrigger per primitive; the complete
physical event sequence is checked outside timing. These controlled tests exclude
network/client work, native action dispatch, handlers and production persistence.
They do not establish 16-32-player capacity. The existing SQLite smoke still does
not certify enrolled movement recovery. Restored subscription publication,
reconnect, spatial transitions and remaining quest/client systems are unfinished.
No complete quest is certified. Skyrim stayed closed; installed client and
staging deployment were unchanged.

## Location aliases in quest stage conditions

The stage runner can compare a bound quest location alias with a location
record (`LocAliasIsLocation`, 605) and check for a keyword on that location
(`LocAliasHasKeyword`, 610). It resolves the alias from the current campaign.
A city and a location inside that city have different record identities.
The keyword check reads the bound location's own keywords.

The owned records contain eight such clauses in the Civil War siege objective
quest (`CWSiegeObj`) and nine in the Companions quest `CR05`. Tests supply a
location binding and exercise the original conditions, including the case
where one location selects two stage logs. A radiant quest still needs its
alias filled by the engine, and both quest lines need complete multiplayer
playthroughs.

## Reconnecting inside an altered location

A returning owner with a saved movement baseline can rejoin the same configured
area. The server checks the saved character, phase and existing reference
allocations, then restores subscriptions and trigger occupancy. The owner's
pending save must finish before the reconnect can publish those changes.
Gameplay and quest timers wait until the client acknowledges its current world
snapshot. A guest's saved location alone grants no access to the owner's phase.

The SQLite integration fixtures cover both load orders for an owner saved
inside a trigger with a sleeping script. After the owner rejoins and moves
out, the script resumes once and receives one Leave event. Separate cases
exercise a failed save and retry, connection replacement during acknowledgement,
deleted reference copies, and observer visibility when disconnect and reconnect
overlap. A malformed enrolled phase keeps storage restoration closed for
investigation.

### Returning a visitor after a server restart

A visitor saved inside another player's campaign returns to their own version
of the same configured area when they log in. The former host may have moved,
may be offline, or may be absent from storage. The server checks the
character's saved position, orientation, movement sequence and old trigger
occupancy. It keeps the visitor's inventory and personal quest journal and
rebuilds the trigger list from their own copies. Old host quest jobs stay with
the host.

The first SQLite transaction records the personal phase with the character
still disabled. Once that save completes, ordinary owner recovery restores
subscriptions, transfers the personal world snapshot and waits for the client
acknowledgement. A later restart reads the personal phase directly from SQLite.
A guest with an unprepared personal area can return when the nearby
references need no first-time load events. An area requiring new script
initialization keeps the character offline until that lifecycle is supported.
Live transfers for enrolled guests and automatic cell crossings remain open.

The verification suite runs the two-process login check. To run it on its own,
use a built checkout with the owned game data and disposable state directories configured.

```sh
docker compose -p skymp-guest-check -f misc/boyhouse/compose.yaml run --rm --no-deps verify node misc/boyhouse/guest-restart-smoke.cjs
```

The fixture writes a host and guest to SQLite after real movement. The test
boots the server twice on that database and logs in with a native bot. It
checks the personal quest stage, gold, saved position and sequence, the host's
journal, and rejection of the acknowledgement from the first boot.

## Optional 32-connection protocol probe

After building the candidate, set `BOYHOUSE_GAME_DATA` to the owned game data
and `BOYHOUSE_STATE` to a disposable state directory. Run this from the checkout.

```sh
docker compose -p skymp-community-probe -f misc/boyhouse/compose.yaml --profile tools run --rm --no-deps verify node misc/boyhouse/protocol-smoke.cjs --projection --community
```

This opt-in scenario shares the ordinary projection smoke's login, epoch
acknowledgement, appearance and instance helpers. It connects 32 native
in-process bots simultaneously, checks a host/guest campaign while the other
30 remain shared, executes the existing trusted quest-fragment fixture, then
checks the guest's personal journal after removal and reconnect. The returning
guest needs a fresh invitation to join the host again. It uses the
owned `Skyrim - Misc.bsa`, an isolated temporary SQLite database and
port 17797 inside the verification container.

The probe reports the concurrent connection count at each step and the final
character identities. Bots acknowledge the packets directly. Rendered
visibility, sustained player traffic and complete quests require separate
tests with Skyrim clients.


To exercise 16 independent parties at once, place the English timing index at
`build/voice-timing.json` and run the following command. All 32 connections
play the same six original topics concurrently on their own private NPCs.
The report measures packet arrival on the headless clients, including their
polling interval, and checks the party command burst limit after playback.

```sh
docker compose -p skymp-parties -f misc/boyhouse/compose.yaml run --rm --no-deps verify \
  env BOYHOUSE_DIALOGUE_TIMINGS=/src/build/voice-timing.json \
  node misc/boyhouse/protocol-smoke.cjs --projection --dialogue --community --parties
```

### Original Story Manager start on a party server

The experimental server initializes personal Story Manager history when it creates a new player profile. Existing profiles retain their saved history. Selecting a quest requires explicit campaign adapter enrollment. When a trusted gamemode observes an encounter, call `const submit = mp.captureCampaignActorDialogue(owner, initiatingNpcCopy, targetNpcCopy)`, then call `submit()` to attempt admission. Capture checks the ordered NPCs are live private copies and samples the server's own clock and private journal revision. The process-local callback can be submitted once. It rechecks participant identities, cell, phase epochs, private journal revision and durable save state. A delayed submission uses the observation time. An event observed before cooldown expiry remains early even if delivered later.

The story schedule counts one game hour per 3,600 elapsed seconds and includes time offline. A new campaign starts at game hour zero. Each accepted start stores its UTC checkpoint with its existing game-hour and random state in the same durable journal write. Within a server process the first story clock sample anchors monotonic elapsed time to UTC. Subsequent changes to the system wall clock do not accelerate or reverse a running clock. On restart, a later UTC sample counts elapsed downtime, including any forward wall correction made since the last process. If the new UTC sample is behind a saved checkpoint, elapsed time from that checkpoint stays at zero until the server clock catches up. Client display offsets, daylight settings, waiting, sleep and player-reported timestamps have no input here.

For an older initialized schedule with saved game hours and no UTC checkpoint, the first valid observation returns `{status:"clock-initialized"}` and only anchors the saved hour. Wait for `getCampaignStoryHandoff(owner)` to become ready, then submit a newly observed encounter. Earlier unobserved downtime earns no cooldown credit. Profiles lacking any story history still require a known new-game initialization. Trusted drivers with their own explicit hour coordinate can continue using `startCampaignActorDialogue(owner, initiatingNpcCopy, targetNpcCopy, gameHours, capturedRevision)`. An accepted explicit start sets the next clock's game-hour origin to the supplied hour. Older binaries reject journals carrying the new UTC checkpoint, so a binary rollback also requires a compatible journal backup.

Wait for a durable handoff from `getCampaignStoryHandoff`. Pass its sequence to `playCampaignStoryHandoff(owner, sequence)` to play the original scene to eligible party members. A canceled playback leaves the scene pending. After an interruption the party can replay the scene from its beginning. For supported Stop Quest on End scenes, acknowledgement stops the owning quest and releases its aliases together with the pending handoff. Unsupported shutdown stages or script effects block admission. Stopping an ambient quest leaves its journal completion flag as authored. Automatic observation of a genuine Skyrim NPC encounter still requires its own gameplay event source.

The native read-only query `getQuestDialogueActivationPackages(questId)` identifies quest-alias packages with a single authored `DialogueActivate` procedure, a fixed NPC target and a talk location near the speaker. It returns load-order-mapped original actor references and the package's position in the alias stack. In the five masters, TG01 gives Drifa this procedure to approach Bersi. Its package has two conditions and VMAD. Executing it still requires an authoritative quest alias binding, package selection and procedure transition. Ambient random conversations use a separate AI interrupt. The opt-in native test tag `[DialogueActivationPackageCorpus]` checks the five-master inventory.

With the five masters mounted at `/game-data` and the native server rebuilt, run the following from the repository root inside the verification container. The second command expects the measured English timing index at the indicated path.

```sh
node misc/boyhouse/story-dialogue-start-smoke.cjs
BOYHOUSE_DIALOGUE_TIMINGS=/src/build/voice-timing-final.json node misc/boyhouse/protocol-smoke.cjs --projection --dialogue --community --story-parties
```

### Terminal Stop in an original quest stage

The campaign VM accepts a terminal `self.Stop()` in the final log of a stage on a previously running quest. It verifies the winning fragment's last instruction and checks the actual execution counter when the fragment returns. An unrelated quest, suspended fragment or earlier helper cannot acquire that authority.

The recorded stage, objective changes, exact alias releases and stopped status share the owner's journal transaction. Released aliases return None. Persisted quest and alias script variables remain available. An inert, unique authored shutdown stage can be recorded in the same transaction. Scene termination, executable shutdown stages, unsupported alias effects and pending event dispatch need further lifecycle support.

The SQLite regression uses the original stage 250 fragments for FreeformRiften02 and FreeformShorsStone01 with aliases filled at character birth. Both fragments fail the displayed objectives and stop the quest. It also executes TGCrownPerk's original shutdown stage 200 and checks that a crafting Story Manager quest stays protected. The test checks another owner, a missing-binding rollback, and replay after restarting the server. It invokes the stage through the trusted server binding.

### Party headtracking verification

The client negotiates scene-phase version 2 and plays the look actions only on the released private NPC copies. Each phase uses one timed topic and can name several speakers or listeners that look toward another actor. The scene driver clears the previous targets when the phase changes or playback ends. Voice-only scenes continue to use the original packet format. The trusted story driver reconstructs the scene from its original records and the owner's restored aliases.

To run the original Valga and Narri encounter with an owner, a guest, an outsider and a legacy party client, use the verification container with the English voice timing index.

```sh
BOYHOUSE_DIALOGUE_TIMINGS=/src/build/voice-timing-final.json node misc/boyhouse/protocol-smoke.cjs --projection --story-phases
```

### Authored global value properties

The private quest VM attaches the installed GlobalVariable class to a campaign global. Its authored Value getter and setter call the same owner-scoped GetValue and SetValue methods used by direct Papyrus calls. The original FreeformWinterholdCollegeA stage 200 reads GameDaysPassed (one in the fixture) and saves FreeformCollegeAReset as four. A separate SQLite restart recovered the reset day for its owner and left a second profile untouched. The test invokes the original stage through the server.

In the Shor's Stone stage-200 probe, the original fragment now reaches its leveled gold reward. The unresolved reward currently rolls back the full stage, including the global and inventory. The Riften stage-200 probe separately requires a KEYM item. Both failure-stage probes also require nested quest shutdown semantics.

### Registered quests without an authored startup stage

An original SEQ registration can start a quest that has later stages without setting any stage at birth. Its journal reports a current numeric stage of zero and an empty set of visited stages. A quest with an explicitly marked stage zero records zero in its visited set. Private aliases and script roots still require validation before a fresh profile accepts them.

The client tree includes a Skyrim save template. Run `python3 misc/boyhouse/quest_template_stages.py build/quest-new-game-private.json --output build/quest-new-game-template-comparison.json` to compare registered quest records with that existing character. The tool resolves the save's own plugin order and checks the individual stage status bits. All 414 registered quests were present in the original control, and all 161 successful isolated startup probes matched the saved visited stages. The 50 control probes blocked by the implicit-stage check each had saved runtime data and no saved stage changes. Riften and Shor's Stone both had stage 10 set, and DialogueTutorial and the shipwreck had stage zero set. This comparison provides offline evidence for startup behavior. The template is an existing character and cannot establish how a quest will end in multiplayer.

The save reader follows the repository's SFReader and the QUST change record layout documented by [FallrimTools](https://github.com/mdfairch/FallrimTools/blob/main/src/main/java/resaver/ess/ChangeFormQust.java).

### Party conversations with an original quest NPC

Enable projection and register the new-game quests you want through `boyhouseInstances.newGameQuests`. The Sibbi Black-Briar conversation in Riften Jail (`53306:Skyrim.esm`) and Filnjar's conversation in his house (`e49e7:Skyrim.esm`) both start at stage 10. The campaign owner or a visitor in that owner's private interior can activate the replicated NPC, select the original questions and read the NPC's localized replies. Choosing Continue at the end of the third reply runs the original INFO end fragment on the server. Both original fragments call SetStage(20) on the owning quest. The owner receives the resulting journal change. Other party members in that cell can read the conversation as it happens.

The server checks the linked topics, speaker, stage, globals, campaign membership and released copy before accepting a response. The game client needs the matching SkyMP plugin and SkyrimPlatform build. Its panel reads localized dialogue records from the player's installed game. This route currently presents text. Original voice playback and a rendered Skyrim walkthrough still require separate verification.

The generic handler admits ordinary single-INFO player topics that use the supported conditions and an identifiable original end fragment. More complex branches, multiple candidate replies and other fragment effects still need implementation. Fresh original starts establish the quest's authority for this route. A legacy journal without that provenance needs an already enrolled quest adapter.

The three-client checks use the ordinary area scanner within 16 game units of each speaker and all supported original new-game starts. With a 512-unit Riften Jail area, nearby props also run `defaultDisableHavokOnLoad`. Their `ObjectReference.Is3DLoaded` call currently stops entry before the new phase releases. Wider-room coverage requires handling those authored load scripts.

Run these checks inside the project verification container with the five masters and `Skyrim - Misc.bsa` mounted at `/game-data` and the matching native addon under `build/dist/server`.

```sh
node misc/boyhouse/player-dialogue-smoke.cjs
node misc/boyhouse/protocol-smoke.cjs --projection --player-dialogue
node misc/boyhouse/protocol-smoke.cjs --projection --player-dialogue --shors
```

### Automatic doors for persisted personal interior changes

An operator can enable `boyhouseInstances.changedInteriors` alongside `experimental` and `projection`. The `areas` array can be empty. On an eligible original reciprocal door, the server resolves the interior CELL from the placed door, then checks the player's existing private reference allocations and winning records. A consumed original miscellaneous item or an unconditional visibility change to a placed static, activator, or miscellaneous item can select a saved phase. The private copy must still belong to that owner and occupy its authored position. A prepared reference alone leaves ordinary entry shared. Positive evidence requires durable storage and a confirmed write for the private copy. An unsettled write can be retried after storage catches up.

An admitted party member crossing the same door follows the host already inside. Other players enter the version selected by their own history. Each entrant's authenticated return door is prepared in the chosen phase. When party access ends, the guest resumes their own history in that room. The server repeats the ownership and record checks on cold login. A configured automatic quest-stage rule takes precedence for its CELL.

This path reuses existing private copies and requires a saved phase whose placed interiors are confined to a single CELL. NPC state, enable-parent mutations, moved objects, exterior regions, and enrolled trigger-movement recovery need their own handling. Malformed ownership, conflicting eligible changes, or missing records stop the crossing. Run `node misc/boyhouse/protocol-smoke.cjs --projection --changed-interiors` with the owned masters to exercise real pickups and ordinary doors in Kolskeggr Mine and the Wreck of the Brinehammer across three isolated server boots.

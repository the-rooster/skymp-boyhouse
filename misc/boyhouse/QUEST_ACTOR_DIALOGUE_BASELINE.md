# Actor dialogue in the Bannered Mare

## NPC body turning in private party scenes

The native planner produced 664 original scene plans from 738 fixtures with named speakers. Across the 270 plans that called for NPC body turns, 156 had all participants in the same original cell and complete single-response English timing. Those 156 ran over four headless connections in all 48 eligible locations. The owner and invited guest each received 633 spoken cues, 573 look instructions and 394 body turns. Each saw 156 scene stops. The outsider and the guest with the older headtracking-only client received zero body-scene packets. The fixtures used running personal journals and private copies of the original actors. The test checked packet contents and party membership. Rendering and audible timing remain unverified on two Skyrim clients.

The winning English response index resolves 6,895 of 8,784 original scene-action topics. All 6,731 previously measured single-response slots kept their original values. Fourteen otherwise eligible body scenes still need timing between successive response clips. The offline measurement report can describe these clips separately. The production clock uses its single-response index.

## Original encounters across the five masters

The server derived 217 distinct pairs of placed NPCs from 395 original scenes whose two speakers start enabled in the same cell. It tested each speaking order on a fresh personal campaign using the installed Skyrim, Update, Dawnguard, HearthFires and Dragonborn masters. The fixture privately materialized the two original NPC references and enrolled the 900 dialogue quests. It supplied the encounter and game hour. The original actor IDs seeded the campaign's random draw so successive builds saw the same choices.

Of **434 ordered encounters**, **75 started a quest** and **48 distinct quests** started. The test checked each accepted journal after SQLite acknowledged the write. Every declined start preserved the owner's journal. Ten exterior events were outside the interior-only fixture used for these numbers. Story conditions, unavailable participants and unsupported scene or shutdown behavior account for the other results. A controlled earlier comparison showed one shared record-reader change moving 8 starts across 6 quests to 71 starts across 46. It recognizes an empty Creation Kit fragment header paired with its owning quest. Nonempty or ambiguous fragment records still require execution support.

**32-player admission and storage.** On Boyhouse, 16 parties concurrently triggered Hulda and Mikael's original Bannered Mare exchange. In the baseline run, the median warm native quest start took 211 ms, and the last party waited 3,137 ms for a durable handoff. With the winning placed-actor index and an async saver that wakes when work arrives, the clean build measured 24 ms and 354 ms respectively. All 192 expected topic packets reached their own parties. Zero reached another party. The final run's 95th-percentile packet observation delay was 43 ms with a 15 ms polling interval. A separate process-restart scenario restored the two owners and admitted the repeat at game hour 124. These timings cover this encounter and host load.

## Current original-world checks

The five unmodified masters selected the original Bannered Mare conversation for Hulda and Mikael in 16 independent campaigns. Each campaign received a trusted server-side actor-dialogue event and supplied its own two private NPCs. The original Whiterun node (Skyrim 0x018955) supplied six quest entries, and its conditions and alias checks admitted Skyrim 0x017F32. Skyrim supplied the quest, aliases, scene and six dialogue topics. The test enrolled the quest and supplied the event time.

**32 connections, 16 independent starts.** The host and guest in each party received all six timed cues with their own two speaker IDs. There were 192 deliveries and zero cross-party deliveries. The last slot ended at 35.58 seconds. The observed 95th-percentile delay from a slot's expected start to the test receiving its packet was 30 ms (34 ms maximum, with a 15 ms polling interval). Each guest's personal story revision stayed at zero.

**Restart and retry.** A separate SQLite test started the same quest for two owners in opposite speaking orders. After a process restart, each returning owner could recover the original pending scene and private speakers. The Bannered Mare scene carries Skyrim's Stop Quest on End flag. Finishing it stopped the owning quest and released its four NPC role bindings in the same SQLite transaction. The independent owner's quest and handoff remained active. The same owner could not repeat the conversation before its 24-game-hour cooldown. The original story tree restarted it at hour 124, and a third process restart recovered the new occurrence and its private NPCs. Replaying an event with an old captured story revision left the schedule intact. Interrupted presentation can replay from its beginning.

The diagnostic catalog still tests all 900 actor-dialogue quests for the same Bannered Mare pair. In that encounter 877 fail a story condition and 22 fail a required alias filter. Gameplay still needs a genuine NPC-initiated event and a durable game clock. These runs exercise server selection and headless party delivery. Audible responses and complete player questlines still need in-game verification.

The phase planner now orders actions by their authored start and end phases. Among the 738 auto-start scenes with unambiguous named speakers, **122** produced a native plan covering **491** dialogue actions. Eight of those scenes previously stopped at the layout check. Seventy of the 122 have speakers in different original cells. Fifty ran through their original English timing slots using a simulated clock (209 cues), and two same-cell scenes lack complete timings.

**Party delivery across 22 original locations.** The host and invited guest each received 220 topic cues from 52 original scenes, in phase order. A third player standing at the same coordinates in a separate campaign received zero. Every speaker stayed at its authored position. The network test restored quest roles and explicitly advanced each dialogue action. The separate 32-connection Bannered Mare test below exercises the real-time clock.

**Sixteen parties at once.** In a separate run, 32 headless players formed 16 two-person parties in independent copies of the Bannered Mare. All 16 started the six-topic conversation concurrently. The test checked 192 packets against each pair's private speaker IDs and found zero cross-party cues. The observed 95th percentile was 26 ms after the expected slot start (27 ms maximum, including the test's 15 ms polling interval). This scenario exercises timed conversations. Sustained travel and combat loads still need their own measurements.

Castle Dour now resolves the editor location and its keywords during private script startup. Private actors in Solstheim can resolve a linked passive marker outside their entry radius at its original position. Each campaign gets its own marker, and re-entry preserves saved state.

## Head turns during party dialogue

In Dead Man's Drink, a trusted conversation between Valga and Narri selected the original quest (Skyrim 0x02B9BE) and scene (0x05A10A). Its two timed phases each name an NPC who should look toward another NPC. The host and invited guest received both phases and the end of the scene after 9.36 seconds. A player in another version of the inn and a party member with an older client received zero scene packets. This test checked server packets and the saved scene handoff. Rendered animation and the final audible response still require two game clients.

Across all five masters the native planner constructed 476 original scene plans from saved quest roles, containing 1,929 spoken topics and 1,389 look directives. Of those plans, 122 require voice alone, 89 require headtracking and 265 also require a body turn. Of the 89 headtracking scenes, 61 have speakers in different original cells and eight lack a complete set of measured English timings. In all 20 remaining scenes across 12 locations, the host and guest each received 78 phase packets, 103 look directives and 20 stops. The outsider received zero packets. The broader test advanced each phase explicitly. Separate real-time tests in Sarethi Farm and Dead Man's Drink waited for the original English timing slots.

Five Dragonborn interiors required a passive marker outside the cell while loading their private NPCs. For the supported marker query the server reads the owning campaign's saved visibility. This keeps the marker at its original location and preserves the other campaign's state.

## Timed private dialogue

Two headless clients received the six authored topics of `DialogueWhiterunBanneredMareScene1` in order, on their projected Hulda and Mikael copies. Delivery started about 0.03 seconds into the test and the final audio slot ended at 35.45 seconds. With 32 concurrent connections, both party members received all six cues. The player in a separate instance of the inn and the 29 players in shared space received zero. A pending visitor and a kicked visitor also received zero cues in their respective checks.

The startup test used a temporary route to the original quest and filled all four roles from its authored aliases in either event order. The network test resumed a running quest with seeded role bindings and invoked the new trusted server scene driver. The native startup probe rolls back at the playback boundary. Ordinary play still requires a source for the original NPC encounter. No rendered client was used.

| Measured coverage | Count |
| --- | ---: |
| Winning scenes parsed across five masters | 2,130 |
| Actor-dialogue quests with an auto-start scene | 793 |
| Auto-start scenes with only dialogue actions | 787 |
| Scenes meeting the first planner's authored structure and role requirements | 132 |
| Structurally eligible scenes with English timings for every topic | 122 |
| Original scenes exercised through timed multiplayer packet delivery | 1 |

Across the five masters the offline generator discovered 8,784 distinct scene-action topics and measured 6,731 from the installed English archive. The 132-scene structural result assumes valid saved speaker bindings and live campaign copies. It excludes 346 scenes at the phase layout, 230 at scene fields or flags, 74 at action controls, seven at conditions or scripts, three at conditional phases and one at actor flags. Each Bannered Mare topic has two possible INFO records. The server synchronizes the topic and its time slot. Matching audible responses across game clients remains unverified.

**Earlier bulk native replay before phase ordering.** Of the 793 representative auto-start scenes, 738 name all of their speakers through unique NPC aliases with a single winning placed actor per base. The other 55 need another way of filling at least one role. Across the 738 disposable running journals, the production planner verified 114 scenes and 458 dialogue actions, including the correct private actor copy for each action. Nine otherwise structurally eligible cases stopped because a speaker copy was unavailable. Of the 114, 66 had speakers in different original cells or worldspaces, two lacked complete English timings, and 46 ran through the production dialogue clock using simulated time. Those 46 delivered 194 cues to the test receiver.

See the [setup, trusted API and 32-client test](QUESTS.md#party-dialogue-playback).

## Earlier Story Manager selection before voice and quest-stage support

The headless server tested Hulda speaking to Mikael in the Bannered Mare against all 900 actor-dialogue quest records. The original story tree did not start a conversation for this encounter. Of the 900, **891** can now be ruled out for this pair. Six need a condition the server cannot yet evaluate. Three remain possible at the first unresolved Story Manager decision.

| First observation | Previous run | Ordered selection and alias checks |
| --- | ---: | ---: |
| Story conditions excluded the encounter | 772 | 871 |
| A required quest alias excluded the participants | 0 | 20 |
| Condition or run-on context still unsupported | 94 | 6 |
| Story Manager selection still pending | 34 | 3 |
| Test errors | 0 | 0 |

Of the 94 previously blocked on conditions, 82 now fail a story condition, five fail a required alias filter, one reaches selection and six still need condition support. Those six involve `GetStage` (three), `GetInCurrentLoc` with an unsupported run-on context (two) and `GetIsVoiceType` (one). Of the 34 previously waiting on selection, 17 now have every candidate route ruled out, 15 fail a required alias filter and two still reach selection.

Starting from the NPC pair alone, in either speaking order, the original tree reaches `GenericScenesSpecial` (Skyrim 0x016FA1). Its quest entry for `DialogueGenericSceneSpecial01` (Skyrim 0x016FA6) has flags whose selection behavior is unresolved. This same decision gates three candidates when Hulda speaks first, namely `DialogueGenericSceneSpecial01`, `DialogueWhiterunBanneredMareScene1` and `DialogueGenericScene04`.

**An original quest reached its first scene in an isolated route test.** A temporary plugin pointed the event directly at `DialogueWhiterunBanneredMareScene1` (Skyrim 0x017F32). Skyrim.esm supplied the original quest and scene. In both speaking orders the quest filled Actor1 and Actor2 from the event, reused those campaign identities for its named Hulda and Mikael aliases, then requested scene 0x017F33. The timed playback test above exercises that scene separately. This earlier test used a route override. The trusted-event run above uses the original route.

Across the 900 dialogue quests, 793 have an automatically starting scene. Of those 793 scenes, 787 contain only dialogue actions. The five masters specify 3,856 dialogue actions across these auto-start scenes. This count identifies how many original records share the playback requirement. Each scene still has its own conditions, topics, participants and callbacks to verify.

Separate temporary two-quest fixtures verified sibling priority, fallback when a required actor filter rejects, and rejection when a quest forbids reuse of the same actor. The probes verify that journals and private NPC copies survive the attempts intact. Reversing the catalog input reproduced all 2,274 per-quest observations. All 1,374 forced-start controls matched. Across the full forced-start catalog 27 records completed startup and three executed an authored stage. Zero quests have a verified complete multiplayer playthrough.

## Previous editor-location and faction run

The headless server attempted all 2,274 winning quest records from Skyrim, Update, Dawnguard, HearthFires and Dragonborn. Exactly 900 requested the Story Manager's actor-dialogue event (`ADIA`). The scenario used Hulda as actor 1 and Mikael as actor 2. Each attempt used a fresh personal campaign and private copies of their original placed references, at their authored positions. No dialogue quest started in this encounter.

| First observation for the 900 dialogue quests | Before editor-location and faction support | After |
| --- | ---: | ---: |
| An authored condition evaluated false for this encounter | 187 | 772 |
| The server could not evaluate a required condition | 681 | 94 |
| The Story Manager still needed to choose a route | 32 | 34 |
| Probe error | 0 | 0 |

Both columns used the same NPC originals, order, location and owned game-file fingerprints. Of the 587 quests whose first unsupported condition was resolved, 585 rejected this encounter. Two reached the Story Manager selection step, `DialogueGenericSceneSpecial01` and `DialogueGenericScene04`. Inappropriate participants or locations are expected to rule out authored conversations.

Of the 772 exclusions, 535 first failed an editor-location condition, 184 a current-location condition, 50 a faction condition and three an NPC identity condition. Hulda and Mikael both have Whiterun as their persistence location. Their unique-actor records and original interior cell identify the Bannered Mare as their editor location.

Of the 94 unimplemented condition results, 48 first require `GetInCell`, 16 require `GetIsCurrentPackage`, 15 require `GetGlobalValue`, and 11 require `GetStage`. Four need other functions or run-on contexts. The 34 selection results include 17 quests with multiple candidate entries, 15 requiring sibling selection, and two with an unresolved previous-sibling chain.

The 1,374 other quest records repeated the forced-start scenario. All 1,374 controls matched. Across the full catalog, 27 completed forced startup and three of those executed an authored stage. Zero complete multiplayer playthroughs have been verified.

## Reproducing the result

See the [bulk startup commands](QUESTS.md#actor-dialogue-across-the-five-masters). `--scenario actor-dialogue` selects the 900 records using their winning event fields. `--contrast` compares them to the forced-start run and checks the other records as controls. `--compare` compares successive runs of the same fixture.

The per-quest JSON records the original actor references, location, candidate count, ordered route nodes for unique candidates, stages reached, and the first observed reason execution stopped. Automatic conversation triggers, sibling and random selection, event aliases, scene playback and party playthroughs still require implementation or verification.

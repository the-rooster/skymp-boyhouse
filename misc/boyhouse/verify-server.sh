#!/usr/bin/env bash
set -euo pipefail
cd /src
node --experimental-strip-types --test misc/boyhouse/*.test.cjs
python3 -m unittest discover -s misc/boyhouse -p 'test_*.py'
# Static coverage remains untested; reports never enable quest adapters.
python3 misc/boyhouse/quest_dependencies.py --data-dir /game-data \
  --archive '/game-data/Skyrim - Misc.bsa' \
  --output /src/build/quest-dependencies.json --markdown /src/build/quest-backlog.md
# Shared packet decoding and projection gates affect ordinary gameplay too.
# Run the complete native suite, including archive and visibility-barrier cases.
./build/unit/unit
node misc/boyhouse/native-smoke.cjs
node misc/boyhouse/new-game-start-smoke.cjs
node misc/boyhouse/new-game-population-smoke.cjs
node misc/boyhouse/story-selection-smoke.cjs
node misc/boyhouse/story-dialogue-start-smoke.cjs
node misc/boyhouse/quest-reward-smoke.cjs
node misc/boyhouse/player-dialogue-smoke.cjs
node misc/boyhouse/player-dialogue-smoke.cjs --item-count
node misc/boyhouse/protocol-smoke.cjs
node misc/boyhouse/protocol-smoke.cjs --projection
node misc/boyhouse/protocol-smoke.cjs --projection --campaign-lobby
node misc/boyhouse/protocol-smoke.cjs --projection --helgen-wagon
node misc/boyhouse/protocol-smoke.cjs --projection --helgen-cart-motion
node misc/boyhouse/protocol-smoke.cjs --projection --helgen-seat-stages
node misc/boyhouse/protocol-smoke.cjs --projection --automatic-doors
node misc/boyhouse/protocol-smoke.cjs --projection --changed-interiors
node misc/boyhouse/protocol-smoke.cjs --projection --player-dialogue
node misc/boyhouse/protocol-smoke.cjs --projection --player-dialogue --shors
node misc/boyhouse/protocol-smoke.cjs --projection --player-dialogue --shors --redbelly
node misc/boyhouse/protocol-smoke.cjs --projection --community --new-game
node misc/boyhouse/protocol-smoke.cjs --projection --dialogue
node misc/boyhouse/storage-smoke.cjs
node misc/boyhouse/guest-restart-smoke.cjs
# Exercise every non-deleted winning QUST against original records and scripts.
node misc/boyhouse/quest-startup-runner.cjs --catalog build/quest-dependencies.json \
  --output build/quest-startup.json --markdown build/quest-startup.md
# Exercise startup only for quests registered by the installed original SEQ files.
node misc/boyhouse/quest-startup-runner.cjs --catalog build/quest-dependencies.json \
  --scenario new-game-sequence --output build/quest-new-game.json --markdown build/quest-new-game.md
node misc/boyhouse/quest-startup-runner.cjs --catalog build/quest-dependencies.json \
  --scenario new-game-sequence --with-private-references \
  --output build/quest-new-game-private.json --markdown build/quest-new-game-private.md
python3 misc/boyhouse/quest_template_stages.py build/quest-new-game-private.json \
  --output build/quest-new-game-template-comparison.json
# Deliver ADIA to an isolated NPC pair and compare the same winning records.
node misc/boyhouse/quest-startup-runner.cjs --catalog build/quest-dependencies.json \
  --scenario actor-dialogue --contrast build/quest-startup.json \
  --output build/quest-actor-dialogue.json --markdown build/quest-actor-dialogue.md

# Reconstruct only speakers with unambiguous authored NPC identities.
bash misc/boyhouse/scene-replay-fixtures.sh /game-data > build/scene-replay-fixtures.json
node misc/boyhouse/story-encounter-corpus.cjs --fixtures build/scene-replay-fixtures.json \
  --catalog build/quest-dependencies.json --out build/story-encounters.json
replay_timing=()
if [[ -n "${BOYHOUSE_DIALOGUE_TIMINGS:-}" ]]; then
  replay_timing=(--timing-index "$BOYHOUSE_DIALOGUE_TIMINGS")
  node misc/boyhouse/protocol-smoke.cjs --projection --scene-phases
  node misc/boyhouse/protocol-smoke.cjs --projection --story-phases
  node misc/boyhouse/protocol-smoke.cjs --projection --story-phases --body-phases
  node misc/boyhouse/protocol-smoke.cjs --projection --dialogue --community --story-parties
fi
node misc/boyhouse/scene-replay-smoke.cjs --fixtures build/scene-replay-fixtures.json \
  --out build/scene-replay-report.json "${replay_timing[@]}"
node misc/boyhouse/scene-network-replay.cjs --fixtures build/scene-replay-fixtures.json \
  --plans build/scene-replay-report.json --out build/scene-network-report.json

if [[ -n "${BOYHOUSE_DIALOGUE_TIMINGS:-}" ]]; then
  bash misc/boyhouse/scene-replay-fixtures.sh /game-data --directed > build/scene-directed-fixtures.json
  node misc/boyhouse/scene-replay-smoke.cjs --directed --fixtures build/scene-directed-fixtures.json \
    --timing-index "$BOYHOUSE_DIALOGUE_TIMINGS" --out build/scene-directed-plans.json
  node misc/boyhouse/scene-network-replay.cjs --directed --fixtures build/scene-directed-fixtures.json \
    --plans build/scene-directed-plans.json --timing-index "$BOYHOUSE_DIALOGUE_TIMINGS" \
    --out build/scene-directed-network.json
  node misc/boyhouse/scene-network-replay.cjs --directed --body-facing --fixtures build/scene-directed-fixtures.json \
    --plans build/scene-directed-plans.json --timing-index "$BOYHOUSE_DIALOGUE_TIMINGS" \
    --out build/scene-body-facing-network.json
fi

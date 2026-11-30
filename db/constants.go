package db

// Exploration node kinds (exploration_nodes.kind).
const (
	KindBegin   = "begin"   // DEPRECATED: legacy task root; new tasks seed an origin fact (KindFact + StateOrigin) instead
	KindGoal    = "goal"    // a task objective
	KindIntent  = "intent"  // an exploration direction (planner-generated)
	KindFact    = "fact"    // a worker's exploration result/conclusion (incl. negative results), tied to its intent
	KindFinding = "finding" // a confirmed vulnerability (report_finding), distinct from a fact
	KindHint    = "hint"
	KindDigest  = "digest" // a compressed fold of cold intents/facts (cold-digest-spec §1); lossless — members kept, restorable by id
)

// Digest node states (kind='digest'). A digest is 'active' while it renders in
const (
	StateDigestActive     = "active"
	StateDigestSuperseded = "superseded"
)

// StateOrigin marks the task root fact (KindFact) seeded at task creation — the
const StateOrigin = "origin"

// StateIntentDeleted marks an intent soft-deleted by the user: it drops out of
const StateIntentDeleted = "deleted"

// Exploration edge relations (exploration_edges.rel).
const (
	RelSpawns      = "spawns"
	RelDerivedFrom = "derived_from"
	RelYields      = "yields"
	RelProves      = "proves"
	RelCovers      = "covers" // digest --covers--> member (cold-digest-spec §1); source of truth for "which digest folds node X"
)

// FactSubtypeHypothesis tags kind=fact nodes that represent planner hypotheses
const FactSubtypeHypothesis = "hypothesis"

// FactSubtypeCapability tags kind=fact nodes that represent capabilities (#613)
const FactSubtypeCapability = "capability"

// FactSubtypeGateConstant tags kind=fact nodes recording repeated constant HTTP
const FactSubtypeGateConstant = "gate_constant"

// FactSubtypeTargetFingerprint tags kind=fact nodes capturing the initial
const FactSubtypeTargetFingerprint = "target_fingerprint"

// FactSubtypeDiscoveryCoverage tags kind=fact nodes storing a verified
const FactSubtypeDiscoveryCoverage = "discovery_coverage"

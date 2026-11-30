package noa

// TierDecision is the outcome of classifying one resolved range.
type TierDecision struct {
	// TargetTier is the layer being compressed: the LOWEST tier present in the range.
	TargetTier Tier
	// OutputTier is the new block's tier, one above the target and capped at MaxTier.
	OutputTier Tier
	// ConsumedBlockIDs are the blocks this compression absorbs â€” only those at TargetTier.
	ConsumedBlockIDs []string
	// SurvivingBlockIDs are blocks inside the range that are NOT absorbed because they sit above TargetTier.
	SurvivingBlockIDs []string
}

// DecideTier classifies a resolved range.
func DecideTier(r ResolvedRange, state CompressionState, cfg Config) TierDecision {
	maxTier := cfg.Tiers.MaxTier
	if maxTier < 2 {
		maxTier = 3
	}

	d := TierDecision{TargetTier: 1, OutputTier: 1}
	if r.Kind != BoundaryBlock {
		// A pure message range always produces a tier-1 block.
		return d
	}

	lowest := Tier(0)
	for _, id := range r.NestedBlockIDs {
		b := FindBlock(&state, id)
		if b == nil || !b.Active {
			continue
		}
		if lowest == 0 || b.Tier < lowest {
			lowest = b.Tier
		}
	}
	if lowest > 0 {
		d.TargetTier = lowest
	}
	d.OutputTier = min(maxTier, d.TargetTier+1)

	for _, id := range r.NestedBlockIDs {
		b := FindBlock(&state, id)
		if b == nil || !b.Active {
			continue
		}
		if b.Tier == d.TargetTier {
			d.ConsumedBlockIDs = append(d.ConsumedBlockIDs, id)
		} else {
			d.SurvivingBlockIDs = append(d.SurvivingBlockIDs, id)
		}
	}
	return d
}

// IsTerminalRewrite reports a compression that would absorb terminal-tier blocks into another terminal-tier block witho....
func IsTerminalRewrite(d TierDecision, directCount int, cfg Config) bool {
	maxTier := cfg.Tiers.MaxTier
	if maxTier < 2 {
		maxTier = 3
	}
	return d.TargetTier == maxTier && directCount == 0
}
